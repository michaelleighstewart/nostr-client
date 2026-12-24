import { SimplePool } from 'nostr-tools';
import { RELAYS } from './constants';
import { getMetadataFromCache, normalizeMetadata, setMetadataToCache } from './cachingUtils';
import { Metadata } from './interfaces';

const BATCH_DELAY = 50;
const BATCH_SIZE = 200;

let queue = new Map<string, ((metadata: Metadata | null) => void)[]>();
const inFlight = new Map<string, Promise<Metadata | null>>();
let timer: ReturnType<typeof setTimeout> | null = null;

function flush(pool: SimplePool) {
  timer = null;
  const batch = queue;
  queue = new Map();
  const pubkeys = [...batch.keys()];

  for (let i = 0; i < pubkeys.length; i += BATCH_SIZE) {
    const chunk = pubkeys.slice(i, i + BATCH_SIZE);
    pool.querySync(RELAYS, { kinds: [0], authors: chunk }).catch(() => []).then(events => {
      const newest = new Map<string, { created_at: number; content: string }>();
      events.forEach(event => {
        const existing = newest.get(event.pubkey);
        if (!existing || event.created_at > existing.created_at) newest.set(event.pubkey, event);
      });
      chunk.forEach(pubkey => {
        let metadata: Metadata | null = null;
        try {
          const event = newest.get(pubkey);
          if (event) {
            metadata = normalizeMetadata(JSON.parse(event.content));
            setMetadataToCache(pubkey, metadata);
          }
        } catch { /* malformed profile */ }
        inFlight.delete(pubkey);
        batch.get(pubkey)?.forEach(resolve => resolve(metadata));
      });
    });
  }
}

/**
 * Loads profiles, combining lookups made around the same time into one request.
 * Every note card needs a few profiles, so asking one by one floods the relays.
 */
export async function loadMetadata(pool: SimplePool, pubkeys: string[]): Promise<Record<string, Metadata>> {
  const result: Record<string, Metadata> = {};
  await Promise.all([...new Set(pubkeys)].filter(Boolean).map(async pubkey => {
    const cached = getMetadataFromCache(pubkey);
    if (cached) {
      result[pubkey] = cached;
      return;
    }
    let request = inFlight.get(pubkey);
    if (!request) {
      request = new Promise(resolve => { queue.set(pubkey, [resolve]); });
      inFlight.set(pubkey, request);
      timer ??= setTimeout(() => flush(pool), BATCH_DELAY);
    }
    const metadata = await request;
    if (metadata) result[pubkey] = metadata;
  }));
  return result;
}
