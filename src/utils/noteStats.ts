import { Event, Filter, SimplePool, verifyEvent } from 'nostr-tools';
import { RefObject, useCallback, useEffect, useSyncExternalStore } from 'react';
import { getParentId } from './algoUtils';
import { NOTE_STATS_CACHE_KEY, readJson, safeSetItem } from './cachingUtils';
import { RELAYS } from './constants';
import { invoiceMsats } from './lightning';
import { checkSigner, isSignerConfirmed } from './zapTrust';

/**
 * Replies, reposts, likes and zaps for every note on screen, in one place.
 * Notes coming into view around the same time share a request, so a page of the
 * feed costs one question per relay instead of one per note.
 */

/** `zaps` is how many people sent some, and `sats` how much that came to. */
type Counts = Record<'replies' | 'reposts' | 'likes' | 'dislikes' | 'zaps' | 'sats', number>;
export type NoteAction = 'like' | 'dislike' | 'repost';

export interface NoteStats extends Counts {
  /** What the signed-in user has done, including anything still being sent */
  liked: boolean;
  disliked: boolean;
  reposted: boolean;
  zapped: boolean;
  /** Large zaps are being left out, because their receipts may be fake */
  hasDoubtfulZaps: boolean;
  /** Relays had more than they would send, so large counts are a minimum */
  capped: boolean;
}

interface NoteZap {
  sender: string;
  sats: number;
  message: string;
  at: number;
  /** The key of the wallet service that says it was paid */
  signer: string;
}

interface Entry {
  /** Ids, because someone can reply more than once. The rest count people. */
  replies: Set<string>;
  /** Each person's reposts */
  reposts: Map<string, string[]>;
  /** Each person's newest reaction, and the ids of all of them */
  reactions: Map<string, { content: string; at: number; ids: string[] }>;
  /** By who signed the receipt and for which invoice */
  zaps: Map<string, NoteZap>;
  /** The author's Lightning address */
  zapAddress: string;
  pending: Set<NoteAction>;
  /** Counts from an earlier visit, shown until every relay has answered */
  remembered: Counts | null;
  requestedAt: number;
  capped: boolean;
}

const BATCH_DELAY = 80;
const NOTIFY_DELAY = 100;
const NOTES_PER_REQUEST = 25;
const OWN_NOTES_PER_REQUEST = 100;
// Most relays send at most 500 events per filter, whatever is asked for
const RELAY_LIMIT = 500;
const RELAY_TIMEOUT = 8000;
const STALE_AFTER = 5 * 60 * 1000;
const RETRY_DELAY = 15 * 1000;
/** Faking less than this for a note isn't worth checking for */
const DOUBTFUL_SATS = 1000;
const MAX_REMEMBERED = 300;
const REMEMBER_FOR = 24 * 60 * 60 * 1000;
/** A little before notes scroll into view, so counts are usually there first */
const PRELOAD_MARGIN = '800px';

/** Responses the user took back, as some relays keep sending them */
const UNDONE_KEY = 'undone_responses';
const MAX_UNDONE = 500;

const entries = new Map<string, Entry>();
const snapshots = new Map<string, NoteStats>();
const listeners = new Map<string, Set<() => void>>();
/** Events already counted, so another relay's copy needn't be verified again */
const seen = new Set<string>(readJson<string[]>(UNDONE_KEY, []));
const queue = new Set<string>();
let queueTimer: ReturnType<typeof setTimeout> | undefined;

const chunk = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

// ---- Remembering counts between visits

type Remembered = Record<string, { counts: Counts; at: number }>;
let remembered: Remembered | undefined;
let rememberTimer: ReturnType<typeof setTimeout> | undefined;

const loadRemembered = () => remembered ??= readJson<Remembered>(NOTE_STATS_CACHE_KEY, {});

