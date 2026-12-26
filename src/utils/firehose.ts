import { Event, SimplePool } from 'nostr-tools';
import { getMetadataFromCache, normalizeMetadata } from './cachingUtils';
import { RELAYS } from './constants';
import { createFirehoseFilter } from './firehoseFilter';
import { Metadata } from './interfaces';
import { getMutes } from './mutes';
import { queryFast } from './relayPool';

/** Older notes to begin with, so there's something to see at once */
const BACKLOG = 40;
/** Notes on the page. The oldest make way, so it can be left running. */
const MAX_SHOWN = 100;
const MAX_QUEUED = 200;
/** Notes come in bursts, so they're let out at a steady pace */
const PACE = 700;
/** With more than this waiting, several come out at a time to catch up */
const COMFORTABLE_QUEUE = 10;
const PROFILE_INTERVAL = 1500;
const RECONNECT_DELAY = 5000;
/** Leaves room for clocks that are a little off */
const MAX_AHEAD = 60;

export interface FirehoseState {
  notes: Event[];
  /** Notes held back while paused */
  waiting: number;
  metadata: Record<string, Metadata>;
  /** Relays that are sending notes */
  connected: number;
}

/** Doesn't save what it finds, as thousands of strangers would crowd out the profiles that matter. */
async function lookUpProfiles(pool: SimplePool, people: string[]): Promise<Record<string, Metadata>> {
  const found: Record<string, Metadata> = {};
  const unknown = people.filter(pubkey => {
    const cached = getMetadataFromCache(pubkey);
    if (cached) found[pubkey] = cached;
    return !cached;
  });
  if (unknown.length === 0) return found;
  const events = await queryFast(pool, { kinds: [0], authors: unknown });
  // Oldest first, so the newest version is the one that's kept
  events.sort((a, b) => a.created_at - b.created_at).forEach(({ pubkey, content }) => {
    try {
      found[pubkey] = normalizeMetadata(JSON.parse(content));
    } catch { /* malformed profile */ }
  });
  return found;
}

/** Every public note as it's posted, less the junk. */
export class Firehose {
  state: FirehoseState = { notes: [], waiting: 0, metadata: {}, connected: 0 };
  private listeners = new Set<() => void>();
  private accept = createFirehoseFilter();
  /** Oldest first */
  private queue: Event[] = [];
  private paused = false;
  private live = new Set<string>();
  private wantedProfiles = new Set<string>();
  private askedProfiles = new Set<string>();

  constructor(private pool: SimplePool) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getState = () => this.state;

  private set(change: Partial<FirehoseState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }

  /** Connects, until the returned function is called. */
  open(): () => void {
    let stopped = false;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const subs = new Map<string, ReturnType<SimplePool['subscribeMany']>>();

    // One at a time, so each relay can drop out and come back without the others
    const connect = (relay: string) => {
      subs.set(relay, this.pool.subscribeMany([relay], [{ kinds: [1], limit: BACKLOG }], {
        onevent: event => {
          if (stopped) return;
          this.setLive(relay, true);
          this.receive(event);
        },
        onclose: () => {
          if (stopped) return;
          this.setLive(relay, false);
          timers.set(relay, setTimeout(() => connect(relay), RECONNECT_DELAY));
        }
      }));
    };
    RELAYS.forEach(connect);
    const pace = setInterval(() => this.release(), PACE);
    const profiles = setInterval(() => this.loadProfiles(), PROFILE_INTERVAL);

    return () => {
      stopped = true;
      clearInterval(pace);
      clearInterval(profiles);
      timers.forEach(clearTimeout);
      subs.forEach(sub => sub.close());
      this.live.clear();
      this.set({ connected: 0 });
    };
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (!paused && this.state.waiting > 0) this.show(this.queue.splice(0));
  }

  private setLive(relay: string, live: boolean) {
    if (this.live.has(relay) === live) return;
    if (live) this.live.add(relay);
    else this.live.delete(relay);
    this.set({ connected: this.live.size });
  }

  private receive(event: Event) {
    if (event.created_at > Date.now() / 1000 + MAX_AHEAD || getMutes().has(event.pubkey) || !this.accept(event)) return;
    this.queue.push(event);
    if (this.queue.length > MAX_QUEUED) this.queue.shift();
    if (!this.askedProfiles.has(event.pubkey)) this.wantedProfiles.add(event.pubkey);
  }

  private release() {
    if (this.paused) {
      if (this.state.waiting !== this.queue.length) this.set({ waiting: this.queue.length });
      return;
    }
    if (this.queue.length === 0) return;
    // The first notes fill the page straight away
    const count = this.state.notes.length === 0 ? this.queue.length : Math.ceil(this.queue.length / COMFORTABLE_QUEUE);
    this.queue.sort((a, b) => a.created_at - b.created_at);
    this.show(this.queue.splice(0, count));
  }

  private show(oldestFirst: Event[]) {
    const notes = [...oldestFirst.reverse(), ...this.state.notes].slice(0, MAX_SHOWN);
    const people = new Set(notes.map(note => note.pubkey));
    const metadata = Object.fromEntries(Object.entries(this.state.metadata).filter(([pubkey]) => people.has(pubkey)));
    // Someone who drops off the page and posts again needs looking up again
    this.askedProfiles.forEach(pubkey => { if (!people.has(pubkey)) this.askedProfiles.delete(pubkey); });
    people.forEach(pubkey => { if (!this.askedProfiles.has(pubkey)) this.wantedProfiles.add(pubkey); });
    this.set({ notes, metadata, waiting: 0 });
  }

  private loadProfiles() {
    const people = [...this.wantedProfiles];
    this.wantedProfiles.clear();
    if (people.length === 0) return;
    people.forEach(pubkey => this.askedProfiles.add(pubkey));
    lookUpProfiles(this.pool, people)
      .then(loaded => this.set({ metadata: { ...this.state.metadata, ...loaded } }))
      .catch(error => console.warn('Could not load profiles:', error));
  }
}
