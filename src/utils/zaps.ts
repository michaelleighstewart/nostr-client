import { Event, SimplePool, verifyEvent } from 'nostr-tools';
import { getMetadataFromCache, readJson, safeSetItem } from './cachingUtils';
import { RELAYS } from './constants';
import { Account } from './followUtils';
import { User } from './interfaces';
import { Invoice, PayDetails, ZapError, isInvoicePaid, requestInvoice } from './lightning';
import { signEvent } from './relayPool';
import { getWallet, payWithWallet } from './wallet';

export const AMOUNTS = [21, 100, 500, 1000, 5000];
export const MAX_MESSAGE = 280;
const AMOUNT_KEY = 'zapAmount';
const CHECK_EVERY = 3000;

/** The last amount sent, to start from next time. */
export function getUsualAmount(): number {
  const saved = readJson<unknown>(AMOUNT_KEY, 0);
  return typeof saved === 'number' && Number.isSafeInteger(saved) && saved > 0 ? saved : AMOUNTS[0];
}
export const rememberAmount = (sats: number) => safeSetItem(AMOUNT_KEY, String(sats));

/** Where to send a user's zaps. Older profiles here kept the Lightning address in nip05. */
export const getZapAddress = (user: Pick<User, 'pubkey' | 'nip05'>): string =>
  getMetadataFromCache(user.pubkey)?.lud16 || user.nip05 || '';

export interface Zap extends Invoice {
  sats: number;
  recipient: string;
  receiptKey: string | null;
}

/** Gets an invoice to pay. The signed request goes with it, so a receipt can say who the zap is from. */
export async function createZap(account: Account, details: PayDetails, recipient: string, noteId: string | null, sats: number, message: string): Promise<Zap> {
  let request: string | null = null;
  if (details.receiptKey) {
    try {
      request = JSON.stringify(await signEvent({
        kind: 9734,
        created_at: Math.floor(Date.now() / 1000),
        content: message,
        tags: [['relays', ...RELAYS], ['amount', String(sats * 1000)], ['p', recipient], ...(noteId ? [['e', noteId]] : [])]
      }, account.nostrExists, account.keyValue));
    } catch (error) {
      console.error('Error signing zap:', error);
      throw new ZapError("Your zap wasn't signed, so nothing was sent.");
    }
  }
  const invoice = await requestInvoice(details, sats, message, request);
  return { ...invoice, sats, recipient, receiptKey: details.receiptKey };
}

type Payer = { name: string; pay: (bolt11: string) => Promise<void> };

/** A wallet connected here, or else one in a browser extension. Null means the user pays the invoice themselves. */
export function getPayer(viewer: string | null): Payer | null {
  const wallet = getWallet(viewer);
  if (wallet) return { name: wallet.name || 'your wallet', pay: bolt11 => payWithWallet(wallet, bolt11) };
  const webln = (window as any).webln;
  if (typeof webln?.sendPayment !== 'function') return null;
  return {
    name: 'your wallet extension',
    pay: async bolt11 => {
      try {
        await webln.enable?.();
        await webln.sendPayment(bolt11);
      } catch (error) {
        console.error('Error paying with the extension:', error);
        throw new ZapError("Your wallet extension didn't confirm the payment.");
      }
    }
  };
}

/** Only the recipient's wallet service can sign for having been paid. */
export const isReceiptFor = (zap: Zap, event: Event): boolean =>
  event.kind === 9735 && event.pubkey === zap.receiptKey
  && event.tags.some(tag => tag[0] === 'bolt11' && tag[1]?.toLowerCase() === zap.bolt11) && verifyEvent(event);

export const canSeePayment = (zap: Zap): boolean => !!(zap.receiptKey || zap.verify);

/** Calls back once the invoice has been paid, from whichever wallet. Returns a function to stop. */
export function watchPayment(pool: SimplePool | null, zap: Zap, onPaid: () => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const subs: { close: () => void }[] = [];
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    subs.forEach(sub => sub.close());
  };
  const paid = () => {
    if (stopped) return;
    stop();
    onPaid();
  };
  if (pool && zap.receiptKey) {
    const since = Math.floor(Date.now() / 1000) - 300;
    RELAYS.forEach(relay => subs.push(pool.subscribeMany([relay], [{ kinds: [9735], '#p': [zap.recipient], since }], {
      onevent: event => { if (isReceiptFor(zap, event)) paid(); }
    })));
  }
  const { verify } = zap;
  if (verify) {
    const check = async () => {
      if (await isInvoicePaid(verify)) paid();
      else if (!stopped) timer = setTimeout(check, CHECK_EVERY);
    };
    timer = setTimeout(check, CHECK_EVERY);
  }
  return stop;
}
