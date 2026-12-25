import { Event, SimplePool } from 'nostr-tools';
import { AlgorithmSettings, getAlgorithms } from './algoStorage';
import { pullAlgorithms } from './algoSync';
import { FeedSource, getFeedSource, isReply } from './algoUtils';
import { cacheNotes, getCachedNotes, readJson, safeSetItem } from './cachingUtils';
import { RELAYS } from './constants';
import { AUTHORS_PER_REQUEST, FeedLoader, Page } from './feedLoader';
import { ExtendedEvent, Metadata } from './interfaces';
import { loadMetadata } from './metadataLoader';
import { isMachineData } from './noteUtils';
import { getFollowedPubkeys, getUserPublicKey } from './profileUtils';
import { getPublicFeedAuthors } from './publicFeed';
import { FIRST_CANDIDATES, attachRelated, fetchActivity, rankWindow, takeNotes } from './rankedFeed';
import { RankedNote, isRanked, needsEngagement, subjectId } from './ranking';
import { areRelaysAnswering, fetchLatest, queryFast, queryRelay } from './relayPool';

const PAGE_SIZE = 20;
const POLL_INTERVAL = 30 * 1000;
/** Notes can reach relays late, so each check looks back a little further than the last one */
const POLL_OVERLAP = 2 * 60;
const POLL_LIMIT = 100;
const RETRY_DELAY = 5000;
/** Coming back to the feed after this long starts from the newest notes */
const RESTART_AFTER = 30 * 60 * 1000;
const FOLLOWING_CACHE_KEY = 'feed_following';

export interface Viewer {
  pool: SimplePool;
  isLoggedIn: boolean;
  nostrExists: boolean;
  keyValue: string;
}

export interface FeedState {
  notes: ExtendedEvent[];
  /** New notes held back so they don't move what's being read */
  pending: ExtendedEvent[];
  status: 'loading' | 'ready' | 'failed';
  loadingMore: boolean;
  /** Loading more brought nothing, so it waits to be asked again */
  stalled: boolean;
  ended: boolean;
  pubkey: string | null;
  algorithm: AlgorithmSettings | null;
  algorithms: AlgorithmSettings[];
  following: Set<string>;
  /** Second-degree people, and who connects them to the user */
  connections: Map<string, string>;
  /** The user follows nobody, so this is the public feed */
  isPublic: boolean;
  /** Why ranked notes are where they are */
  reasons: Map<string, string[]>;
  metadata: Record<string, Metadata>;
  /** A newer version of an algorithm, changed from the feed and not yet used by it */
  tuned: AlgorithmSettings | null;
}

/** What the page tells the feed about what is on screen. */
export interface FeedView {
  atTop: () => boolean;
  /** When the lowest note on screen was posted, or null if there are none */
  readDownTo: () => number | null;
}

type ReadyPage = Page & { notes: ExtendedEvent[] };

const byNewest = (a: ExtendedEvent, b: ExtendedEvent) => b.created_at - a.created_at;

const chunk = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** The home feed. Outlives the page, so going back to it is instant and in the same place. */
export class Feed {
  state: FeedState = {
    notes: [], pending: [], status: 'loading', loadingMore: false, stalled: false, ended: false, pubkey: null,
    algorithm: null, algorithms: [], following: new Set(), connections: new Map(), isPublic: false,
    reasons: new Map(), metadata: {}, tuned: null
  };
  /** The note at the top of the screen and how far down it was, for coming back */
  anchor: { id: string; top: number } | null = null;

  private listeners = new Set<() => void>();
  private view: FeedView | null = null;
  private loader: FeedLoader | null = null;
  /** The page after the ones shown, fetched early so scrolling doesn't have to wait for it */
  private upcoming: Promise<ReadyPage> | null = null;
  private ranked: RankedNote[] = [];
  /** Set while the notes further down a ranked feed are still being worked out */
  private ranking: Promise<void> | null = null;
  private source: FeedSource | null = null;
  /** Goes up with each load, so results for a feed the user has left are dropped */
  private loadId = 0;
  private through = Infinity;
  private started = false;
  private closedAt = 0;
  private polledAt = 0;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private deleted = new Set<string>();