function remember(ids: string[]) {
  const cache = loadRemembered();
  for (const id of ids) {
    const { replies, reposts, likes, dislikes, zaps, sats } = getStats(id);
    cache[id] = { counts: { replies, reposts, likes, dislikes, zaps, sats }, at: Date.now() };
  }
  rememberTimer ??= setTimeout(() => {
    rememberTimer = undefined;
    remembered = Object.fromEntries(Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_REMEMBERED));
    safeSetItem(NOTE_STATS_CACHE_KEY, JSON.stringify(remembered));
  }, 1000);
}

// ---- Counting

function getEntry(id: string): Entry {
  let entry = entries.get(id);
  if (!entry) {
    const cached = loadRemembered()[id];
    entry = {
      replies: new Set(), reposts: new Map(), reactions: new Map(), zaps: new Map(), zapAddress: '', pending: new Set(),
      remembered: cached && Date.now() - cached.at < REMEMBER_FOR ? { ...cached.counts } : null,
      requestedAt: 0, capped: false
    };
    entries.set(id, entry);
  }
  return entry;
}

/** The zaps to believe: all of them, unless those from unknown services add up to something worth faking. */
function believableZaps({ zaps, zapAddress }: Entry): NoteZap[] {
  const all = [...zaps.values()];
  const confirmed = all.filter(({ signer }) => isSignerConfirmed(zapAddress, signer));
  const doubtful = sumSats(all) - sumSats(confirmed);
  return doubtful >= DOUBTFUL_SATS ? confirmed : all;
}

const sumSats = (zaps: NoteZap[]) => zaps.reduce((sum, { sats }) => sum + sats, 0);

function buildStats(entry: Entry): NoteStats {
  const own = viewer ? entry.reactions.get(viewer)?.content : undefined;
  const done: Record<NoteAction, boolean> = {
    like: own !== undefined && own !== '-',
    dislike: own === '-',
    repost: !!viewer && entry.reposts.has(viewer)
  };
  const dislikes = [...entry.reactions.values()].filter(({ content }) => content === '-').length;
  const zaps = believableZaps(entry);
  const total = (name: keyof Counts, live: number, action?: NoteAction) =>
    Math.max(live, entry.remembered?.[name] ?? 0) + (action && entry.pending.has(action) && !done[action] ? 1 : 0);
  return {
    replies: total('replies', entry.replies.size),
    reposts: total('reposts', entry.reposts.size, 'repost'),
    likes: total('likes', entry.reactions.size - dislikes, 'like'),
    dislikes: total('dislikes', dislikes, 'dislike'),
    zaps: total('zaps', new Set(zaps.map(({ sender }) => sender)).size),
    sats: total('sats', sumSats(zaps)),
    liked: done.like || entry.pending.has('like'),
    disliked: done.dislike || entry.pending.has('dislike'),
    reposted: done.repost || entry.pending.has('repost'),
    zapped: !!viewer && zaps.some(({ sender }) => sender === viewer),
    hasDoubtfulZaps: zaps.length < entry.zaps.size,
    capped: entry.capped
  };
}

export function getStats(id: string): NoteStats {
  let stats = snapshots.get(id);
  if (!stats) snapshots.set(id, stats = buildStats(getEntry(id)));
  return stats;
}

/** Everyone who responded in this way, for listing. */
export function getPeople(id: string, type: 'likes' | 'dislikes' | 'reposts'): string[] {
  const entry = getEntry(id);
  if (type === 'reposts') return [...entry.reposts.keys()];
  return [...entry.reactions].filter(([, { content }]) => (content === '-') === (type === 'dislikes')).map(([person]) => person);
}

/** Who zapped a note, how much in all, and the last thing they said, starting with the most generous. */
export function getZappers(id: string): { person: string; sats: number; message: string }[] {
  const people = new Map<string, { person: string; sats: number; message: string }>();
  for (const { sender, sats, message } of believableZaps(getEntry(id)).sort((a, b) => a.at - b.at)) {
    const current = people.get(sender);
    people.set(sender, { person: sender, sats: sats + (current?.sats ?? 0), message: message || current?.message || '' });
  }
  return [...people.values()].sort((a, b) => b.sats - a.sats);
}

