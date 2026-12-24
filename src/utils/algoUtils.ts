import { Filter, SimplePool } from 'nostr-tools';
import { AlgorithmSettings } from './algoStorage';
import { Connection, getSecondDegree } from './followGraph';

export interface FeedSource {
  authors: string[];
  /** Second-degree people in `authors`, and who connects them to the user */
  connections: Connection[];
}

/** Whose notes the feed is made of. Only needs working out once per algorithm. */
export async function getFeedSource(
  pool: SimplePool, algorithm: AlgorithmSettings | null, pubkey: string, following: string[]
): Promise<FeedSource> {
  if (!algorithm || algorithm.byoDegrees < 2) return { authors: following, connections: [] };
  const connections = await getSecondDegree(pool, pubkey, following);
  return { authors: [...following, ...connections.map(c => c.pubkey)], connections };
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

/** NIP-10: a reply has an `e` tag that isn't just a mention. */
export function isReply(tags: string[][]): boolean {
  return tags.some(tag => tag[0] === 'e' && tag[3] !== 'mention');
}
