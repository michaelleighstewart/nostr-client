import { SimplePool } from "nostr-tools";
import { readJson, safeSetItem } from "./cachingUtils";
import { RELAYS } from "./constants";
import { getUserPublicKey } from "./profileUtils";
import { countConnectedRelays, fetchLatest, publishEvent, signEvent, toPubkey } from "./relayPool";
import { showCustomToast } from "../components/CustomToast";

interface ContactList {
  created_at: number;
  tags: string[][];
  content: string;
}

const backupKey = (pubkey: string) => `contactList_${pubkey}`;

/**
 * A follow list is a single event that gets replaced whole, so publishing from a
 * stale or empty copy wipes the user's follows. Start from the newest version we
 * can find, and refuse to continue if we can't tell whether one exists.
 */
async function loadContactList(pool: SimplePool, pubkey: string, knownFollows: string[]): Promise<ContactList> {
  const connected = await countConnectedRelays(pool);
  const remote = await fetchLatest(pool, { kinds: [3], authors: [pubkey] });
  const backup = readJson<ContactList | null>(backupKey(pubkey), null);

  if (remote && (!backup || remote.created_at >= backup.created_at)) return remote;
  if (backup) return backup;
  if (knownFollows.some(pk => pk !== pubkey) || connected <= RELAYS.length / 2) {
    throw new Error("Couldn't load your current follow list");
  }
  return { created_at: 0, tags: [], content: '' };
}

// One at a time: two changes made at once would both start from the same list, and one would be lost
let lastChange: Promise<unknown> = Promise.resolve();

export const handleFollowUnfollow = (...args: Parameters<typeof changeFollow>): Promise<boolean> => {
  const change = lastChange.then(() => changeFollow(...args));
  lastChange = change;
  return change;
};

const changeFollow = async (
    pool: SimplePool | null,
    nostrExists: boolean,
    keyValue: string,
    pubkeyToFollow: string,
    isFollowing: boolean,
    followingList: string[]
  ): Promise<boolean> => {
    if (!pool) return false;

    try {
      const target = toPubkey(pubkeyToFollow);
      if (!target) throw new Error('Invalid public key');
      const userPubkey = await getUserPublicKey(nostrExists, keyValue);
      const current = await loadContactList(pool, userPubkey, followingList);

      // Keep other tags, relay hints and content: other clients store data in them
      const tags = current.tags.filter(tag => !(tag[0] === 'p' && tag[1] === target));
      if (!isFollowing) tags.push(['p', target]);

      const signedEvent = await signEvent({
        kind: 3,
        created_at: Math.max(Math.floor(Date.now() / 1000), current.created_at + 1),
        tags,
        content: current.content,
      }, nostrExists, keyValue);
      await publishEvent(pool, signedEvent);
      safeSetItem(backupKey(userPubkey), JSON.stringify({
        created_at: signedEvent.created_at, tags: signedEvent.tags, content: signedEvent.content
      }));

      showCustomToast(isFollowing ? 'Unfollowed' : 'Followed');
      return true;
    } catch (error) {
      console.error(`Error ${isFollowing ? 'unfollowing' : 'following'} user:`, error);
      showCustomToast(`Couldn't ${isFollowing ? 'unfollow' : 'follow'} them. Please try again.`, "error");
      return false;
    }
  };
