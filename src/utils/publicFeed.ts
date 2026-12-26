import { Event, SimplePool } from 'nostr-tools';
import { readJson, safeSetItem } from './cachingUtils';
import { RELAYS } from './constants';
import { getFollowedPubkeys } from './profileUtils';
import { STARTER_AUTHORS, STARTER_CURATORS } from './starterAuthors';

/**
 * Signed-out visitors see posts from accounts these people follow, because the
 * unfiltered relay stream is mostly scams. Edit this list to change the feed.
 */
export const FEED_CURATORS: string[] = [
  '82341f882b6eabcd2ba7f1ef90aad961cf074af15b9ef44a09f9d2a8fbfbe6a2', // jack
  '3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d', // fiatjaf
  'aaa86458216f69b327de7bf0ad148d2dac94d51acc861e9add82008524f1e222', // jb55 (key listed on jb55.com)
  '04c915daefee38317fa734444acee390a8269fe5810b2241e5e6dd343dfbecc9', // ODELL
];

/** Never shown to signed-out visitors, whoever follows them. */
const BLOCKED = new Set([
  '32e1827635450ebb3c5a7d12c1f8e7b2b514439ac10a67eef3d9fd9c5c68e245', // jb55's old key, reported compromised
]);

// One stray follow isn't enough to be trusted, so those notes are checked for junk
const TRUSTED_FOLLOWS = 2;
const MAX_AUTHORS = 3000;
const CACHE_KEY = 'publicFeedPeople';
const CACHE_EXPIRY = 24 * 60 * 60 * 1000;
// No longer used
localStorage.removeItem('publicFeedAuthors');

export interface PublicFeed {
  /** The curators, and people several of them follow */
  trusted: string[];
  /** People only one curator follows */
  others: string[];
}

interface CachedFeed extends PublicFeed {
  curators: string;
  timestamp: number;
}

/** Accounts shown to signed-out visitors. Never empty, so the feed can't fall back to everyone. */
export async function getPublicFeed(pool: SimplePool): Promise<PublicFeed> {
  const curators = FEED_CURATORS.join();
  const saved = readJson<CachedFeed | null>(CACHE_KEY, null);
  const cached = saved?.curators === curators ? saved : null;
  if (cached && Date.now() - cached.timestamp < CACHE_EXPIRY) return cached;
  const loading = refreshing ??= loadPeople(pool, curators).finally(() => { refreshing = null; });
  if (curators !== STARTER_CURATORS) return loading;
  loading.catch(error => console.warn('Could not update the public feed:', error));
  // An old list is still better than the starter one
  return cached ?? { trusted: STARTER_AUTHORS, others: [] };
}

/** Only the people worth recommending. */
export const getTrustedAuthors = async (pool: SimplePool): Promise<string[]> => (await getPublicFeed(pool)).trusted;

let refreshing: Promise<PublicFeed> | null = null;

/** The newer list, if one is on its way. */
export const getPublicFeedUpdate = (): Promise<PublicFeed> | null => refreshing;

async function loadPeople(pool: SimplePool, curators: string): Promise<PublicFeed> {
  const newest = new Map<string, Event>();
  // Not every relay has these lists, so the first to answer may have nothing
  for (const event of await pool.querySync(RELAYS, { kinds: [3], authors: FEED_CURATORS })) {
    const existing = newest.get(event.pubkey);
    if (!existing || event.created_at > existing.created_at) newest.set(event.pubkey, event);
  }

  const followCounts = new Map<string, number>();
  for (const contacts of newest.values()) {
    for (const pubkey of getFollowedPubkeys(contacts)) {
      followCounts.set(pubkey, (followCounts.get(pubkey) ?? 0) + 1);
    }
  }

  const needed = Math.min(TRUSTED_FOLLOWS, FEED_CURATORS.length);
  const followed = [...followCounts]
    .filter(([pubkey]) => !BLOCKED.has(pubkey) && !FEED_CURATORS.includes(pubkey))
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_AUTHORS - FEED_CURATORS.length);
  const trusted = [...FEED_CURATORS, ...followed.filter(([, count]) => count >= needed).map(([pubkey]) => pubkey)];
  const others = followed.filter(([, count]) => count < needed).map(([pubkey]) => pubkey);

  // A list built while some curators failed to load is usable now but not worth keeping
  if (newest.size === FEED_CURATORS.length) {
    safeSetItem(CACHE_KEY, JSON.stringify({ curators, trusted, others, timestamp: Date.now() }));
  }
  return { trusted, others };
}
