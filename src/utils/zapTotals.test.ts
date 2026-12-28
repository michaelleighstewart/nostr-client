import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const service = generateSecretKey();
const stranger = generateSecretKey();
const alice = generateSecretKey();
const bob = generateSecretKey();
let invoices = 0;
let note = '';

const zap = (sats: number, { from = alice, by = service, message = '', signedFor = sats } = {}) => {
  const request = finalizeEvent({ kind: 9734, created_at: 1, content: message, tags: [['amount', String(signedFor * 1000)], ['e', note]] }, from);
  return finalizeEvent({
    kind: 9735, created_at: ++invoices, content: '',
    tags: [['e', note], ['bolt11', `lnbc${sats * 10}n1test${invoices}`], ['description', JSON.stringify(request)]]
  }, by);
};

const load = async () => ({ ...await import('./noteStats'), ...await import('./zapTrust') });
let app: Awaited<ReturnType<typeof load>>;
const ask = vi.fn(async () => ({ json: async () => ({ tag: 'payRequest', callback: 'https://x.com/pay', maxSendable: 1e9, allowsNostr: true, nostrPubkey: getPublicKey(service) }) }));

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  ask.mockClear();
  vi.spyOn(globalThis, 'fetch').mockImplementation(ask as never);
  note = String(++invoices).padStart(64, '0');
  app = await load();
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const count = (...events: ReturnType<typeof zap>[]) => {
  events.forEach(app.countEvent);
  vi.advanceTimersByTime(200);
  return app.getStats(note);
};

test('adds up zaps, counting each person once', () => {
  const twice = zap(21, { message: 'Nice' });
  expect(count(twice, twice, zap(100), zap(50, { from: bob }))).toMatchObject({ sats: 171, zaps: 2, hasDoubtfulZaps: false });
  expect(app.getZappers(note)).toEqual([
    { person: getPublicKey(alice), sats: 121, message: 'Nice' }, { person: getPublicKey(bob), sats: 50, message: '' }
  ]);
});

test("ignores an amount the sender didn't sign for", () => {
  expect(count(zap(900, { signedFor: 1 }))).toMatchObject({ sats: 0, zaps: 1 });
});

test("large zaps count once the author's wallet service vouches for them, and fakes never do", async () => {
  expect(count(zap(5000), zap(900000, { by: stranger, from: bob }))).toMatchObject({ sats: 0, hasDoubtfulZaps: true });
  app.setZapAddress(note, 'author@x.com');
  await app.checkZaps(note);
  expect(app.getStats(note)).toMatchObject({ sats: 5000, zaps: 1 });
  expect(app.getZappers(note)).toHaveLength(1);
  await app.checkZaps(note);
  expect(ask).toHaveBeenCalledOnce();
});

test('many small fakes are doubted too', async () => {
  expect(count(...Array.from({ length: 50 }, () => zap(100, { by: generateSecretKey() })))).toMatchObject({ sats: 900, hasDoubtfulZaps: true });
  app.setZapAddress(note, 'author@x.com');
  await app.checkZaps(note);
  expect(app.getStats(note).sats).toBe(0);
});

test("a total doesn't shrink while larger zaps are checked", async () => {
  app.setZapAddress(note, 'author@x.com');
  expect(count(zap(210), zap(420)).sats).toBe(630);
  expect(count(zap(5000)).sats).toBe(630);
  expect(count(zap(50)).sats).toBe(680);
  await app.checkZaps(note);
  expect(app.getStats(note).sats).toBe(5680);
});

test('ranked feeds put real zaps above fake ones, and ignore names nobody signed for', async () => {
  const { rankNotes, tallyEngagement } = await import('./ranking');
  const algorithm = { weights: { recency: 0, network: 0, replies: 0, reposts: 0, likes: 0, zaps: 3, quiet: 0 }, boost: [], morePeople: [], lessPeople: [], maxPerPerson: 0, zapAmounts: true };
  const write = (content: string) => finalizeEvent({ kind: 1, created_at: 1, content, tags: [] }, generateSecretKey());
  const [real, fake, unsigned] = [write('real'), write('fake'), write('unsigned')];
  const zapTo = (id: string, ...rest: Parameters<typeof zap>) => { note = id; return zap(...rest); };
  const borrowed = zapTo(unsigned.id, 500);
  const request = JSON.parse(borrowed.tags[2][1]);
  borrowed.tags[2][1] = JSON.stringify({ ...request, pubkey: getPublicKey(bob) });
  const events = [zapTo(real.id, 5000), zapTo(fake.id, 900000, { by: stranger }), borrowed];
  app.confirmSigner('author@x.com', getPublicKey(service));
  const ranked = rankNotes([fake, unsigned, real], algorithm as never, {
    engagement: tallyEngagement(events), following: new Set(), mutedPeople: new Set(), postCounts: new Map(), getZapAddress: () => 'author@x.com', now: 1
  });
  expect(ranked[0].event.content).toBe('real');
  expect(ranked.map(({ reasons }) => reasons)).toEqual([['Zapped 5K sats'], [], []]);
});

test('a service is only believed about its own customers', () => {
  app.confirmSigner('eve@evil.com', getPublicKey(stranger));
  app.setZapAddress(note, 'author@x.com');
  expect(count(zap(5000, { by: stranger })).sats).toBe(0);
  app.setZapAddress(note, 'someone@evil.com');
  vi.advanceTimersByTime(200);
  expect(app.getStats(note).sats).toBe(5000);
});

test("the user's own zap counts at once, and its receipt doesn't count again", () => {
  app.setViewer({ subscribeMany: () => ({ close: () => { /* nothing to do */ } }) } as never, getPublicKey(alice));
  const receipt = zap(2100);
  app.setZapAddress(note, 'author@x.com');
  app.confirmSigner('author@x.com', getPublicKey(service));
  app.addZap(note, getPublicKey(service), receipt.tags[1][1], 2100, 'Hi');
  vi.advanceTimersByTime(200);
  expect(app.getStats(note)).toMatchObject({ sats: 2100, zaps: 1, zapped: true });
  expect(count(receipt)).toMatchObject({ sats: 2100, zaps: 1 });
});