  constructor(private viewer: Viewer) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getState = () => this.state;

  private set(change: Partial<FeedState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }

  // ---- Showing and hiding the page

  /** Can be called before the page is ready, to get ahead. */
  start() {
    if (this.started) return;
    this.started = true;
    this.closedAt = Date.now();
    this.load();
  }

  open(view: FeedView): () => void {
    this.view = view;
    if (!this.started) {
      this.start();
    } else if (this.state.status !== 'loading') {
      this.set({ algorithms: this.state.pubkey ? getAlgorithms(this.state.pubkey) : [] });
      const { algorithm, algorithms, status } = this.state;
      const saved = algorithms.find(a => a.algoId === algorithm?.algoId) ?? null;
      const { tuned } = this.state;
      // Changes made from the feed itself wait until the reader asks, so they don't lose their place
      const expected = tuned && tuned.algoId === algorithm?.algoId ? tuned : algorithm;
      const edited = algorithm && saved?.updatedAt !== expected?.updatedAt;
      if (edited) this.select(saved);
      else if (status === 'failed' || Date.now() - this.closedAt > RESTART_AFTER) this.load(algorithm);
      else this.poll();
      // Following someone should bring in their notes
      if (this.state.pubkey) this.getFollowing(this.state.pubkey);
    }
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    return () => {
      this.view = null;
      this.closedAt = Date.now();
      clearTimeout(this.pollTimer);
      clearTimeout(this.retryTimer);
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    };
  }

  private onVisibilityChange = () => {
    if (document.hidden) clearTimeout(this.pollTimer);
    else this.poll();
  };

  // ---- Loading

  /** Switches to another algorithm, or to the following feed with null. */
  select(algorithm: AlgorithmSettings | null) {
    this.set({ notes: [], pending: [], ended: false });
    this.anchor = null;
    this.load(algorithm);
  }

  /** Shows an algorithm that was just made or changed on another page. */
  use(algorithm: AlgorithmSettings) {
    this.started = true;
    this.closedAt = Date.now();
    if (this.state.pubkey) this.set({ algorithms: getAlgorithms(this.state.pubkey) });
    this.select(algorithm);
  }

  /** Offers to start again with an algorithm the reader has just adjusted. */
  offer(algorithm: AlgorithmSettings) {
    this.set({ tuned: algorithm, algorithms: this.state.pubkey ? getAlgorithms(this.state.pubkey) : [] });
  }

  retry = () => { this.load(this.source ? this.state.algorithm : undefined); };

  private cacheKey = (algorithm: AlgorithmSettings | null) => `${this.state.pubkey ?? 'guest'}_${algorithm?.algoId ?? 'following'}`;

