import { Event, Filter, SimplePool } from 'nostr-tools';
import { isReply } from './algoUtils';
import { RELAYS } from './constants';
import { Feed } from './feed';
import { createFirehoseFilter, isJunk } from './firehoseFilter';
import { ExtendedEvent, Metadata } from './interfaces';
import { loadMetadata } from './metadataLoader';
import { getFollowedPubkeys } from './profileUtils';
import { getPublicFeed, getPublicFeedUpdate } from './publicFeed';
import { fetchLatest, isStruggling, queryRelay } from './relayPool';

/** Hashtags are open to anyone, and mostly used by bots, so notes from people somebody vouches for come first. */
export type TopicSource = 'known' | 'everyone';

const PAGE = 50;
/** Relays refuse filters much larger than this */
const AUTHORS_PER_REQUEST = 1000;
/** Keep looking until this many turn up, as most of what strangers post is left out */
const WORTH_SHOWING = 8;
const MAX_PAGES = 5;
/** How long to wait for slower relays once there's a full page */
const GRACE = 1500;
const LIST_WAIT = 4000;
const POLL_INTERVAL = 30 * 1000;
/** Notes can take a while to reach a relay */
const OVERLAP = 5 * 60;

export interface TopicState {
  notes: ExtendedEvent[];
  /** Newer notes, held back while the reader is further down */
  pending: ExtendedEvent[];
  metadata: Record<string, Metadata>;
  status: 'loading' | 'ready' | 'failed';
  loadingMore: boolean;
  ended: boolean;
}

interface Answer {
  events: Event[];
  /** Relays cut their answers short, so older notes than this may be missing. Null if that's all of them. */
  completeSince: number | null;
  answered: boolean;
}

/**
 * Asks every relay. Once one has a full page, slow ones don't hold it up. Before that they're waited for,
 * as they may have far more. Meanwhile, `onSome` gets what has been found so far.
 */
function ask(pool: SimplePool, filters: Filter[], onSome?: (events: Event[]) => void): Promise<Answer> {
  return new Promise(resolve => {
    const events = new Map<string, Event>();
    let completeSince: number | null = null;
    let answered = false;
    const left = new Set(RELAYS);
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      finished = true;
      resolve({ events: [...events.values()], completeSince, answered });
    };
    RELAYS.forEach(relay => Promise.all(filters.map(filter => queryRelay(pool, relay, filter))).then(answers => {
      if (finished) return;
      for (const answer of answers) {
        answer.events.forEach(event => events.set(event.id, event));
        if (answer.events.length >= PAGE) {
          completeSince = Math.max(completeSince ?? 0, Math.min(...answer.events.map(event => event.created_at)));
        }
        answered ||= answer.answered;
      }
      left.delete(relay);
      if (left.size === 0 || (answered && [...left].every(isStruggling))) finish();
      else if (completeSince !== null) timer ??= setTimeout(finish, GRACE);
      else if (events.size > 0) onSome?.([...events.values()]);
    }));
  });
}

const now = () => Math.floor(Date.now() / 1000);
type Dated = Pick<Event, 'created_at'>;
const newestFirst = (a: Dated, b: Dated) => b.created_at - a.created_at;
const toNote = (event: Event): ExtendedEvent => ({ ...event, deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null });

/** Notes with a hashtag, newest first. */
export class TopicFeed {
  /** Where the reader was, for coming back to */
  anchor: Feed['anchor'] = null;
  private state: TopicState = { notes: [], pending: [], metadata: {}, status: 'loading', loadingMore: false, ended: false };
  private listeners = new Set<() => void>();
  private seen = new Set<string>();
  private accept = createFirehoseFilter();
  private people: { authors: string[]; vetted: Set<string> } | null = null;
  private until: number | undefined;
  private checkedAt = 0;
  private busy = false;
  private atTop = () => true;

  constructor(private pool: SimplePool, private topic: string, private source: TopicSource, private viewer: string | null) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getState = () => this.state;

  private update(change: Partial<TopicState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }

  /** Keeps it up to date until the returned function is called. */
  open(atTop: () => boolean): () => void {
    this.atTop = atTop;
    if (this.state.status !== 'ready') this.loadMore();
    const check = () => {
      if (document.hidden) return;
      if (this.state.status === 'failed') this.loadMore();
      else this.loadNew();
    };
    const timer = setInterval(check, POLL_INTERVAL);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }

