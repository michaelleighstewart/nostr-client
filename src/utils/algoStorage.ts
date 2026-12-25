import { readJson, safeSetItem } from './cachingUtils';
import { LANGUAGES } from './language';
import { addTopics } from './topics';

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
  /** Only notes with a photo or video */
  mediaOnly: boolean;
  /** Only notes in this language, going by what the author usually writes in if a note is too short to tell. Empty is any. */
  language: string;
  /** Rank zaps by how much was sent rather than how many people sent one */
  zapAmounts: boolean;
  /** People to rank higher. Private, so left out when sharing. */
  morePeople: string[];
  /** People to rank lower. Private, so left out when sharing. */
  lessPeople: string[];
  /** Hex pubkeys picked by hand. When there are any, notes come only from them and byoDegrees is ignored. */
  people?: string[];
  /** When it was last saved, in milliseconds. Older saved algorithms lack it. */
  updatedAt?: number;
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
  mediaOnly: false,
  language: '',
  zapAmounts: false,
  morePeople: [],
  lessPeople: [],
};

/** The usable pubkeys in a list, once each. One malformed entry makes relays reject the whole query. */
export function validPeople(people: unknown): string[] {
  if (!Array.isArray(people)) return [];
  return [...new Set(people.filter((pk): pk is string => typeof pk === 'string' && /^[0-9a-f]{64}$/.test(pk)))];
}

const MAX_NAME_LENGTH = 100;
const MAX_TOPICS = 100;
const MAX_PEOPLE = 1000;

/** Reads settings that came from a relay, where anyone can write anything. Null if they aren't an algorithm. */
export function parseSettings(raw: unknown): AlgorithmSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const from = raw as Record<string, unknown>;
  const name = typeof from.name === 'string' ? from.name.trim().slice(0, MAX_NAME_LENGTH) : '';
  if (!name) return null;

  const number = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
  const flag = (value: unknown, fallback = true) => (typeof value === 'boolean' ? value : fallback);
  const topics = (value: unknown) => (Array.isArray(value)
    ? value.filter((t): t is string => typeof t === 'string').slice(0, MAX_TOPICS).reduce(addTopics, []).slice(0, MAX_TOPICS)
    : []);
  const weights = (from.weights ?? {}) as Record<string, unknown>;
  const keys = Object.keys(DEFAULT_ALGORITHM.weights) as (keyof RankingWeights)[];

  return {
    ...DEFAULT_ALGORITHM,
    name,
    byoDegrees: number(from.byoDegrees, 1, 2, 1),
    byoPosts: flag(from.byoPosts),
    byoReposts: flag(from.byoReposts),
    byoReplies: flag(from.byoReplies),
    weights: Object.fromEntries(keys.map(key =>
      [key, number(weights[key], 0, 3, DEFAULT_ALGORITHM.weights[key])])) as unknown as RankingWeights,
    maxPerPerson: number(from.maxPerPerson, 0, 5, 0),
    windowHours: number(from.windowHours, 1, 168, DEFAULT_ALGORITHM.windowHours),
    boost: topics(from.boost),
    mute: topics(from.mute),
    mediaOnly: flag(from.mediaOnly, false),
    language: LANGUAGES.find(({ code }) => code === from.language)?.code ?? '',
    zapAmounts: flag(from.zapAmounts, false),
    morePeople: validPeople(from.morePeople).slice(0, MAX_PEOPLE),
    lessPeople: validPeople(from.lessPeople).slice(0, MAX_PEOPLE),
    // Kept even when none are usable, or it would turn into everyone the user follows
    ...(Array.isArray(from.people) && { people: validPeople(from.people).slice(0, MAX_PEOPLE) }),
  };
}

/** A new algorithm from what another page passed along: `{ algorithm }` or `{ people, name? }`. Null if there's neither. */
export function draftFromState(state: unknown): AlgorithmSettings | null {
  const { algorithm, people, name } = (state ?? {}) as { algorithm?: unknown; people?: unknown; name?: unknown };
  const shared = parseSettings(algorithm);
  if (shared) return shared;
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

/** What the copy on the user's Nostr account needs, beyond the algorithms themselves. */
export interface SyncState {
  /** The newest version from the account that is already merged in here */
  eventId?: string;
  createdAt?: number;
  /** Deleted algorithms by id, with when, so another device's copy doesn't bring them back */
  deleted: Record<string, number>;
  /** Whether this browser has changes the account doesn't */
  pending: boolean;
}

const syncKey = (pubkey: string) => `byoAlgorithmsSync_${pubkey}`;

export function getSyncState(pubkey: string): SyncState {
  // Algorithms from before they were kept on the account have no state yet
  return readJson<SyncState | null>(syncKey(pubkey), null) ?? { deleted: {}, pending: getAlgorithms(pubkey).length > 0 };
}

export function setAlgorithms(pubkey: string, algorithms: AlgorithmSettings[], state: SyncState): void {
  if (!safeSetItem(storageKey(pubkey), JSON.stringify(algorithms)) || !safeSetItem(syncKey(pubkey), JSON.stringify(state))) {
    throw new Error('Browser storage is full');
  }
}

/** Creates the algorithm when its id is 'new', otherwise updates it in place. */
export function saveAlgorithm(pubkey: string, algorithm: AlgorithmSettings): AlgorithmSettings {
  const existing = getAlgorithms(pubkey);
  const state = getSyncState(pubkey);
  const saved = {
    ...algorithm,
    algoId: algorithm.algoId === 'new' ? crypto.randomUUID() : algorithm.algoId,
    updatedAt: Date.now()
  };
  // It can be gone if another device deleted it while it was being edited here
  const isKnown = existing.some(a => a.algoId === saved.algoId);
  const updated = isKnown ? existing.map(a => (a.algoId === saved.algoId ? saved : a)) : [saved, ...existing];
  setAlgorithms(pubkey, updated, { ...state, pending: true });
  return saved;
}

export function deleteAlgorithm(pubkey: string, algoId: string): void {
  const state = getSyncState(pubkey);
  setAlgorithms(pubkey, getAlgorithms(pubkey).filter(a => a.algoId !== algoId),
    { ...state, deleted: { ...state.deleted, [algoId]: Date.now() }, pending: true });
}

const draftKey = (pubkey: string) => `algorithmDraft_${pubkey}`;

/** Unsaved changes, kept until the tab is closed. */
export function keepDraft(pubkey: string, draft: AlgorithmSettings): void {
  try {
    sessionStorage.setItem(draftKey(pubkey), JSON.stringify(draft));
  } catch { /* they're still on screen */ }
}

export const clearDraft = (pubkey: string): void => sessionStorage.removeItem(draftKey(pubkey));

/** Unsaved changes from earlier, unless the algorithm has since been changed elsewhere or deleted. */
export function readDraft(pubkey: string): AlgorithmSettings | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey(pubkey)) ?? 'null') as AlgorithmSettings | null;
    if (!draft) return null;
    const isCurrent = draft.algoId === 'new'
      || getAlgorithms(pubkey).some(({ algoId, updatedAt }) => algoId === draft.algoId && updatedAt === draft.updatedAt);
    return isCurrent ? { ...DEFAULT_ALGORITHM, ...draft } : null;
  } catch {
    return null;
  }
}