  /** Omit the algorithm to use the user's first one. */
  private async load(chosen?: AlgorithmSettings | null, keepSource = false) {
    const { pool, isLoggedIn, nostrExists, keyValue } = this.viewer;
    const loadId = ++this.loadId;
    const isCurrent = () => loadId === this.loadId;
    clearTimeout(this.retryTimer);
    clearTimeout(this.pollTimer);
    this.loader = null;
    this.upcoming = null;
    this.ranked = [];
    this.ranking = null;
    this.through = Infinity;
    this.set({ status: 'loading', loadingMore: false, stalled: false, ended: false, tuned: null });

    try {
      if (isLoggedIn && !this.state.pubkey) {
        // The user can refuse to share their key with the site, which leaves the public feed
        const pubkey = await getUserPublicKey(nostrExists, keyValue).catch(() => null);
        if (!isCurrent()) return;
        if (pubkey) {
          this.set({ pubkey, algorithms: getAlgorithms(pubkey) });
          this.pullAlgorithms(pubkey);
        }
      }
      const { pubkey } = this.state;
      const algorithm = pubkey ? (chosen === undefined ? this.state.algorithms[0] ?? null : chosen) : null;
      const ranked = !!algorithm && isRanked(algorithm);
      this.set({ algorithm });

      if (this.state.notes.length === 0 && !ranked) {
        const cached = getCachedNotes(this.cacheKey(algorithm));
        if (cached.length > 0) {
          this.set({ notes: cached });
          this.loadProfiles(cached);
        }
      }

      if (!keepSource || !this.source) await this.findSource(algorithm, isCurrent);
      if (!isCurrent() || !this.source) return;
      const { authors } = this.source;
      const included = new Set([...authors, pubkey]);
      this.set({ notes: this.state.notes.filter(note => included.has(note.pubkey)) });

      if (ranked) {
        const following = [...this.state.following];
        const activity = await fetchActivity(pool, algorithm, authors, following);
        const engagement = new Map();
        const notes = await rankWindow(pool, activity, algorithm, following, engagement, FIRST_CANDIDATES);
        if (!isCurrent()) return;
        this.ranked = notes;
        this.set({ notes: [], pending: [] });
        await this.showRanked(algorithm, isCurrent);
        if (!isCurrent()) return;
        if (needsEngagement(algorithm)) {
          this.set({ ended: false });
          this.ranking = rankWindow(pool, activity, algorithm, following, engagement).then(all => {
            if (!isCurrent()) return;
            this.ranked = this.leaveOutShown(all, algorithm);
            this.ranking = null;
          });
        }
        this.set({ status: 'ready' });
        return;
      }

      this.polledAt = Date.now();
      this.loader = new FeedLoader(
        (relay, filter) => queryRelay(pool, relay, filter), RELAYS, chunk(authors, AUTHORS_PER_REQUEST), this.kinds(algorithm),
        event => this.belongs(event, algorithm),
        events => { this.prepare(events).then(notes => { if (isCurrent()) this.add(notes); }); });
      const hadNotes = this.state.notes.length > 0;
      await this.showNextPage(isCurrent);
      if (!isCurrent()) return;
      if (hadNotes && (this.view?.atTop() ?? true)) this.reveal();
      this.set({ status: 'ready' });
      this.schedulePoll();
    } catch (error) {
      if (!isCurrent()) return;
      console.warn('Could not load the feed:', error);
      this.set({ status: 'failed' });
      if (this.view) this.retryTimer = setTimeout(this.retry, RETRY_DELAY);
    }
  }

  private async findSource(algorithm: AlgorithmSettings | null, isCurrent: () => boolean) {
    const { pool } = this.viewer;
    const { pubkey } = this.state;
    if (!pubkey) {
      const authors = await getPublicFeedAuthors(pool);
      if (isCurrent()) this.source = { authors, connections: [], isPublic: true };
      return;
    }
    const following = await this.getFollowing(pubkey);
    const source = await getFeedSource(pool, algorithm, pubkey, following);
    if (!isCurrent()) return;
    this.source = source;
    this.set({
      following: new Set(following),
      isPublic: source.isPublic,
      connections: new Map(source.connections.map(({ pubkey, via }) => [pubkey, via]))
    });
  }