  loadMore = async () => {
    if (this.busy || this.state.ended) return;
    this.busy = true;
    this.update(this.state.status === 'ready' ? { loadingMore: true } : { status: 'loading' });
    let found = 0;
    let ended = false;
    let answered = true;
    this.checkedAt ||= now();
    for (let page = 0; page < MAX_PAGES && found < WORTH_SHOWING && !ended; page++) {
      const show = (events: Event[]) => {
        const added = this.choose(events);
        found += added.length;
        if (added.length === 0) return;
        this.update({ notes: [...this.state.notes, ...added].sort(newestFirst) });
        this.loadNames(added);
      };
      const answer = await ask(this.pool, await this.filters({ until: this.until }), show);
      answered = answer.answered;
      if (!answered) break;
      const { completeSince } = answer;
      show(answer.events.filter(event => completeSince === null || event.created_at >= completeSince));
      ended = completeSince === null;
      // Asking for the same moment again would get the same answer
      if (completeSince !== null) this.until = completeSince === this.until ? completeSince - 1 : completeSince;
    }
    this.busy = false;
    // Going back further would mostly find more of the same, such as spam that's left out
    if (answered && found === 0) ended = true;
    const nothing = !answered && this.state.notes.length === 0;
    this.update({ status: nothing ? 'failed' : 'ready', loadingMore: false, ended });
  };

  reveal = () => {
    this.update({ notes: [...this.state.pending, ...this.state.notes].sort(newestFirst), pending: [] });
  };

  private async loadNew() {
    if (this.busy || this.state.status !== 'ready') return;
    this.busy = true;
    const startedAt = now();
    const { events, answered } = await ask(this.pool, await this.filters({ since: this.checkedAt - OVERLAP }));
    if (answered) this.checkedAt = startedAt;
    const added = this.choose(events);
    this.busy = false;
    if (added.length === 0) return;
    this.loadNames(added);
    this.update({ pending: [...added, ...this.state.pending] });
    if (this.atTop()) this.reveal();
  }

  private async filters(range: { since?: number; until?: number }): Promise<Filter[]> {
    // Tags are meant to be in lower case, but not every app does that
    const lower = this.topic.toLowerCase();
    const spellings = [...new Set([lower, this.topic, lower.charAt(0).toUpperCase() + lower.slice(1)])];
    const filter: Filter = { kinds: [1], '#t': spellings, limit: PAGE, ...(range.since && { since: range.since }), ...(range.until && { until: range.until }) };
    if (this.source === 'everyone') return [filter];
    const { authors } = this.people ??= await this.findPeople();
    return Array.from({ length: Math.ceil(authors.length / AUTHORS_PER_REQUEST) }, (_, i) =>
      ({ ...filter, authors: authors.slice(i * AUTHORS_PER_REQUEST, (i + 1) * AUTHORS_PER_REQUEST) }));
  }

  /** People in the public feed, and those the user follows. */
  private async findPeople() {
    const follows = this.viewer ? fetchLatest(this.pool, { kinds: [3], authors: [this.viewer] }).then(getFollowedPubkeys) : [];
    let people = await getPublicFeed(this.pool);
    // On a first visit there's only a short list to start with, too few for most topics
    const longer = getPublicFeedUpdate()?.catch(() => null);
    if (longer) people = await Promise.race([longer, new Promise<null>(resolve => setTimeout(() => resolve(null), LIST_WAIT))]) ?? people;
    const vetted = new Set([...people.trusted, ...await follows, ...(this.viewer ? [this.viewer] : [])]);
    return { authors: [...new Set([...vetted, ...people.others])], vetted };
  }

  private choose(events: Event[]): ExtendedEvent[] {
    return events
      .filter(event => !this.seen.has(event.id))
      .sort(newestFirst)
      .filter(event => {
        this.seen.add(event.id);
        // Out of context, and some set a date in the future to stay on top
        if (isReply(event.tags) || event.created_at > now() + 60) return false;
        if (this.source === 'everyone') return this.accept(event);
        return this.people?.vetted.has(event.pubkey) || !isJunk(event);
      })
      .map(toNote);
  }

  private async loadNames(notes: ExtendedEvent[]) {
    if (notes.length === 0) return;
    const loaded = await loadMetadata(this.pool, [...new Set(notes.map(note => note.pubkey))]);
    this.update({ metadata: { ...this.state.metadata, ...loaded } });
  }
}

const REMEMBERED = 5;
const feeds = new Map<string, TopicFeed>();

/** The one from before when going back to it, so that the reader can carry on where they were. */
export function getTopicFeed(pool: SimplePool, topic: string, source: TopicSource, viewer: string | null, startAfresh: boolean): TopicFeed {
  const key = JSON.stringify([topic.toLowerCase(), source, viewer]);
  const existing = feeds.get(key);
  if (existing && !startAfresh) return existing;
  const feed = new TopicFeed(pool, topic, source, viewer);
  feeds.delete(key);
  feeds.set(key, feed);
  if (feeds.size > REMEMBERED) feeds.delete(feeds.keys().next().value!);
  return feed;
}
