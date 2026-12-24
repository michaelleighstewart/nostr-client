import { nip04 } from 'nostr-tools';
import { bech32Decoder } from './helperFunctions';

/** Runs with the browser extension when present, falling back to a stored nsec. */
async function withCipher(
  nostrExists: boolean | null,
  keyValue: string,
  useExtension: (cipher: any) => Promise<string>,
  useKey: (privateKey: string) => string | Promise<string>
): Promise<string> {
  if (nostrExists) {
    try {
      return await useExtension((window as any).nostr.nip04);
    } catch (error) {
      if (!keyValue.startsWith('nsec1')) throw error;
      console.warn('Nostr extension error:', (error as Error).message);
    }
  }
  return useKey(bech32Decoder('nsec', keyValue).toString('hex'));
}

export const encryptMessage = (otherPubkey: string, text: string, nostrExists: boolean | null, keyValue: string) =>
  withCipher(nostrExists, keyValue, c => c.encrypt(otherPubkey, text), sk => nip04.encrypt(sk, otherPubkey, text));

export const decryptMessage = (otherPubkey: string, content: string, nostrExists: boolean | null, keyValue: string) =>
  withCipher(nostrExists, keyValue, c => c.decrypt(otherPubkey, content), sk => nip04.decrypt(sk, otherPubkey, content));
