import { ChevronDownIcon } from '@heroicons/react/24/outline';
import { SimplePool } from 'nostr-tools';
import { ReactNode, useEffect, useState } from 'react';
import { INCLUDES, LEVELS, LOOK_BACK, SIGNALS } from '../utils/algoDescription';
import { AlgorithmSettings, RankingWeights } from '../utils/algoStorage';
import { LANGUAGES } from '../utils/language';
import { PersonList, fetchPeopleLists } from '../utils/peopleLists';
import { isNewestFirst, isRanked } from '../utils/ranking';
import { useRelaysReady } from '../utils/relayPool';
import PeoplePicker, { Chip } from './PeoplePicker';

export const NO_WEIGHTS: RankingWeights = { recency: 0, network: 0, replies: 0, reposts: 0, likes: 0, zaps: 0, quiet: 0 };

const ORDERS: { label: string; description: string; weights: RankingWeights }[] = [
  { label: 'Newest', description: 'In order, newest first', weights: { ...NO_WEIGHTS, recency: 1 } },
  { label: 'Popular', description: 'Notes that got the most replies, zaps, likes and reposts', weights: { ...NO_WEIGHTS, network: 2, replies: 2, zaps: 2, likes: 1, reposts: 1 } },
  { label: 'My network', description: 'Notes that people you follow are responding to', weights: { ...NO_WEIGHTS, recency: 1, network: 3 } },
  { label: 'Quiet voices', description: "People who don't post often, so you don't miss them", weights: { ...NO_WEIGHTS, recency: 1, quiet: 3 } },
];

const sameWeights = (a: RankingWeights, b: RankingWeights) =>
  (Object.keys(NO_WEIGHTS) as (keyof RankingWeights)[]).every(key => a[key] === b[key]);

/** Topics typed but not added yet, which saving adds too */
export type TypedTopics = Record<'boost' | 'mute', string>;

const TOPIC_LISTS = [
  { key: 'boost', label: 'More about', placeholder: 'bitcoin, #art, world cup' },
  { key: 'mute', label: 'Hide notes about', placeholder: 'politics, #ad' },
] as const;

interface Props {
  algorithm: AlgorithmSettings;
  pool: SimplePool | null;
  pubkey: string;
  typed: TypedTopics;
  onChange: (changes: Partial<AlgorithmSettings>) => void;
  onType: (typed: TypedTopics) => void;
  onAddTopics: (key: keyof TypedTopics) => void;
}

/** Everything about an algorithm that can be changed, with the main choices first. */
export default function AlgorithmForm({ algorithm, pool, pubkey, typed, onChange, onType, onAddTopics }: Props) {
  const { people, weights } = algorithm;
  const order = isNewestFirst(algorithm) ? ORDERS[0] : ORDERS.find(option => sameWeights(option.weights, weights));
  const source = people ? 'picked' : algorithm.byoDegrees >= 2 ? 'network' : 'following';
  const includesNothing = !INCLUDES.some(({ key }) => algorithm[key]);

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="name" className="block text-sm font-semibold text-white mb-2">Name</label>
        <input
          id="name"
          type="text"
          value={algorithm.name}
          onChange={event => onChange({ name: event.target.value })}
          className="input-field"
          placeholder="Name your algorithm"
          maxLength={100}
        />
      </div>

      <Section title="Notes from">
        <Choices
          label="Notes from"
          value={source}
          onChange={value => onChange(value === 'picked'
            ? { people: people ?? [] }
            : { people: undefined, byoDegrees: value === 'network' ? 2 : 1 })}
          options={[
            { value: 'following', label: 'People I follow' },
            { value: 'network', label: 'My wider network' },
            { value: 'picked', label: 'People I pick' }
          ]}
        />
        {source === 'network' && <Hint>People you follow, and the people they follow most.</Hint>}
        {people && (
          <>
            <PeoplePicker label="Add people" people={people} pool={pool} onChange={picked => onChange({ people: picked })} />
            <AddFromList pool={pool} pubkey={pubkey} onAdd={added => onChange({ people: [...new Set([...people, ...added])] })} />
            {people.length === 0 && <p className="text-sm text-amber-400">Add at least one person</p>}
          </>
        )}
      </Section>

      <Section title="Put first">
        <Choices
          label="Put first"
          value={order?.label ?? ''}
          onChange={value => onChange({ weights: { ...ORDERS.find(({ label }) => label === value)!.weights } })}
          options={ORDERS.map(({ label }) => ({ value: label, label }))}
        />
        <Hint>{order?.description ?? 'Your own mix, set under Fine-tune.'}</Hint>
        {isRanked(algorithm) && (
          <>
            <p className="text-sm text-gray-300">From the last</p>
            <Choices
              label="From the last"
              value={algorithm.windowHours}
              onChange={windowHours => onChange({ windowHours })}
              options={LOOK_BACK.map(({ hours, label }) => ({ value: hours, label }))}
            />
          </>
        )}
      </Section>

      <Section title="Include">
        <div className="flex flex-wrap gap-2">
          {INCLUDES.map(({ key, label }) => (
            <Toggle key={key} label={label} on={algorithm[key]} onChange={on => onChange({ [key]: on })} />
          ))}
        </div>
        {includesNothing && <p className="text-sm text-amber-400">Choose at least one</p>}
        <Check label="Only with photos or video" checked={algorithm.mediaOnly} onChange={mediaOnly => onChange({ mediaOnly })} />
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="language" className="text-sm text-gray-300">Language</label>
          <select id="language" value={algorithm.language} onChange={event => onChange({ language: event.target.value })} className="input-field max-w-[10rem]">
            <option value="">Any</option>
            {LANGUAGES.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
          </select>
        </div>
        {algorithm.language && <Hint>Short notes go by what the person usually writes in.</Hint>}
      </Section>

      <Section title="Topics">
        {TOPIC_LISTS.map(({ key, label, placeholder }) => (
          <form key={key} onSubmit={event => { event.preventDefault(); onAddTopics(key); }}>
            <label htmlFor={key} className="block text-sm text-gray-300 mb-1.5">{label}</label>
            <div className="flex gap-2">
              <input
                id={key}
                type="text"
                value={typed[key]}
                onChange={event => onType({ ...typed, [key]: event.target.value })}
                className="input-field flex-1 min-w-0"
                placeholder={placeholder}
                autoCapitalize="none"
                autoComplete="off"
              />
              <button type="submit" className="btn-secondary text-sm disabled:opacity-40" disabled={!typed[key].trim()}>Add</button>
            </div>
            {algorithm[key].length > 0 && (
              <ul className="flex flex-wrap gap-2 mt-2">
                {algorithm[key].map(topic => (
                  <Chip key={topic} label={topic} onRemove={() => onChange({ [key]: algorithm[key].filter(other => other !== topic) })} />
                ))}
              </ul>
            )}
          </form>
        ))}
        <Hint>Matches whole words, phrases and hashtags. Start with # to match only the hashtag.</Hint>
      </Section>

      <FineTune algorithm={algorithm} pool={pool} onChange={onChange} />
    </div>
  );
}

