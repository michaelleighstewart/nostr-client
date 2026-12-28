import { Event, Filter, SimplePool } from 'nostr-tools';
import { AlgorithmSettings } from './algoStorage';
import { getMetadataFromCache } from './cachingUtils';
import { RELAYS } from './constants';
import { Answer } from './feedLoader';
import { ExtendedEvent } from './interfaces';
import { getMutes } from './mutes';
import { loadMetadata } from './metadataLoader';
import { queryFast, queryRelay } from './relayPool';
import { Engagement, RankedNote, eligibleNotes, needsEngagement, noEngagement, noteAuthor, pickCandidates, rankNotes, subjectId, tallyEngagement } from './ranking';
import { embeddedNote } from './reposts';
import { topicMatcher } from './topics';
import { believableZaps, checkSigner, sumSats } from './zapTrust';
import { getZapAddress } from './zaps';

/** Counting responses takes a while, so start with the most promising notes and count the rest once those are showing */
export const FIRST_CANDIDATES = 100;
const MAX_CANDIDATES = 300;
const IDS_PER_REQUEST = 25;
const AUTHORS_PER_REQUEST = 200;
const EVENTS_PER_REQUEST = 500;
/** Some relays send fewer than they're asked for, so an answer this long may have been cut short */
const CUT_SHORT = 300;
const MAX_PAGES = 8;
/** How long to wait for the others once one relay has sent everything. What they've sent by then still counts. */
const GRACE = 1500;
const TIME_LIMIT = 15 * 1000;
const LIKES_TIME_LIMIT = 4000;
/** The one with the most likes goes first */
export const LIKES_RELAYS = [...RELAYS].sort((a, b) => Number(b.includes('primal')) - Number(a.includes('primal')));
/** Likes far outnumber notes, so look back less far for them */
const MAX_LIKES_HOURS = 72;
const ZAP_CHECK_TIME_LIMIT = 4000;
const MAX_ZAP_CHECKS = 40;

const chunk = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Asks one relay, remembering what it sends */
type Ask = (filter: Filter) => Promise<Answer>;

/**
 * Gathers events from every relay, without letting a slow one hold up the rest. Throws if none answered.
 * `known` is events loaded earlier, which don't need checking again.
 */
function gather(pool: SimplePool, work: (ask: Ask) => Promise<boolean>, known: Event[] = []): Promise<Event[]> {
  return new Promise((resolve, reject) => {
    const found = new Map(known.map(event => [event.id, event]));
    let left = RELAYS.length;
    let finished = 0;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(grace);
      clearTimeout(limit);
      if (found.size > known.length || finished > 0) resolve([...found.values()]);
      else reject(new Error('No relay answered'));
    };
    const limit = setTimeout(done, TIME_LIMIT);
    RELAYS.forEach(relay => work(filter => queryRelay(pool, relay, filter, found))
      .catch(() => false)
      .then(answered => {
        left--;
        if (answered) finished++;
        if (left === 0) done();
        else if (answered) grace ??= setTimeout(done, GRACE);
      }));
  });
}

/** Asks one relay for everything of these kinds that people posted since then, paging back when it cuts its answer short. */
export async function askSince(ask: Ask, authors: string[], kinds: number[], since: number, groupSize = AUTHORS_PER_REQUEST): Promise<boolean> {
  const answers = await Promise.all(chunk(authors, groupSize).map(async group => {
    const seen = new Set<string>();
    let until: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { events, answered } = await ask({ kinds, authors: group, since, limit: EVENTS_PER_REQUEST, ...(until && { until }) });
      if (!answered) return false;
      const before = seen.size;
      events.forEach(event => seen.add(event.id));
      if (events.length < CUT_SHORT || seen.size === before) break;
      until = Math.min(...events.map(event => event.created_at));
    }
    return true;
  }));
  return answers.some(Boolean);
}

const hoursAgo = (hours: number) => Math.floor(Date.now() / 1000) - hours * 3600;

/** Everything these people posted in the time window, whatever the algorithm includes. */
export const fetchWindow = (pool: SimplePool, authors: string[], windowHours: number): Promise<Event[]> =>
  gather(pool, ask => askSince(ask, authors, [1, 5, 6], hoursAgo(windowHours)));

/** What people liked lately, as a sign of which notes are worth a closer look. One relay is enough for that. */
async function fetchLikes(pool: SimplePool, people: string[], windowHours: number): Promise<Event[]> {
  const found = new Map<string, Event>();
  const since = hoursAgo(Math.min(windowHours, MAX_LIKES_HOURS));
  const load = async () => {
    for (const relay of LIKES_RELAYS) {
      if (await askSince(filter => queryRelay(pool, relay, filter, found), people, [7], since)) return;
    }
  };
  await Promise.race([load(), new Promise(resolve => setTimeout(resolve, LIKES_TIME_LIMIT))]);
  return [...found.values()];
}

