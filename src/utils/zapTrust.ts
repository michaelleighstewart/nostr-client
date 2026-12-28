import { readJson, safeSetItem } from './cachingUtils';
import { fetchPayDetails } from './lightning';

/**
 * Anyone can publish a receipt for a zap that never happened. Only the author's own wallet service can
 * say which key signs its receipts, so that's asked before believing large amounts. Services use the
 * same few keys for everyone, so asking about one person usually settles it for the rest.
 */
const STORAGE_KEY = 'zap_signers';
const MAX_SIGNERS = 300;

let confirmed: Set<string> | undefined;
const getConfirmed = () => confirmed ??= new Set(readJson<string[]>(STORAGE_KEY, []));
/** Addresses asked about on this visit */
const asked = new Map<string, Promise<boolean>>();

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
      if (receiptKey) confirmSigner(address, receiptKey);
      return !!receiptKey;
    }, () => false);
    asked.set(address, check);
  }
  return check;
}
