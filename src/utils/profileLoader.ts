import { Event, SimplePool } from 'nostr-tools';
import { RELAYS } from './constants';
import { fetchFromOwnRelays } from './relayLists';

const RELAY_TIMEOUT = 8000;

export interface ProfileLookup {
  /** Newest profile event found, if any. */
  event: Event | null;
  /** Relays that didn't answer, so may hold a profile we can't see. */
  unreachable: string[];
}

function askRelay(pool: SimplePool, url: string, pubkey: string): Promise<{ event: Event | null; answered: boolean }> {
  return new Promise(resolve => {
    let newest: Event | null = null;
    let settled = false;
    let close = () => { /* not subscribed yet */ };

    const settle = (answered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      close();
      resolve({ event: newest, answered });
    };
    const timer = setTimeout(() => settle(false), RELAY_TIMEOUT);

    pool.ensureRelay(url).then(relay => {
      if (settled) return;
      const sub = relay.subscribe([{ kinds: [0], authors: [pubkey] }], {
        onevent: event => { if (!newest || event.created_at > newest.created_at) newest = event; },
        oneose: () => settle(true),
        onclose: () => settle(false),
        // nostr-tools reports a silent relay as finished after 4.4s; ours must run out first
        eoseTimeout: RELAY_TIMEOUT * 2,
      });
      close = () => sub.close();
    }).catch(() => settle(false));
  });
}

/**
 * Looks a profile up on every relay, then on the person's own, reporting any of ours that didn't answer.
 * A pool query returns nothing both when there is no profile and when the relays
 * are down, and saving over the second case would wipe the user's profile.
 */
export async function lookUpProfile(pool: SimplePool, pubkey: string): Promise<ProfileLookup> {
  const elsewhere = fetchFromOwnRelays(pool, pubkey, { kinds: [0], authors: [pubkey] });
  const answers = await Promise.all(RELAYS.map(url => askRelay(pool, url, pubkey)));
  const event = answers.reduce<Event | null>((newest, { event }) =>
    event && (!newest || event.created_at > newest.created_at) ? event : newest, null);
  return {
    event: event ?? await elsewhere,
    unreachable: RELAYS.filter((_, i) => !answers[i].answered),
  };
}

export function parseProfile(event: Event | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(event?.content ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** "relay.damus.io and nos.lol" */
export function relayNames(urls: string[]): string {
  const names = urls.map(url => url.replace(/^wss?:\/\//, ''));
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
