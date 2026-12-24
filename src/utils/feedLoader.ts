import { Event, Filter } from 'nostr-tools';

export interface Answer {
  events: Event[];
  /** False if the relay couldn't be reached, refused or gave up part way */
  answered: boolean;
}

type AskRelay = (relay: string, filter: Filter) => Promise<Answer>;

/** One relay's answers about one group of people */
interface Source {
  relay: string;
  authors: string[];
  /** Everything newer than this has been received */
  until: number;
  state: 'ready' | 'asking' | 'done';
  /** Too slow or failing, so the others don't wait for it */
  late: boolean;
  failures: number;
}

export interface Page {
  events: Event[];
  /** The feed is complete down to this time, in seconds */
  through: number;
  ended: boolean;
}

export const AUTHORS_PER_REQUEST = 1000;
const NOTES_PER_REQUEST = 40;
const MAX_FAILURES = 3;
const MAX_ROUNDS = 6;
/** How long to wait for slower relays once one has answered */
const GRACE = 800;

/**
 * Pages backwards through what a group of people posted, newest first.
 *
 * One relay's newest 40 notes can cover an hour and another's a whole day, so
 * notes are only handed over down to the time every relay has covered. Otherwise
 * continuing from the oldest note would skip whatever lies in between.
 */
export class FeedLoader {
  private sources: Source[];
  private waiting: Event[] = [];
  private seen = new Set<string>();
  private through = Infinity;
  private anyAnswered = false;

  constructor(
    private ask: AskRelay,
    relays: string[],
    authorGroups: string[][],
    private kinds: number[],
    private keep: (event: Event) => boolean,
    /** Notes from a slow relay that belong above ones already handed over */
    private onLate: (events: Event[]) => void,
    start = Math.floor(Date.now() / 1000) + 60
  ) {
    this.sources = authorGroups.flatMap(authors => relays.map((relay): Source =>
      ({ relay, authors, until: start, state: 'ready', late: false, failures: 0 })));
  }

  /** Returns the events not seen before that belong in the feed. */
  claim(events: Event[]): Event[] {
    return events.filter(event => {
      if (this.seen.has(event.id)) return false;
      this.seen.add(event.id);
      return this.keep(event);
    });
  }

  /** Throws if no relay has answered yet. A page can be short or empty without being the last. */
  async next(count: number): Promise<Page> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (this.finished() || this.covered().length >= count) break;
      await this.fetch(count);
      if (!this.anyAnswered) throw new Error('No relay answered');
    }
    const covered = this.covered();
    const events = covered.slice(0, count);
    const taken = new Set(events.map(event => event.id));
    this.waiting = this.waiting.filter(event => !taken.has(event.id));
    const ended = this.finished() && this.waiting.length === 0;
    const reached = ended ? 0 : events.length < covered.length ? events[events.length - 1].created_at : this.boundary();
    this.through = Math.min(this.through, reached);
    return { events, through: this.through, ended };
  }

  private finished(): boolean {
    return this.sources.every(source => source.state === 'done' || (source.late && source.failures >= MAX_FAILURES));
  }

  /** The oldest time that every relay being waited for has covered */
  private boundary(): number {
    const blocking = this.sources.filter(source => source.state !== 'done' && !source.late);
    return blocking.length > 0 ? Math.max(...blocking.map(source => source.until)) : 0;
  }

  private covered(): Event[] {
    const boundary = this.boundary();
    return this.waiting
      .filter(event => event.created_at > boundary)
      .sort((a, b) => b.created_at - a.created_at);
  }

  /** Asks the relays that haven't reached as far back as the next page needs. */
  private async fetch(count: number): Promise<void> {
    const newestFirst = this.waiting.map(event => event.created_at).sort((a, b) => b - a);
    const target = newestFirst[count - 1] ?? -Infinity;
    const asking = this.sources.filter(source =>
      source.state === 'ready' && source.until >= target && source.failures < MAX_FAILURES);
    if (asking.length === 0) {
      // Only relays already running late are left
      await new Promise(resolve => setTimeout(resolve, GRACE));
      return;
    }

    await new Promise<void>(resolve => {
      const left = new Set(asking);
      // Relays that let us down last time get another chance, but nobody waits for them
      const awaited = new Set(asking.filter(source => !source.late));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        clearTimeout(timer);
        left.forEach(source => { source.late = true; });
        resolve();
      };
      asking.forEach(source => this.fetchSource(source).then(answered => {
        left.delete(source);
        awaited.delete(source);
        if (left.size === 0 || (awaited.size === 0 && this.anyAnswered)) finish();
        // Wait for one relay to cover everyone before giving up on the rest
        else if (answered && ![...left].some(other => other.relay === source.relay)) timer ??= setTimeout(finish, GRACE);
      }));
      if (awaited.size === 0 && this.anyAnswered) timer = setTimeout(finish, GRACE);
    });
  }

  private async fetchSource(source: Source): Promise<boolean> {
    source.state = 'asking';
    const filter = { kinds: this.kinds, authors: source.authors, until: source.until, limit: NOTES_PER_REQUEST };
    const { events, answered } = await this.ask(source.relay, filter).catch((): Answer => ({ events: [], answered: false }));

    // Kept even if the relay then gave up, though that says nothing about how far it got
    const added = this.claim(events);
    const late = added.filter(event => event.created_at >= this.through);
    this.waiting.push(...added.filter(event => event.created_at < this.through));

    source.late = !answered;
    if (answered) {
      this.anyAnswered = true;
      source.failures = 0;
      const oldest = Math.min(...events.map(event => event.created_at));
      source.state = events.length < NOTES_PER_REQUEST ? 'done' : 'ready';
      // `until` is inclusive, so a second with more notes than a request holds must be stepped over
      source.until = oldest < source.until ? oldest : source.until - 1;
    } else {
      source.state = 'ready';
      source.failures++;
    }
    if (late.length > 0) this.onLate(late);
    return answered;
  }
}
