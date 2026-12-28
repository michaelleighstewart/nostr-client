import { Event } from 'nostr-tools';
import { readJson, safeSetItem } from './cachingUtils';
import { fetchPayDetails, invoiceMsats } from './lightning';
import { isSigned } from './relayPool';

/**
 * Anyone can publish a receipt for a zap that never happened. Only the author's own wallet service can
 * say which key signs its receipts, so that's asked before believing large amounts. Services use the
 * same few keys for everyone, so asking about one person usually settles it for the rest.
 */
const STORAGE_KEY = 'zap_signers';
const MAX_SIGNERS = 300;
/** Faking less than this for a note isn't worth checking for */
const DOUBTFUL_SATS = 1000;

export interface NoteZap {
  sender: string;
  sats: number;
  message: string;
  at: number;
  /** The key of the wallet service that says it was paid */
  signer: string;
}

let confirmed: Set<string> | undefined;
const getConfirmed = () => confirmed ??= new Set(readJson<string[]>(STORAGE_KEY, []));
/** Addresses asked about on this visit */
const asked = new Map<string, Promise<boolean>>();
/** Those that said which key is theirs */
const answered = new Set<string>();

const nameOf = (address: string, signer: string) => `${address.split('@')[1]?.toLowerCase() ?? ''} ${signer}`;

/** Whether this key signs receipts for people whose address is with the same service. */
export const isSignerConfirmed = (address: string, signer: string): boolean => !!address && getConfirmed().has(nameOf(address, signer));

export function confirmSigner(address: string, signer: string): void {
  const signers = getConfirmed();
  const name = nameOf(address, signer);
  if (signers.has(name)) return;
  signers.add(name);
  safeSetItem(STORAGE_KEY, JSON.stringify([...signers].slice(-MAX_SIGNERS)));
}

/** Asks the person's wallet service for its key, once. False if it couldn't say. */
export function checkSigner(address: string): Promise<boolean> {
  let check = asked.get(address);
  if (!check) {
    check = fetchPayDetails(address).then(({ receiptKey }) => {
      if (receiptKey) {
        confirmSigner(address, receiptKey);
        answered.add(address);
      }
      return !!receiptKey;
    }, () => false);
    asked.set(address, check);
  }
  return check;
}

/** Wallet services sign zap receipts, but only the sender can sign the request inside. */
export function getZapRequest(event: Event): Event | null {
  try {
    const request: Event = JSON.parse(event.tags.find(tag => tag[0] === 'description')?.[1] ?? '');
    return request.kind === 9734 && isSigned(request) ? request : null;
  } catch {
    return null;
  }
}

/** What the invoice came to, or nothing if the sender signed for a different amount. */
function paidSats(request: Event, bolt11: string): number {
  const msats = invoiceMsats(bolt11);
  const signedFor = request.tags.find(tag => tag[0] === 'amount')?.[1];
  return signedFor && Number(signedFor) !== msats ? 0 : Math.floor(msats / 1000);
}

/** The same payment has the same key, however many receipts there are for it. */
export const zapKey = (signer: string, bolt11: string): string => `${signer} ${bolt11}`;

export function readZap(event: Event): { key: string; zap: NoteZap } | null {
  const request = getZapRequest(event);
  if (!request) return null;
  const bolt11 = event.tags.find(tag => tag[0] === 'bolt11')?.[1]?.toLowerCase() ?? '';
  const zap = { sender: request.pubkey, sats: paidSats(request, bolt11), message: request.content, at: event.created_at, signer: event.pubkey };
  return { key: zapKey(event.pubkey, bolt11), zap };
}

export const sumSats = (zaps: NoteZap[]): number => zaps.reduce((sum, { sats }) => sum + sats, 0);

/**
 * The zaps to believe for a note whose author has this address: all of them, unless those from unknown
 * services add up to something worth faking. Until the author's service has been asked, the first few still
 * count, so that a total doesn't disappear while larger zaps are checked.
 */
export function believableZaps(all: NoteZap[], address: string): NoteZap[] {
  const isConfirmed = ({ signer }: NoteZap) => isSignerConfirmed(address, signer);
  if (sumSats(all.filter(zap => !isConfirmed(zap))) < DOUBTFUL_SATS) return all;
  let room = answered.has(address) ? 0 : DOUBTFUL_SATS - 1;
  return all.filter(zap => {
    if (isConfirmed(zap)) return true;
    if (zap.sats > room || !room) return false;
    room -= zap.sats;
    return true;
  });
}
