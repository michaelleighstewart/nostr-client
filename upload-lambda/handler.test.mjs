import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { AUTH_KIND, createHandler, DAILY_LIMITS, detectType, MAX_BYTES, UPLOAD_URL } from './handler.mjs';

const NOW = Date.UTC(2027, 0, 2, 3);
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(50, 1)]);
const key = generateSecretKey();

function setup(existing = []) {
  const puts = [];
  const handler = createHandler({
    list: async prefix => [...existing, ...puts].filter(i => i.key.startsWith(prefix)),
    put: async (key, data, mime) => { puts.push({ key, size: data.length, mime }); return `https://x/${key}`; },
  }, () => NOW);
  return { handler, puts };
}

function sign(data, { sk = key, age = 0, kind = AUTH_KIND, url = UPLOAD_URL, method = 'POST' } = {}) {
  return finalizeEvent({
    kind, created_at: Math.floor(NOW / 1000) - age, content: '',
    tags: [['u', url], ['method', method], ['payload', createHash('sha256').update(data).digest('hex')]],
  }, sk);
}
const request = (data, auth = sign(data)) => ({ file: data.toString('base64'), auth: auth && JSON.parse(JSON.stringify(auth)) });

test('accepts a signed image and sets the type from its contents', async () => {
  const { handler, puts } = setup();
  const result = await handler({ ...request(PNG), contentType: 'text/html' });
  assert.equal(result.statusCode, 200);
  assert.match(JSON.parse(result.body).url, /u\/2027-01-02\/[0-9a-f]{32}-[0-9a-f]{32}\.png$/);
  assert.equal(puts[0].mime, 'image/png');
});

test('rejects missing, forged, expired or mismatched signatures', async () => {
  const { handler, puts } = setup();
  const good = sign(PNG);
  const bad = {
    missing: null,
    'not an event': 'hello',
    'bad tags': { ...good, tags: [null] },
    'forged sig': { ...good, sig: '0'.repeat(128) },
    'someone else': { ...good, pubkey: sign(PNG, { sk: generateSecretKey() }).pubkey },
    expired: sign(PNG, { age: 601 }),
    future: sign(PNG, { age: -601 }),
    'missing date': { ...good, created_at: undefined },
    'other file': sign(Buffer.from('other')),
    'other site': sign(PNG, { url: 'https://example.com' }),
    'other method': sign(PNG, { method: 'GET' }),
    'other kind': sign(PNG, { kind: 1 }),
  };
  for (const [name, auth] of Object.entries(bad)) {
    assert.equal((await handler(request(PNG, auth))).statusCode, 401, name);
  }
  assert.equal(puts.length, 0);
});

test('rejects files that are not images or videos', async () => {
  const { handler, puts } = setup();
  for (const text of ['<html><script>alert(1)</script></html>', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'PK\x03\x04 a zip file here', 'x']) {
    assert.equal((await handler(request(Buffer.from(text)))).statusCode, 415, text);
  }
  assert.equal((await handler({})).statusCode, 400);
  assert.equal((await handler(undefined)).statusCode, 400);
  assert.equal(puts.length, 0);
});

test('enforces the size limit', async () => {
  const { handler } = setup();
  const sized = n => Buffer.concat([PNG, Buffer.alloc(n - PNG.length)]);
  assert.equal((await handler(request(sized(MAX_BYTES)))).statusCode, 200);
  assert.equal((await handler(request(sized(MAX_BYTES + 10)))).statusCode, 413);
});

test('limits files per user, files per day and bytes per day', async () => {
  const user = sign(PNG).pubkey.slice(0, 32);
  const files = (n, who, size = 1) => Array.from({ length: n }, (_, i) => ({ key: `u/2027-01-02/${who}-${i}.png`, size }));
  const status = async existing => (await setup(existing).handler(request(PNG))).statusCode;
  assert.equal(await status(files(DAILY_LIMITS.filesPerUser - 1, user)), 200);
  assert.equal(await status(files(DAILY_LIMITS.filesPerUser, user)), 429);
  assert.equal(await status(files(DAILY_LIMITS.files, 'other')), 429);
  assert.equal(await status(files(1, 'other', DAILY_LIMITS.bytes)), 429);
});

test('replaying a request does not add files', async () => {
  const { handler, puts } = setup();
  await handler(request(PNG));
  await handler(request(PNG));
  assert.equal(new Set(puts.map(p => p.key)).size, 1);
});

test('hides internal errors', async () => {
  const handler = createHandler({ list: async () => { throw new Error('AccessDenied arn:secret'); } }, () => NOW);
  const result = await handler(request(PNG));
  assert.equal(result.statusCode, 500);
  assert.doesNotMatch(result.body, /secret/);
});

test('recognises supported formats', () => {
  const pad = s => Buffer.from(s.padEnd(16, '\0'), 'latin1');
  const cases = { jpeg: '\xff\xd8\xff\xe0', gif: 'GIF89a', webp: 'RIFF\0\0\0\0WEBP', webm: '\x1a\x45\xdf\xa3', mp4: '\0\0\0\x18ftypisom', mov: '\0\0\0\x14ftypqt  ', avif: '\0\0\0\x18ftypavif' };
  for (const [ext, header] of Object.entries(cases)) assert.equal(detectType(pad(header))?.ext, ext);
});
