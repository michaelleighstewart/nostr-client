import { Event, verifyEvent } from 'nostr-tools';
import { normalizeMetadata } from './cachingUtils';
import { Metadata } from './interfaces';
import { toPubkey } from './relayPool';

export type People = Map<string, Metadata | undefined>;

/** Primal lists the best-known people first */
const PRIMAL = ['wss://cache2.primal.net/v1', 'wss://cache.primal.net/v1'];
const PRIMAL_TIMEOUT = 4000;
const MAX_RESULTS = 50;

function askPrimal(url: string, query: string): Promise<Event[]> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const found: Event[] = [];
    const finish = (error?: Error) => {
      clearTimeout(timer);
      socket.close();
      if (found.length > 0 || !error) resolve(found);
      else reject(error);
    };
    const timer = setTimeout(() => finish(new Error('Primal took too long')), PRIMAL_TIMEOUT);
    socket.onopen = () => socket.send(JSON.stringify(['REQ', 'search', { cache: ['user_search', { query, limit: MAX_RESULTS }] }]));
    socket.onerror = () => finish(new Error("Couldn't reach Primal"));
    socket.onmessage = ({ data }) => {
      try {
        const [type, , event] = JSON.parse(data);
        if (type === 'EVENT') {
          if (event?.kind === 0) found.push(event);
        } else {
          finish(type === 'EOSE' ? undefined : new Error('Primal refused the search'));
        }
      } catch (error) {
        finish(error as Error);
      }
    };
  });
}

async function askNostrWine(query: string): Promise<Event[]> {
  const response = await fetch(`https://api.nostr.wine/search?query=${encodeURIComponent(query)}&kind=0`);
  if (!response.ok) throw new Error(`Search failed with ${response.status}`);
  const { data } = await response.json();
  // In no useful order, but the many abandoned accounts rarely have a picture
  const hasPicture = (event: Event) => Number(/"picture":\s*"http/.test(event.content));
  return data.sort((a: Event, b: Event) => hasPicture(b) - hasPicture(a));
}

/** Leaves out anything the person didn't sign, and puts those with a matching name before other mentions. */
export function toPeople(events: Event[], query: string): People {
  const wanted = query.toLowerCase();
  const people = events.flatMap((event): [string, Metadata][] => {
    try {
      return verifyEvent(event) ? [[event.pubkey, normalizeMetadata(JSON.parse(event.content))]] : [];
    } catch {
      return [];
    }
  });
  const isNamed = ([, { name, nip05 }]: [string, Metadata]) => Number(`${name} ${nip05}`.toLowerCase().includes(wanted));
  return new Map(people.sort((a, b) => isNamed(b) - isNamed(a)));
}

/** Relays here can't search by name, so that goes through services that can. */
export async function findPeople(query: string): Promise<People> {
  const pubkey = toPubkey(query.replace(/^nostr:/, ''));
  if (pubkey) return new Map([[pubkey, undefined]]);
  for (const url of PRIMAL) {
    try {
      const people = toPeople(await askPrimal(url, query), query);
      if (people.size > 0) return people;
    } catch (error) {
      console.warn('Trying another search service:', error);
    }
  }
  return toPeople(await askNostrWine(query), query);
}
