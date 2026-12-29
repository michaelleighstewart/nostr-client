import { Event, SimplePool, finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { beforeEach, expect, test, vi } from 'vitest';

const net = vi.hoisted(() => ({
  inboxes: {} as Record<string, string[]>,
  accepts: true,
  wraps: [] as { relays: string[]; event: object }[],
  published: [] as { kind: number }[]
}));
vi.mock('./relayLists', () => ({
  getInboxRelays: async (_pool: unknown, pubkey: string) => net.inboxes[pubkey] ?? [],
  publishTo: async (_pool: unknown, relays: string[], event: object) => {
    if (!net.accepts) throw new Error('refused');
    net.wraps.push({ relays, event });
  }
}));
vi.mock('./relayPool', async original => ({
  ...await original<typeof import('./relayPool')>(),
  publishEvent: async (_pool: unknown, event: { kind: number }) => { net.published.push(event); }
}));

import { decryptMessage } from './messageUtils';
import example from './nip17Example.json';
import { InboxUnreachableError, MessageAccount, MessageTooLongError, getInbox, openWaitingMessages, sendMessage, startInbox, unwrap } from './privateMessages';

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const fromNsec = (keyValue: string): MessageAccount =>
  ({ pool: null, nostrExists: false, keyValue, pubkey: getPublicKey(nip19.decode(keyValue).data as Uint8Array) });
const person = () => {
  const key = generateSecretKey();
  return { key, ...fromNsec(nip19.nsecEncode(key)) };
};
const [ann, bob, eve] = [person(), person(), person()];
const pool = {} as SimplePool;

/** Wraps anything at all, as another app or an attacker might */
const wrapAs = (sealer: typeof ann, message: object, reader: string, changeSeal = (seal: Event) => seal) => {
  const seal = finalizeEvent({ kind: 13, created_at: 1, tags: [], content: nip44.v2.encrypt(JSON.stringify(message), nip44.v2.utils.getConversationKey(hex(sealer.key), reader)) }, sealer.key);
  const once = generateSecretKey();
  return finalizeEvent({ kind: 1059, created_at: 1, tags: [['p', reader]], content: nip44.v2.encrypt(JSON.stringify(changeSeal(seal)), nip44.v2.utils.getConversationKey(hex(once), reader)) }, once);
};
const message = (author: string, to: string[], content = 'Hi') => ({ kind: 14, pubkey: author, created_at: 100, tags: to.map(p => ['p', p]), content });

beforeEach(() => {
  localStorage.clear();
  startInbox(pool, null);
  Object.assign(net, { inboxes: { [bob.pubkey]: ['wss://bob.com'] }, accepts: true, wraps: [], published: [] });
});

test("opens the standard's own example, for both people", async () => {
  const sender = fromNsec('nsec1w8udu59ydjvedgs3yv5qccshcj8k05fh3l60k9x57asjrqdpa00qkmr89m');
  const receiver = fromNsec('nsec12ywtkplvyq5t6twdqwwygavp5lm4fhuang89c943nf2z92eez43szvn4dt');
  expect(await unwrap(example[0] as Event, receiver)).toMatchObject({ content: 'Hola, que tal?', pubkey: sender.pubkey, other: sender.pubkey });
  expect(await unwrap(example[1] as Event, sender)).toMatchObject({ content: 'Hola, que tal?', pubkey: sender.pubkey, other: receiver.pubkey });
});

test('hides the sender and time from relays, and both people can read it', async () => {
  expect(await sendMessage(pool, ann, bob.pubkey, 'Secret 🤫')).toBeNull();
  await vi.waitFor(() => expect(net.wraps).toHaveLength(2));
  const [theirs, ours] = net.wraps.map(({ event }) => event as Event);
  expect(net.wraps[0].relays).toEqual(['wss://bob.com']);
  for (const wrapped of [theirs, ours]) {
    expect(wrapped.kind).toBe(1059);
    expect(wrapped.created_at).toBeLessThanOrEqual(Date.now() / 1000);
  }
  expect(JSON.stringify(theirs)).not.toContain(ann.pubkey);
  expect(theirs.pubkey).not.toBe(ours.pubkey);
  const read = await unwrap(theirs, bob);
  expect(read).toMatchObject({ content: 'Secret 🤫', pubkey: ann.pubkey, other: ann.pubkey });
  expect(await unwrap(ours, ann)).toEqual({ ...read, other: bob.pubkey });
  await expect(unwrap(theirs, eve)).rejects.toThrow();
  // Shown straight away, once
  expect(getInbox().messages).toMatchObject([{ id: read!.id, other: bob.pubkey }]);
});

test('uses the older kind for people who only have that, or when asked', async () => {
  const event = await sendMessage(pool, ann, eve.pubkey, 'Hello');
  expect(net.published).toMatchObject([{ kind: 4 }]);
  expect(await decryptMessage(ann.pubkey, event!.content, false, eve.keyValue)).toBe('Hello');
  await sendMessage(pool, ann, bob.pubkey, 'Hello', true);
  expect(net.published).toHaveLength(2);
  expect(net.wraps).toEqual([]);
});

test('never falls back to the older kind by itself', async () => {
  net.accepts = false;
  await expect(sendMessage(pool, ann, bob.pubkey, 'Secret')).rejects.toBeInstanceOf(InboxUnreachableError);
  await expect(sendMessage(pool, ann, bob.pubkey, 'x'.repeat(20001))).rejects.toBeInstanceOf(MessageTooLongError);
  expect(net.published).toEqual([]);
  expect(getInbox().messages).toEqual([]);
});

test('the longest message allowed can be sent and read', async () => {
  const text = '"\n'.repeat(10000);
  await sendMessage(pool, ann, bob.pubkey, text);
  expect((await unwrap(net.wraps[0].event as Event, bob))?.content).toBe(text);
});

test('rejects messages pretending to be from someone else', async () => {
  expect(await unwrap(wrapAs(ann, message(ann.pubkey, [bob.pubkey]), bob.pubkey), bob)).toMatchObject({ content: 'Hi' });
  expect(await unwrap(wrapAs(eve, message(ann.pubkey, [bob.pubkey]), bob.pubkey), bob)).toBeNull();
  expect(await unwrap(wrapAs(eve, message(ann.pubkey, [bob.pubkey]), bob.pubkey, seal => ({ ...seal, pubkey: ann.pubkey })), bob)).toBeNull();
});

test("leaves out group chats, and messages that aren't for the user", async () => {
  expect(await unwrap(wrapAs(ann, message(ann.pubkey, [bob.pubkey, eve.pubkey]), bob.pubkey), bob)).toBeNull();
  expect(await unwrap(wrapAs(ann, message(ann.pubkey, [eve.pubkey]), bob.pubkey), bob)).toBeNull();
});

test('an extension is only asked to open messages once the user says so', async () => {
  const decrypt = vi.fn(async (from: string, text: string) => nip44.v2.decrypt(text, nip44.v2.utils.getConversationKey(hex(bob.key), from)));
  vi.stubGlobal('window', { nostr: { nip44: { encrypt: vi.fn(), decrypt } } });
  const wraps = ['One', 'Two'].map(text => wrapAs(ann, message(ann.pubkey, [bob.pubkey], text), bob.pubkey));
  const relay = { subscribeMany: (_r: string[], _f: object[], { onevent }: { onevent: (event: Event) => void }) => { wraps.forEach(onevent); return { close: () => {} }; } };
  startInbox(relay as unknown as SimplePool, { ...bob, keyValue: '', nostrExists: true });
  await vi.waitFor(() => expect(getInbox().waiting).toBe(2));
  expect(decrypt).not.toHaveBeenCalled();
  openWaitingMessages(bob.pubkey);
  await vi.waitFor(() => expect(getInbox()).toMatchObject({ waiting: 0, messages: [{}, {}] }));
  startInbox(pool, null);
  expect(getInbox().messages).toEqual([]);
  vi.unstubAllGlobals();
});
