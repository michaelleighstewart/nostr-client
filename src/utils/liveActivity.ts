import { Event, Filter, SimplePool, verifyEvent } from 'nostr-tools';
import { RELAYS } from './constants';
import { isMachineData } from './noteUtils';

export interface Activity {
  id: string;
  kind: 'post' | 'reply' | 'repost' | 'like' | 'zap';
  /** Always one of the watched people */
  from: string;
  /** Who was responded to, who may not be a watched person. Null when unknown or themselves. */
  to: string | null;
  /** The note to open: the new one for posts and replies, otherwise the one responded to. Empty if there is none. */
  noteId: string;
  /** Untrusted text: the note, the reaction or the zap message. Empty for reposts. */
  content: string;
  /** Seconds since 1970 */
  at: number;
}

const MAX_AGE = 5 * 60;
const MAX_AHEAD = 60;
const MAX_SEEN = 2000;

// One activity at a time, and at most 20 seconds behind
const PACE = 500;
const MAX_WAITING = 40;
const MAX_REPLAYED_PER_PERSON = 4;

// The pool only reports a closed subscription once every relay has closed it, so
// asking again regularly is what brings back a single relay that dropped out
const RENEW_DELAY = 2 * 60 * 1000;
const FIRST_RETRY_DELAY = 5000;

const nowSeconds = () => Math.floor(Date.now() / 1000);

// Wallet services sign zaps, so those are found by the P tag, which names the sender
const filtersFor = (pubkeys: string[], since: number): Filter[] => [
  { kinds: [1, 6, 7], authors: pubkeys, since, limit: 500 },
  { kinds: [9735], '#P': pubkeys, since, limit: 100 }
];

const lastTag = (tags: string[][], name: string) => tags.filter(tag => tag[0] === name).pop()?.[1];

/** What an event says someone did, or null if it isn't worth showing. */
export function toActivity(event: Event): Activity | null {
  const build = (kind: Activity['kind'], from: string, to: string | undefined, noteId: string, content: string) => ({
    id: event.id, kind, from, to: to && to !== from && /^[0-9a-f]{64}$/.test(to) ? to : null, noteId, content, at: event.created_at
  });
  const { tags, pubkey, content } = event;
  const lastPerson = lastTag(tags, 'p');
  const lastNote = lastTag(tags, 'e') ?? '';

  switch (event.kind) {
    case 1: {
      if (isMachineData(content)) return null;
      const notes = tags.filter(tag => tag[0] === 'e' && tag[3] !== 'mention');
      if (notes.length === 0) return build('post', pubkey, undefined, event.id, content);
      const parent = notes.find(tag => tag[3] === 'reply') ?? notes.find(tag => tag[3] === 'root') ?? notes[notes.length - 1];
      // Most clients name the parent's author in the tag; the others put them last
      return build('reply', pubkey, parent[4] || lastPerson, event.id, content);
    }
    case 6:
      return build('repost', pubkey, lastPerson, lastNote, '');
    case 7:
      return content === '-' ? null : build('like', pubkey, lastPerson, lastNote, content);
    case 9735:
      try {
        // Anyone can publish a receipt, but only the sender can sign the request inside it
        const request: Event = JSON.parse(lastTag(tags, 'description') ?? '');
        if (request.kind !== 9734 || !verifyEvent(request)) return null;
        return build('zap', request.pubkey, lastTag(request.tags, 'p'), lastTag(request.tags, 'e') ?? '', request.content);
      } catch {
        return null;
      }
    default:
      return null;
  }
}

/** Picks what to replay: responses between watched people first, then the newest, oldest first. */
function pickReplay(activities: Activity[], watched: Set<string>): Activity[] {
  const connects = (activity: Activity) => Number(activity.to !== null && watched.has(activity.to));
  const perPerson = new Map<string, number>();
  return activities
    .sort((a, b) => connects(b) - connects(a) || b.at - a.at)
    .filter(({ from }) => {
      const count = (perPerson.get(from) ?? 0) + 1;
      perPerson.set(from, count);
      return count <= MAX_REPLAYED_PER_PERSON;
    })
    .slice(0, MAX_WAITING)
    .sort((a, b) => a.at - b.at);
}

