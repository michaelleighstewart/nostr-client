import { Event } from 'nostr-tools';
import { AlgorithmSettings, DEFAULT_ALGORITHM, getAlgorithms, saveAlgorithm } from './algoStorage';
import { Account, syncAlgorithms } from './algoSync';
import { feedAlgorithm, markTuned, removeFromFeed } from './feed';

export type Direction = 'more' | 'less';

export interface Tuning {
  direction: Direction;
  /** Someone to see more or less from */
  person?: string;
  topics: string[];
}

const NEW_NAME = 'My feed';

/** The algorithm that "more like this" changes: the one the feed is using. Null if a new one has to be made. */
export function algorithmToTune(pubkey: string): AlgorithmSettings | null {
  const saved = getAlgorithms(pubkey);
  const inUse = feedAlgorithm(pubkey);
  // Null means the plain following feed, and undefined that there's no feed yet, which starts with the first
  if (inUse === null) return saved.find(({ name }) => name === NEW_NAME) ?? null;
  return saved.find(({ algoId }) => algoId === inUse) ?? saved[0] ?? null;
}

export const nameToTune = (pubkey: string): { name: string; isNew: boolean } => {
  const algorithm = algorithmToTune(pubkey);
  return { name: algorithm?.name ?? NEW_NAME, isNew: !algorithm };
};

const without = (list: string[], item: string | undefined) => list.filter(other => other !== item);

/** Changes an algorithm to show more or less of something. The latest choice wins. */
export function tune(algorithm: AlgorithmSettings, { direction, person, topics }: Tuning): AlgorithmSettings {
  const [add, remove] = direction === 'more' ? ['boost', 'mute'] as const : ['mute', 'boost'] as const;
  const [addPerson, removePerson] = direction === 'more' ? ['morePeople', 'lessPeople'] as const : ['lessPeople', 'morePeople'] as const;
  return {
    ...algorithm,
    [add]: [...new Set([...algorithm[add], ...topics])],
    [remove]: algorithm[remove].filter(topic => !topics.includes(topic)),
    ...(person && {
      [addPerson]: [...without(algorithm[addPerson], person), person],
      [removePerson]: without(algorithm[removePerson], person)
    })
  };
}

/** Applies "more like this" or "less like this" to the user's algorithm, and saves it to their account. */
export async function applyTuning(account: Account, note: Pick<Event, 'id'>, tuning: Tuning): Promise<{ synced: boolean }> {
  const algorithm = algorithmToTune(account.pubkey) ?? { ...DEFAULT_ALGORITHM, name: NEW_NAME };
  markTuned(saveAlgorithm(account.pubkey, tune(algorithm, tuning)));
  if (tuning.direction === 'less') removeFromFeed(note.id);
  try {
    await syncAlgorithms(account);
    return { synced: true };
  } catch (error) {
    console.warn('Saved in this browser only:', error);
    return { synced: false };
  }
}
