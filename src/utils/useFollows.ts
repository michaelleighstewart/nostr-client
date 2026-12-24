import { SimplePool } from 'nostr-tools';
import { useCallback, useEffect, useState } from 'react';
import { handleFollowUnfollow } from './followUtils';
import { useViewer } from './noteStats';
import { getFollowedPubkeys } from './profileUtils';
import { fetchLatest } from './relayPool';

export interface Follows {
  viewer: string | null;
  /** Null until the user's follow list has loaded */
  list: Set<string> | null;
  /** People being followed or unfollowed right now */
  busy: Set<string>;
  toggle: (pubkey: string) => void;
}

/** Who the signed-in user follows, and a way to change it. */
export function useFollows(pool: SimplePool | null, nostrExists: boolean | null, keyValue: string): Follows {
  const viewer = useViewer();
  const [list, setList] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());

  useEffect(() => {
    setList(null);
    if (!pool || !viewer) return;
    let cancelled = false;
    fetchLatest(pool, { kinds: [3], authors: [viewer] })
      .then(contacts => { if (!cancelled) setList(new Set(getFollowedPubkeys(contacts))); });
    return () => { cancelled = true; };
  }, [pool, viewer]);

  const toggle = useCallback(async (pubkey: string) => {
    if (!list || busy.has(pubkey)) return;
    const following = list.has(pubkey);
    setBusy(current => new Set(current).add(pubkey));
    if (await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, pubkey, following, [...list])) {
      setList(current => {
        const next = new Set(current);
        if (following) next.delete(pubkey);
        else next.add(pubkey);
        return next;
      });
    }
    setBusy(current => {
      const next = new Set(current);
      next.delete(pubkey);
      return next;
    });
  }, [pool, nostrExists, keyValue, list, busy]);

  return { viewer, list, busy, toggle };
}
