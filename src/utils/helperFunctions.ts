import { bech32 } from 'bech32';
import { Buffer } from 'buffer';
import { RELAYS } from "../utils/constants";
import { LightningAddress } from "@getalby/lightning-tools";
import { Event, SimplePool } from "nostr-tools";
import { getMetadataFromCache } from "./cachingUtils";
import { API_URLS } from "./apiConstants";
import { fetchLatest, publishEvent, signEvent } from "./relayPool";
import { ExtendedEvent, Reaction, User } from "./interfaces";

export function insertEventIntoDescendingList<T extends ExtendedEvent>(
  sortedArray: T[],
  event: T
) {
  let start = 0;
  let end = sortedArray.length - 1;
  let midPoint;
  let position = start;

    if (end < 0) {
      position = 0;
    } else if (event.created_at < sortedArray[end].created_at) {
      position = end + 1;
    } else if (event.created_at >= sortedArray[start].created_at) {
      position = start;
    } else
      while (true) {
        if (end <= start + 1) {
          position = end;
          break;
        }
        midPoint = Math.floor(start + (end - start) / 2);
        if (sortedArray[midPoint].created_at > event.created_at) {
          start = midPoint;
        } else if (sortedArray[midPoint].created_at < event.created_at) {
          end = midPoint;
        } else {
          position = midPoint;
          break;
        }
      }
  if (sortedArray[position]?.id !== event.id) {
    return [
      ...sortedArray.slice(0, position),
      event,
      ...sortedArray.slice(position),
    ];
  }

  return sortedArray;
}

export function bech32Decoder(currPrefix: string, data: string) {
  const { prefix, words } = bech32.decode(data);
  if (prefix !== currPrefix) {
      throw Error('Invalid address format');
  }
  return Buffer.from(bech32.fromWords(words));
}

/** Where to send a user's zaps. Older profiles here kept the lightning address in nip05. */
export function getZapAddress(user: User): string {
  return getMetadataFromCache(user.pubkey)?.lud16 || user.nip05 || '';
}

export async function sendZap(user: User, id: string) {
  const ln = new LightningAddress(getZapAddress(user));
  await ln.fetch();
  await ln.zap({
    satoshi: 10,
    comment: "Awesome note!",
    relays: RELAYS,
    e: id
  });
}

//NIP-25: https://github.com/nostr-protocol/nips/blob/master/25.md
export async function reactToPost(user: User, id: string, pool: SimplePool | null, nostrExists: boolean | null, reaction: string, keyValue: string | null): Promise<Reaction | null> {
  try {
    const signedEvent = await signEvent({
      kind: 7,
      created_at: Math.floor(Date.now() / 1000),
      content: reaction,
      tags: [
        ['e', id],
        ['p', user.pubkey],
      ],
    }, nostrExists, keyValue);
    await publishEvent(pool, signedEvent);
    return {
      id: signedEvent.id,
      liker_pubkey: signedEvent.pubkey,
      type: reaction,
      sig: signedEvent.sig,
    };
  } catch (error) {
    console.error("Unable to react to note:", error);
    return null;
  }
}

//NIP-09: https://github.com/nostr-protocol/nips/blob/master/09.md
export async function deletePost(id: string, pool: SimplePool | null, nostrExists: boolean | null, keyValue: string | null) {
  try {
    await publishEvent(pool, await signEvent({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      content: "Note deleted",
      tags: [
        ['e', id],
        ['k', '1']
      ],
    }, nostrExists, keyValue));
    return { success: true };
  } catch (error) {
    console.error("Unable to delete post:", error);
    return { success: false };
  }
}

export function validatePrivateKey(key: string): boolean {
  try {
    if (!key.startsWith('nsec1')) {
      return false;
    }
    const { prefix, words } = bech32.decode(key);
    if (prefix !== 'nsec') {
      return false;
    }
    const data = Buffer.from(bech32.fromWords(words));
    return data.length === 32;
  } catch (error) {
    return false;
  }
}

export async function sendMessage(
  pool: SimplePool | null,
  nostrExists: boolean | null,
  keyValue: string | null,
  message: string,
  setPosting: React.Dispatch<React.SetStateAction<boolean>>,
  setMessage: React.Dispatch<React.SetStateAction<string>>
): Promise<Event | null> {
  if (!pool) return null;
  setPosting(true);
  try {
    const event = await signEvent({
      kind: 1,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: message,
    }, nostrExists, keyValue);
    await publishEvent(pool, event);
    setMessage('');
    return event;
  } catch (error) {
    console.error("Error sending message: ", error);
    return null;
  } finally {
    setPosting(false);
  }
}

/** Returns the pubkey it was reposted as, or null if that failed. */
export async function repostMessage(
  pool: SimplePool | null,
  nostrExists: boolean | null,
  keyValue: string | null,
  originalEventId: string,
  originalEventPubkey: string
): Promise<string | null> {
  if (!pool) return null;
  
  try {
    // NIP-18: the content is the original signed event, or empty if we can't get it
    const original = await fetchLatest(pool, { ids: [originalEventId] });
    const repost = await signEvent({
      kind: 6,
      created_at: Math.floor(Date.now() / 1000),
      content: original ? JSON.stringify(original) : '',
      tags: [
        ['e', originalEventId, RELAYS[0]],
        ['p', originalEventPubkey]
      ],
    }, nostrExists, keyValue);
    await publishEvent(pool, repost);
    return repost.pubkey;
  } catch (error) {
    console.error("Error reposting message: ", error);
    return null;
  }
}

export const getBase64 = (file: File) => {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => {
      // Extract base64 data from Data URL
      const base64Data = reader.result?.toString().split(',')[1] || '';
      resolve(base64Data);
    };
    reader.onerror = (error) => reject(error);
  });
}

// Matches the limit in upload-lambda/handler.mjs
const MAX_UPLOAD_BYTES = 4.4 * 1000 * 1000;

/** An upload failure whose message is safe to show to the user. */
export class UploadError extends Error {}

/** Uploads an image or video, signed with the user's key, and returns its public URL. */
export async function uploadFile(file: File, nostrExists: boolean | null, keyValue: string | null): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new UploadError('Files can be up to 4.4 MB');

  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const auth = await signEvent({
    kind: 27235,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', API_URLS.FILE_UPLOAD],
      ['method', 'POST'],
      ['payload', Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')],
    ],
    content: '',
  }, nostrExists, keyValue);

  const response = await fetch(API_URLS.FILE_UPLOAD, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file: await getBase64(file), contentType: file.type, auth })
  });
  if (!response.ok) throw new Error(`Upload failed with status ${response.status}`);
  // The API always answers 200 and puts the real status inside
  const data = await response.json();
  const { url, error } = data.body ? JSON.parse(data.body) : { url: null, error: null };
  if (data.statusCode >= 400 && data.statusCode < 500 && error) throw new UploadError(error);
  if (!url) throw new Error('Upload did not return a URL');
  return url;
}
