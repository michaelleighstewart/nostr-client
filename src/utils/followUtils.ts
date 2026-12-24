import { SimplePool, nip19 } from "nostr-tools";
import { queueBatchJob } from "./apiConstants";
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

export const handleFollowUnfollow = async (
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

      queueBatchJob('social_graph_processor', {
        npub: nip19.npubEncode(userPubkey),
        [isFollowing ? 'to_remove' : 'to_create']: nip19.npubEncode(target),
        fill_missing: false
      });

      showCustomToast(`Successfully ${isFollowing ? 'unfollowed' : 'followed'} user!`);
      return true;
    } catch (error) {
      console.error(`Error ${isFollowing ? 'unfollowing' : 'following'} user:`, error);
      showCustomToast(`Failed to ${isFollowing ? 'unfollow' : 'follow'} user. Please try again.`, "error");
      return false;
    }
  };
