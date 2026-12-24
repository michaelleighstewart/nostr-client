import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { SimplePool } from 'nostr-tools';
import { FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toPubkey } from '../utils/relayPool';
import { useFollows } from '../utils/useFollows';
import PeopleList from './PeopleList';
import { EmptyState, PageHeader, RowPlaceholders } from './ui';

interface SearchProps {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

/** Relays here can't search by name, so that goes through a service that can. */
async function findPeople(query: string): Promise<string[]> {
  const pubkey = toPubkey(query.replace(/^nostr:/, ''));
  if (pubkey) return [pubkey];
  const response = await fetch(`https://api.nostr.wine/search?query=${encodeURIComponent(query)}&kind=0`);
  if (!response.ok) throw new Error(`Search failed with ${response.status}`);
  const { data } = await response.json();
  return [...new Set<string>(data.map((profile: { pubkey: string }) => profile.pubkey))];
}

export default function Search({ pool, nostrExists, keyValue }: SearchProps) {
  // Kept in the address so that going back from a profile shows the results again
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const [text, setText] = useState(query);
  const [results, setResults] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const follows = useFollows(pool, nostrExists, keyValue);

  useEffect(() => {
    setText(query);
    setResults(null);
    setFailed(false);
    if (!query) return;
    let cancelled = false;
    findPeople(query)
      .then(found => { if (!cancelled) setResults(found); })
      .catch(error => {
        console.error('Error searching:', error);
        if (!cancelled) setFailed(true);
      });
    return () => { cancelled = true; };
  }, [query]);

  const search = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = text.trim();
    // A private key pasted here by mistake must not end up in the address or be sent anywhere
    if (/nsec1/i.test(trimmed)) {
      setText('');
      return;
    }
    setParams(trimmed ? { q: trimmed } : {});
  };

  return (
    <div className="page">
      <PageHeader title="Search" />
      <form onSubmit={search} className="flex gap-2 mb-4">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="h-5 w-5 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={text}
            onChange={event => setText(event.target.value)}
            placeholder="Search by name or npub"
            aria-label="Search by name or npub"
            className="input-field !pl-10"
            autoFocus
          />
        </div>
        <button type="submit" className="btn-primary text-sm">Search</button>
      </form>
      {failed ? (
        <EmptyState title="Search isn't working right now">Try again in a moment, or paste someone's npub.</EmptyState>
      ) : !query ? (
        <EmptyState title="Find people">Search for someone by name, or paste their npub to go straight to them.</EmptyState>
      ) : !results ? (
        <RowPlaceholders />
      ) : results.length === 0 ? (
        <EmptyState title={`Nobody found for "${query}"`} />
      ) : (
        <PeopleList pubkeys={results} pool={pool} follows={follows} />
      )}
    </div>
  );
}
