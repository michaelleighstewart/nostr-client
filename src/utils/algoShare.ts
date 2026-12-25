import { Event, SimplePool, nip19 } from 'nostr-tools';
import { AlgorithmSettings, parseSettings } from './algoStorage';
import { APP_DATA_KIND, Account } from './algoSync';
import { RELAYS } from './constants';
import { fetchLatest, publishEvent, signEvent } from './relayPool';

const SHARED_PREFIX = 'ghostcopywrite:shared-algorithm:';

export interface SharedAlgorithm {
  /** Null once the owner has stopped sharing it */
  algorithm: AlgorithmSettings | null;
  event: Event;
}

/** Everything about an algorithm except what only matters to its owner, or says who they'd rather see less of. */
function publicSettings(algorithm: AlgorithmSettings): string {
  const { algoId, updatedAt, basedOn, morePeople, lessPeople, ...settings } = algorithm;
  return JSON.stringify({ version: 1, ...settings });
}

function parseShared(event: Event): SharedAlgorithm {
  try {
    return { event, algorithm: event.content ? parseSettings(JSON.parse(event.content)) : null };
  } catch {
    return { event, algorithm: null };
  }
}

async function fetchShared(pool: SimplePool, pubkey: string, identifier: string): Promise<SharedAlgorithm | null> {
  const event = await fetchLatest(pool, { kinds: [APP_DATA_KIND], authors: [pubkey], '#d': [identifier] });
  return event && parseShared(event);
}

/** The public copy of one of the user's own algorithms, or null if it was never shared. */
export const fetchOwnShared = (pool: SimplePool, pubkey: string, algoId: string) =>
  fetchShared(pool, pubkey, SHARED_PREFIX + algoId);

/** Whether the public copy is the same as this one. */
export function isUpToDate(shared: AlgorithmSettings, algorithm: AlgorithmSettings): boolean {
  const current = parseSettings(algorithm);
  return !!current && publicSettings(shared) === publicSettings(current);
}

async function publish(account: Account, algoId: string, content: string, tags: string[][], previous: SharedAlgorithm | null) {
  const { pool, pubkey, nostrExists, keyValue } = account;
  const event = await signEvent({
    kind: APP_DATA_KIND,
    created_at: Math.max(Math.floor(Date.now() / 1000), (previous?.event.created_at ?? 0) + 1),
    tags: [['d', SHARED_PREFIX + algoId], ...tags],
    content
  }, nostrExists, keyValue);
  if (event.pubkey !== pubkey) throw new Error('The extension switched to another account');
  await publishEvent(pool, event);
  return parseShared(event);
}

/** Publishes the algorithm for anyone to read, replacing the copy shared before. */
export const shareAlgorithm = (account: Account, algorithm: AlgorithmSettings, previous: SharedAlgorithm | null) =>
  publish(account, algorithm.algoId, publicSettings(algorithm), [
    ['title', algorithm.name],
    ['alt', `A feed algorithm for Ghostcopywrite: ${algorithm.name}`]
  ], previous);

/** Replaces the public copy with an empty one, which more relays act on than a request to delete. */
export const stopSharing = (account: Account, algoId: string, previous: SharedAlgorithm | null) =>
  publish(account, algoId, '', [], previous);

export function shareLink(pubkey: string, algoId: string): string {
  const naddr = nip19.naddrEncode({
    kind: APP_DATA_KIND, pubkey, identifier: SHARED_PREFIX + algoId, relays: RELAYS.slice(0, 2)
  });
  return `${window.location.origin}/algorithm/${naddr}`;
}

/** Loads what a share link points at. Null if the link isn't one of ours or nothing is there. */
export async function fetchFromLink(pool: SimplePool, naddr: string): Promise<SharedAlgorithm | null> {
  try {
    const { type, data } = nip19.decode(naddr);
    if (type !== 'naddr' || data.kind !== APP_DATA_KIND || !data.identifier.startsWith(SHARED_PREFIX)) return null;
    return await fetchShared(pool, data.pubkey, data.identifier);
  } catch {
    return null;
  }
}
