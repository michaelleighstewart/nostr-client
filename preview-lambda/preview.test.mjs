import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { renderPreview, toHexId } from './preview.mjs';

const SITE = 'https://example.com';
const secret = generateSecretKey();
const pubkey = getPublicKey(secret);
const sign = (kind, content, tags = []) => finalizeEvent({ kind, content, tags, created_at: 1700000000 }, secret);

/** Every relay has these events. With `silent`, they connect but never answer. */
function useRelays(events, { silent = false } = {}) {
  globalThis.WebSocket = class {
    constructor() { setTimeout(() => this.onopen?.(), 1); }
    send(message) {
      if (silent) return;
      const [, id, filter] = JSON.parse(message);
      const found = events.filter(event => filter.kinds.includes(event.kind)
        && (!filter.ids || filter.ids.includes(event.id)) && (!filter.authors || filter.authors.includes(event.pubkey)));
      setTimeout(() => {
        found.forEach(event => this.onmessage({ data: JSON.stringify(['EVENT', id, event]) }));
        this.onmessage({ data: JSON.stringify(['EOSE', id]) });
      }, 1);
    }
    close() { }
  };
}
const original = globalThis.WebSocket;
afterEach(() => { globalThis.WebSocket = original; });

const profile = sign(0, JSON.stringify({ name: 'Ana', about: 'Paints', picture: 'https://pics.example/ana.png' }));

test('reads every kind of ID', () => {
  const id = 'ab'.repeat(32);
  assert.equal(toHexId(id, ['note']), id);
  assert.equal(toHexId(nip19.noteEncode(id), ['note', 'nevent']), id);
  assert.equal(toHexId(nip19.neventEncode({ id, relays: ['wss://a.example'], author: pubkey }), ['note', 'nevent']), id);
  assert.equal(toHexId(nip19.npubEncode(pubkey), ['npub', 'nprofile']), pubkey);
  assert.equal(toHexId(nip19.nprofileEncode({ pubkey, relays: ['wss://a.example'] }), ['npub', 'nprofile']), pubkey);
  assert.equal(toHexId(nip19.nsecEncode(secret), ['npub', 'nprofile']), null);
  assert.equal(toHexId(nip19.npubEncode(pubkey).slice(0, -1) + 'q', ['npub']), null);
  assert.equal(toHexId('nonsense', ['npub']), null);
});

test('describes a note, with its picture', async () => {
  const note = sign(1, 'Look at this https://pics.example/a.jpg');
  useRelays([note, profile]);
  const { html, complete } = await renderPreview(`/note/${note.id}`, SITE);
  assert.match(html, /og:title" content="Ana on Nostr"/);
  assert.match(html, /og:description" content="Look at this"/);
  assert.match(html, /og:image" content="https:\/\/pics\.example\/a\.jpg"/);
  assert.match(html, new RegExp(`og:url" content="https://example.com/note/${note.id}"`));
  assert.ok(complete);
});

test('escapes what people write', async () => {
  const note = sign(1, '"><script>alert(1)</script>');
  useRelays([note, sign(0, JSON.stringify({ name: '<b>"Eve', picture: 'https://a.example/"onload="x.png' }))]);
  const { html } = await renderPreview(`/note/${note.id}`, SITE);
  assert.doesNotMatch(html, /<script|<b>|onload/);
});

test('keeps sensitive posts out of the preview', async () => {
  const note = sign(1, 'Secret https://pics.example/a.jpg', [['content-warning', 'nudity']]);
  useRelays([note, profile]);
  const { html } = await renderPreview(`/note/${note.id}`, SITE);
  assert.doesNotMatch(html, /Secret|a\.jpg/);
});

test('ignores a note that was tampered with', async () => {
  const note = sign(1, 'Real');
  useRelays([{ ...note, content: 'Fake' }]);
  const { html, complete } = await renderPreview(`/note/${note.id}`, SITE);
  assert.doesNotMatch(html, /Fake/);
  assert.equal(complete, false);
});

test('describes profiles, topics and the firehose', async () => {
  useRelays([profile]);
  const { html } = await renderPreview(`/profile/${nip19.npubEncode(pubkey)}`, SITE);
  assert.match(html, /og:title" content="Ana on Nostr"/);
  assert.match(html, /twitter:card" content="summary"/);
  assert.match((await renderPreview('/topic/caf%C3%A9', SITE)).html, /#café on Nostr/);
  assert.doesNotMatch((await renderPreview('/topic/buy%20now%20at%20evil.example', SITE)).html, /buy now/);
  assert.match((await renderPreview('/firehose', SITE)).html, /The Nostr firehose, live/);
  assert.match((await renderPreview('/topic/%E0%A4%A', SITE)).html, /Ghostcopywrite/);
});

test('answers in time when relays do not', async () => {
  useRelays([], { silent: true });
  const startedAt = Date.now();
  const { html, complete } = await renderPreview(`/note/${'ab'.repeat(32)}`, SITE);
  assert.match(html, /preview\.png/);
  assert.equal(complete, false);
  // Well inside the function's own limit of 10 seconds, with room for a busy computer
  assert.ok(Date.now() - startedAt < 7000);
});
