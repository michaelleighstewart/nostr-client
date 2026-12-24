import { Filter, SimplePool } from 'nostr-tools';
import { AlgorithmSettings, validPeople } from './algoStorage';
import { Connection, getSecondDegree } from './followGraph';
import { getPublicFeedAuthors } from './publicFeed';

export interface FeedSource {
  authors: string[];
  /** Second-degree people in `authors`, and who connects them to the user */
  connections: Connection[];
  /** The user follows nobody, so these are the public feed's authors */
  isPublic: boolean;
}

/** Whose notes the feed is made of. Only needs working out once per algorithm. */
export async function getFeedSource(
  pool: SimplePool, algorithm: AlgorithmSettings | null, pubkey: string, following: string[]
): Promise<FeedSource> {
  if (algorithm?.people?.length) return { authors: validPeople(algorithm.people), connections: [], isPublic: false };
  if (!following.some(followed => followed !== pubkey)) {
    const authors = [...new Set([...following, ...await getPublicFeedAuthors(pool)])];
    return { authors, connections: [], isPublic: true };
  }
  if (!algorithm || algorithm.byoDegrees < 2) return { authors: following, connections: [], isPublic: false };
  const connections = await getSecondDegree(pool, pubkey, following);
  return { authors: [...following, ...connections.map(c => c.pubkey)], connections, isPublic: false };
}

export function buildFeedFilter(
  algorithm: AlgorithmSettings | null, authors: string[], since: number, until: number
): Filter {
  const kinds = [5]; // deletions
  if (!algorithm || algorithm.byoPosts || algorithm.byoReplies) kinds.push(1);
  if (!algorithm || algorithm.byoReposts) kinds.push(6);
  // Relays can't tell posts from replies, so ask for extra when one will be thrown away
  const discardsSome = !!algorithm && algorithm.byoPosts !== algorithm.byoReplies;
  return { kinds, authors, since, until, limit: discardsSome ? 30 : 5 };
}

/** NIP-10: marked tags first, then the older convention where the last e tag is the parent. */
export function getParentId(tags: string[][]): string | undefined {
  const eTags = tags.filter(tag => tag[0] === 'e' && tag[3] !== 'mention');
  return (eTags.find(tag => tag[3] === 'reply') ?? eTags.find(tag => tag[3] === 'root') ?? eTags[eTags.length - 1])?.[1];
}

/** NIP-10: a reply has an `e` tag that isn't just a mention. */
export function isReply(tags: string[][]): boolean {
  return tags.some(tag => tag[0] === 'e' && tag[3] !== 'mention');
}
