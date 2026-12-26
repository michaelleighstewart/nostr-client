import { SimplePool } from 'nostr-tools';
import { AlgorithmSettings, validPeople } from './algoStorage';
import { Connection, getSecondDegree } from './followGraph';
import { PublicFeed, getPublicFeed } from './publicFeed';

export interface FeedSource {
  authors: string[];
  /** Second-degree people in `authors`, and who connects them to the user */
  connections: Connection[];
  /** The user follows nobody, so these are the public feed's authors */
  isPublic: boolean;
  /** People in `authors` whose notes are only shown if they aren't junk */
  unvetted?: Set<string>;
}

/** The public feed, along with anyone given. */
export const publicSource = ({ trusted, others }: PublicFeed, also: string[] = []): FeedSource =>
  ({ authors: [...new Set([...also, ...trusted, ...others])], connections: [], isPublic: true, unvetted: new Set(others) });

/** Whose notes the feed is made of. Only needs working out once per algorithm. */
export async function getFeedSource(
  pool: SimplePool, algorithm: AlgorithmSettings | null, pubkey: string, following: string[]
): Promise<FeedSource> {
  if (algorithm?.people?.length) return { authors: validPeople(algorithm.people), connections: [], isPublic: false };
  if (!following.some(followed => followed !== pubkey)) {
    return publicSource(await getPublicFeed(pool), following);
  }
  if (!algorithm || algorithm.byoDegrees < 2) return { authors: following, connections: [], isPublic: false };
  const connections = await getSecondDegree(pool, pubkey, following);
  return { authors: [...following, ...connections.map(c => c.pubkey)], connections, isPublic: false };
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
