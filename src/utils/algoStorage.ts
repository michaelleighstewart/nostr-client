import { readJson, safeSetItem } from './cachingUtils';

export interface AlgorithmSettings {
  algoId: string;
  name: string;
  byoDegrees: number;
  byoPosts: boolean;
  byoReposts: boolean;
  byoReplies: boolean;
  basedOn: string;
}

const storageKey = (pubkey: string) => `byoAlgorithms_${pubkey}`;

export function getAlgorithms(pubkey: string): AlgorithmSettings[] {
  return readJson<AlgorithmSettings[]>(storageKey(pubkey), []);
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
