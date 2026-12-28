import { Event, Relay, finalizeEvent, getPublicKey, nip04, nip44 } from 'nostr-tools';
import { safeSetItem } from './cachingUtils';
import { ZapError } from './lightning';

/**
 * Paying from the user's own wallet with Nostr Wallet Connect (NIP-47): requests go to the wallet
 * through a relay, encrypted. The connection can spend money, so it's kept per account, stays in this
 * browser, and is forgotten on signing out.
 */
export interface WalletConnection {
  /** The wallet's key */
  pubkey: string;
  relays: string[];
  /** Signs requests to the wallet. Not the user's own key. */
  secret: string;
  encryption: 'nip44' | 'nip04';
  name: string;
}

/** The wallet was asked to pay but hasn't said whether it did. */
export class PaymentUnknownError extends ZapError {}

export const WALLET_PREFIX = 'wallet:';
const INFO = 13194;
const REQUEST = 23194;
const RESPONSE = 23195;
const ANSWER_TIMEOUT = 15000;
/** Finding a way through the Lightning network can take a while */
const PAY_TIMEOUT = 60000;
const HEX_KEY = /^[0-9a-f]{64}$/;

const toBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], byte => parseInt(byte, 16));

function isSecureRelay(value: string): boolean {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === 'wss:' || (import.meta.env.DEV && protocol === 'ws:' && hostname === 'localhost');
  } catch {
    return false;
  }
}

/** Reads a connection code: nostr+walletconnect://<key>?relay=...&secret=... Null if it isn't one. */
export function parseWalletCode(code: string): WalletConnection | null {
  const [, pubkey, query] = code.trim().match(/^nostr\+?walletconnect:(?:\/\/)?([0-9a-f]{64})\/?\?(.+)$/i) ?? [];
  if (!pubkey) return null;
  const params = new URLSearchParams(query);
  const relays = params.getAll('relay').filter(isSecureRelay);
  const secret = params.get('secret')?.toLowerCase() ?? '';
  if (!relays.length || !HEX_KEY.test(secret)) return null;
  return { pubkey: pubkey.toLowerCase(), relays, secret, encryption: 'nip04', name: '' };
}

const encrypt = ({ encryption, secret, pubkey }: WalletConnection, text: string) => encryption === 'nip44'
  ? nip44.v2.encrypt(text, nip44.v2.utils.getConversationKey(secret, pubkey))
  : nip04.encrypt(secret, pubkey, text);

const decrypt = ({ encryption, secret, pubkey }: WalletConnection, text: string) => encryption === 'nip44'
  ? nip44.v2.decrypt(text, nip44.v2.utils.getConversationKey(secret, pubkey))
  : nip04.decrypt(secret, pubkey, text);

const PROBLEMS: Record<string, string> = {
  INSUFFICIENT_BALANCE: "Your wallet doesn't have enough sats for this.",
  QUOTA_EXCEEDED: "This is over the spending limit you've set in your wallet.",
  RATE_LIMITED: 'Your wallet says too many payments are being made. Wait a moment and try again.',
  UNAUTHORIZED: "Your wallet doesn't recognise this connection any more. Connect it again on the Keys and wallet page.",
  RESTRICTED: "Your wallet doesn't let this connection make payments. Allow that in your wallet, or connect it again.",
  PAYMENT_FAILED: "Your wallet couldn't get the payment through."
};

/** A fresh connection each time, as an idle one can be dead without anyone knowing. */
async function connect(urls: string[]): Promise<Relay[]> {
  const attempts = await Promise.allSettled(urls.map(url => Relay.connect(url)));
  const relays = attempts.flatMap(attempt => attempt.status === 'fulfilled' ? [attempt.value as Relay] : []);
  if (!relays.length) throw new ZapError("Couldn't reach your wallet. Check your internet connection and try again.");
  return relays;
}

const closeAll = (relays: Relay[]) => relays.forEach(relay => { try { relay.close(); } catch { /* already closed */ } });