  /** Uses the follow list from last time, and starts again if it turns out to have changed. */
  private async getFollowing(pubkey: string): Promise<string[]> {
    const { pool } = this.viewer;
    const filter = { kinds: [3], authors: [pubkey] };
    const cached = readJson<{ pubkey: string; follows: string[]; at: number } | null>(FOLLOWING_CACHE_KEY, null);
    const known = cached?.pubkey === pubkey ? cached : null;
    const newest = known ? null : (await queryFast(pool, filter)).sort((a, b) => b.created_at - a.created_at)[0];
    // Otherwise an outage looks the same as following nobody
    if (!known && !newest && !areRelaysAnswering()) throw new Error('No relay could say who the user follows');
    const follows = known?.follows ?? getFollowedPubkeys(newest ?? null);

    const loadId = this.loadId;
    fetchLatest(pool, filter).then(contacts => {
      if (!contacts || contacts.created_at < (known?.at ?? 0)) return;
      const latest = getFollowedPubkeys(contacts);
      safeSetItem(FOLLOWING_CACHE_KEY, JSON.stringify({ pubkey, follows: latest, at: contacts.created_at }));
      const before = new Set(follows);
      const changed = latest.length !== before.size || latest.some(person => !before.has(person));
      if (changed && loadId === this.loadId) this.load(this.state.algorithm);
    }).catch(() => { /* carry on with the list we have */ });
    return [...new Set([pubkey, ...follows])];
  }

  /** Algorithms made on other devices join the list when they arrive. The feed on screen stays as it is. */
  private pullAlgorithms(pubkey: string) {
    const { pool, nostrExists, keyValue } = this.viewer;
    pullAlgorithms({ pool, pubkey, nostrExists, keyValue })
      .then(() => this.set({ algorithms: getAlgorithms(pubkey) }))
      .catch(error => console.warn('Could not sync algorithms:', error));
  }

  private kinds(algorithm: AlgorithmSettings | null): number[] {
    if (!this.viewer.isLoggedIn) return [1];
    return [
      ...(!algorithm || algorithm.byoPosts || algorithm.byoReplies ? [1] : []),
      ...(!algorithm || algorithm.byoReposts ? [6] : [])
    ];
  }

  private belongs(event: Event, algorithm: AlgorithmSettings | null): boolean {
    if (event.kind !== 1) return true;
    if (!event.content.trim() || isMachineData(event.content)) return false;
    return !algorithm || (isReply(event.tags) ? algorithm.byoReplies : algorithm.byoPosts);
  }

  /** Called as the end of the list comes near. */
  loadMore = async () => {
    const { status, loadingMore, ended, algorithm } = this.state;
    if (status !== 'ready' || loadingMore || ended) return;
    const loadId = this.loadId;
    const isCurrent = () => loadId === this.loadId;
    this.set({ loadingMore: true, stalled: false });
    const before = this.state.notes.length;
    try {
      if (algorithm && isRanked(algorithm)) await this.showRanked(algorithm, isCurrent);
      else await this.showNextPage(isCurrent);
    } catch (error) {
      console.warn('Could not load more notes:', error);
    }
    if (isCurrent()) this.set({ loadingMore: false, stalled: !this.state.ended && this.state.notes.length <= before });
  };

  /** Pages through until something new shows up, as notes from last time are loaded again. */
  private async showNextPage(isCurrent: () => boolean) {
    const loader = this.loader;
    if (!loader) return;
    const before = this.state.notes.length + this.state.pending.length;
    for (let tries = 0; tries < 5; tries++) {
      const page = this.upcoming ?? this.fetchPage(loader);
      this.upcoming = null;
      const { notes, through, ended } = await page;
      if (!isCurrent()) return;
      this.through = through;
      this.add(notes);
      if (ended) this.set({ ended });
      if (ended) return;
      if (this.state.notes.length + this.state.pending.length > before) {
        this.upcoming = this.fetchPage(loader);
        return;
      }
    }
  }

  private fetchPage(loader: FeedLoader): Promise<ReadyPage> {
    const page = loader.next(PAGE_SIZE).then(async next => ({ ...next, notes: await this.prepare(next.events) }));
    page.catch(() => { /* dealt with when the page is needed */ });
    return page;
  }

