import { Event, Filter, getPublicKey, SimplePool } from "nostr-tools";
import { bech32Decoder } from "./helperFunctions";
import { RELAYS } from "./constants";
import { Metadata } from "./interfaces";
import { loadMetadata } from './metadataLoader';
import { fetchLatest, toPubkey } from './relayPool';

export async function getNostrPublicKeySafe(): Promise<string | null> {
  try {
    if ((window as any).nostr && (window as any).nostr.getPublicKey) {
      return await (window as any).nostr.getPublicKey();
    }
  } catch (error) {
    console.warn("Nostr extension error:", (error as Error).message);
  }
  return null;
}

export async function getUserPublicKey(nostrExists: boolean, keyValue: string | null): Promise<string> {
  if (nostrExists) {
    const pk = await getNostrPublicKeySafe();
    if (pk) return pk;
  }
  if (keyValue) {
    const skDecoded = bech32Decoder('nsec', keyValue);
    return getPublicKey(skDecoded);
  }
  throw new Error("Unable to get user public key");
}

/**
 * Each follower arrives as their entire follow list, so an uncapped query for a
 * popular account is hundreds of MB and gets the client rate limited.
 */
export const MAX_FOLLOWERS = 200;
const COUNT_TIMEOUT = 8000;

/**
 * Follower total as display text, e.g. "23,686", or "200+" when relays can't count.
 * Each relay only knows some of them, so `onProgress` gets the highest so far.
 */
export async function countFollowers(pool: SimplePool, pubkey: string, onProgress: (count: string) => void): Promise<string> {
  let highest = 0;
  await Promise.all(RELAYS.map(async url => {
    // nostr-tools 2.3.2 types this as Filter[] but sends the value as is, and relays want a bare filter
    const filter = { kinds: [3], '#p': [pubkey] } as unknown as Filter[];
    const count = pool.ensureRelay(url).then(relay => relay.count(filter, {}));
    // Relays without NIP-45 support never answer
    const timeout = new Promise<number>(resolve => setTimeout(() => resolve(0), COUNT_TIMEOUT));
    const found = await Promise.race([count, timeout]).catch(() => 0);
    if (found > highest) {
      highest = found;
      onProgress(`${highest.toLocaleString()}+`);
    }
  }));
  if (highest > 0) return highest.toLocaleString();

  const followers = await getFollowers(pool, pubkey);
  return followers.length >= MAX_FOLLOWERS ? `${MAX_FOLLOWERS}+` : String(followers.length);
}

export async function getFollowers(pool: SimplePool, pubkey: string): Promise<string[]> {
  return new Promise((resolve) => {
    const followers: string[] = [];
    pool.subscribeManyEose(
      RELAYS,
      [
        {
          kinds: [3],
          '#p': [pubkey],
          limit: MAX_FOLLOWERS,
        },
      ],
      {
        onevent(event) {
          if (!followers.includes(event.pubkey)) {
            followers.push(event.pubkey);
          }
        },
        onclose() {
          resolve(followers.slice(0, MAX_FOLLOWERS));
        },
      }
    );
  });
}

export const getFollowing = async (pool: SimplePool, isLoggedIn: boolean, nostrExists: boolean | null, keyValue: string | null, 
  setUserPublicKey: (pk: string) => void, publicKeyOverride: string | null): Promise<string[]> => {
    if (!isLoggedIn) return [];
    const pk = publicKeyOverride ? toPubkey(publicKeyOverride) : await getUserPublicKey(nostrExists ?? false, keyValue);
    if (!pk) return [];
    setUserPublicKey(pk);
    const contacts = await fetchLatest(pool, { authors: [pk], kinds: [3] });
    return [...new Set([pk, ...getFollowedPubkeys(contacts)])];
}

/** Valid pubkeys in a follow list. One malformed entry makes relays reject the whole query. */
export function getFollowedPubkeys(contacts: Event | null): string[] {
  const pubkeys = (contacts?.tags ?? [])
    .filter(tag => tag[0] === 'p' && /^[0-9a-f]{64}$/.test(tag[1] ?? ''))
    .map(tag => tag[1]);
  return [...new Set(pubkeys)];
}

export const fetchUserMetadata = async (pool: SimplePool | null, userPublicKey: string, 
  setShowOstrich: (show: boolean) => void, setMetadata: React.Dispatch<React.SetStateAction<Record<string, Metadata>>>) => {
  if (!pool || !userPublicKey) return;

  const metadata = (await loadMetadata(pool, [userPublicKey]))[userPublicKey];
  if (metadata) {
    setMetadata(cur => ({ ...cur, [userPublicKey]: metadata }));
  }
  if (!metadata?.name) {
    setShowOstrich(true);
  }
};