async function ask(wallet: WalletConnection, method: string, params: object, timeout: number): Promise<any> {
  const request = finalizeEvent({
    kind: REQUEST,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['p', wallet.pubkey], ...(wallet.encryption === 'nip44' ? [['encryption', 'nip44_v2']] : [])],
    content: await encrypt(wallet, JSON.stringify({ method, params }))
  }, toBytes(wallet.secret));
  const relays = await connect(wallet.relays);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new PaymentUnknownError("Your wallet hasn't answered.")), timeout);
      const onevent = async (event: Event) => {
        // Relays aren't trusted to have sent only what was asked for
        if (event.pubkey !== wallet.pubkey || event.kind !== RESPONSE || !event.tags.some(tag => tag[0] === 'e' && tag[1] === request.id)) return;
        try {
          const { result, error } = JSON.parse(await decrypt(wallet, event.content));
          if (error) reject(new ZapError(PROBLEMS[error.code] ?? "Your wallet couldn't do that. Please try again."));
          else resolve(result ?? {});
        } catch (error) {
          console.error("Couldn't read the wallet's answer:", error);
        }
      };
      for (const relay of relays) {
        relay.subscribe([{ kinds: [RESPONSE], authors: [wallet.pubkey], '#e': [request.id] }], { onevent });
        // Without word from the relay the request may still have arrived, so only the wallet's answer counts
        relay.publish(request).catch(error => console.warn('Wallet relay:', error));
      }
    });
  } finally {
    clearTimeout(timer);
    closeAll(relays);
  }
}

/** What the wallet says it can do, if it says. */
async function fetchInfo(wallet: WalletConnection): Promise<Event | null> {
  const relays = await connect(wallet.relays);
  try {
    return await Promise.any(relays.map(relay => new Promise<Event>((resolve, reject) => {
      let found: Event | undefined;
      relay.subscribe([{ kinds: [INFO], authors: [wallet.pubkey], limit: 1 }], {
        onevent: event => { if (event.kind === INFO && event.pubkey === wallet.pubkey) found = event; },
        oneose: () => { if (found) resolve(found); else reject(new Error('Nothing found')); }
      });
    }))).catch(() => null);
  } finally {
    closeAll(relays);
  }
}

/** Checks that the wallet answers before remembering it. */
export async function connectWallet(account: string, code: string): Promise<WalletConnection> {
  const wallet = parseWalletCode(code);
  if (!wallet) throw new ZapError("That isn't a wallet connection code. It should start with nostr+walletconnect://");
  // An easy mistake with serious consequences
  if (getPublicKey(toBytes(wallet.secret)) === account) throw new ZapError("That code contains your own Nostr key. Make a new connection in your wallet instead.");
  const info = await fetchInfo(wallet);
  if (info && !info.content.split(/\s+/).includes('pay_invoice')) throw new ZapError(PROBLEMS.RESTRICTED);
  const encryptions = info?.tags.find(tag => tag[0] === 'encryption')?.[1] ?? '';
  if (/nip44_v2/.test(encryptions)) wallet.encryption = 'nip44';
  try {
    const { alias } = await ask(wallet, 'get_info', {}, ANSWER_TIMEOUT);
    wallet.name = typeof alias === 'string' ? alias.slice(0, 60) : '';
  } catch (error) {
    if (error instanceof PaymentUnknownError) throw new ZapError("Your wallet didn't answer. Check that it's running and the code is new, then try again.");
    // Some wallets don't allow this, but one that says no is still there. Any other problem comes up when paying.
    if (!(error instanceof ZapError) || error.message === PROBLEMS.UNAUTHORIZED || !info) throw error;
  }
  if (!safeSetItem(WALLET_PREFIX + account, JSON.stringify(wallet))) throw new ZapError("This browser couldn't save the connection.");
  return wallet;
}

export function getWallet(account: string | null): WalletConnection | null {
  if (!account) return null;
  try {
    const wallet = JSON.parse(localStorage.getItem(WALLET_PREFIX + account) ?? 'null');
    return wallet && HEX_KEY.test(wallet.secret) && HEX_KEY.test(wallet.pubkey) && Array.isArray(wallet.relays) ? wallet : null;
  } catch {
    return null;
  }
}

export const forgetWallet = (account: string): void => localStorage.removeItem(WALLET_PREFIX + account);

/** Resolves once paid. Throws PaymentUnknownError if the wallet doesn't say. */
export async function payWithWallet(wallet: WalletConnection, bolt11: string): Promise<void> {
  await ask(wallet, 'pay_invoice', { invoice: bolt11 }, PAY_TIMEOUT);
}
