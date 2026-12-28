import { Event, Filter, SimplePool, finalizeEvent, nip19, verifyEvent } from 'nostr-tools';
import { useEffect, useState } from 'react';
import { RELAYS } from './constants';
import { bech32Decoder } from './helperFunctions';

type SubscribeManyParams = Parameters<SimplePool['subscribeMany']>[2];
type SubCloser = ReturnType<SimplePool['subscribeMany']>;

// Relays reject clients that hold too many subscriptions open at once
// ("too many concurrent REQs"), so anything above this waits its turn.
// Counted per relay, so one that hangs doesn't use up the others' turns.
const MAX_ACTIVE_SUBSCRIPTIONS = 10;
const PUBLISH_TIMEOUT = 8000;

// Checking signatures in WebAssembly is about ten times faster. JavaScript does it until that has loaded.
let verify: (event: Event) => boolean = verifyEvent;
Promise.all([import('nostr-tools/wasm'), import('nostr-wasm/gzipped')])
  .then(async ([wasm, { initNostrWasm }]) => {
    wasm.setNostrWasm(await initNostrWasm());
    verify = wasm.verifyEvent;
  })
  .catch(error => console.warn('Checking signatures without WebAssembly:', error));

/** Whether an event is really by who it says. Can throw if it isn't a proper event. */
export const isSigned = (event: Event): boolean => verify(event);

export class QueuedPool extends SimplePool {
  verifyEvent = ((event: Event) => verify(event)) as SimplePool['verifyEvent'];
  private active = new Map<string, number>();
  private waiting: { relays: string[]; start: () => void }[] = [];

  private hasRoom = (relays: string[]) => relays.every(relay => (this.active.get(relay) ?? 0) < MAX_ACTIVE_SUBSCRIPTIONS);

  private count(relays: string[], change: number) {
    relays.forEach(relay => this.active.set(relay, (this.active.get(relay) ?? 0) + change));
  }

  private startWaiting() {
    for (const next of [...this.waiting]) {
      if (!this.waiting.includes(next) || !this.hasRoom(next.relays)) continue;
      this.waiting = this.waiting.filter(w => w !== next);
      next.start();
    }
  }

  subscribeMany(relays: string[], filters: Filter[], params: SubscribeManyParams): SubCloser {
    let inner: SubCloser | null = null;
    let finished = false;
    let started = false;

    const finish = (reasons: string[]) => {
      if (finished) return;
      finished = true;
      if (started) {
        this.count(relays, -1);
        this.startWaiting();
      }
      params.onclose?.(reasons);
    };

    const start = () => {
      started = true;
      this.count(relays, 1);
      inner = super.subscribeMany(relays, filters, { ...params, onclose: finish });
    };

    if (this.hasRoom(relays)) {
      start();
    } else {
      this.waiting.push({ relays, start });
    }

    return {
      close: () => {
        if (started) {
          inner?.close();
        } else {
          this.waiting = this.waiting.filter(w => w.start !== start);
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

const QUERY_TIMEOUT = 8000;
/** How long to wait for slower relays once one has answered */
const GRACE = 800;

/** Relays that didn't answer the last thing they were asked */
const struggling = new Set<string>();

export const isStruggling = (relay: string): boolean => struggling.has(relay);

/** False when finding nothing says more about the relays than about what's on them. */
export const areRelaysAnswering = (): boolean => RELAYS.some(relay => !struggling.has(relay));

/**
 * Asks one relay. Never rejects. Checking a signature takes about a millisecond, which adds up over
 * thousands of events, so ones already in `known` are reused rather than read and checked again. New ones are added to it.
 */
export function queryRelay(pool: SimplePool, relay: string, filter: Filter, known?: Map<string, Event>): Promise<{ events: Event[]; answered: boolean }> {
  return new Promise(resolve => {
    const events: Event[] = [];
    let finished = false;
    const askedAt = Date.now();
    const sub = pool.subscribeMany([relay], [filter], {
      maxWait: QUERY_TIMEOUT,
      onevent: event => {
        events.push(event);
        known?.set(event.id, event);
      },
      ...(known && {
        alreadyHaveEvent: (id: string) => {
          const event = known.get(id);
          if (event) events.push(event);
          return !!event;
        }
      }),
      oneose() {
        // nostr-tools also calls this when it runs out of patience
        finished = Date.now() - askedAt < QUERY_TIMEOUT;
        sub.close();
      },
      // A relay that can't be reached or refuses also reports the end, but gives its own reason
      onclose: reasons => {
        const answered = finished && reasons[0] === 'closed by caller';
        if (answered) struggling.delete(relay);
        else struggling.add(relay);
        resolve({ events, answered });
      }
    });
  });
}

/**
 * Asks every relay (ours, unless told otherwise), without letting a slow one hold up the rest. Use querySync or
 * fetchLatest where missing something matters. `enough` can end it sooner, and `onAnswer`
 * gets what each relay had without waiting for the rest.
 */
export function queryFast(pool: SimplePool, filter: Filter, enough?: (found: number) => boolean, onAnswer?: (events: Event[]) => void, relays = RELAYS): Promise<Event[]> {
  return new Promise(resolve => {
    const found = new Map<string, Event>();
    const left = new Set(relays);
    let anyAnswered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      resolve([...found.values()]);
    };
    relays.forEach(relay => queryRelay(pool, relay, filter).then(({ events, answered }) => {
      events.forEach(event => found.set(event.id, event));
      onAnswer?.(events);
      left.delete(relay);
      anyAnswered ||= answered;
      const nobodyWorthWaitingFor = anyAnswered && [...left].every(other => struggling.has(other));
      if (left.size === 0 || nobodyWorthWaitingFor || enough?.(found.size)) finish();
      else if (answered) timer ??= setTimeout(finish, GRACE);
    }));
  });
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
