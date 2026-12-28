import { Event, SimplePool } from 'nostr-tools';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RELAYS } from './constants';
import { ExtendedEvent } from './interfaces';
import { isMachineData } from './noteUtils';
import { attachRelated } from './rankedFeed';
import { queryFast, queryRelay } from './relayPool';

const PAGE_SIZE = 15;
/** How long to wait for slower relays once one has notes. Theirs still join the list when they arrive. */
const GRACE = 800;

interface PageHandlers {
  onNotes: (notes: ExtendedEvent[]) => void;
  /** There's more to ask for, from before this time */
  onMore: (before: number) => void;
}

/** Asks every relay for a page of someone's notes, passing on each answer as it comes. Resolves with whether any relay answered. */
export function loadNotesPage(pool: SimplePool, pubkey: string, until: number | null, seen: Set<string>, { onNotes, onMore }: PageHandlers): Promise<boolean> {
  return new Promise(resolve => {
    let left = RELAYS.length;
    let anyAnswered = false;
    RELAYS.forEach(async relay => {
      const { events, answered } = await queryRelay(pool, relay, { kinds: [1, 6], authors: [pubkey], limit: PAGE_SIZE, ...(until !== null && { until }) });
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
  const current = useRef<{ seen: Set<string> }>();

  const load = useCallback(async (until: number | null) => {
    const list = current.current;
    if (!pool || !list) return;
    const isCurrent = () => current.current === list;
    setNext(null);
    const answered = await loadNotesPage(pool, pubkey, until, list.seen, {
      onNotes: found => {
        if (!isCurrent()) return;
        setNotes(shown => [...shown, ...found].sort(byNewest));
        setLoading(false);
      },
      // The latest of them, because a relay with fewer notes reaches further back
      onMore: before => { if (isCurrent()) setNext(known => Math.max(known ?? 0, before - 1)); }
    });
    if (!isCurrent()) return;
    setFailed(!answered);
    setLoading(false);
  }, [pool, pubkey]);

  useEffect(() => {
    if (!pool || !pubkey) return;
    const list = { seen: new Set<string>() };
    current.current = list;
    setNotes([]);
    setLoading(true);
    setLoadingMore(false);
    setFailed(false);
    setDeleted(new Set());
    load(null);
    // Some relays keep notes after their author deletes them
    queryFast(pool, { kinds: [5], authors: [pubkey], limit: 100 }).then(deletions => {
      if (current.current !== list) return;
      setDeleted(new Set(deletions.flatMap(event => event.tags.filter(tag => tag[0] === 'e').map(tag => tag[1]))));
    });
    return () => { current.current = undefined; };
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