/** Says where the author's zaps go, which tells real receipts from fake ones. */
export function setZapAddress(id: string, address: string): void {
  const entry = getEntry(id);
  if (entry.zapAddress === address) return;
  entry.zapAddress = address;
  if (entry.zaps.size) changed(id);
}

/** Finds out whether zaps that were left out are real. */
export async function checkZaps(id: string): Promise<void> {
  const { zapAddress } = getEntry(id);
  if (!zapAddress || !await checkSigner(zapAddress)) return;
  dirty.add(id);
  notify();
  remember([id]);
}

/** Counts a reply, repost, reaction or zap towards the note it responds to. */
export function countEvent(event: Event): void {
  if (seen.has(event.id)) return;
  seen.add(event.id);
  const noteIds = event.tags.filter(tag => tag[0] === 'e').map(tag => tag[1]);
  let id: string | undefined;
  switch (event.kind) {
    case 1:
      // Only the note directly replied to, though replies also name the thread's first note
      if ((id = getParentId(event.tags))) getEntry(id).replies.add(event.id);
      break;
    case 6:
      if ((id = noteIds[0])) addRepost(id, event.pubkey, event.id);
      break;
    case 7:
      // NIP-25: the last e tag is the note reacted to; earlier ones can be the rest of the thread
      if ((id = noteIds[noteIds.length - 1])) setReaction(id, event.pubkey, event.content, event.created_at, event.id);
      break;
    case 9735: {
      const request = getZapRequest(event);
      const bolt11 = event.tags.find(tag => tag[0] === 'bolt11')?.[1]?.toLowerCase() ?? '';
      if (request && (id = noteIds[0])) recordZap(id, event.pubkey, bolt11, { sender: request.pubkey, sats: paidSats(request, bolt11), message: request.content, at: event.created_at });
      break;
    }
  }
  if (id) changed(id);
}

function setReaction(id: string, person: string, content: string, at: number, eventId: string) {
  const { reactions } = getEntry(id);
  const current = reactions.get(person);
  const ids = [...current?.ids ?? [], eventId];
  reactions.set(person, current && current.at > at ? { ...current, ids } : { content, at, ids });
}

function addRepost(id: string, person: string, eventId: string) {
  const { reposts } = getEntry(id);
  reposts.set(person, [...reposts.get(person) ?? [], eventId]);
}

const recordZap = (id: string, signer: string, bolt11: string, zap: Omit<NoteZap, 'signer'>) =>
  getEntry(id).zaps.set(`${signer} ${bolt11}`, { ...zap, signer });

/** What the invoice came to, or nothing if the sender signed for a different amount. */
function paidSats(request: Event, bolt11: string): number {
  const msats = invoiceMsats(bolt11);
  const signedFor = request.tags.find(tag => tag[0] === 'amount')?.[1];
  return signedFor && Number(signedFor) !== msats ? 0 : Math.floor(msats / 1000);
}

/** Wallet services sign zap receipts, but only the sender can sign the request inside. */
export function getZapRequest(event: Event): Event | null {
  try {
    const request: Event = JSON.parse(event.tags.find(tag => tag[0] === 'description')?.[1] ?? '');
    return request.kind === 9734 && verifyEvent(request) ? request : null;
  } catch {
    return null;
  }
}

// ---- Telling the page

const dirty = new Set<string>();
let notifyTimer: ReturnType<typeof setTimeout> | undefined;

function notify() {
  clearTimeout(notifyTimer);
  notifyTimer = undefined;
  const ids = [...dirty];
  dirty.clear();
  ids.forEach(id => snapshots.delete(id));
  ids.forEach(id => listeners.get(id)?.forEach(listener => listener()));
}

/** Events arrive in bursts, so changes are shown together. */
function changed(id: string) {
  dirty.add(id);
  notifyTimer ??= setTimeout(notify, NOTIFY_DELAY);
}

