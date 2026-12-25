import { nip19 } from 'nostr-tools';

/** e.g. "5m" or "3d", then the date once it's over a week ago. Takes seconds. */
export function timeAgo(timestamp: number): string {
  const age = Date.now() / 1000 - timestamp;
  if (age < 60) return 'just now';
  if (age < 3600) return `${Math.floor(age / 60)}m`;
  if (age < 86400) return `${Math.floor(age / 3600)}h`;
  if (age < 604800) return `${Math.floor(age / 86400)}d`;
  return new Date(timestamp * 1000).toLocaleDateString();
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
/** e.g. "1.2K" */
export const compactNumber = (value: number): string => compact.format(value);

/** Stands in for a name when someone hasn't set one. */
export const shortNpub = (pubkey: string): string => `${nip19.npubEncode(pubkey).slice(0, 12)}...`;

/** Links and mentions are long and unreadable, so short previews do without them. */
export const toPlainText = (content: string): string => content
  .replace(/https?:\/\/[^\s]+/g, '')
  .replace(/nostr:(?:npub|nprofile)1\w+/g, '@…')
  .replace(/nostr:\w+/g, '')
  .replace(/\s+/g, ' ')
  .trim();