function FineTune({ algorithm, pool, onChange }: Pick<Props, 'algorithm' | 'pool' | 'onChange'>) {
  const [open, setOpen] = useState(false);
  const { weights, morePeople, lessPeople, maxPerPerson, zapAmounts } = algorithm;
  return (
    <section className="card">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center justify-between w-full p-4 text-left">
        <span>
          <span className="block text-sm font-semibold text-white">Fine-tune</span>
          <span className="block text-xs text-gray-400">What counts, how much, and who you see more of</span>
        </span>
        <ChevronDownIcon className={`h-5 w-5 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-5">
          <div className="space-y-3">
            {SIGNALS.map(({ key, label }) => (
              <div key={key} className="flex items-center gap-3">
                <label htmlFor={`weight-${key}`} className="text-sm text-gray-300 flex-1">{label}</label>
                <input
                  type="range"
                  id={`weight-${key}`}
                  min={0}
                  max={3}
                  value={weights[key]}
                  aria-valuetext={LEVELS[weights[key]]}
                  onChange={event => onChange({ weights: { ...weights, [key]: Number(event.target.value) } })}
                  className="w-24 accent-violet-500"
                />
                <span className="text-xs text-gray-400 w-12">{LEVELS[weights[key]]}</span>
              </div>
            ))}
            {weights.zaps > 0 && (
              <Check label="Go by how much was zapped, not how many people" checked={zapAmounts} onChange={on => onChange({ zapAmounts: on })} />
            )}
          </div>
          <div className="space-y-1.5">
            <p className="text-sm text-gray-300">Most notes per person</p>
            <Choices
              label="Most notes per person"
              value={maxPerPerson}
              onChange={value => onChange({ maxPerPerson: value })}
              options={[0, 1, 2, 3, 5].map(value => ({ value, label: value ? String(value) : 'Any' }))}
            />
          </div>
          <PeoplePicker
            label="See more from" people={morePeople} pool={pool}
            onChange={people => onChange({ morePeople: people, lessPeople: lessPeople.filter(person => !people.includes(person)) })}
          />
          <PeoplePicker
            label="See less from" people={lessPeople} pool={pool}
            onChange={people => onChange({ lessPeople: people, morePeople: morePeople.filter(person => !people.includes(person)) })}
          />
          <Hint>These two lists stay private, even if you share the algorithm.</Hint>
        </div>
      )}
    </section>
  );
}

/** Lists of people the user has made in this or other Nostr apps. */
function AddFromList({ pool, pubkey, onAdd }: { pool: SimplePool | null; pubkey: string; onAdd: (people: string[]) => void }) {
  const isPoolReady = useRelaysReady(pool);
  const [lists, setLists] = useState<PersonList[]>([]);
  useEffect(() => {
    if (!pool || !isPoolReady) return;
    let cancelled = false;
    fetchPeopleLists(pool, pubkey).then(found => { if (!cancelled) setLists(found); });
    return () => { cancelled = true; };
  }, [pool, isPoolReady, pubkey]);
  if (lists.length === 0) return null;
  return (
    <div>
      <p className="text-sm text-gray-300 mb-1.5">Or add one of your lists</p>
      <div className="flex flex-wrap gap-2">
        {lists.map(({ id, name, people }) => (
          <button key={id} type="button" onClick={() => onAdd(people)} className="tab max-w-full truncate">
            {name} <span className="text-gray-500">{people.length}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="card p-4 space-y-3">
    <h2 className="text-sm font-semibold text-white">{title}</h2>
    {children}
  </section>
);

const Hint = ({ children }: { children: ReactNode }) => <p className="text-xs text-gray-400">{children}</p>;

function Choices<T extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`tab ${option.value === value ? 'tab-active' : ''}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const Toggle = ({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) => (
  <button type="button" aria-pressed={on} onClick={() => onChange(!on)} className={`tab ${on ? 'tab-active' : ''}`}>{label}</button>
);

const Check = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) => (
  <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
    <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} className="h-4 w-4 accent-violet-500" />
    {label}
  </label>
);
