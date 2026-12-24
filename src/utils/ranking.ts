import { Event } from 'nostr-tools';
import { isReply } from './algoUtils';
import { AlgorithmSettings } from './algoStorage';
import { isMachineData } from './noteUtils';
import { topicMatcher } from './topics';

/** People who responded to a note, by how. Counting people rather than events blunts spam. */
export interface Engagement {
  replies: Set<string>;
  reposts: Set<string>;
  likes: Set<string>;
  zaps: Set<string>;
}

export interface RankedNote {
  event: Event;
  score: number;
  reasons: string[];
}

const HOUR = 3600;
/** Hours for a note to lose half its score, by recency weight */
const HALF_LIFE = [Infinity, 24, 8, 3];

/** How many times higher a note about a boosted topic scores */
const BOOST = 2.5;

/** Whether the feed is worked out from a whole time window, rather than loaded a page at a time. */
export function isRanked(algorithm: AlgorithmSettings): boolean {
  return algorithm.maxPerPerson > 0 || algorithm.mute.length > 0 || !isNewestFirst(algorithm);
}

/** Whether nothing changes the order from newest first. */
export function isNewestFirst({ weights, boost }: AlgorithmSettings): boolean {
  return boost.length === 0 && weights.quiet === 0 && !needsEngagement({ weights });
}

export function needsEngagement({ weights }: Pick<AlgorithmSettings, 'weights'>): boolean {
  return weights.network + weights.replies + weights.reposts + weights.likes + weights.zaps > 0;
}

/** The note a repost is of, or the note itself. */
export function subjectId(event: Event): string {
  return (event.kind === 6 && event.tags.find(tag => tag[0] === 'e')?.[1]) || event.id;
}

/** Notes of the kinds the algorithm includes, without deleted, unreadable, muted or repeated ones. */
export function eligibleNotes(events: Event[], algorithm: AlgorithmSettings): Event[] {
  const deleted = new Set(events.filter(e => e.kind === 5)
    .flatMap(e => e.tags.filter(tag => tag[0] === 'e').map(tag => `${e.pubkey}:${tag[1]}`)));
  const mutedTopics = topicMatcher(algorithm.mute);
  const included = events.filter(event => {
    if (deleted.has(`${event.pubkey}:${event.id}`)) return false;
    if (event.kind === 6) return algorithm.byoReposts && mutedTopics(event).length === 0;
    if (event.kind !== 1 || !event.content.trim() || isMachineData(event.content)) return false;
    return (isReply(event.tags) ? algorithm.byoReplies : algorithm.byoPosts) && mutedTopics(event).length === 0;
  });
  // Originals before reposts, then newest, so each note appears once and as itself when possible
  included.sort((a, b) => a.kind - b.kind || b.created_at - a.created_at);
  const seen = new Set<string>();
  return included.filter(event => {
    const id = subjectId(event);
    return !seen.has(id) && seen.add(id);
  });
}

/**
 * Loading engagement for every note is too slow, so take everyone's newest note,
 * then everyone's second newest, and so on. Busy posters can't use up the limit.
 * Notes about a boosted topic go first.
 */
export function pickCandidates(notes: Event[], limit: number, boost: string[] = []): Event[] {
  if (boost.length > 0) {
    const boostedTopics = topicMatcher(boost);
    const boosted = new Set(notes.filter(note => boostedTopics(note).length > 0));
    const first = pickCandidates([...boosted], limit);
    return [...first, ...pickCandidates(notes.filter(note => !boosted.has(note)), limit - first.length)];
  }
  const turns: Event[][] = [];
  const taken = new Map<string, number>();
  for (const note of [...notes].sort((a, b) => b.created_at - a.created_at)) {
    const turn = taken.get(note.pubkey) ?? 0;
    taken.set(note.pubkey, turn + 1);
    (turns[turn] ??= []).push(note);
  }
  return turns.flat().slice(0, limit);
}

/** The person behind a zap; the zap event itself is signed by their wallet provider. */
function zapSender(event: Event): string | null {
  try {
    return JSON.parse(event.tags.find(tag => tag[0] === 'description')?.[1] ?? '').pubkey ?? null;
  } catch {
    return null;
  }
}

