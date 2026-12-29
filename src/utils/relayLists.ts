import { Event, Filter, SimplePool } from 'nostr-tools';
import { readJson, safeSetItem } from './cachingUtils';
import { INDEX_RELAYS, RELAYS } from './constants';
import { Account } from './followUtils';
import { QueuedPool, isStruggling, publishEvent, queryRelay, signEvent } from './relayPool';

/** Where someone posts and reads (NIP-65) */
export const RELAY_LIST_KIND = 10002;
/** Where someone gets the newer kind of private message (NIP-17). Without one, they can't. */
export const INBOX_LIST_KIND = 10050;
const LISTS_KEYS = { [RELAY_LIST_KIND]: 'relay_lists', [INBOX_LIST_KIND]: 'inbox_lists' };
type ListKind = keyof typeof LISTS_KEYS;
const DELIVERED_KEY = 'delivered_to';
const MAX_REMEMBERED = 500;
const LIST_EXPIRY = 3 * 24 * 60 * 60 * 1000;
/** Someone without a list could make one any time */
const NO_LIST_EXPIRY = 60 * 60 * 1000;
/** How long to wait for slower relays once one has a list */
const GRACE = 800;
/** Many lists name relays that closed long ago, so a page doesn't wait longer than this for them */
export const ELSEWHERE_WAIT = 2500;
/** Every extra relay slows things down, and sees the user's IP address */
const MAX_RELAYS_EACH = 4;
const MAX_DELIVERIES = 12;
const MAX_RECIPIENTS = 20;
const PUBLISH_TIMEOUT = 8000;

export interface RelayList {
  /** Where they post */
  write: string[];
  /** Where they look for replies and mentions */
  read: string[];
}

interface Remembered extends RelayList {
  found: boolean;
  at: number;
}

const isTestSetup = !!import.meta.env.VITE_RELAYS;

