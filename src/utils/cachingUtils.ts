import { Metadata } from './interfaces';
import { ExtendedEvent } from './interfaces';

const NOTES_CACHE_KEY_PREFIX = 'cachedNotes';
const ONE_DAY = 24 * 60 * 60 * 1000;
//const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

const METADATA_CACHE_KEY = 'nostr_metadata_cache';
const CACHE_EXPIRY_TIME = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

export const NOTE_STATS_CACHE_KEY = 'note_stats_cache';
// No longer used
localStorage.removeItem('nostr_counts_cache');
localStorage.removeItem('cachedNotes_none');

/** localStorage throws when full; caching must never break the page. */
export function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    // Drop the rebuildable caches and try once more
    localStorage.removeItem(METADATA_CACHE_KEY);
    localStorage.removeItem(NOTE_STATS_CACHE_KEY);
    Object.keys(localStorage).filter(k => k.startsWith(NOTES_CACHE_KEY_PREFIX)).forEach(k => localStorage.removeItem(k));
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

export function readJson<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return (value ? JSON.parse(value) : null) ?? fallback;
  } catch {
    return fallback;
  }
}

/** People can put anything in a profile, so whatever isn't text is left out. */
export function normalizeMetadata(raw: any): Metadata {
  const text = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string' && value !== '') ?? '';
  return {
    name: text(raw.name, raw.display_name, raw.username),
    about: text(raw.about),
    picture: text(raw.picture),
    nip05: text(raw.nip05),
    lud16: text(raw.lud16),
    ...((raw.bot === true || raw.bot === 'true') && { bot: true }),
  };
}

type MetadataCache = Record<string, { data: Metadata; timestamp: number }>;
let metadataCache: MetadataCache | undefined;
let metadataTimer: ReturnType<typeof setTimeout> | undefined;

// Kept in memory, because reading storage for every profile on a page is slow
const loadMetadataCache = () => metadataCache ??= readJson<MetadataCache>(METADATA_CACHE_KEY, {});

export function getMetadataFromCache(pubkey: string): Metadata | null {
  const cached = loadMetadataCache()[pubkey];
  return cached?.data && Date.now() - cached.timestamp < CACHE_EXPIRY_TIME ? normalizeMetadata(cached.data) : null;
}

/** Everyone whose profile was seen in the last day. */
export const getCachedProfiles = (): [string, Metadata][] =>
  Object.entries(loadMetadataCache()).filter(([, cached]) => cached?.data).map(([pubkey, { data }]) => [pubkey, data]);

export function setMetadataToCache(pubkey: string, metadata: any): void {
  const cache = loadMetadataCache();
  cache[pubkey] = { data: normalizeMetadata(metadata), timestamp: Date.now() };
  metadataTimer ??= setTimeout(() => {
    metadataTimer = undefined;
    const fresh = Object.entries(cache).filter(([, { timestamp }]) => Date.now() - timestamp < CACHE_EXPIRY_TIME);
    safeSetItem(METADATA_CACHE_KEY, JSON.stringify(Object.fromEntries(fresh)));
  }, 500);
}

const MAX_CACHED_NOTES = 40;

/** Remembers the top of a feed, to show while it next loads. */
export function cacheNotes(notes: ExtendedEvent[], feedKey: string): void {
  safeSetItem(`${NOTES_CACHE_KEY_PREFIX}_${feedKey}`, JSON.stringify(notes.slice(0, MAX_CACHED_NOTES)));
}

export function getCachedNotes(feedKey: string): ExtendedEvent[] {
  const oldest = (Date.now() - ONE_DAY) / 1000;
  return readJson<ExtendedEvent[]>(`${NOTES_CACHE_KEY_PREFIX}_${feedKey}`, []).filter(note => note.created_at >= oldest);
}
