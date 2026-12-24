import { Event, Filter, SimplePool, finalizeEvent, nip19 } from 'nostr-tools';
import { useEffect, useState } from 'react';
import { RELAYS } from './constants';
import { bech32Decoder } from './helperFunctions';

type SubscribeManyParams = Parameters<SimplePool['subscribeMany']>[2];
type SubCloser = ReturnType<SimplePool['subscribeMany']>;

// Relays reject clients that hold too many subscriptions open at once
// ("too many concurrent REQs"), so anything above this waits its turn.
const MAX_ACTIVE_SUBSCRIPTIONS = 10;
const PUBLISH_TIMEOUT = 8000;

export class QueuedPool extends SimplePool {
  private active = 0;
  private waiting: (() => void)[] = [];

  subscribeMany(relays: string[], filters: Filter[], params: SubscribeManyParams): SubCloser {
    let inner: SubCloser | null = null;
    let finished = false;
    let started = false;

    const finish = (reasons: string[]) => {
      if (finished) return;
      finished = true;
      if (started) {
        this.active--;
        this.waiting.shift()?.();
      }
      params.onclose?.(reasons);
    };

    const start = () => {
      started = true;
      this.active++;
      inner = super.subscribeMany(relays, filters, { ...params, onclose: finish });
    };

    if (this.active < MAX_ACTIVE_SUBSCRIPTIONS) {
      start();
    } else {
      this.waiting.push(start);
    }

    return {
      close: () => {
        if (started) {
          inner?.close();
        } else {
          this.waiting = this.waiting.filter(w => w !== start);
          finish(['closed before starting']);
        }
      }
    };
  }
}

/** Resolves with the number of relays that connected. Never rejects. */
export async function countConnectedRelays(pool: SimplePool): Promise<number> {
  const results = await Promise.allSettled(RELAYS.map(relay => pool.ensureRelay(relay)));
  return results.filter(r => r.status === 'fulfilled').length;
}

/** True as soon as one relay is up, so a single dead relay can't block a page. */
export function useRelaysReady(pool: SimplePool | null): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!pool) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;

    const connect = () => {
      Promise.any(RELAYS.map(relay => pool.ensureRelay(relay)))
        .then(() => { if (!cancelled) setReady(true); })
        .catch(() => {
          console.warn('No relays reachable, retrying');
          if (!cancelled) retry = setTimeout(connect, 5000);
        });
    };
    connect();

    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [pool]);

  return ready;
}

/**
 * Relays can hold different versions of a replaceable event (profile, follow
 * list), so always take the newest rather than whichever arrives first.
 */
export async function fetchLatest(pool: SimplePool, filter: Filter): Promise<Event | null> {
  const events = await pool.querySync(RELAYS, filter);
  return events.reduce<Event | null>(
    (latest, event) => (!latest || event.created_at > latest.created_at ? event : latest), null);
}

/** Resolves once a relay accepts the event; throws if none do. */
export async function publishEvent(pool: SimplePool | null, event: Event): Promise<void> {
  if (!pool) throw new Error('Not connected to any relays');
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out waiting for relays')), PUBLISH_TIMEOUT);
  });
  try {
    await Promise.race([Promise.any(pool.publish(RELAYS, event)), timeout]);
  } catch (error) {
    if (error instanceof AggregateError) {
      throw new Error(`Rejected by all relays: ${error.errors.map(e => e?.message ?? e).join('; ')}`);
    }
    throw error;
  } finally {
    clearTimeout(timer!);
  }
}

interface UnsignedEvent {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

/** Signs with the browser extension when present, falling back to a stored nsec. */
export async function signEvent(event: UnsignedEvent, nostrExists: boolean | null, keyValue: string | null): Promise<Event> {
  if (nostrExists) {
    try {
      return await (window as any).nostr.signEvent(event);
    } catch (error) {
      if (!keyValue?.startsWith('nsec1')) throw error;
      console.warn('Nostr extension error:', (error as Error).message);
    }
  }
  return finalizeEvent(event, bech32Decoder('nsec', keyValue ?? ''));
}

/** Accepts npub, nprofile or hex. Returns null for anything else. */
export function toPubkey(id: string): string | null {
  if (/^[0-9a-f]{64}$/i.test(id)) return id.toLowerCase();
  try {
    const decoded = nip19.decode(id);
    if (decoded.type === 'npub') return decoded.data;
    if (decoded.type === 'nprofile') return decoded.data.pubkey;
  } catch { /* not a valid identifier */ }
  return null;
}
