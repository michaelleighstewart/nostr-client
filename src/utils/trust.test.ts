import { SimplePool, finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const relays = vi.hoisted(() => ({ connected: 4, latest: null as unknown, elsewhere: null as unknown, published: [] as { tags: string[][] }[] }));
vi.mock('../components/CustomToast', () => ({ showCustomToast: vi.fn() }));
vi.mock('./relayPool', async original => ({
  ...await original<typeof import('./relayPool')>(),
  countConnectedRelays: async () => relays.connected,
  fetchLatest: async () => relays.latest,
  publishEvent: async (_pool: unknown, event: { tags: string[][] }) => { relays.published.push(event); }
}));
vi.mock('./relayLists', () => ({ fetchFromOwnRelays: async () => relays.elsewhere }));

import { startAnalytics, isAnalyticsRunning } from './analytics';
import { handleFollowUnfollow, markAccountCreated } from './followUtils';
import { toPeople } from './peopleSearch';
import { embeddedNote } from './reposts';

const sign = (kind: number, content: string, tags: string[][] = [], key = generateSecretKey()) =>
  finalizeEvent({ kind, content, tags, created_at: 1700000000 }, key);

describe('reposts', () => {
  const note = sign(1, 'Hello');
  const repost = (copy: object, id = note.id) => sign(6, JSON.stringify(copy), [['e', id]]);
  test('show a genuine copy', () => expect(embeddedNote(repost(note))?.content).toBe('Hello'));
  test('reject a changed one', () => expect(embeddedNote(repost({ ...note, content: 'Forged' }))).toBeNull());
  test('reject a copy of some other note', () => expect(embeddedNote(repost(note, 'f'.repeat(64)))).toBeNull());
  test('cope without one', () => expect(embeddedNote(sign(6, '', [['e', note.id]]))).toBeNull());
});

describe('following', () => {
  const key = generateSecretKey();
  const person = 'a'.repeat(64);
  const follow = (known: string[] = []) => handleFollowUnfollow({} as SimplePool, false, nip19.nsecEncode(key), person, false, known);
  beforeEach(() => {
    localStorage.clear();
    Object.assign(relays, { connected: 4, latest: null, elsewhere: null, published: [] });
  });
  test('keeps everyone already on the list', async () => {
    relays.latest = sign(3, 'extras', [['p', 'b'.repeat(64), 'wss://hint'], ['t', 'kept']], key);
    expect(await follow()).toBe(true);
    expect(relays.published[0].tags).toEqual([['p', 'b'.repeat(64), 'wss://hint'], ['t', 'kept'], ['p', person]]);
  });
  test('never replaces a list it could not load', async () => {
    relays.connected = 2;
    expect(await follow()).toBe(false);
    relays.connected = 4;
    expect(await follow(['b'.repeat(64)])).toBe(false);
    expect(relays.published).toEqual([]);
  });
  test("starts from the list on someone's own relays", async () => {
    relays.elsewhere = sign(3, '', [['p', 'b'.repeat(64)]], key);
    expect(await follow()).toBe(true);
    expect(relays.published[0].tags).toEqual([['p', 'b'.repeat(64)], ['p', person]]);
  });
  test('works for a new account while relays are down', async () => {
    relays.connected = 2;
    markAccountCreated(getPublicKey(key));
    expect(await follow()).toBe(true);
  });
});

test('search leaves out unsigned profiles and puts matching names first', () => {
  const other = sign(0, JSON.stringify({ name: 'Someone', about: 'knows jack' }));
  const jack = sign(0, JSON.stringify({ name: 'Jack' }));
  const forged = { ...JSON.parse(JSON.stringify(sign(0, '{}'))), content: JSON.stringify({ name: 'jack' }) };
  expect([...toPeople([other, forged, jack], 'jack').keys()]).toEqual([jack.pubkey, other.pubkey]);
});

test('analytics stay away from private keys', () => {
  vi.stubEnv('PROD', true);
  const append = vi.fn();
  vi.stubGlobal('window', {});
  vi.stubGlobal('document', { createElement: () => ({}), head: { append } });
  startAnalytics('/generate-key');
  localStorage.setItem('privateKey', 'nsec1');
  startAnalytics('/');
  expect(isAnalyticsRunning()).toBe(false);
  localStorage.clear();
  startAnalytics('/');
  expect(append).toHaveBeenCalledOnce();
});
