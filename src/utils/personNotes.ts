import { Event, SimplePool } from 'nostr-tools';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RELAYS } from './constants';
import { ExtendedEvent } from './interfaces';
import { isMachineData } from './noteUtils';
import { attachRelated } from './rankedFeed';
import { ELSEWHERE_WAIT, getOwnRelays } from './relayLists';
import { QueuedPool, queryFast, queryRelay } from './relayPool';

const PAGE_SIZE = 15;
/** How long to wait for slower relays once one has notes. Theirs still join the list when they arrive. */
const GRACE = 800;
/** With nothing newer than this on our relays, in seconds, someone may be posting elsewhere */
const QUIET = 7 * 24 * 60 * 60;

interface PageHandlers {
  onNotes: (notes: ExtendedEvent[]) => void;
  /** There's more to ask for, from before this time */
  onMore: (before: number) => void;
}

/** Asks some relays, or all of ours, for a page of someone's notes, passing on each answer as it comes. Resolves with whether any relay answered. */
export function loadNotesPage(
  pool: SimplePool, pubkey: string, until: number | null, seen: Set<string>, { onNotes, onMore }: PageHandlers,
  { relays = RELAYS, relayPool = pool }: { relays?: string[]; relayPool?: SimplePool } = {}
): Promise<boolean> {
  return new Promise(resolve => {
    let left = relays.length;
    let anyAnswered = false;
    relays.forEach(async relay => {
      const { events, answered } = await queryRelay(relayPool, relay, { kinds: [1, 6], authors: [pubkey], limit: PAGE_SIZE, ...(until !== null && { until }) });
      anyAnswered ||= answered;
      // Fewer than asked for means that's all this one has
      if (events.length >= PAGE_SIZE) onMore(Math.min(...events.map(event => event.created_at)));
      const fresh = events.filter((event: Event) => !seen.has(event.id) && !(event.kind === 1 && isMachineData(event.content)));
      fresh.forEach(event => seen.add(event.id));
      if (fresh.length > 0) {
        try {
          onNotes(await attachRelated(pool, fresh));
        } catch (error) {
          console.warn('Could not show notes from', relay, error);
        }
      }
      left--;
      if (left === 0) resolve(anyAnswered);
      else if (fresh.length > 0) setTimeout(() => resolve(true), GRACE);
    });
  });
}

interface List {
  seen: Set<string>;
  newest: number;
  /** Their own relays, once it's clear whether to look there */
  elsewhere?: { relays: string[]; pool: SimplePool };
}

const byNewest = (a: ExtendedEvent, b: ExtendedEvent) => b.created_at - a.created_at;

/** One person's notes and reposts, newest first. `attempt` starts again when it changes. */
export function usePersonNotes(pool: SimplePool | null, pubkey: string, attempt: number) {
  const [notes, setNotes] = useState<ExtendedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Where the next page starts, or null if there isn't one */
  const [next, setNext] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [deleted, setDeleted] = useState<Set<string>>(new Set());
  const current = useRef<List>();

  const addDeletions = (events: Event[]) => setDeleted(known =>
    new Set([...known, ...events.flatMap(event => event.tags.filter(tag => tag[0] === 'e').map(tag => tag[1]))]));

  const load = useCallback(async (until: number | null) => {
    const list = current.current;
    if (!pool || !list) return;
    const isCurrent = () => current.current === list;
    setNext(null);
    const handlers: PageHandlers = {
      onNotes: found => {
        if (!isCurrent()) return;
        list.newest = Math.max(list.newest, ...found.map(note => note.created_at));
        setNotes(shown => [...shown, ...found].sort(byNewest));
        setLoading(false);
      },
      // The latest of them, because a relay with fewer notes reaches further back
      onMore: before => { if (isCurrent()) setNext(known => Math.max(known ?? 0, before - 1)); }
    };
    const before = list.seen.size;
    const fromOurs = loadNotesPage(pool, pubkey, until, list.seen, handlers);
    const fromTheirs = async () => {
      if (!list.elsewhere) {
        await fromOurs;
        if (!isCurrent() || list.newest > Date.now() / 1000 - QUIET) return false;
        const relays = await getOwnRelays(pool, pubkey);
        if (!isCurrent()) return false;
        list.elsewhere = { relays, pool: new QueuedPool() };
        if (relays.length > 0) {
          queryFast(list.elsewhere.pool, { kinds: [5], authors: [pubkey], limit: 100 }, undefined, undefined, relays).then(events => {
            if (isCurrent()) addDeletions(events);
          });
        }
      }
      const { relays, pool: relayPool } = list.elsewhere;
      return relays.length > 0 && loadNotesPage(pool, pubkey, until, list.seen, handlers, { relays, relayPool });
    };
    const theirs = fromTheirs();
    let answered = await fromOurs;
    // Notes from their own relays can join later, unless there's nothing to show yet
    if (list.seen.size === before) {
      answered = await Promise.race([theirs, new Promise<false>(resolve => setTimeout(() => resolve(false), ELSEWHERE_WAIT * 2))]) || answered;
    }
    if (!isCurrent()) return;
    setFailed(!answered);
    setLoading(false);
  }, [pool, pubkey]);

  useEffect(() => {
    if (!pool || !pubkey) return;
    const list: List = { seen: new Set<string>(), newest: 0 };
    current.current = list;
    setNotes([]);
    setLoading(true);
    setLoadingMore(false);
    setFailed(false);
    setDeleted(new Set());
    load(null);
    // Some relays keep notes after their author deletes them
    queryFast(pool, { kinds: [5], authors: [pubkey], limit: 100 }).then(deletions => {
      if (current.current === list) addDeletions(deletions);
    });
    return () => {
      current.current = undefined;
      list.elsewhere?.pool.close(list.elsewhere.relays);
    };
  }, [pool, pubkey, attempt, load]);

  const loadMore = async () => {
    if (next === null || loadingMore) return;
    const list = current.current;
    setLoadingMore(true);
    await load(next);
    if (current.current === list) setLoadingMore(false);
  };

  return { notes: notes.filter(note => !deleted.has(note.id)), loading, loadingMore, hasMore: next !== null, failed, loadMore };
}