/** Lists can say anything, so this only allows public, encrypted relays and never the user's own network. */
export function cleanRelay(url: unknown): string | null {
  try {
    const { protocol, hostname, username, password, host, pathname } = new URL(String(url).trim());
    const isLocal = !hostname.includes('.') || /^[\d.]+$|[[\]:]|\.(local|localhost|lan|internal|home|onion|test)\.?$/.test(hostname);
    if (username || password || ((protocol !== 'wss:' || isLocal) && !(isTestSetup && protocol === 'ws:'))) return null;
    return `${protocol}//${host}${pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** NIP-65: a relay without a marker is used for both. */
export function parseRelayList(event: Pick<Event, 'tags'>): RelayList {
  const relays = event.tags.filter(tag => tag[0] === 'r').flatMap(([, url, use]) => {
    const relay = cleanRelay(url);
    return relay ? [{ relay, use }] : [];
  });
  const usedFor = (other: string) => [...new Set(relays.filter(({ use }) => use !== other).map(({ relay }) => relay))];
  return { write: usedFor('read'), read: usedFor('write') };
}

const parseInboxList = (event: Pick<Event, 'tags'>): RelayList => ({
  write: [], read: [...new Set(event.tags.filter(tag => tag[0] === 'relay').flatMap(tag => cleanRelay(tag[1]) ?? []))]
});

/** Those to visit besides ours, which is only worth it if they don't use any of ours. */
export function relaysElsewhere(relays: string[]): string[] {
  if (relays.some(relay => RELAYS.includes(relay) && !isStruggling(relay))) return [];
  return relays.filter(relay => !RELAYS.includes(relay) && !isStruggling(relay)).slice(0, MAX_RELAYS_EACH);
}

/** Keeps the newest few hundred. */
function remember<T>(key: string, id: string, value: T) {
  const others = Object.entries(readJson<Record<string, T>>(key, {})).filter(([other]) => other !== id);
  safeSetItem(key, JSON.stringify(Object.fromEntries([...others, [id, value]].slice(-MAX_REMEMBERED))));
}

/** The newest lists on some relays, and which relays answered. */
function askForLists(pool: SimplePool, kind: ListKind, relays: string[], authors: string[], patient = false): Promise<{ lists: Map<string, Event>; answered: string[] }> {
  return new Promise(resolve => {
    const lists = new Map<string, Event>();
    const answered: string[] = [];
    let left = relays.length;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      resolve({ lists, answered });
    };
    if (left === 0) finish();
    relays.forEach(relay => queryRelay(pool, relay, { kinds: [Number(kind)], authors }).then(answer => {
      for (const event of answer.events) {
        if (event.created_at > (lists.get(event.pubkey)?.created_at ?? -1)) lists.set(event.pubkey, event);
      }
      if (answer.answered) answered.push(relay);
      if (--left === 0) finish();
      else if (answer.answered && !patient) timer ??= setTimeout(finish, GRACE);
    }));
  });
}

/** Asks relays the app doesn't normally use, then disconnects from them. */
async function visit<T>(relays: string[], work: (pool: SimplePool) => Promise<T>): Promise<T> {
  const pool = new QueuedPool();
  try {
    return await work(pool);
  } finally {
    pool.close(relays);
  }
}

/** Which relays people use. Those without a list are left out. */
export async function getRelayLists(pool: SimplePool, pubkeys: string[], kind: ListKind = RELAY_LIST_KIND): Promise<Map<string, RelayList>> {
  const key = LISTS_KEYS[kind];
  const remembered = readJson<Record<string, Remembered>>(key, {});
  const result = new Map<string, RelayList>();
  let missing = [...new Set(pubkeys)].filter(pubkey => {
    const known = remembered[pubkey];
    // An old one still beats none, if there turns out to be nothing newer
    if (known?.found) result.set(pubkey, known);
    return !known || Date.now() - known.at > (known.found ? LIST_EXPIRY : NO_LIST_EXPIRY);
  });
  const use = ({ lists }: { lists: Map<string, Event> }) => {
    lists.forEach((event, pubkey) => {
      const list = kind === INBOX_LIST_KIND ? parseInboxList(event) : parseRelayList(event);
      result.set(pubkey, list);
      remember<Remembered>(key, pubkey, { ...list, found: true, at: Date.now() });
    });
    missing = missing.filter(pubkey => !lists.has(pubkey));
  };
  if (missing.length > 0) use(await askForLists(pool, kind, RELAYS, missing));
  // Ours only have about half of them, and these collect the rest
  if (missing.length > 0 && INDEX_RELAYS.length > 0) {
    const found = await visit(INDEX_RELAYS, own => askForLists(own, kind, INDEX_RELAYS, missing));
    use(found);
    if (found.answered.length > 0) {
      missing.filter(pubkey => !result.has(pubkey)).forEach(pubkey => remember<Remembered>(key, pubkey, { write: [], read: [], found: false, at: Date.now() }));
    }
  }
  return result;
}

/** Relays someone posts to that the app doesn't use, if they post to none that it does. */
export async function getOwnRelays(pool: SimplePool, pubkey: string): Promise<string[]> {
  return relaysElsewhere((await getRelayLists(pool, [pubkey])).get(pubkey)?.write ?? []);
}

/** The newest match on someone's own relays, for what isn't on ours. Waits longer when missing something matters. */
export async function fetchFromOwnRelays(pool: SimplePool, pubkey: string, filter: Filter, patient = false): Promise<Event | null> {
  const relays = await getOwnRelays(pool, pubkey);
  if (relays.length === 0) return null;
  const found: Event[] = [];
  await visit(relays, own => {
    const asking = Promise.all(relays.map(async relay => { found.push(...(await queryRelay(own, relay, filter)).events); }));
    return patient ? asking : Promise.race([asking, new Promise(resolve => setTimeout(resolve, ELSEWHERE_WAIT))]);
  });
  return found.reduce<Event | null>(
    (latest, event) => (!latest || event.created_at > latest.created_at ? event : latest), null);
}

/** Where a public event should go besides our relays, so that the people it concerns see it. */
async function getDestinations(pool: SimplePool, event: Event): Promise<string[]> {
  if (event.kind === 5) {
    // Deletions have to reach every copy
    const delivered = readJson<Record<string, string[]>>(DELIVERED_KEY, {});
    return [...new Set(event.tags.filter(tag => tag[0] === 'e').flatMap(tag => delivered[tag[1]] ?? []))];
  }
  const people = [...new Set(event.tags.filter(tag => tag[0] === 'p' && /^[0-9a-f]{64}$/.test(tag[1] ?? '')).map(tag => tag[1]))]
    .filter(pubkey => pubkey !== event.pubkey).slice(0, MAX_RECIPIENTS);
  const lists = await getRelayLists(pool, [event.pubkey, ...people]);
  // Followers in other apps look where the author says they post
  const own = relaysElsewhere(lists.get(event.pubkey)?.write ?? []);
  const theirs = people.flatMap(pubkey => relaysElsewhere(lists.get(pubkey)?.read ?? []));
  return [...new Set([...own, ...theirs])].slice(0, MAX_DELIVERIES);
}

/** Never rejects, as our relays have the event already. */
export async function deliver(pool: SimplePool, event: Event): Promise<void> {
  try {
    const relays = await getDestinations(pool, event);
    if (relays.length === 0) return;
    // Remembered first, as one that seems to fail may still have kept it
    if (event.kind !== 5) remember(DELIVERED_KEY, event.id, relays);
    await visit(relays, own => Promise.allSettled(own.publish(relays, event)));
  } catch (error) {
    console.warn('Could not deliver to other relays:', error);
  }
}

/** Publishes a note, reaction, repost or deletion, then sends it on to relays used by the people involved. */
export async function publishPublicly(pool: SimplePool | null, event: Event): Promise<void> {
  await publishEvent(pool, event);
  if (pool) deliver(pool, event);
}

/** Where someone gets private messages. Empty if they can't. */
export async function getInboxRelays(pool: SimplePool, pubkey: string): Promise<string[]> {
  const relays = (await getRelayLists(pool, [pubkey], INBOX_LIST_KIND)).get(pubkey)?.read ?? [];
  // Ours first, as they're already connected
  return [...relays.filter(relay => RELAYS.includes(relay)), ...relays.filter(relay => !RELAYS.includes(relay))].slice(0, MAX_RELAYS_EACH);
}

/** Resolves once one of these relays accepts the event. Throws if none do. */
export async function publishTo(pool: SimplePool, relays: string[], event: Event): Promise<void> {
  const within = (attempt: Promise<string>) => Promise.race([attempt, new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('Timed out')), PUBLISH_TIMEOUT);
  })]);
  const ours = relays.filter(relay => RELAYS.includes(relay));
  const others = relays.filter(relay => !RELAYS.includes(relay));
  const visitor = new QueuedPool();
  const visiting = visitor.publish(others, event).map(within);
  Promise.allSettled(visiting).then(() => visitor.close(others));
  await Promise.any([...pool.publish(ours, event).map(within), ...visiting]);
}

/** Whether someone has a list of this kind. Null if too few relays answered to be sure there isn't one. */
export async function hasList(pool: SimplePool, pubkey: string, kind: ListKind): Promise<boolean | null> {
  const [ours, index] = await Promise.all([
    askForLists(pool, kind, RELAYS, [pubkey], true),
    visit(INDEX_RELAYS, own => askForLists(own, kind, INDEX_RELAYS, [pubkey], true))
  ]);
  if (ours.lists.size + index.lists.size > 0) return true;
  return ours.answered.length >= RELAYS.length / 2 && index.answered.length >= INDEX_RELAYS.length / 2 ? false : null;
}

/** Tells other apps where to find someone's posts, or send them private messages. Only for people without a list, as it replaces the whole thing. */
export async function publishList({ pool, nostrExists, keyValue }: Account, kind: ListKind): Promise<void> {
  const isInbox = kind === INBOX_LIST_KIND;
  const event = await signEvent({
    // Three are plenty for messages, as every one gets a copy
    kind: Number(kind), created_at: Math.floor(Date.now() / 1000), content: '',
    tags: isInbox ? RELAYS.slice(-3).map(relay => ['relay', relay]) : RELAYS.map(relay => ['r', relay])
  }, nostrExists, keyValue);
  await publishEvent(pool, event);
  remember<Remembered>(LISTS_KEYS[kind], event.pubkey, { ...(isInbox ? parseInboxList(event) : parseRelayList(event)), found: true, at: Date.now() });
  visit(INDEX_RELAYS, own => Promise.allSettled(own.publish(INDEX_RELAYS, event)));
}