  /** What's left to show of a new ranking, given what is on screen from an earlier one. */
  private leaveOutShown(ranked: RankedNote[], { maxPerPerson }: AlgorithmSettings): RankedNote[] {
    const shown = new Set(this.state.notes.flatMap(note => [note.id, note.repostedEvent?.id ?? note.id]));
    const perPerson = new Map<string, number>();
    const add = (person: string) => {
      const count = (perPerson.get(person) ?? 0) + 1;
      perPerson.set(person, count);
      return count;
    };
    this.state.notes.forEach(note => add(note.pubkey));
    return ranked.filter(({ event }) =>
      !shown.has(event.id) && !shown.has(subjectId(event)) && (!maxPerPerson || add(event.pubkey) <= maxPerPerson));
  }

  private async showRanked(algorithm: AlgorithmSettings, isCurrent: () => boolean) {
    await this.ranking;
    if (!isCurrent()) return;
    const next = await takeNotes(this.viewer.pool, this.ranked, algorithm, PAGE_SIZE);
    if (!isCurrent()) return;
    const notes = next.map(({ note }) => note);
    this.set({
      notes: [...this.state.notes, ...notes],
      reasons: new Map([...this.state.reasons, ...next.map(({ note, reasons }): [string, string[]] => [note.id, reasons])]),
      ended: this.ranked.length === 0
    });
    this.loadProfiles(notes);
    this.checkDeleted(notes);
  }

  // ---- Putting notes on screen

  private prepare = (events: Event[]) => events.length > 0 ? attachRelated(this.viewer.pool, events) : Promise.resolve([]);

  /** Adds notes below what's on screen, and holds back the ones that would push it down. */
  private add(incoming: ExtendedEvent[]) {
    const { notes, pending } = this.state;
    const known = new Set([...notes, ...pending].flatMap(note => [note.id, note.repostedEvent?.id ?? note.id]));
    const fresh = [...incoming].sort(byNewest).filter(note => {
      const subject = note.repostedEvent?.id ?? note.id;
      if (this.deleted.has(note.id) || known.has(note.id) || known.has(subject)) return false;
      known.add(note.id).add(subject);
      return true;
    });
    if (fresh.length === 0) return;

    const readTo = notes.length === 0 ? Infinity : this.view?.readDownTo() ?? notes[notes.length - 1].created_at;
    const below = fresh.filter(note => note.created_at < readTo);
    const above = fresh.filter(note => note.created_at >= readTo);
    this.set({
      notes: below.length > 0 ? [...notes, ...below].sort(byNewest) : notes,
      pending: above.length > 0 ? [...pending, ...above].sort(byNewest) : pending
    });
    this.loadProfiles(fresh);
    this.checkDeleted(fresh);
    this.save();
  }

  /** Shows the notes held back. The page should then scroll to the top. */
  reveal = () => {
    const { notes, pending } = this.state;
    // Notes from last time may be separated from the new ones by some that haven't loaded yet.
    // Those are dropped, and come back in their place when the reader gets that far.
    const joined = notes.length === 0 || this.through <= notes[0].created_at;
    const kept = joined ? notes : notes.filter(note => note.created_at >= this.through);
    this.set({ notes: [...pending, ...kept].sort(byNewest), pending: [] });
    this.anchor = null;
    this.save();
  };

  /** Puts the user's own new post at the top. */
  addOwn(event: Event) {
    this.loader?.claim([event]);
    const note: ExtendedEvent = { ...event, deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null };
    this.set({ notes: [note, ...this.state.notes] });
    this.loadProfiles([note]);
    this.save();
  }

  /** Takes out a note the user has deleted. */
  remove(id: string) {
    this.deleted.add(id);
    const kept = (note: ExtendedEvent) => note.id !== id && note.repostedEvent?.id !== id;
    this.set({ notes: this.state.notes.filter(kept), pending: this.state.pending.filter(kept) });
    this.save();
  }

  private save() {
    const { algorithm, notes } = this.state;
    if (!algorithm || !isRanked(algorithm)) cacheNotes(notes, this.cacheKey(algorithm));
  }

