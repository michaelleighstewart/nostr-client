import { nip04, nip44 } from 'nostr-tools';
import { bech32Decoder } from './helperFunctions';

/** Runs with the browser extension when present, falling back to a stored nsec. */
async function withCipher(
  nostrExists: boolean | null,
  keyValue: string,
  useExtension: (extension: any) => Promise<string>,
  useKey: (privateKey: string) => string | Promise<string>
): Promise<string> {
  if (nostrExists) {
    try {
      return await useExtension((window as any).nostr);
    } catch (error) {
      if (!keyValue.startsWith('nsec1')) throw error;
      console.warn('Nostr extension error:', (error as Error).message);
    }
  }
  return useKey(bech32Decoder('nsec', keyValue).toString('hex'));
}

export const encryptMessage = (otherPubkey: string, text: string, nostrExists: boolean | null, keyValue: string) =>
  withCipher(nostrExists, keyValue, n => n.nip04.encrypt(otherPubkey, text), sk => nip04.encrypt(sk, otherPubkey, text));

export const decryptMessage = (otherPubkey: string, content: string, nostrExists: boolean | null, keyValue: string) =>
  withCipher(nostrExists, keyValue, n => n.nip04.decrypt(otherPubkey, content), sk => nip04.decrypt(sk, otherPubkey, content));


const conversationKey = (sk: string, pubkey: string) => nip44.v2.utils.getConversationKey(sk, pubkey);

/** The stronger NIP-44 encryption, for the newer kind of message. */
export const sealPrivately = (otherPubkey: string, text: string, nostrExists: boolean | null, keyValue: string) =>
  withCipher(nostrExists, keyValue, n => n.nip44.encrypt(otherPubkey, text), sk => nip44.v2.encrypt(text, conversationKey(sk, otherPubkey)));

export const openPrivately = (otherPubkey: string, content: string, nostrExists: boolean | null, keyValue: string) =>
  withCipher(nostrExists, keyValue, n => n.nip44.decrypt(otherPubkey, content), sk => nip44.v2.decrypt(content, conversationKey(sk, otherPubkey)));

// NIP-44 is the stronger of the two, but it has a size limit and some extensions only have NIP-04
const NIP44_MAX_BYTES = 65535;

/** Encrypts something so that only the user can read it. */
export const encryptToSelf = (pubkey: string, text: string, nostrExists: boolean | null, keyValue: string) => {
  const fits = new TextEncoder().encode(text).length <= NIP44_MAX_BYTES;
  return withCipher(nostrExists, keyValue,
    n => (n.nip44 && fits ? n.nip44 : n.nip04).encrypt(pubkey, text),
    sk => (fits ? nip44.v2.encrypt(text, conversationKey(sk, pubkey)) : nip04.encrypt(sk, pubkey, text)));
};

export const decryptFromSelf = (pubkey: string, content: string, nostrExists: boolean | null, keyValue: string) => {
  const isNip04 = content.includes('?iv=');
  return withCipher(nostrExists, keyValue,
    n => (isNip04 ? n.nip04 : n.nip44).decrypt(pubkey, content),
    sk => (isNip04 ? nip04.decrypt(sk, pubkey, content) : nip44.v2.decrypt(content, conversationKey(sk, pubkey))));
};
