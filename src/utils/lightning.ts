/** Asking for Lightning invoices from an address such as name@example.com (LNURL-pay). */

/** A problem whose message can be shown to the user. */
export class ZapError extends Error {}

export interface PayDetails {
  address: string;
  callback: string;
  /** In sats */
  min: number;
  max: number;
  /** How long a message their wallet takes */
  commentLength: number;
  /** Signs receipts for zaps. Without it, a payment can't show up on Nostr. */
  receiptKey: string | null;
}

export interface Invoice {
  bolt11: string;
  /** Says whether it has been paid */
  verify: string | null;
}

const TIMEOUT = 12000;
/** Passes requests on to services that don't let web pages ask them directly */
const PROXY = 'https://api.getalby.com/lnurl';
const NAME = /^[a-z0-9._+-]+$/i;
const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
const LOCAL = /^(?:localhost|127\.0\.0\.1):\d+$/;

const isLocal = (host: string) => import.meta.env.DEV && LOCAL.test(host);

function secureUrl(value: unknown): URL | null {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' || isLocal(url.host) ? url : null;
  } catch {
    return null;
  }
}

/** Where to ask for payment details, or null if that isn't a Lightning address. */
export function addressUrl(address: string): string | null {
  const [name, domain, ...rest] = address.trim().split('@');
  if (!name || !domain || rest.length || !NAME.test(name) || !(DOMAIN.test(domain) || isLocal(domain))) return null;
  return `${isLocal(domain) ? 'http' : 'https'}://${domain.toLowerCase()}/.well-known/lnurlp/${name.toLowerCase()}`;
}

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), credentials: 'omit', referrerPolicy: 'no-referrer' });
  return response.json().catch(() => { throw new ZapError('Their wallet service gave an answer we couldn\'t read.'); });
}

export function parsePayDetails(address: string, data: any): PayDetails {
  const callback = secureUrl(data?.callback);
  if (data?.status === 'ERROR' || data?.tag !== 'payRequest' || !callback) {
    throw new ZapError("This person's Lightning address doesn't work, so they can't receive zaps.");
  }
  const min = Math.max(1, Math.ceil(Number(data.minSendable) / 1000) || 1);
  const max = Math.floor(Number(data.maxSendable) / 1000) || 0;
  if (max < min) throw new ZapError("This person's wallet isn't accepting payments right now.");
  const key = data.allowsNostr === true && typeof data.nostrPubkey === 'string' ? data.nostrPubkey.toLowerCase() : '';
  return { address, callback: callback.href, min, max, commentLength: Number(data.commentAllowed) || 0, receiptKey: /^[0-9a-f]{64}$/.test(key) ? key : null };
}

export async function fetchPayDetails(address: string): Promise<PayDetails> {
  const url = addressUrl(address);
  if (!url) throw new ZapError("This person's Lightning address isn't valid, so they can't receive zaps.");
  let data;
  try {
    data = await getJson(url);
  } catch (error) {
    if (error instanceof ZapError) throw new ZapError("This person's Lightning address doesn't work, so they can't receive zaps.");
    try {
      data = (await getJson(`${PROXY}/lightning-address-details?${new URLSearchParams({ ln: address })}`)).lnurlp;
    } catch {
      throw new ZapError("Couldn't reach this person's wallet service. Please try again.");
    }
  }
  return parsePayDetails(address, data);
}

const UNITS: Record<string, number> = { '': 1e11, m: 1e8, u: 1e5, n: 100, p: 0.1 };

/** The amount written at the start of an invoice, in thousandths of a sat. 0 if it leaves that open. */
export function invoiceMsats(bolt11: string): number {
  const [, amount, unit] = bolt11.toLowerCase().match(/^lnbc(\d+)([munp]?)1/) ?? [];
  return amount ? Math.round(Number(amount) * UNITS[unit]) : 0;
}

/** Makes sure nobody is asked to pay anything but what they chose. */
export function parseInvoice(data: any, sats: number): Invoice {
  if (data?.status === 'ERROR' || typeof data?.pr !== 'string') {
    throw new ZapError("This person's wallet service turned the payment down. Try another amount, or try again later.");
  }
  const bolt11 = data.pr.trim().toLowerCase();
  if (!/^[a-z0-9]+$/.test(bolt11) || invoiceMsats(bolt11) !== sats * 1000) {
    throw new ZapError("This person's wallet service asked for a different amount, so nothing was sent.");
  }
  return { bolt11, verify: secureUrl(data.verify)?.href ?? null };
}

export async function requestInvoice(details: PayDetails, sats: number, comment: string, zapRequest: string | null): Promise<Invoice> {
  const params = new URLSearchParams({ amount: String(sats * 1000) });
  if (comment && comment.length <= details.commentLength) params.set('comment', comment);
  if (zapRequest) params.set('nostr', zapRequest);
  const url = new URL(details.callback);
  params.forEach((value, key) => url.searchParams.set(key, value));
  let data;
  try {
    data = await getJson(url.href);
  } catch (error) {
    if (error instanceof ZapError) throw error;
    try {
      params.set('ln', details.address);
      data = (await getJson(`${PROXY}/generate-invoice?${params}`)).invoice;
    } catch {
      throw new ZapError("Couldn't reach this person's wallet service. Please try again.");
    }
  }
  return parseInvoice(data, sats);
}

export const isInvoicePaid = (verify: string): Promise<boolean> =>
  getJson(verify).then(data => data?.settled === true, () => false);