/** What the algorithm needs to rank, or as much as it uses. */
export async function fetchActivity(pool: SimplePool, algorithm: AlgorithmSettings, authors: string[], following: string[]): Promise<{ window: Event[]; likes: Event[] }> {
  const [window, likes] = await Promise.all([
    fetchWindow(pool, authors, algorithm.windowHours),
    needsEngagement(algorithm) ? fetchLikes(pool, following, algorithm.windowHours) : []
  ]);
  return { window, likes };
}

/** Fills `cache` with engagement for the notes it is missing. */
async function loadEngagement(pool: SimplePool, notes: Event[], cache: Map<string, Engagement>, known: Event[]): Promise<void> {
  const missing = notes.map(subjectId).filter(id => !cache.has(id));
  if (missing.length === 0) return;
  const count = async (ask: Ask, ids: string[]): Promise<boolean> => {
    const { events, answered } = await ask({ kinds: [1, 6, 7, 9735], '#e': ids, limit: EVENTS_PER_REQUEST });
    if (!answered || events.length < CUT_SHORT || ids.length === 1) return answered;
    // A popular note used up the limit, leaving the others short
    const half = Math.ceil(ids.length / 2);
    const answers = await Promise.all([ids.slice(0, half), ids.slice(half)].map(part => count(ask, part)));
    return answers.every(Boolean);
  };
  const events = await gather(pool, async ask =>
    (await Promise.all(chunk(missing, IDS_PER_REQUEST).map(ids => count(ask, ids)))).some(Boolean), known);
  const tally = tallyEngagement(events);
  missing.forEach(id => cache.set(id, tally.get(id) ?? noEngagement()));
}

const zapAddressOf = (pubkey: string) => getZapAddress({ pubkey, nip05: getMetadataFromCache(pubkey)?.nip05 });

/** Asks authors' wallet services about large zaps, so that fake ones can't put a note on top. */
async function checkLargeZaps(pool: SimplePool, notes: Event[], cache: Map<string, Engagement>): Promise<void> {
  const claims = notes.map(note => ({ author: noteAuthor(note), zaps: [...cache.get(subjectId(note))?.receipts.values() ?? []] }));
  const getDoubtful = () => claims
    .map(({ author, zaps }) => ({ address: zapAddressOf(author), author, doubt: sumSats(zaps) - sumSats(believableZaps(zaps, zapAddressOf(author))) }))
    .filter(({ doubt }) => doubt > 0)
    .sort((a, b) => b.doubt - a.doubt);
  const check = async () => {
    await loadMetadata(pool, getDoubtful().map(({ author }) => author));
    // Asking about one person usually settles it for everyone with the same service
    const services = new Map(getDoubtful().map(({ address }) => [address.split('@')[1], address] as const).reverse());
    await Promise.all([...services.values()].filter(Boolean).slice(-MAX_ZAP_CHECKS).map(checkSigner));
    const left = new Set(getDoubtful().map(({ address }) => address).filter(Boolean));
    await Promise.all([...left].slice(0, MAX_ZAP_CHECKS).map(checkSigner));
  };
  await Promise.race([check(), new Promise(resolve => setTimeout(resolve, ZAP_CHECK_TIME_LIMIT))]);
}

/** Ranks the most promising notes in a time window. Pass the same cache again to re-rank without asking the relays twice. */
export async function rankWindow(
  pool: SimplePool, { window, likes }: { window: Event[]; likes: Event[] }, algorithm: AlgorithmSettings, following: string[], cache: Map<string, Engagement>,
  limit = MAX_CANDIDATES
): Promise<RankedNote[]> {
  const mutedPeople = getMutes();
  const notes = eligibleNotes(window, algorithm, mutedPeople);
  const postCounts = new Map<string, number>();
  window.filter(event => event.kind !== 5).forEach(({ pubkey }) => postCounts.set(pubkey, (postCounts.get(pubkey) ?? 0) + 1));
  const context = { engagement: cache, following: new Set(following), mutedPeople, postCounts, getZapAddress: zapAddressOf, now: Math.floor(Date.now() / 1000) };
  if (!needsEngagement(algorithm)) return rankNotes(notes, algorithm, context);

  const known = [...window, ...likes];
  const roughly = { ...context, engagement: tallyEngagement(known) };
  const candidates = pickCandidates(notes, algorithm, roughly, limit);
  try {
    await loadEngagement(pool, candidates, cache, known);
    if (algorithm.zapAmounts && algorithm.weights.zaps > 0) await checkLargeZaps(pool, candidates, cache);
  } catch (error) {
    console.warn('Ranking without everyone\'s responses:', error);
    return rankNotes(candidates, algorithm, roughly);
  }
  return rankNotes(candidates, algorithm, context);
}

const toExtended = (event: Event, related: Partial<ExtendedEvent> = {}): ExtendedEvent =>
  ({ ...event, deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null, ...related });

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
