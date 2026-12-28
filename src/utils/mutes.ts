import { Event, SimplePool } from 'nostr-tools';
import { useSyncExternalStore } from 'react';
import { showCustomToast } from '../components/CustomToast';
import { readJson, safeSetItem } from './cachingUtils';
import { Account, ListUnavailableError, PeopleList, changePeopleList } from './followUtils';
import { getFollowedPubkeys } from './profileUtils';
import { fetchLatest, publishEvent, signEvent } from './relayPool';

/**
 * People the user has muted (NIP-51), whose notes, replies, alerts and messages
 * are hidden. Other apps can also keep encrypted entries in the same list. Those
 * are left as they are, but aren't read here.
 */

const MUTE_LIST = 10000;
const backupKey = (pubkey: string) => `muteList_${pubkey}`;

let owner: string | null = null;
let muted: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function show(list: Pick<PeopleList, 'tags'> | null) {
  muted = new Set(getFollowedPubkeys(list as Event | null));
  listeners.forEach(listener => listener());
}

export const getMutes = (): ReadonlySet<string> => muted;
export const isMuted = (pubkey: string): boolean => muted.has(pubkey);

export function useMutes(): ReadonlySet<string> {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => muted);
}

/** Call when the user signs in or out. The copy from last time is used until the list has loaded. */
export async function loadMutes(pool: SimplePool, pubkey: string | null): Promise<void> {
  if (owner === pubkey) return;
  owner = pubkey;
  show(pubkey ? readJson<PeopleList | null>(backupKey(pubkey), null) : null);
  if (!pubkey) return;
  const latest = await fetchLatest(pool, { kinds: [MUTE_LIST], authors: [pubkey] });
  // Something may have been muted meanwhile
  const saved = readJson<PeopleList | null>(backupKey(pubkey), null);
  if (!latest || owner !== pubkey || (saved && saved.created_at >= latest.created_at)) return;
  const { created_at, tags, content } = latest;
  safeSetItem(backupKey(pubkey), JSON.stringify({ created_at, tags, content }));
  show(latest);
}

export async function setMuted(account: Account, person: string, name: string, mute: boolean): Promise<boolean> {
  const user = owner;
  try {
    const list = await changePeopleList(account, {
      kind: MUTE_LIST, getBackupKey: backupKey, person, add: mute, isKnownToExist: () => muted.size > 0
    });
    if (owner === user) show(list);
    showCustomToast(mute ? `Muted ${name}` : `Unmuted ${name}`);
    return true;
  } catch (error) {
    console.error('Error changing mute list:', error);
    showCustomToast(error instanceof ListUnavailableError
      ? "Some relays aren't responding, so we couldn't check who you've already muted. Please try again later."
      : `Couldn't ${mute ? 'mute' : 'unmute'} ${name}. Please try again.`, 'error');
    return false;
  }
}

/** The kinds of report other apps and relays understand (NIP-56) */
export type ReportType = 'spam' | 'impersonation' | 'nudity' | 'illegal' | 'malware' | 'other';

export async function reportNote({ pool, nostrExists, keyValue }: Account, noteId: string, author: string, type: ReportType): Promise<boolean> {
  try {
    await publishEvent(pool, await signEvent({
      kind: 1984,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['e', noteId, type], ['p', author, type]],
      content: ''
    }, nostrExists, keyValue));
    return true;
  } catch (error) {
    console.error('Error reporting note:', error);
    return false;
  }
}
