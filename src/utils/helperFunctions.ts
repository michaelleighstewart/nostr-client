import { bech32 } from 'bech32';
import { Buffer } from 'buffer';
import { RELAYS } from "../utils/constants";
import { LightningAddress } from "@getalby/lightning-tools";
import { Event, SimplePool } from "nostr-tools";
import { getMetadataFromCache } from "./cachingUtils";
import { API_URLS } from "./apiConstants";
import { removeHiddenDetails } from "./mediaPrivacy";
import { fetchLatest, publishEvent, signEvent } from "./relayPool";
import { ExtendedEvent, User } from "./interfaces";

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
export async function reactToPost(user: User, id: string, pool: SimplePool | null, nostrExists: boolean | null, reaction: string, keyValue: string | null): Promise<Event | null> {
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
    return signedEvent;
  } catch (error) {
    console.error("Unable to react to note:", error);
    return null;
  }
}

//NIP-09: https://github.com/nostr-protocol/nips/blob/master/09.md
export async function deleteEvents(ids: string[], kind: 1 | 6 | 7, pool: SimplePool | null, nostrExists: boolean | null, keyValue: string | null) {
  try {
    await publishEvent(pool, await signEvent({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      content: '',
      tags: [
        ...ids.map(id => ['e', id]),
        ['k', String(kind)]
      ],
    }, nostrExists, keyValue));
    return { success: true };
  } catch (error) {
    console.error("Unable to delete:", error);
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

/** Returns the repost, or null if that failed. */
export async function repostMessage(
  pool: SimplePool | null,
  nostrExists: boolean | null,
  keyValue: string | null,
  originalEventId: string,
  originalEventPubkey: string
): Promise<Event | null> {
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
    return repost;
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
  const checkSize = () => { if (file.size > MAX_UPLOAD_BYTES) throw new UploadError('Files can be up to 4.4 MB'); };
  checkSize();
  try {
    file = await removeHiddenDetails(file);
  } catch (error) {
    console.error('Error removing hidden details:', error);
    throw new UploadError("We couldn't remove hidden details, such as location, from that file, so it wasn't uploaded");
  }
  checkSize();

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
