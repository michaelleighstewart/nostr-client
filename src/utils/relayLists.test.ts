import { Event, Filter, SimplePool } from 'nostr-tools';
import { beforeEach, expect, test, vi } from 'vitest';

const net = vi.hoisted(() => ({
  /** What each relay holds. Those not listed don't answer. */
  relays: {} as Record<string, object[]>,
  asked: [] as string[],
  sent: [] as { relay: string; id: string }[],
  struggling: new Set<string>()
}));
vi.mock('./relayPool', async original => ({
  ...await original<typeof import('./relayPool')>(),
  isStruggling: (relay: string) => net.struggling.has(relay),
  queryRelay: async (_pool: SimplePool, relay: string, filter: Filter) => {
    net.asked.push(relay);
    const held = net.relays[relay] as Event[] | undefined;
    return { answered: !!held, events: (held ?? []).filter(e => filter.kinds?.includes(e.kind) && filter.authors?.includes(e.pubkey)) };
  },
  QueuedPool: class {
    publish = (relays: string[], event: Event) => relays.map(async relay => { net.sent.push({ relay, id: event.id }); });
    close = () => { /* nothing is open */ };
  }
}));

import { INDEX_RELAYS, RELAYS } from './constants';
import { cleanRelay, deliver, fetchFromOwnRelays, getRelayLists, hasList, parseRelayList, relaysElsewhere } from './relayLists';

const [ann, bob, cat] = ['a', 'b', 'c'].map(letter => letter.repeat(64));
const pool = {} as SimplePool;
const list = (pubkey: string, tags: string[][], created_at = 1) => ({ id: `list-${pubkey[0]}${created_at}`, kind: 10002, pubkey, created_at, content: '', sig: '', tags });
const note = (id: string, pubkey: string, tags: string[][], kind = 1): Event => ({ id, kind, pubkey, created_at: 1, content: '', sig: '', tags });

beforeEach(() => {
  localStorage.clear();
  net.relays = Object.fromEntries([...RELAYS, ...INDEX_RELAYS].map(relay => [relay, []]));
  net.asked = [];
  net.sent = [];
  net.struggling.clear();
});

test('only public, encrypted relays are used', () => {
  expect(cleanRelay(' wss://Relay.Example.com/ ')).toBe('wss://relay.example.com');
  expect(cleanRelay('wss://relay.example.com/v1/')).toBe('wss://relay.example.com/v1');
  for (const bad of ['ws://relay.example.com', 'https://example.com', 'wss://localhost', 'wss://router', 'wss://192.168.1.1', 'wss://0x7f.1', 'wss://[::1]:80', 'wss://nas.local', 'wss://x.onion', 'wss://a:b@example.com', '', undefined]) {
    expect(cleanRelay(bad), String(bad)).toBeNull();
  }
});

test('reads which relays are for posting and which for reading', () => {
  expect(parseRelayList({ tags: [['r', 'wss://both.com'], ['r', 'wss://in.com', 'read'], ['r', 'wss://out.com/', 'write'], ['r', 'nonsense'], ['p', 'x']] }))
    .toEqual({ write: ['wss://both.com', 'wss://out.com'], read: ['wss://both.com', 'wss://in.com'] });
});

test('only looks elsewhere for people who use none of our relays', () => {
  expect(relaysElsewhere(['wss://a.com', RELAYS[0]])).toEqual([]);
  expect(relaysElsewhere(['wss://a.com', 'wss://b.com'])).toEqual(['wss://a.com', 'wss://b.com']);
  net.struggling.add(RELAYS[0]).add('wss://b.com');
  expect(relaysElsewhere(['wss://a.com', 'wss://b.com', RELAYS[0]])).toEqual(['wss://a.com']);
});

test('takes the newest list, asks the index only for what is missing, and remembers', async () => {
  net.relays[RELAYS[0]] = [list(ann, [['r', 'wss://old.com']], 1)];
  net.relays[RELAYS[1]] = [list(ann, [['r', 'wss://new.com']], 2)];
  expect((await getRelayLists(pool, [ann])).get(ann)?.write).toEqual(['wss://new.com']);
  expect(net.asked).toEqual(RELAYS);
  net.relays[INDEX_RELAYS[0]] = [list(bob, [['r', 'wss://bob.com']])];
  net.asked = [];
  const both = await getRelayLists(pool, [ann, bob, cat]);
  expect(both.get(bob)?.read).toEqual(['wss://bob.com']);
  expect(both.has(cat)).toBe(false);
  net.asked = [];
  await getRelayLists(pool, [ann, bob, cat]);
  expect(net.asked).toEqual([]);
});

test("finds what is only on someone's own relays", async () => {
  net.relays[INDEX_RELAYS[1]] = [list(bob, [['r', 'wss://bob.com']])];
  net.relays['wss://bob.com'] = [note('profile', bob, [], 0)];
  expect((await fetchFromOwnRelays(pool, bob, { kinds: [0], authors: [bob] }))?.id).toBe('profile');
  expect(await fetchFromOwnRelays(pool, cat, { kinds: [0], authors: [cat] })).toBeNull();
});

test('delivers replies where the other person reads, and deletions to the same places', async () => {
  net.relays[RELAYS[0]] = [
    list(bob, [['r', 'wss://bob-in.com', 'read'], ['r', 'wss://bob-out.com', 'write']]),
    list(cat, [['r', RELAYS[1]], ['r', 'wss://cat.com']]),
    list(ann, [['r', RELAYS[0]]])
  ];
  await deliver(pool, note('reply', ann, [['p', bob], ['p', cat], ['p', ann], ['p', 'nonsense']]));
  expect(net.sent).toEqual([{ relay: 'wss://bob-in.com', id: 'reply' }]);
  await deliver(pool, note('deletion', ann, [['e', 'reply'], ['k', '1']], 5));
  expect(net.sent.slice(1)).toEqual([{ relay: 'wss://bob-in.com', id: 'deletion' }]);
  await deliver(pool, note('plain', ann, []));
  expect(net.sent).toHaveLength(2);
});

test("posts also go where the author's list says", async () => {
  net.relays[RELAYS[0]] = [list(ann, [['r', 'wss://ann.com']])];
  await deliver(pool, note('post', ann, []));
  expect(net.sent).toEqual([{ relay: 'wss://ann.com', id: 'post' }]);
});

test('is only sure there is no list when enough relays answer', async () => {
  expect(await hasList(pool, ann, 10002)).toBe(false);
  INDEX_RELAYS.slice(1).forEach(relay => delete net.relays[relay]);
  expect(await hasList(pool, ann, 10002)).toBeNull();
  net.relays[INDEX_RELAYS[0]] = [list(ann, [['r', 'wss://a.com']])];
  expect(await hasList(pool, ann, 10002)).toBe(true);
});
