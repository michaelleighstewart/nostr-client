import { Event, SimplePool } from 'nostr-tools';
import { readJson, safeSetItem } from './cachingUtils';
import { getFollowedPubkeys } from './profileUtils';
import { queryFast } from './relayPool';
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

// One stray follow shouldn't be enough to reach the public feed
const MIN_CURATOR_FOLLOWS = 2;
const MAX_AUTHORS = 1000;
const CACHE_KEY = 'publicFeedAuthors';
const CACHE_EXPIRY = 24 * 60 * 60 * 1000;

interface CachedAuthors {
  curators: string;
  authors: string[];
  timestamp: number;
}

/** Accounts shown to signed-out visitors. Never empty, so the feed can't fall back to everyone. */
export async function getPublicFeedAuthors(pool: SimplePool): Promise<string[]> {
  const curators = FEED_CURATORS.join();
  const cached = readJson<CachedAuthors | null>(CACHE_KEY, null);
  if (cached?.curators === curators && Date.now() - cached.timestamp < CACHE_EXPIRY) {
    return cached.authors;
  }
  const loading = refreshing ??= loadAuthors(pool, curators).finally(() => { refreshing = null; });
  if (curators !== STARTER_CURATORS) return loading;
  loading.catch(error => console.warn('Could not update the public feed:', error));
  // An old list is still better than the starter one, and the new one is ready for next time
  return cached?.curators === curators ? cached.authors : STARTER_AUTHORS;
}

let refreshing: Promise<string[]> | null = null;

async function loadAuthors(pool: SimplePool, curators: string): Promise<string[]> {
  const newest = new Map<string, Event>();
  for (const event of await queryFast(pool, { kinds: [3], authors: FEED_CURATORS })) {
    const existing = newest.get(event.pubkey);
    if (!existing || event.created_at > existing.created_at) newest.set(event.pubkey, event);
  }

  const followCounts = new Map<string, number>();
  for (const contacts of newest.values()) {
    for (const pubkey of getFollowedPubkeys(contacts)) {
      followCounts.set(pubkey, (followCounts.get(pubkey) ?? 0) + 1);
    }
  }

  const needed = Math.min(MIN_CURATOR_FOLLOWS, FEED_CURATORS.length);
  const followed = [...followCounts]
    .filter(([pubkey, count]) => count >= needed && !BLOCKED.has(pubkey))
    .sort((a, b) => b[1] - a[1])
    .map(([pubkey]) => pubkey);
  const authors = [...new Set([...FEED_CURATORS, ...followed])].slice(0, MAX_AUTHORS);

  // A list built while some curators failed to load is usable now but not worth keeping
  if (newest.size === FEED_CURATORS.length) {
    safeSetItem(CACHE_KEY, JSON.stringify({ curators, authors, timestamp: Date.now() }));
  }
  return authors;
}