function subscribe(id: string, listener: () => void): () => void {
  const existing = listeners.get(id) ?? new Set();
  listeners.set(id, existing.add(listener));
  return () => {
    existing.delete(listener);
    if (existing.size === 0 && listeners.get(id) === existing) listeners.delete(id);
  };
}

// ---- The signed-in user

let viewer: string | null = null;
const viewerListeners = new Set<() => void>();

/** Call when the user signs in or out, so their own likes and reposts are marked. */
export function setViewer(pool: SimplePool, pubkey: string | null): void {
  if (viewer === pubkey) return;
  viewer = pubkey;
  entries.forEach((_, id) => dirty.add(id));
  notify();
  viewerListeners.forEach(listener => listener());
  if (!pubkey) return;
  // Notes still queued will ask about the user anyway
  const loaded = [...entries].filter(([id, entry]) => entry.requestedAt > 0 && !queue.has(id)).map(([id]) => id);
  chunk(loaded, OWN_NOTES_PER_REQUEST).forEach(ids =>
    RELAYS.forEach(relay => askRelay(pool, relay, [ownFilter(pubkey, ids)])));
}

export function useViewer(): string | null {
  return useSyncExternalStore(
    useCallback(listener => {
      viewerListeners.add(listener);
      return () => { viewerListeners.delete(listener); };
    }, []),
    () => viewer);
}

// ---- Asking relays

/** Separate, so the user's own response is found even when a note has more than relays will send. */
const ownFilter = (pubkey: string, ids: string[]): Filter => ({ kinds: [6, 7], authors: [pubkey], '#e': ids });

function askRelay(pool: SimplePool, relay: string, filters: Filter[]): Promise<{ answered: boolean; received: number }> {
  return new Promise(resolve => {
    let received = 0;
    let finished = false;
    const sub = pool.subscribeMany([relay], filters, {
      maxWait: RELAY_TIMEOUT,
      alreadyHaveEvent: id => {
        received++;
        return seen.has(id);
      },
      onevent: countEvent,
      oneose() {
        finished = true;
        sub.close();
      },
      // A relay that can't be reached or refuses also reports the end, but gives its own reason
      onclose: reasons => resolve({ answered: finished && reasons[0] === 'closed by caller', received })
    });
  });
}

/** Returns whether the relay answered. */
async function loadFromRelay(pool: SimplePool, relay: string, ids: string[]): Promise<boolean> {
  const filters: Filter[] = [{ kinds: [1, 6, 7, 9735], '#e': ids, limit: RELAY_LIMIT }];
  if (viewer) filters.push(ownFilter(viewer, ids));
  const { answered, received } = await askRelay(pool, relay, filters);
  if (!answered || received < RELAY_LIMIT) return answered;

  if (ids.length === 1) {
    getEntry(ids[0]).capped = true;
    changed(ids[0]);
    return true;
  }
  // A popular note used up the limit, leaving the others short
  const half = Math.ceil(ids.length / 2);
  const answers = await Promise.all([ids.slice(0, half), ids.slice(half)].map(part => loadFromRelay(pool, relay, part)));
  return answers.every(Boolean);
}

async function load(pool: SimplePool, ids: string[]) {
  const answers = await Promise.all(RELAYS.map(relay => loadFromRelay(pool, relay, ids)));
  if (!answers.some(Boolean)) {
    ids.forEach(id => { getEntry(id).requestedAt = 0; });
    setTimeout(() => ids.filter(id => listeners.has(id)).forEach(id => requestStats(pool, id)), RETRY_DELAY);
    return;
  }
  if (answers.every(Boolean)) {
    ids.forEach(id => {
      getEntry(id).remembered = null;
      dirty.add(id);
    });
  }
  notify();
  remember(ids);
}