/**
 * Reports what these people do as it happens, one activity at a time, using one
 * subscription and pausing while the tab is hidden. With `replayHours`, it opens
 * with a quick replay of the most interesting activity from that long ago.
 * Returns a function that stops it.
 */
export function watchActivity(
  pool: SimplePool,
  pubkeys: string[],
  onActivity: (activity: Activity) => void,
  replayHours = 0
): () => void {
  if (pubkeys.length === 0) return () => {};

  const watched = new Set(pubkeys);
  const startedAt = nowSeconds();
  const seen = new Set<string>();
  let waiting: Activity[] = [];
  let sub: ReturnType<SimplePool['subscribeMany']> | null = null;
  let running = false;
  let stopped = false;
  let replayed = replayHours <= 0;
  let retryDelay = FIRST_RETRY_DELAY;
  let lastShown = 0;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let paceTimer: ReturnType<typeof setTimeout> | undefined;

  const showNext = () => {
    if (!running || paceTimer !== undefined || waiting.length === 0) return;
    paceTimer = setTimeout(() => {
      paceTimer = undefined;
      const next = waiting.shift();
      if (!next) return;
      lastShown = Date.now();
      showNext();
      onActivity(next);
    }, Math.max(0, lastShown + PACE - Date.now()));
  };

  /** Null for anything already seen, too old, dated in the future or not by a watched person. */
  const accept = (event: Event, since: number): Activity | null => {
    if (seen.has(event.id) || event.created_at < since || event.created_at > nowSeconds() + MAX_AHEAD) return null;
    seen.add(event.id);
    if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value!);
    const activity = toActivity(event);
    return activity && watched.has(activity.from) ? activity : null;
  };

  const oldestAllowed = () => Math.max(startedAt, nowSeconds() - MAX_AGE);

  const disconnect = () => {
    clearTimeout(connectTimer);
    const old = sub;
    sub = null;
    old?.close();
  };

  // Overlaps what was already received; `seen` removes the repeats
  const connect = () => {
    disconnect();
    const openedAt = Date.now();
    const opened = pool.subscribeMany(RELAYS, filtersFor(pubkeys, oldestAllowed()), {
      onevent(event) {
        if (sub !== opened) return;
        const activity = accept(event, oldestAllowed());
        if (!activity) return;
        waiting.push(activity);
        if (waiting.length > MAX_WAITING) waiting.shift();
        showNext();
      },
      onclose() {
        if (sub !== opened) return;
        sub = null;
        clearTimeout(connectTimer);
        if (Date.now() - openedAt > RENEW_DELAY / 2) retryDelay = FIRST_RETRY_DELAY;
        connectTimer = setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, RENEW_DELAY);
      }
    });
    sub = opened;
    connectTimer = setTimeout(() => {
      retryDelay = FIRST_RETRY_DELAY;
      connect();
    }, RENEW_DELAY);
  };

  // A day of activity is large, so this uses the first relay that has any
  const replay = async () => {
    replayed = true;
    const since = startedAt - replayHours * 3600;
    for (const relay of RELAYS) {
      const events = (await Promise.all(
        filtersFor(pubkeys, since).map(filter => pool.querySync([relay], filter).catch(() => []))
      )).flat();
      if (stopped) return;
      if (events.length === 0) continue;
      const activities = events.map(event => accept(event, since)).filter((a): a is Activity => a !== null);
      waiting = [...pickReplay(activities, watched), ...waiting].slice(-MAX_WAITING);
      showNext();
      return;
    }
  };

  const pause = () => {
    running = false;
    clearTimeout(paceTimer);
    paceTimer = undefined;
    disconnect();
  };

  const update = () => {
    if (document.hidden) {
      pause();
    } else if (!running) {
      running = true;
      connect();
      showNext();
      if (!replayed) replay();
    }
  };

  document.addEventListener('visibilitychange', update);
  update();

  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', update);
    pause();
    waiting = [];
  };
}
