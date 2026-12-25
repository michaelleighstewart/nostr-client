import { XMarkIcon } from '@heroicons/react/24/outline';
import { SimplePool } from 'nostr-tools';
import { KeyboardEvent, useEffect, useId, useState } from 'react';
import { shortNpub } from '../utils/format';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { toPubkey, useRelaysReady } from '../utils/relayPool';
import { Suggestion, usePeopleSuggestions } from '../utils/usePeopleSuggestions';
import { Avatar } from './ui';

interface Props {
  label: string;
  people: string[];
  pool: SimplePool | null;
  onChange: (people: string[]) => void;
}

/** A set of people, which can be added to by name or key. */
export default function PeoplePicker({ label, people, pool, onChange }: Props) {
  const id = useId();
  const isPoolReady = useRelaysReady(pool);
  const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // Most recent last, so a mistaken removal can be undone
  const [removed, setRemoved] = useState<string[]>([]);
  const { suggestions: matches, follows } = usePeopleSuggestions(pool, query.trim());

  useEffect(() => {
    if (!pool || !isPoolReady || people.length === 0) return;
    let cancelled = false;
    loadMetadata(pool, people).then(loaded => { if (!cancelled) setMetadata(prev => ({ ...prev, ...loaded })); });
    return () => { cancelled = true; };
  }, [pool, isPoolReady, people]);

  const typedKey = toPubkey(query.trim().replace(/^nostr:/, ''));
  const suggestions: Suggestion[] = (typedKey ? [{ pubkey: typedKey, name: shortNpub(typedKey) }] : matches)
    .filter(({ pubkey }) => !people.includes(pubkey));
  const nameOf = (pubkey: string) => metadata[pubkey]?.name || shortNpub(pubkey);
  const lastRemoved = removed[removed.length - 1];

  const add = (person: Suggestion) => {
    setMetadata(prev => ({ [person.pubkey]: { name: person.name, picture: person.picture }, ...prev }));
    setRemoved(removed.filter(pubkey => pubkey !== person.pubkey));
    onChange([...people, person.pubkey]);
    setQuery('');
    setActive(0);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || !query) return;
    if (event.key === 'Escape') setQuery('');
    else if (suggestions.length === 0) return;
    else if (event.key === 'ArrowDown') setActive((active + 1) % suggestions.length);
    else if (event.key === 'ArrowUp') setActive((active + suggestions.length - 1) % suggestions.length);
    else if (event.key === 'Enter') add(suggestions[Math.min(active, suggestions.length - 1)]);
    else return;
    event.preventDefault();
  };

  return (
    <div>
      <label htmlFor={id} className="block text-sm text-gray-300 mb-1.5">{label}</label>
      <div className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls={`${id}-list`}
          autoComplete="off"
          className="input-field"
          placeholder="Search people you follow, or paste an npub"
          value={query}
          onChange={event => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={onKeyDown}
          onBlur={() => { if (!typedKey) setQuery(''); }}
        />
        {suggestions.length > 0 && (
          <ul id={`${id}-list`} role="listbox" aria-label="People" className="card absolute left-0 top-full mt-1 z-40 w-full py-1 shadow-xl">
            {suggestions.map((person, index) => (
              <li
                key={person.pubkey}
                role="option"
                aria-selected={index === active}
                // Not click, which comes after the text box has lost focus
                onPointerDown={event => { event.preventDefault(); add(person); }}
                onPointerMove={() => setActive(index)}
                className={`flex items-center gap-3 px-3 py-2 cursor-pointer ${index === active ? 'bg-white/10' : ''}`}
              >
                <Avatar src={person.picture} name={person.name} size="sm" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-white truncate">{person.name}</span>
                  <span className="block text-xs text-gray-500">{follows?.has(person.pubkey) ? 'Following' : shortNpub(person.pubkey)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {people.length > 0 && (
        <ul className="flex flex-wrap gap-2 mt-2 max-h-48 overflow-y-auto">
          {people.map(pubkey => (
            <Chip
              key={pubkey}
              label={nameOf(pubkey)}
              picture={<Avatar src={metadata[pubkey]?.picture} name={nameOf(pubkey)} size="xs" />}
              onRemove={() => {
                onChange(people.filter(other => other !== pubkey));
                setRemoved([...removed, pubkey]);
              }}
            />
          ))}
        </ul>
      )}
      {lastRemoved && (
        <button
          type="button"
          onClick={() => {
            onChange([...people, lastRemoved]);
            setRemoved(removed.slice(0, -1));
          }}
          className="mt-2 text-sm text-violet-400 hover:text-violet-300"
        >
          Add back {nameOf(lastRemoved)}
        </button>
      )}
    </div>
  );
}

/** Something in a list that can be taken out again. */
export function Chip({ label, picture, onRemove }: { label: string; picture?: JSX.Element; onRemove: () => void }) {
  return (
    <li className="flex items-center gap-2 max-w-full bg-white/5 rounded-lg py-1 px-2 text-sm">
      {picture}
      <span className="truncate max-w-[12rem]">{label}</span>
      <button type="button" onClick={onRemove} title="Remove" aria-label={`Remove ${label}`}>
        <XMarkIcon className="h-4 w-4 text-gray-400 hover:text-white" />
      </button>
    </li>
  );
}