/** Loads a note's stats soon, unless that was done recently. */
export function requestStats(pool: SimplePool, id: string): void {
  const entry = getEntry(id);
  if (Date.now() - entry.requestedAt < STALE_AFTER) return;
  entry.requestedAt = Date.now();
  queue.add(id);
  queueTimer ??= setTimeout(() => {
    queueTimer = undefined;
    const ids = [...queue];
    queue.clear();
    chunk(ids, NOTES_PER_REQUEST).forEach(part => load(pool, part));
  }, BATCH_DELAY);
}

/** A note's stats, loaded once `ref` is near the screen. */
export function useNoteStats(pool: SimplePool | null, id: string, ref: RefObject<Element>): NoteStats {
  useEffect(() => {
    const element = ref.current;
    if (!pool || !element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) requestStats(pool, id);
    }, { rootMargin: PRELOAD_MARGIN });
    observer.observe(element);
    return () => observer.disconnect();
  }, [pool, id, ref]);

  return useSyncExternalStore(
    useCallback(listener => subscribe(id, listener), [id]),
    () => getStats(id));
}

// ---- Responding

const COUNT_NAMES = { like: 'likes', dislike: 'dislikes', repost: 'reposts' } as const;

/**
 * Shows the action straight away, then publishes it. `publish` returns the
 * event, or null if it failed, which undoes the action.
 */
export async function respond(id: string, action: NoteAction, publish: () => Promise<Event | null>): Promise<boolean> {
  const entry = getEntry(id);
  if (entry.pending.has(action)) return true;
  entry.pending.add(action);
  dirty.add(id);
  notify();

  const event = await publish().catch(() => null);
  if (event) {
    if (entry.remembered) entry.remembered[COUNT_NAMES[action]]++;
    // A relay may have sent it back already
    if (!seen.has(event.id)) {
      seen.add(event.id);
      if (action === 'repost') addRepost(id, event.pubkey, event.id);
      else setReaction(id, event.pubkey, event.content, event.created_at, event.id);
    }
  }
  entry.pending.delete(action);
  dirty.add(id);
  notify();
  return !!event;
}

/** Takes back a like, dislike or repost straight away, and puts it back if `publish` can't delete the events it is given. */
export async function undo(id: string, action: NoteAction, publish: (eventIds: string[]) => Promise<boolean>): Promise<boolean> {
  const entry = getEntry(id);
  const person = viewer;
  const responses: Map<string, unknown> = action === 'repost' ? entry.reposts : entry.reactions;
  const removed = person && responses.get(person);
  if (!person || !removed || entry.pending.has(action)) return true;
  const eventIds = action === 'repost' ? entry.reposts.get(person)! : entry.reactions.get(person)!.ids;

  const change = (by: number) => {
    const { remembered } = entry;
    if (remembered) remembered[COUNT_NAMES[action]] = Math.max(0, remembered[COUNT_NAMES[action]] + by);
    dirty.add(id);
    notify();
  };
  responses.delete(person);
  change(-1);

  const done = await publish(eventIds).catch(() => false);
  if (done) {
    safeSetItem(UNDONE_KEY, JSON.stringify([...readJson<string[]>(UNDONE_KEY, []), ...eventIds].slice(-MAX_UNDONE)));
    remember([id]);
  } else {
    if (!responses.has(person)) responses.set(person, removed);
    change(1);
  }
  return done;
}

/** Counts the user's own zap straight away. Its receipt, once a relay sends it, takes the same place. */
export function addZap(id: string, signer: string, bolt11: string, sats: number, message: string): void {
  if (!viewer) return;
  const { remembered, zaps } = getEntry(id);
  if (remembered && !zaps.has(`${signer} ${bolt11}`)) {
    remembered.sats = (remembered.sats ?? 0) + sats;
    if (![...zaps.values()].some(({ sender }) => sender === viewer)) remembered.zaps++;
  }
  recordZap(id, signer, bolt11, { sender: viewer, sats, message, at: Math.floor(Date.now() / 1000) });
  changed(id);
}
