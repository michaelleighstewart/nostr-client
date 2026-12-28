import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { SimplePool } from 'nostr-tools';
import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { People, findPeople } from '../utils/peopleSearch';
import { POPULAR_TOPICS, topicPath } from '../utils/topics';
import { useFollows } from '../utils/useFollows';
import PeopleList from './PeopleList';
import { EmptyState, PageHeader, RowPlaceholders } from './ui';

interface SearchProps {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

export default function Search({ pool, nostrExists, keyValue }: SearchProps) {
  // Kept in the address so that going back from a profile shows the results again
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const query = params.get('q') ?? '';
  const [text, setText] = useState(query);
  const [results, setResults] = useState<People | null>(null);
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
    if (/^#[\p{L}\p{M}\p{N}_]+$/u.test(trimmed)) navigate(topicPath(trimmed));
    else setParams(trimmed ? { q: trimmed } : {});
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
            placeholder="Name, npub or #topic"
            aria-label="Search by name, npub or topic"
            className="input-field !pl-10"
            autoFocus
          />
        </div>
        <button type="submit" className="btn-primary text-sm">Search</button>
      </form>
      {/^[\p{L}\p{M}\p{N}_]{1,30}$/u.test(query) && (
        <Link to={topicPath(query.toLowerCase())} className="card block p-4 mb-4 text-sm font-medium text-violet-400 hover:text-violet-300">
          See posts about #{query.toLowerCase()}
        </Link>
      )}
      {failed ? (
        <EmptyState title="Search isn't working right now">Try again in a moment, or paste someone's npub.</EmptyState>
      ) : !query ? (
        <>
          <EmptyState title="Find people">Search for someone by name, or paste their npub to go straight to them.</EmptyState>
          <h2 className="text-sm font-semibold text-white mt-6 mb-3">Browse topics</h2>
          <div className="flex flex-wrap gap-2">
            {POPULAR_TOPICS.map(topic => <Link key={topic} to={topicPath(topic)} className="tab hover:text-white">#{topic}</Link>)}
          </div>
        </>
      ) : !results ? (
        <RowPlaceholders />
      ) : results.size === 0 ? (
        <EmptyState title={`Nobody found for "${query}"`} />
      ) : (
        <PeopleList pubkeys={[...results.keys()]} known={results} pool={pool} follows={follows} />
      )}
    </div>
  );
}
