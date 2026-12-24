import { Event, SimplePool, verifyEvent } from 'nostr-tools';
import { AlgorithmSettings } from './algoStorage';
import { RELAYS } from './constants';
import { ExtendedEvent } from './interfaces';
import { queryFast } from './relayPool';
import { Engagement, RankedNote, eligibleNotes, needsEngagement, pickCandidates, rankNotes, subjectId, tallyEngagement } from './ranking';
import { topicMatcher } from './topics';

const MAX_CANDIDATES = 300;
const IDS_PER_REQUEST = 50;
const EVENTS_PER_REQUEST = 500;

const chunk = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Everything these people posted in the time window, whatever the algorithm includes. */
export async function fetchWindow(pool: SimplePool, authors: string[], windowHours: number): Promise<Event[]> {
  // Relays cap each answer, so ask about fewer people at a time when looking further back
  const size = windowHours > 24 ? 50 : 200;
  const since = Math.floor(Date.now() / 1000) - windowHours * 3600;
  const results = await Promise.all(chunk(authors, size).map(group =>
    pool.querySync(RELAYS, { kinds: [1, 5, 6], authors: group, since, limit: EVENTS_PER_REQUEST })));
  return [...new Map(results.flat().map(event => [event.id, event])).values()];
}

/** Fills `cache` with engagement for the notes it is missing. */
async function loadEngagement(pool: SimplePool, notes: Event[], cache: Map<string, Engagement>): Promise<void> {
  const missing = notes.map(subjectId).filter(id => !cache.has(id));
  await Promise.all(chunk(missing, IDS_PER_REQUEST).map(async ids => {
    const events = await pool.querySync(RELAYS, { kinds: [1, 6, 7, 9735], '#e': ids, limit: EVENTS_PER_REQUEST });
    const tally = tallyEngagement(events);
    const none = { replies: new Set<string>(), reposts: new Set<string>(), likes: new Set<string>(), zaps: new Set<string>() };
    ids.forEach(id => cache.set(id, tally.get(id) ?? none));
  }));
}

/** Ranks a window of notes. Pass the same cache again to re-rank without asking the relays twice. */
export async function rankWindow(
  pool: SimplePool, window: Event[], algorithm: AlgorithmSettings, following: string[], cache: Map<string, Engagement>
): Promise<RankedNote[]> {
  const eligible = eligibleNotes(window, algorithm);
  const candidates = pickCandidates(eligible, MAX_CANDIDATES, algorithm.boost);
  if (needsEngagement(algorithm)) await loadEngagement(pool, candidates, cache);

  const postCounts = new Map<string, number>();
  window.filter(event => event.kind !== 5).forEach(({ pubkey }) => postCounts.set(pubkey, (postCounts.get(pubkey) ?? 0) + 1));
  return rankNotes(candidates, algorithm, {
    engagement: cache, following: new Set(following), postCounts, now: Math.floor(Date.now() / 1000)
  });
}

const toExtended = (event: Event, related: Partial<ExtendedEvent> = {}): ExtendedEvent =>
  ({ ...event, deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null, ...related });

/** A repost carries a copy of the note, which could be forged, so only trust it if the signature holds. */
function embeddedNote(repost: Event): Event | null {
  try {
    const note = JSON.parse(repost.content);
    return note.id === subjectId(repost) && verifyEvent(note) ? note : null;
  } catch {
    return null;
  }
}

/** Attaches the notes being reposted or replied to. Reposts of notes that can't be found are dropped. */
export async function attachRelated(pool: SimplePool, events: Event[]): Promise<ExtendedEvent[]> {
  const known = new Map<string, Event>();
  const wanted = new Set<string>();
  const marked = (event: Event, marker: string) => event.tags.find(tag => tag[0] === 'e' && tag[3] === marker)?.[1];
  for (const event of events) {
    const note = event.kind === 6 ? embeddedNote(event) : null;
    if (note) known.set(note.id, note);
    const ids = event.kind === 6 ? [subjectId(event)] : [marked(event, 'root'), marked(event, 'reply')];
    ids.forEach(id => { if (id && /^[0-9a-f]{64}$/.test(id) && !known.has(id)) wanted.add(id); });
  }
  if (wanted.size > 0) {
    (await queryFast(pool, { ids: [...wanted] }, found => found >= wanted.size)).forEach(event => known.set(event.id, event));
  }

  const find = (id: string | undefined) => {
    const event = id ? known.get(id) : undefined;
    return event ? toExtended(event) : null;
  };
  return events.flatMap(event => {
    if (event.kind !== 6) {
      return [toExtended(event, { rootEvent: find(marked(event, 'root')), repliedEvent: find(marked(event, 'reply')) })];
    }
    const repostedEvent = find(subjectId(event));
    return repostedEvent ? [toExtended(event, { content: '', repostedEvent })] : [];
  });
}

export interface ShownNote {
  note: ExtendedEvent;
  reasons: string[];
}

/** Takes the next notes off the front of a ranked list, ready to show. */
export async function takeNotes(
  pool: SimplePool, ranked: RankedNote[], algorithm: AlgorithmSettings, count: number
): Promise<ShownNote[]> {
  const mutedTopics = topicMatcher(algorithm.mute);
  // The notes someone reposted or replied to are shown too, and are only known once loaded
  const isMuted = ({ repostedEvent, repliedEvent, rootEvent }: ExtendedEvent) =>
    [repostedEvent, repliedEvent, rootEvent].some(related =>
      related && mutedTopics({ kind: 1, content: related.content, tags: related.tags }).length > 0);
  const taken: ShownNote[] = [];
  while (ranked.length > 0 && taken.length < count) {
    const next = ranked.splice(0, count - taken.length);
    const reasons = new Map(next.map(entry => [entry.event.id, entry.reasons]));
    const notes = await attachRelated(pool, next.map(({ event }) => event));
    taken.push(...notes.filter(note => !isMuted(note)).map(note => ({ note, reasons: reasons.get(note.id) ?? [] })));
  }
  return taken;
}
