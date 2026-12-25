import { SimplePool } from 'nostr-tools';
import { useEffect, useState } from 'react';
import { getCachedProfiles } from './cachingUtils';
import { loadMetadata } from './metadataLoader';
import { useViewer } from './noteStats';
import { getFollowedPubkeys } from './profileUtils';
import { fetchLatest } from './relayPool';

export interface Suggestion {
  pubkey: string;
  name: string;
  picture?: string;
}

const MAX_SUGGESTIONS = 5;
/** Enough for nearly everyone, without a huge request for those following thousands */
const MAX_FOLLOWS_LOADED = 600;

/** People whose name matches what's being typed. Those seen lately show straight away, and those the user follows once loaded. */
export function usePeopleSuggestions(pool: SimplePool | null, query: string): { suggestions: Suggestion[]; follows: Set<string> | undefined } {
  const viewer = useViewer();
  const [follows, setFollows] = useState<Set<string>>();
  const isTyping = query !== '';

  useEffect(() => {
    if (!pool || !isTyping || follows || !viewer) return;
    let cancelled = false;
    fetchLatest(pool, { kinds: [3], authors: [viewer] }).then(async contacts => {
      const people = getFollowedPubkeys(contacts);
      await loadMetadata(pool, people.slice(0, MAX_FOLLOWS_LOADED));
      if (!cancelled) setFollows(new Set(people));
    });
    return () => { cancelled = true; };
  }, [isTyping, follows, viewer, pool]);

  return { suggestions: isTyping ? suggest(query, follows, viewer) : [], follows };
}

/** People followed come first, then names that start with what was typed. */
function suggest(query: string, follows: Set<string> | undefined, viewer: string | null): Suggestion[] {
  const wanted = query.toLowerCase();
  const rank = ({ pubkey, name }: Suggestion) =>
    (follows?.has(pubkey) ? 0 : 2) + (name.toLowerCase().startsWith(wanted) ? 0 : 1);
  return getCachedProfiles()
    .map(([pubkey, { name = '', picture }]) => ({ pubkey, name: name.replace(/\s+/g, ' ').trim(), picture }))
    .filter(({ pubkey, name }) => pubkey !== viewer && name.toLowerCase().includes(wanted))
    .sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length)
    .slice(0, MAX_SUGGESTIONS);
}
