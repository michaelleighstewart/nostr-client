import { Event, SimplePool } from 'nostr-tools';
import { getMetadataFromCache, normalizeMetadata } from './cachingUtils';
import { RELAYS } from './constants';
import { createFirehoseFilter, isFromBot } from './firehoseFilter';
import { Metadata } from './interfaces';
import { getMutes } from './mutes';
import { areRelaysAnswering, queryFast } from './relayPool';

/** Older notes to begin with, so there's something to see at once */
const BACKLOG = 150;
/** Notes on the page. The oldest make way, so it can be left running. */
const MAX_SHOWN = 100;
const MAX_QUEUED = 200;
/** Notes come in bursts, so they're let out at a steady pace */
const PACE = 700;
/** With more than this waiting, several come out at a time to catch up */
const COMFORTABLE_QUEUE = 10;
const PROFILE_INTERVAL = 300;
/** How long a note waits for its author's profile, which can show that it's from a bot */
const MAX_WAIT = 2500;
const RECONNECT_DELAY = 5000;
/** Leaves room for clocks that are a little off */
const MAX_AHEAD = 60;
/** Older notes get passed around again, which doesn't make them new */
const MAX_AGE = 60 * 60;

export interface FirehoseState {
  notes: Event[];
  /** Notes held back while paused */
  waiting: number;
  metadata: Record<string, Metadata>;
  /** Relays that are sending notes */
  connected: number;
}

/** Doesn't save what it finds, as thousands of strangers would crowd out the profiles that matter. */
async function lookUpProfiles(pool: SimplePool, people: string[], onFound: (found: Record<string, Metadata>) => void): Promise<void> {
  const found: Record<string, Metadata> = {};
  const dates: Record<string, number> = {};
  const unknown = people.filter(pubkey => {
    const cached = getMetadataFromCache(pubkey);
    if (cached) found[pubkey] = cached;
    return !cached;
  });
  onFound(found);
  if (unknown.length === 0) return;
  await queryFast(pool, { kinds: [0], authors: unknown }, () => Object.keys(found).length === people.length, events => {
    events.forEach(({ pubkey, content, created_at }) => {
      // Relays can have different versions
      if (created_at <= (dates[pubkey] ?? 0)) return;
      try {
        found[pubkey] = normalizeMetadata(JSON.parse(content));
        dates[pubkey] = created_at;
      } catch { /* malformed profile */ }
    });
    onFound(found);
  });
}

interface Waiting {
  event: Event;
  since: number;
}

/** Every public note as it's posted, less the junk. */
export class Firehose {
  state: FirehoseState = { notes: [], waiting: 0, metadata: {}, connected: 0 };
  private listeners = new Set<() => void>();
  private accept = createFirehoseFilter();
  private queue: Waiting[] = [];
  private paused = false;
  private live = new Set<string>();
  private wantedProfiles = new Set<string>();
  private askedProfiles = new Set<string>();
  /** Everyone whose lookup has finished, with null for those without a profile */
  private profiles = new Map<string, Metadata | null>();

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
    if (!paused && this.state.waiting > 0) this.show(this.takeReady());
  }

  private setLive(relay: string, live: boolean) {
    if (this.live.has(relay) === live) return;
    if (live) this.live.add(relay);
    else this.live.delete(relay);
    this.set({ connected: this.live.size });
  }

  private receive(event: Event) {
    const age = Date.now() / 1000 - event.created_at;
    if (age < -MAX_AHEAD || age > MAX_AGE || getMutes().has(event.pubkey) || !this.accept(event)) return;
    if (this.isUnwanted(event)) return;
    this.queue.push({ event, since: Date.now() });
    if (this.queue.length > MAX_QUEUED) this.queue.shift();
    if (!this.askedProfiles.has(event.pubkey)) this.wantedProfiles.add(event.pubkey);
  }

  /** Only once their profile has been looked up, as until then nothing is known about them. */
  private isUnwanted(event: Event) {
    const profile = this.profiles.get(event.pubkey);
    return profile !== undefined && isFromBot(event, profile);
  }

  private isReady = ({ event, since }: Waiting) => this.profiles.has(event.pubkey) || Date.now() - since > MAX_WAIT;

  /** Takes notes that can be shown out of the queue, oldest first. */
  private takeReady(count = Infinity): Event[] {
    const taken = this.queue.filter(this.isReady).sort((a, b) => a.event.created_at - b.event.created_at).slice(0, count);
    this.queue = this.queue.filter(waiting => !taken.includes(waiting));
    return taken.map(({ event }) => event);
  }

  private release() {
    const ready = this.queue.filter(this.isReady).length;
    if (this.paused) {
      if (this.state.waiting !== ready) this.set({ waiting: ready });
      return;
    }
    if (ready === 0) return;
    // The first notes fill the page straight away
    this.show(this.takeReady(this.state.notes.length === 0 ? ready : Math.ceil(ready / COMFORTABLE_QUEUE)));
  }

  private show(oldestFirst: Event[]) {
    const notes = [...oldestFirst.reverse(), ...this.state.notes].slice(0, MAX_SHOWN);
    const people = new Set([...notes, ...this.queue.map(({ event }) => event)].map(note => note.pubkey));
    const metadata = Object.fromEntries(Object.entries(this.state.metadata).filter(([pubkey]) => people.has(pubkey)));
    // Someone who drops off the page and posts again needs looking up again. Bots are remembered, as they're sure to be back.
    this.askedProfiles.forEach(pubkey => {
      const profile = this.profiles.get(pubkey);
      if (people.has(pubkey) || profile === null || profile?.bot) return;
      this.askedProfiles.delete(pubkey);
      this.profiles.delete(pubkey);
    });
    people.forEach(pubkey => { if (!this.askedProfiles.has(pubkey)) this.wantedProfiles.add(pubkey); });
    this.set({ notes, metadata, waiting: 0 });
  }

  private loadProfiles() {
    const people = [...this.wantedProfiles];
    this.wantedProfiles.clear();
    if (people.length === 0) return;
    people.forEach(pubkey => this.askedProfiles.add(pubkey));
    lookUpProfiles(this.pool, people, found => this.learn(found))
      .then(() => {
        // Without an answer, not finding a profile means nothing
        if (!areRelaysAnswering()) return;
        this.learn(Object.fromEntries(people.filter(pubkey => !this.profiles.has(pubkey)).map(pubkey => [pubkey, null])));
      })
      .catch(error => console.warn('Could not load profiles:', error));
  }

  /** Notes from bots go, including any already on the page because the lookup was slow. */
  private learn(found: Record<string, Metadata | null>) {
    const metadata = { ...this.state.metadata };
    for (const [pubkey, profile] of Object.entries(found)) {
      this.profiles.set(pubkey, profile);
      if (profile) metadata[pubkey] = profile;
    }
    this.queue = this.queue.filter(({ event }) => !this.isUnwanted(event));
    this.set({ notes: this.state.notes.filter(note => !this.isUnwanted(note)), metadata });
  }
}