  private loadProfiles(notes: ExtendedEvent[]) {
    const people = notes.flatMap(note =>
      [note.pubkey, note.repostedEvent?.pubkey, note.repliedEvent?.pubkey, note.rootEvent?.pubkey, this.state.connections.get(note.pubkey)]
        .filter((pubkey): pubkey is string => !!pubkey && !this.state.metadata[pubkey]));
    if (people.length === 0) return;
    loadMetadata(this.viewer.pool, people).then(loaded => this.set({ metadata: { ...this.state.metadata, ...loaded } }));
  }

  /** Some relays keep notes after their author deletes them. */
  private async checkDeleted(notes: ExtendedEvent[]) {
    const authors = new Map(notes.map(note => [note.id, note.pubkey]));
    if (authors.size === 0) return;
    const deletions = await queryFast(this.viewer.pool, { kinds: [5], '#e': [...authors.keys()], authors: [...new Set(authors.values())] });
    const removed = deletions.flatMap(event =>
      event.tags.filter(tag => tag[0] === 'e' && authors.get(tag[1]) === event.pubkey).map(tag => tag[1]));
    if (removed.length === 0) return;
    removed.forEach(id => this.deleted.add(id));
    const kept = (note: ExtendedEvent) => !this.deleted.has(note.id);
    this.set({ notes: this.state.notes.filter(kept), pending: this.state.pending.filter(kept) });
    this.save();
  }

  // ---- New notes

  private schedulePoll() {
    clearTimeout(this.pollTimer);
    if (this.view && !document.hidden) this.pollTimer = setTimeout(() => this.poll(), POLL_INTERVAL);
  }

  private async poll() {
    const { loader, source, loadId } = this;
    if (!loader || !source || this.state.status !== 'ready' || document.hidden) return;
    clearTimeout(this.pollTimer);
    const since = Math.floor(this.polledAt / 1000) - POLL_OVERLAP;
    const askedAt = Date.now();
    const kinds = this.kinds(this.state.algorithm);
    const answers = await Promise.all(chunk(source.authors, AUTHORS_PER_REQUEST).flatMap(authors => RELAYS.map(relay =>
      queryRelay(this.viewer.pool, relay, { kinds, authors, since, limit: POLL_LIMIT }))));
    if (loadId !== this.loadId) return;
    if (answers.some(({ events }) => events.length >= POLL_LIMIT)) {
      // Too much has happened to have caught all of it, so page through from now instead
      this.load(this.state.algorithm, true);
      return;
    }
    if (answers.some(({ answered }) => answered)) this.polledAt = askedAt;
    const notes = await this.prepare(loader.claim([...new Map(answers.flatMap(({ events }) => events).map(event => [event.id, event])).values()]));
    if (loadId !== this.loadId) return;
    this.add(notes);
    this.schedulePoll();
  }
}

/** For pressing Home while already there */
export function showNewest(): void {
  current?.feed.reveal();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

let current: { key: string; pool: SimplePool; feed: Feed } | null = null;

/** The feed for whoever is signed in. The same one each time, until that changes. */
export function getFeed(viewer: Viewer): Feed {
  const key = viewer.nostrExists ? 'extension' : viewer.keyValue || 'guest';
  if (current?.key !== key || current.pool !== viewer.pool) current = { key, pool: viewer.pool, feed: new Feed(viewer) };
  return current.feed;
}

/** Which algorithm the user's feed is using: null for the plain following feed, undefined if there's no feed yet. */
export function feedAlgorithm(pubkey: string): string | null | undefined {
  const state = current?.feed.state;
  if (!state || state.pubkey !== pubkey) return undefined;
  return (state.tuned ?? state.algorithm)?.algoId ?? null;
}

export const markTuned = (algorithm: AlgorithmSettings): void => current?.feed.offer(algorithm);

export const removeFromFeed = (id: string): void => current?.feed.remove(id);