export function tallyEngagement(events: Event[]): Map<string, Engagement> {
  const result = new Map<string, Engagement>();
  const add = (id: string | undefined, type: keyof Engagement, person: string | null) => {
    if (!id || !person) return;
    let entry = result.get(id);
    if (!entry) result.set(id, entry = { replies: new Set(), reposts: new Set(), likes: new Set(), zaps: new Set() });
    entry[type].add(person);
  };
  for (const event of events) {
    const ids = event.tags.filter(tag => tag[0] === 'e' && tag[3] !== 'mention').map(tag => tag[1]);
    if (event.kind === 1) new Set(ids).forEach(id => add(id, 'replies', event.pubkey));
    else if (event.kind === 6) add(ids[0], 'reposts', event.pubkey);
    // NIP-25: the last e tag is the note reacted to, and "-" is a dislike
    else if (event.kind === 7 && event.content !== '-') add(ids[ids.length - 1], 'likes', event.pubkey);
    else if (event.kind === 9735) add(ids[0], 'zaps', zapSender(event));
  }
  return result;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface RankingContext {
  engagement: Map<string, Engagement>;
  following: Set<string>;
  /** Notes each person posted in the time window */
  postCounts: Map<string, number>;
  now: number;
}

export function rankNotes(notes: Event[], algorithm: AlgorithmSettings, context: RankingContext): RankedNote[] {
  const { weights, maxPerPerson } = algorithm;
  const newestFirst = isNewestFirst(algorithm);
  const boostedTopics = topicMatcher(algorithm.boost);

  const ranked = notes.map((event): RankedNote => {
    if (newestFirst) return { event, score: event.created_at, reasons: [] };

    const entry = context.engagement.get(subjectId(event));
    // Responding to your own note doesn't count
    const people = (type: keyof Engagement) => [...entry?.[type] ?? []].filter(p => p !== event.pubkey);
    const replies = people('replies');
    const reposts = people('reposts');
    const likes = people('likes');
    const zaps = people('zaps');
    const network = new Set([...replies, ...reposts, ...likes, ...zaps].filter(p => context.following.has(p)));
    const posted = context.postCounts.get(event.pubkey) ?? 1;

    // Logarithms, so the hundredth like matters far less than the first
    const parts = [
      { value: weights.network * 1.5 * Math.log2(1 + network.size), reason: `${count(network.size, 'person', 'people')} you follow responded` },
      { value: weights.replies * Math.log2(1 + replies.length), reason: count(replies.length, 'person', 'people') + ' replied' },
      { value: weights.reposts * Math.log2(1 + reposts.length), reason: count(reposts.length, 'repost') },
      { value: weights.zaps * Math.log2(1 + zaps.length), reason: `Zapped by ${count(zaps.length, 'person', 'people')}` },
      { value: weights.likes * 0.5 * Math.log2(1 + likes.length), reason: count(likes.length, 'like') },
      { value: weights.quiet * 2 / posted, reason: posted <= 2 ? "Doesn't post often" : '' },
    ];
    const ageHours = Math.max(0, context.now - event.created_at) / HOUR;
    const topics = boostedTopics(event);
    const score = (topics.length > 0 ? BOOST : 1) * (1 + parts.reduce((sum, part) => sum + part.value, 0)) * 0.5 ** (ageHours / HALF_LIFE[weights.recency]);
    const reasons = parts.filter(part => part.value > 0 && part.reason).sort((a, b) => b.value - a.value).map(part => part.reason);
    if (topics.length > 0) reasons.unshift(`About ${topics.join(', ')}`);
    return { event, score, reasons };
  });

  ranked.sort((a, b) => b.score - a.score || b.event.created_at - a.event.created_at);
  if (!maxPerPerson) return ranked;
  const shown = new Map<string, number>();
  return ranked.filter(({ event }) => {
    const already = shown.get(event.pubkey) ?? 0;
    shown.set(event.pubkey, already + 1);
    return already < maxPerPerson;
  });
}
