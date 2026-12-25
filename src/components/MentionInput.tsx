import { SimplePool } from 'nostr-tools';
import { KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { Draft } from '../utils/compose';
import { shortNpub } from '../utils/format';
import { Suggestion, usePeopleSuggestions } from '../utils/usePeopleSuggestions';
import { Avatar } from './ui';

interface Props {
  draft: Draft;
  onChange: (change: (current: Draft) => Draft) => void;
  onSubmit: () => void;
  pool: SimplePool;
  label: string;
  disabled: boolean;
}

const TYPING_MENTION = /(^|\s)@([\p{L}\p{N}_.-]{1,30})$/u;

/** A text box that grows as you write and suggests people after an @. */
export default function MentionInput({ draft, onChange, onSubmit, pool, label, disabled }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const caretAfter = useRef<number>();
  const { suggestions, follows } = usePeopleSuggestions(pool, query);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    // Borders aren't part of scrollHeight
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`;
    if (caretAfter.current !== undefined) {
      element.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = undefined;
    }
  }, [draft.text]);

  const isOpen = suggestions.length > 0;

  const readQuery = () => {
    const element = ref.current;
    const next = element && element.selectionStart === element.selectionEnd
      ? element.value.slice(0, element.selectionStart).match(TYPING_MENTION)?.[2] ?? '' : '';
    if (next !== query) {
      setQuery(next);
      setActive(0);
    }
  };

  const pick = ({ pubkey, name }: Suggestion) => {
    const element = ref.current;
    if (!element) return;
    const caret = element.selectionStart;
    const start = caret - query.length - 1;
    // Two people can share a name, so the second is told apart by their key
    const taken = draft.mentions[name] !== undefined && draft.mentions[name] !== pubkey;
    const label = taken ? `${name}_${shortNpub(pubkey).slice(5, 9)}` : name;
    const inserted = `@${label} `;
    caretAfter.current = start + inserted.length;
    onChange(({ text, mentions }) => ({
      text: text.slice(0, start) + inserted + text.slice(caret).replace(/^ /, ''),
      mentions: { ...mentions, [label]: pubkey }
    }));
    setQuery('');
    element.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (!isOpen) return;
    if (event.key === 'ArrowDown') setActive((active + 1) % suggestions.length);
    else if (event.key === 'ArrowUp') setActive((active + suggestions.length - 1) % suggestions.length);
    else if (event.key === 'Enter' || event.key === 'Tab') pick(suggestions[Math.min(active, suggestions.length - 1)]);
    else if (event.key === 'Escape') setQuery('');
    else return;
    event.preventDefault();
  };

  return (
    <div className="relative mb-3">
      <textarea
        ref={ref}
        className="input-field block resize-none overflow-hidden"
        placeholder={label}
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={isOpen ? 'mention-suggestions' : undefined}
        aria-activedescendant={isOpen ? `mention-${suggestions[Math.min(active, suggestions.length - 1)].pubkey}` : undefined}
        value={draft.text}
        onChange={event => {
          const text = event.target.value;
          onChange(current => ({ ...current, text }));
          readQuery();
        }}
        onKeyDown={onKeyDown}
        onClick={readQuery}
        onBlur={() => setQuery('')}
        disabled={disabled}
        rows={2}
      />
      {isOpen && (
        <ul id="mention-suggestions" role="listbox" aria-label="People" className="card absolute left-0 top-full mt-1 z-40 w-full max-w-xs py-1 shadow-xl">
          {suggestions.map((person, index) => (
            <li
              key={person.pubkey}
              id={`mention-${person.pubkey}`}
              role="option"
              aria-selected={index === active}
              // Not click, which comes after the text box has lost focus
              onPointerDown={event => { event.preventDefault(); pick(person); }}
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
  );
}
