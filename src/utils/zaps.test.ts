import { Event, finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type Listener = { onevent?: (event: Event) => void; oneose?: () => void };
const fake = vi.hoisted(() => ({ reachable: true, info: null as unknown, answer: null as null | ((request: unknown) => unknown), requests: 0 }));

vi.mock('nostr-tools', async original => {
  class Relay {
    listeners: Listener[] = [];
    static async connect() {
      if (!fake.reachable) throw new Error('offline');
      return new Relay();
    }
    subscribe(filters: { kinds: number[] }[], listener: Listener) {
      if (filters[0].kinds[0] === 13194) {
        if (fake.info) listener.onevent?.(fake.info as Event);
        listener.oneose?.();
      } else this.listeners.push(listener);
    }
    async publish(request: Event) {
      fake.requests++;
      const response = await fake.answer?.(request);
      if (response) this.listeners.forEach(listener => listener.onevent?.(response as Event));
      return '';
    }
    close() { /* nothing to do */ }
  }
  return { ...await original<typeof import('nostr-tools')>(), Relay };
});

import { startAnalytics, isAnalyticsRunning } from './analytics';
import { addressUrl, invoiceMsats, parseInvoice, parsePayDetails } from './lightning';
import { PaymentUnknownError, connectWallet, forgetWallet, getWallet, parseWalletCode, payWithWallet } from './wallet';
import { Zap, createZap, isReceiptFor } from './zaps';

const hex = (bytes: Uint8Array) => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
const walletKey = generateSecretKey();
const walletPubkey = getPublicKey(walletKey);
const appKey = generateSecretKey();
const code = `nostr+walletconnect://${walletPubkey}?relay=wss%3A%2F%2Frelay.example.com&secret=${hex(appKey)}&lud16=me@example.com`;
const account = 'a'.repeat(64);

test('only real Lightning addresses are asked', () => {
  expect(addressUrl('Jack@Primal.net')).toBe('https://primal.net/.well-known/lnurlp/jack');
  for (const bad of ['', 'jack', 'a@b@c.com', 'jack@localhost', 'jack@evil.com/path', '../x@evil.com', 'jack@evil.com:22']) expect(addressUrl(bad)).toBeNull();
});

test('amounts are read from invoices', () => {
  expect(['lnbc210n1x', 'lnbc1u1x', 'lnbc20m1x', 'lnbc2500p1x', 'lnbc11x', 'lnbc1x'].map(invoiceMsats)).toEqual([21000, 100000, 2e9, 250, 1e11, 0]);
});

describe('an invoice', () => {
  test('is accepted for the chosen amount', () => expect(parseInvoice({ pr: 'LNBC210N1ABC', verify: 'https://x.com/v' }, 21)).toEqual({ bolt11: 'lnbc210n1abc', verify: 'https://x.com/v' }));
  test('is refused for any other, or none', () => {
    for (const pr of ['lnbc2100n1abc', 'lnbc1abc', 'lntb210n1abc', '']) expect(() => parseInvoice({ pr }, 21)).toThrow();
  });
});

test('payment details need a secure callback', () => {
  const details = { tag: 'payRequest', callback: 'https://x.com/pay', minSendable: 1500, maxSendable: 100000, allowsNostr: true, nostrPubkey: walletPubkey };
  expect(parsePayDetails('a@x.com', details)).toMatchObject({ min: 2, max: 100, receiptKey: walletPubkey });
  expect(parsePayDetails('a@x.com', { ...details, nostrPubkey: 'nonsense' }).receiptKey).toBeNull();
  expect(() => parsePayDetails('a@x.com', { ...details, callback: 'http://x.com/pay' })).toThrow();
});

test('a zap is signed by its sender and names the amount, person and note', async () => {
  const key = generateSecretKey();
  const asked = vi.fn(async (_url: string) => ({ json: async () => ({ pr: 'lnbc210n1abc' }) }));
  vi.stubGlobal('fetch', asked);
  const details = parsePayDetails('a@x.com', { tag: 'payRequest', callback: 'https://x.com/pay?id=1', maxSendable: 1e6, allowsNostr: true, nostrPubkey: walletPubkey });
  await createZap({ pool: null, nostrExists: false, keyValue: nip19.nsecEncode(key) }, details, account, 'b'.repeat(64), 21, 'Hi');
  const params = new URL(asked.mock.calls[0][0]).searchParams;
  const request = JSON.parse(params.get('nostr')!);
  expect([params.get('id'), params.get('amount'), request.kind, request.pubkey, request.content]).toEqual(['1', '21000', 9734, getPublicKey(key), 'Hi']);
  expect(request.tags).toEqual(expect.arrayContaining([['amount', '21000'], ['p', account], ['e', 'b'.repeat(64)]]));
  vi.unstubAllGlobals();
  Object.assign(globalThis, { localStorage });
});

test("only the recipient's wallet service can confirm a payment", () => {
  const zap: Zap = { bolt11: 'lnbc210n1abc', verify: null, sats: 21, recipient: account, receiptKey: walletPubkey };
  const receipt = (key: Uint8Array, bolt11 = zap.bolt11) => finalizeEvent({ kind: 9735, created_at: 1, content: '', tags: [['bolt11', bolt11]] }, key);
  expect(isReceiptFor(zap, receipt(walletKey))).toBe(true);
  expect(isReceiptFor(zap, receipt(appKey))).toBe(false);
  expect(isReceiptFor(zap, receipt(walletKey, 'lnbc210n1other'))).toBe(false);
  expect(isReceiptFor(zap, { ...JSON.parse(JSON.stringify(receipt(appKey))), pubkey: walletPubkey })).toBe(false);
});

describe('a connected wallet', () => {
  const appPubkey = getPublicKey(appKey);
  const modern = () => nip44.v2.utils.getConversationKey(hex(walletKey), appPubkey);
  const infoEvent = (content: string, encryption?: string) => finalizeEvent({ kind: 13194, created_at: 1, content, tags: encryption ? [['encryption', encryption]] : [] }, walletKey);
  /** Replies in whichever encryption was used, as a wallet does */
  const replying = (reply: (request: { method: string; params: { invoice?: string } }) => object, key = walletKey) => async (event: unknown) => {
    const { id, content, tags } = event as Event;
    const isModern = tags.some(tag => tag[0] === 'encryption');
    const request = JSON.parse(isModern ? nip44.v2.decrypt(content, modern()) : await nip04.decrypt(walletKey, appPubkey, content));
    const text = JSON.stringify(reply(request));
    return finalizeEvent({ kind: 23195, created_at: 1, tags: [['e', id]], content: isModern ? nip44.v2.encrypt(text, modern()) : await nip04.encrypt(walletKey, appPubkey, text) }, key);
  };

  beforeEach(() => {
    localStorage.clear();
    Object.assign(fake, { reachable: true, info: infoEvent('pay_invoice get_info', 'nip44_v2 nip04'), answer: replying(() => ({ result: { alias: 'My wallet' } })), requests: 0 });
  });

  test('needs a proper code', async () => {
    expect(parseWalletCode(code)).toMatchObject({ pubkey: walletPubkey, relays: ['wss://relay.example.com'], secret: hex(appKey) });
    for (const bad of ['', 'nostr+walletconnect://abc', code.replace('wss', 'ws'), code.replace(/secret=\w+/, 'secret=1')]) expect(parseWalletCode(bad)).toBeNull();
    await expect(connectWallet(appPubkey, code)).rejects.toThrow('your own Nostr key');
  });

  test('is remembered for one account until forgotten', async () => {
    expect(await connectWallet(account, code)).toMatchObject({ name: 'My wallet', encryption: 'nip44' });
    expect(getWallet(account)?.name).toBe('My wallet');
    expect(getWallet('c'.repeat(64))).toBeNull();
    forgetWallet(account);
    expect(getWallet(account)).toBeNull();
  });

  test('works with older wallets', async () => {
    fake.info = infoEvent('pay_invoice');
    expect((await connectWallet(account, code)).encryption).toBe('nip04');
  });

  test("isn't connected if it can't pay or says no", async () => {
    fake.info = infoEvent('get_balance');
    await expect(connectWallet(account, code)).rejects.toThrow("doesn't let this connection");
    fake.info = null;
    fake.answer = replying(() => ({ error: { code: 'UNAUTHORIZED' } }));
    await expect(connectWallet(account, code)).rejects.toThrow("doesn't recognise");
    expect(getWallet(account)).toBeNull();
  });

  test('pays the invoice it was given', async () => {
    const wallet = await connectWallet(account, code);
    const reply = vi.fn(() => ({ result: { preimage: 'x' } }));
    fake.answer = replying(reply);
    await payWithWallet(wallet, 'lnbc210n1abc');
    expect(reply).toHaveBeenCalledWith({ method: 'pay_invoice', params: { invoice: 'lnbc210n1abc' } });
  });

  test('explains why it said no', async () => {
    const wallet = await connectWallet(account, code);
    fake.answer = replying(() => ({ error: { code: 'QUOTA_EXCEEDED' } }));
    await expect(payWithWallet(wallet, 'x')).rejects.toThrow('spending limit');
    fake.reachable = false;
    await expect(payWithWallet(wallet, 'x')).rejects.toThrow("Couldn't reach your wallet");
  });

  test('never counts silence, or a stranger, as an answer', async () => {
    const wallet = await connectWallet(account, code);
    fake.answer = replying(() => ({ result: {} }), generateSecretKey());
    vi.useFakeTimers();
    const outcome = expect(payWithWallet(wallet, 'x')).rejects.toBeInstanceOf(PaymentUnknownError);
    await vi.advanceTimersByTimeAsync(61000);
    await outcome;
    vi.useRealTimers();
  });
});

test('analytics stay away from connected wallets', () => {
  vi.stubEnv('PROD', true);
  vi.stubGlobal('localStorage', { getItem: () => null, ['wallet:abc']: '{}' });
  startAnalytics('/');
  expect(isAnalyticsRunning()).toBe(false);
  vi.unstubAllGlobals();
});
