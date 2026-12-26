import { Event, SimplePool } from 'nostr-tools';
import { isReply } from './algoUtils';
import { readJson, safeSetItem } from './cachingUtils';
import { isJunk } from './firehoseFilter';
import { getZapRequest } from './noteStats';
import { LIKES_RELAYS, askSince } from './rankedFeed';
import { tallyEngagement } from './ranking';
import { queryFast, queryRelay } from './relayPool';

const WINDOW_HOURS = 24;
/** Hours for a note to lose half its score, so yesterday's favourites make way */
const HALF_LIFE = 12;
/** How many people have to like, repost or zap a note */
const MIN_PEOPLE = 5;
const MAX_CANDIDATES = 100;
const MAX_NOTES = 40;
const PEOPLE_PER_REQUEST = 500;
const CACHE_KEY = 'publicFeedLiked';
/** Counting takes a few thousand reactions, so it isn't done on every visit */
export const LIKED_EXPIRY = 15 * 60 * 1000;

interface CachedNotes {
  notes: Event[];
  timestamp: number;
}

async function fetchReactions(pool: SimplePool, people: string[]): Promise<Event[]> {
  const found = new Map<string, Event>();
  const since = Math.floor(Date.now() / 1000) - WINDOW_HOURS * 3600;
  for (const relay of LIKES_RELAYS) {
    if (!await askSince(filter => queryRelay(pool, relay, filter, found), people, [6, 7], since, PEOPLE_PER_REQUEST)) continue;
    // The P tag names the sender
    await askSince(({ authors, ...filter }) => queryRelay(pool, relay, { ...filter, '#P': authors }, found), people, [9735], since, PEOPLE_PER_REQUEST);
    break;
  }
  const known = new Set(people);
  return [...found.values()].filter(event => event.kind !== 9735 || known.has(getZapRequest(event)?.pubkey ?? ''));
}

/**
 * The day's best received notes by anyone, best first. Only responses from the given people
 * count, as anybody can make thousands of accounts to like their own notes.
 */
export async function getWellLiked(pool: SimplePool, people: string[], isVetted: (pubkey: string) => boolean): Promise<Event[]> {
  const cached = readJson<CachedNotes | null>(CACHE_KEY, null);
  if (cached && Date.now() - cached.timestamp < LIKED_EXPIRY) return cached.notes;

  const responders = new Map([...tallyEngagement(await fetchReactions(pool, people))]
    .map(([id, { likes, reposts, zaps }]) => [id, new Set([...likes, ...reposts, ...zaps])]));
  const candidates = [...responders]
    .filter(([id, who]) => who.size >= MIN_PEOPLE && /^[0-9a-f]{64}$/.test(id))
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, MAX_CANDIDATES)
    .map(([id]) => id);
  if (candidates.length === 0) return [];

  const now = Date.now() / 1000;
  const authors = new Set<string>();
  const notes = (await queryFast(pool, { kinds: [1], ids: candidates }, found => found >= candidates.length))
    .map(event => {
      const who = responders.get(event.id)!;
      const count = who.size - Number(who.has(event.pubkey));
      const ageHours = Math.max(0, now - event.created_at) / 3600;
      return { event, count, ageHours, score: count * 0.5 ** (ageHours / HALF_LIFE) };
    })
    // Old notes can be liked again, and replies make little sense by themselves
    .filter(({ event, count, ageHours }) =>
      count >= MIN_PEOPLE && ageHours <= WINDOW_HOURS && !isReply(event.tags) && (isVetted(event.pubkey) || !isJunk(event)))
    .sort((a, b) => b.score - a.score)
    .map(({ event }) => event)
    // One each, so nobody takes over
    .filter(({ pubkey }) => !authors.has(pubkey) && authors.add(pubkey))
    .slice(0, MAX_NOTES);
  if (notes.length > 0) safeSetItem(CACHE_KEY, JSON.stringify({ notes, timestamp: Date.now() }));
  return notes;
}

/**
 * Puts well-liked notes between the others, a few apart. Each stays below the note it was first put under,
 * so it doesn't move when new notes come in above. Only uses places further down than `readTo`.
 */
export function placeBetween<T extends { id: string }>(
  notes: { id: string; created_at: number }[], liked: T[], placed: Map<string, T>, gap: number, readTo = Infinity
): Map<string, T> {
  const listed = new Set(notes.map(note => note.id));
  const result = new Map([...placed].filter(([above, note]) => listed.has(above) && !listed.has(note.id)));
  const used = new Set([...result.values()].map(note => note.id));
  const left = liked.filter(note => !listed.has(note.id) && !used.has(note.id));
  const isFree = (index: number) =>
    notes.slice(Math.max(0, index - gap + 1), index + gap).every(note => !result.has(note.id));
  for (let index = gap - 1; index < notes.length && left.length > 0; index++) {
    if (notes[index].created_at < readTo && isFree(index)) result.set(notes[index].id, left.shift()!);
  }
  return result;
}
