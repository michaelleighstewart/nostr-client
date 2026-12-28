import { SimplePool } from "nostr-tools";
import { readJson, safeSetItem } from "./cachingUtils";
import { RELAYS } from "./constants";
import { getUserPublicKey } from "./profileUtils";
import { fetchFromOwnRelays } from "./relayLists";
import { countConnectedRelays, fetchLatest, publishEvent, signEvent, toPubkey } from "./relayPool";
import { showCustomToast } from "../components/CustomToast";

/** A list of people that the user keeps on relays, such as who they follow */
export interface PeopleList {
  created_at: number;
  tags: string[][];
  content: string;
}

export interface Account {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

const NEW_ACCOUNT_HOURS = 24;
const createdKey = (pubkey: string) => `accountCreated_${pubkey}`;

/** Remembers that an account was made here, so it can't have any lists yet. */
export const markAccountCreated = (pubkey: string) => safeSetItem(createdKey(pubkey), JSON.stringify(Date.now()));

/** Only for a while, because the account could since have been used somewhere else. */
const isNewAccount = (pubkey: string) => Date.now() - readJson(createdKey(pubkey), 0) < NEW_ACCOUNT_HOURS * 60 * 60 * 1000;

/** The user's current list may exist on a relay that isn't answering. */
export class ListUnavailableError extends Error {}

/**
 * These lists are a single event that gets replaced whole, so publishing from a
 * stale or empty copy wipes them. Start from the newest version we can find, and
 * refuse to continue if we can't tell whether one exists.
 */
async function loadPeopleList(pool: SimplePool, kind: number, pubkey: string, backupKey: string, isKnownToExist: boolean): Promise<PeopleList> {
  const connected = await countConnectedRelays(pool);
  const filter = { kinds: [kind], authors: [pubkey] };
  const backup = readJson<PeopleList | null>(backupKey, null);
  const remote = await fetchLatest(pool, filter)
    // Accounts made here, or that changed this list here, have it on our relays
    ?? (backup || isNewAccount(pubkey) ? null : await fetchFromOwnRelays(pool, pubkey, filter, true));

  if (remote && (!backup || remote.created_at >= backup.created_at)) return remote;
  if (backup) return backup;
  if (isKnownToExist || (connected <= RELAYS.length / 2 && !isNewAccount(pubkey))) throw new ListUnavailableError("Couldn't load your current list");
  return { created_at: 0, tags: [], content: '' };
}

// One at a time: two changes made at once would both start from the same list, and one would be lost
let lastChange: Promise<unknown> = Promise.resolve();

/** Adds or removes a person, and returns the new list. Throws if that failed. */
export function changePeopleList({ pool, nostrExists, keyValue }: Account, { kind, getBackupKey, person, add, isKnownToExist }: {
  kind: number;
  getBackupKey: (pubkey: string) => string;
  person: string;
  add: boolean;
  isKnownToExist: (pubkey: string) => boolean;
}): Promise<PeopleList> {
  const change = lastChange.then(async () => {
    if (!pool) throw new Error('Not connected to any relays');
    const target = toPubkey(person);
    if (!target) throw new Error('Invalid public key');
    const userPubkey = await getUserPublicKey(nostrExists ?? false, keyValue);
    const current = await loadPeopleList(pool, kind, userPubkey, getBackupKey(userPubkey), isKnownToExist(userPubkey));

    // Keep other tags, relay hints and content: other clients store data in them
    const tags = current.tags.filter(tag => !(tag[0] === 'p' && tag[1] === target));
    if (add) tags.push(['p', target]);

    const signedEvent = await signEvent({
      kind,
      created_at: Math.max(Math.floor(Date.now() / 1000), current.created_at + 1),
      tags,
      content: current.content,
    }, nostrExists, keyValue);
    await publishEvent(pool, signedEvent);
    const list = { created_at: signedEvent.created_at, tags: signedEvent.tags, content: signedEvent.content };
    safeSetItem(getBackupKey(userPubkey), JSON.stringify(list));
    return list;
  });
  lastChange = change.catch(() => { /* reported to whoever asked for it */ });
  return change;
}

export const handleFollowUnfollow = async (
    pool: SimplePool | null,
    nostrExists: boolean,
    keyValue: string,
    pubkeyToFollow: string,
    isFollowing: boolean,
    followingList: string[]
  ): Promise<boolean> => {
    try {
      await changePeopleList({ pool, nostrExists, keyValue }, {
        kind: 3,
        getBackupKey: pubkey => `contactList_${pubkey}`,
        person: pubkeyToFollow,
        add: !isFollowing,
        isKnownToExist: pubkey => followingList.some(pk => pk !== pubkey)
      });
      showCustomToast(isFollowing ? 'Unfollowed' : 'Followed');
      return true;
    } catch (error) {
      console.error(`Error ${isFollowing ? 'unfollowing' : 'following'} user:`, error);
      showCustomToast(error instanceof ListUnavailableError
        ? "Some relays aren't responding, so we couldn't check who you already follow. Please try again later."
        : `Couldn't ${isFollowing ? 'unfollow' : 'follow'} them. Please try again.`, "error");
      return false;
    }
  };
