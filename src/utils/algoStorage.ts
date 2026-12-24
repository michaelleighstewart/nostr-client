import { readJson, safeSetItem } from './cachingUtils';

/** How much each signal counts: 0 is off, 3 is high */
export interface RankingWeights {
  recency: number;
  network: number;
  replies: number;
  reposts: number;
  likes: number;
  zaps: number;
  quiet: number;
}

export interface AlgorithmSettings {
  algoId: string;
  name: string;
  byoDegrees: number;
  byoPosts: boolean;
  byoReposts: boolean;
  byoReplies: boolean;
  basedOn: string;
  weights: RankingWeights;
  /** Most notes to show from one person; 0 is no limit */
  maxPerPerson: number;
  /** How far back to look when ranking */
  windowHours: number;
  /** Words, phrases or #hashtags to rank higher */
  boost: string[];
  /** Words, phrases or #hashtags to leave out */
  mute: string[];
  /** Hex pubkeys picked by hand. When there are any, notes come only from them and byoDegrees is ignored. */
  people?: string[];
}

/** Newest first, from people you follow. Also fills in settings that older saved algorithms lack. */
export const DEFAULT_ALGORITHM: AlgorithmSettings = {
  algoId: 'new',
  name: '',
  byoDegrees: 1,
  byoPosts: true,
  byoReposts: true,
  byoReplies: true,
  basedOn: 'Following',
  weights: { recency: 1, network: 0, replies: 0, reposts: 0, likes: 0, zaps: 0, quiet: 0 },
  maxPerPerson: 0,
  windowHours: 24,
  boost: [],
  mute: [],
};

/** The usable pubkeys in a list, once each. One malformed entry makes relays reject the whole query. */
export function validPeople(people: unknown): string[] {
  if (!Array.isArray(people)) return [];
  return [...new Set(people.filter((pk): pk is string => typeof pk === 'string' && /^[0-9a-f]{64}$/.test(pk)))];
}

/** A new algorithm for the group another page passed along as `{ people, name? }`, or null if there isn't one. */
export function draftFromState(state: unknown): AlgorithmSettings | null {
  const { people, name } = (state ?? {}) as { people?: unknown; name?: unknown };
  const valid = validPeople(people);
  if (valid.length === 0) return null;
  return { ...DEFAULT_ALGORITHM, name: typeof name === 'string' ? name.trim() : '', people: valid };
}

const storageKey = (pubkey: string) => `byoAlgorithms_${pubkey}`;

export function getAlgorithms(pubkey: string): AlgorithmSettings[] {
  return readJson<Partial<AlgorithmSettings>[]>(storageKey(pubkey), []).map(saved => ({
    ...DEFAULT_ALGORITHM, ...saved, weights: { ...DEFAULT_ALGORITHM.weights, ...saved.weights }
  }));
}

/** Creates the algorithm when its id is 'new', otherwise updates it in place. */
export function saveAlgorithm(pubkey: string, algorithm: AlgorithmSettings): AlgorithmSettings {
  const existing = getAlgorithms(pubkey);
  const isNew = algorithm.algoId === 'new';
  const saved = isNew ? { ...algorithm, algoId: crypto.randomUUID() } : algorithm;
  const updated = isNew ? [saved, ...existing] : existing.map(a => (a.algoId === saved.algoId ? saved : a));
  if (!safeSetItem(storageKey(pubkey), JSON.stringify(updated))) {
    throw new Error('Browser storage is full');
  }
  return saved;
}

export function deleteAlgorithm(pubkey: string, algoId: string): void {
  safeSetItem(storageKey(pubkey), JSON.stringify(getAlgorithms(pubkey).filter(a => a.algoId !== algoId)));
}
