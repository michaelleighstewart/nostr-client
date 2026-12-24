import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SimplePool, nip19 } from 'nostr-tools';
import { PlusCircleIcon, UserCircleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import Loading from './Loading';
import AlgorithmPreview from './AlgorithmPreview';
import ShareAlgorithm from './ShareAlgorithm';
import { AlgorithmSettings, DEFAULT_ALGORITHM, RankingWeights, deleteAlgorithm, draftFromState, getAlgorithms, getSyncState, saveAlgorithm } from '../utils/algoStorage';
import { INCLUDES, LEVELS, LOOK_BACK, SIGNALS } from '../utils/algoDescription';
import { SharedAlgorithm, fetchOwnShared, stopSharing } from '../utils/algoShare';
import { Account, pullAlgorithms, syncAlgorithms } from '../utils/algoSync';
import { isNewestFirst, isRanked } from '../utils/ranking';
import { addTopics } from '../utils/topics';
import { showCustomToast } from './CustomToast';
import { getUserPublicKey } from '../utils/profileUtils';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { useRelaysReady } from '../utils/relayPool';

interface BYOAlgorithmProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const NO_WEIGHTS: RankingWeights = { recency: 0, network: 0, replies: 0, reposts: 0, likes: 0, zaps: 0, quiet: 0 };

const STARTING_POINTS: { description: string; settings: Partial<AlgorithmSettings> }[] = [
  {
    description: 'The best of the last day',
    settings: {
      name: 'Catch me up', byoReplies: false, maxPerPerson: 2, windowHours: 24,
      weights: { ...NO_WEIGHTS, network: 2, replies: 2, zaps: 2, likes: 1, reposts: 1 }
    }
  },
  {
    description: 'What people you follow are responding to',
    settings: {
      name: 'Popular with my network', byoDegrees: 2, byoReplies: false, maxPerPerson: 2, windowHours: 24,
      weights: { ...NO_WEIGHTS, recency: 1, network: 3 }
    }
  },
  {
    description: "People who don't post often, so you don't miss them",
    settings: {
      name: 'Quiet voices', byoReposts: false, byoReplies: false, maxPerPerson: 1, windowHours: 72,
      weights: { ...NO_WEIGHTS, recency: 1, quiet: 3 }
    }
  },
  { description: 'Everything in order, with no ranking', settings: { name: 'Newest first' } },
];

const TOPIC_LISTS = [
  { key: 'boost', label: 'Show more about', placeholder: 'bitcoin, #art, world cup' },
  { key: 'mute', label: 'Hide notes about', placeholder: 'politics, #ad' },
] as const;
const NOTHING_TYPED = { boost: '', mute: '' };

interface PickedPeopleProps {
  people: string[];
  pool: SimplePool | null;
  onChange: (people: string[]) => void;
  onUseFollowing: () => void;
}

/** The people an algorithm was made from, when they were picked by hand. */
const PickedPeople: React.FC<PickedPeopleProps> = ({ people, pool, onChange, onUseFollowing }) => {
  const isPoolReady = useRelaysReady(pool);
  const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
  // Most recent last, so a mistaken removal can be undone
  const [removed, setRemoved] = useState<string[]>([]);

  useEffect(() => {
    if (!pool || !isPoolReady) return;
    loadMetadata(pool, people).then(loaded => setMetadata(prev => ({ ...prev, ...loaded })));
  }, [pool, isPoolReady, people]);

  const nameOf = (pk: string) => metadata[pk]?.name || `${nip19.npubEncode(pk).slice(0, 12)}...`;
  const undo = () => {
    onChange([...people, removed[removed.length - 1]]);
    setRemoved(removed.slice(0, -1));
  };

  return (
    <div className="py-2">
      <p className="text-sm font-medium mb-2">Show notes from {people.length} {people.length === 1 ? 'person' : 'people'} you picked</p>
      {people.length > 0 && (
        <ul className="card p-3 flex flex-wrap gap-2 max-h-48 overflow-y-auto">
          {people.map(pk => (
            <li key={pk} className="flex items-center gap-2 max-w-full bg-white/5 rounded-full p-1 pr-2">
              {metadata[pk]?.picture
                ? <img src={metadata[pk].picture} alt="" loading="lazy" className="w-6 h-6 shrink-0 rounded-full object-cover" />
                : <UserCircleIcon className="w-6 h-6 shrink-0 text-gray-500" />}
              <span className="text-sm truncate max-w-[10rem]">{nameOf(pk)}</span>
              <button
                onClick={() => {
                  onChange(people.filter(p => p !== pk));
                  setRemoved([...removed, pk]);
                }}
                title="Remove"
                aria-label={`Remove ${nameOf(pk)}`}
              >
                <XMarkIcon className="h-4 w-4 text-gray-400 hover:text-white" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {people.length === 0 && <p className="text-red-500 text-sm">Add someone back, or switch to people you follow</p>}
      <div className="flex gap-4 mt-2 text-sm text-violet-400">
        {removed.length > 0 && (
          <button onClick={undo} className="hover:text-violet-300">Add back {nameOf(removed[removed.length - 1])}</button>
        )}
        <button onClick={onUseFollowing} className="hover:text-violet-300">Switch to people I follow</button>
      </div>
    </div>
  );
};

const BYOAlgorithm: React.FC<BYOAlgorithmProps> = ({ keyValue, pool, nostrExists }) => {
  const [userPublicKey, setUserPublicKey] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [algorithms, setAlgorithms] = useState<AlgorithmSettings[]>([]);
  // The algorithm being edited. Nothing is stored until it is saved.
  const [draft, setDraft] = useState<AlgorithmSettings | null>(null);
  const [choosingStart, setChoosingStart] = useState(false);
  // Topics typed but not added yet, which saving adds too
  const [typed, setTyped] = useState(NOTHING_TYPED);
  // Whether the user's Nostr account has everything that's saved here
  const [syncStatus, setSyncStatus] = useState<'synced' | 'syncing' | 'pending'>('synced');
  // The public copy of the algorithm being edited: null if there is none, undefined until known
  const [shared, setShared] = useState<SharedAlgorithm | null>();
  const isPoolReady = useRelaysReady(pool);
  const location = useLocation();
  const navigate = useNavigate();

  // The social graph can open this page with a group of people to start from
  useEffect(() => {
    const incoming = draftFromState(location.state);
    if (!incoming) return;
    setDraft(incoming);
    setChoosingStart(false);
    // Used up, so refreshing or going back doesn't start it again
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state]);

  useEffect(() => {
    getUserPublicKey(nostrExists ?? false, keyValue)
      .then(pubkey => {
        const saved = getAlgorithms(pubkey);
        setAlgorithms(saved);
        // Keep an unsaved draft, such as one just started from a group
        setDraft(prev => (prev?.algoId === 'new' ? prev : saved[0] ?? null));
        setUserPublicKey(pubkey);
      })
      .catch(err => {
        console.error('Error loading algorithms:', err);
        setError(true);
      });
  }, [nostrExists, keyValue]);

  // Pick up algorithms made on other devices
  useEffect(() => {
    if (!pool || !isPoolReady || !userPublicKey) return;
    let cancelled = false;
    const before = getAlgorithms(userPublicKey);
    pullAlgorithms({ pool, pubkey: userPublicKey, nostrExists, keyValue }).then(() => {
      if (cancelled) return;
      const after = getAlgorithms(userPublicKey);
      setAlgorithms(after);
      setSyncStatus(prev => (prev === 'syncing' ? prev : getSyncState(userPublicKey).pending ? 'pending' : 'synced'));
      // Leave the one being edited alone if it's new or has been changed
      setDraft(prev => {
        if (!prev) return after[0] ?? null;
        const isUntouched = before.some(a => JSON.stringify(a) === JSON.stringify(prev));
        return isUntouched ? after.find(a => a.algoId === prev.algoId) ?? after[0] ?? null : prev;
      });
    });
    return () => { cancelled = true; };
  }, [pool, isPoolReady, userPublicKey, nostrExists]);

  const savedId = draft && draft.algoId !== 'new' ? draft.algoId : null;
  useEffect(() => {
    setShared(undefined);
    if (!pool || !isPoolReady || !userPublicKey || !savedId) return;
    let cancelled = false;
    fetchOwnShared(pool, userPublicKey, savedId).then(found => { if (!cancelled) setShared(found); });
    return () => { cancelled = true; };
  }, [pool, isPoolReady, userPublicKey, savedId]);

  if (error) {
    return <div className="card p-8 mt-4 text-center text-red-400 text-sm">Couldn't load your algorithms. Please refresh to try again.</div>;
  }
  if (!userPublicKey) {
    return <Loading vCentered={false} />;
  }

  const account: Account | null = pool && { pool, pubkey: userPublicKey, nostrExists, keyValue };

  /** Copies what's saved here to the user's Nostr account. The browser's copy is safe either way. */
  const sync = async (done: string) => {
    setSyncStatus('syncing');
    try {
      if (!account) throw new Error('Not connected to any relays');
      await syncAlgorithms(account);
      showCustomToast(done);
    } catch (err) {
      console.error('Error saving to Nostr account:', err);
      showCustomToast("Saved in this browser, but couldn't update your Nostr account.", 'error');
    }
    setAlgorithms(getAlgorithms(userPublicKey));
    setSyncStatus(getSyncState(userPublicKey).pending ? 'pending' : 'synced');
  };

  /** Moves on to another algorithm, or none. */
  const edit = (algorithm: AlgorithmSettings | null) => {
    setDraft(algorithm);
    setTyped(NOTHING_TYPED);
  };

  const isNew = draft?.algoId === 'new';
  const includesNothing = !!draft && !INCLUDES.some(({ key }) => draft[key]);
  const hasNobody = draft?.people?.length === 0;
  const update = (changes: Partial<AlgorithmSettings>) => setDraft(prev => prev && { ...prev, ...changes });

  /** The algorithm with any typed topics added. The latest choice wins if one is both boosted and muted. */
  const withTopics = (algorithm: AlgorithmSettings, { boost, mute }: typeof NOTHING_TYPED): AlgorithmSettings => {
    const boosted = addTopics([], boost);
    const muted = addTopics([], mute);
    return {
      ...algorithm,
      boost: addTopics(algorithm.boost.filter(topic => !muted.includes(topic)), boost),
      mute: addTopics(algorithm.mute.filter(topic => !boosted.includes(topic)), mute).filter(topic => !boosted.includes(topic))
    };
  };

  const handleSave = () => {
    if (!draft) return;
    try {
      const saved = saveAlgorithm(userPublicKey, { ...withTopics(draft, typed), name: draft.name.trim() });
      const updated = getAlgorithms(userPublicKey);
      setAlgorithms(updated);
      edit(updated.find(a => a.algoId === saved.algoId) ?? saved);
      sync('Algorithm saved. Choose it at the top of your feed.');
    } catch (err) {
      console.error('Error saving algorithm:', err);
      showCustomToast('Failed to save algorithm. Please try again.', 'error');
    }
  };

  const handleDelete = async () => {
    if (!draft) return;
    const link = shared?.algorithm ? ' Its share link will stop working.' : '';
    if (!window.confirm(`Delete "${draft.name}"?${link}`)) return;
    if (shared?.algorithm && account) {
      try {
        setShared(await stopSharing(account, draft.algoId, shared));
      } catch (err) {
        console.error('Error stopping sharing:', err);
        showCustomToast("Couldn't stop sharing it, so it wasn't deleted. Please try again.", 'error');
        return;
      }
    }
    deleteAlgorithm(userPublicKey, draft.algoId);
    const remaining = getAlgorithms(userPublicKey);
    setAlgorithms(remaining);
    edit(remaining[0] ?? null);
    sync('Algorithm deleted');
  };

  const syncNote = syncStatus === 'syncing'
    ? <p className="text-sm text-gray-400 mb-4" role="status">Updating your Nostr account...</p>
    : syncStatus === 'pending' && (
      <p className="text-sm text-gray-400 mb-4" role="status">
        Some changes are only in this browser.{' '}
        <button onClick={() => sync('Saved to your Nostr account')} className="text-violet-400 hover:text-violet-300">
          Save to your Nostr account
        </button>
      </p>
    );
  const saved = savedId ? algorithms.find(a => a.algoId === savedId) : undefined;
  const hasUnsavedChanges = !!saved && (JSON.stringify(saved) !== JSON.stringify(draft) || !!typed.boost.trim() || !!typed.mute.trim());

  if (!draft || choosingStart) {
    return (
      <div className="pt-4 pb-20 md:pb-8 px-4 max-w-2xl mx-auto">
        {syncNote}
        <h1 className="text-lg font-bold mb-1">Build your own feed</h1>
        <p className="text-sm text-gray-400 mb-4">Pick a starting point. You can change everything about it.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {STARTING_POINTS.map(({ description, settings }) => (
            <button
              key={settings.name}
              className="card p-4 text-left hover:border-violet-500 transition-colors"
              onClick={() => {
                edit({ ...DEFAULT_ALGORITHM, ...settings });
                setChoosingStart(false);
              }}
            >
              <span className="block font-semibold text-white">{settings.name}</span>
              <span className="block text-sm text-gray-400">{description}</span>
            </button>
          ))}
        </div>
        {draft && <button onClick={() => setChoosingStart(false)} className="btn-secondary mt-4">Cancel</button>}
      </div>
    );
  }

  return (
    <div className="pt-4 pb-20 md:pb-8 px-4 max-w-2xl mx-auto">
      {syncNote}
      {!isNew && (
        <div className="mb-4">
          <label htmlFor="algorithm" className="block text-sm font-medium mb-2">Select Algorithm</label>
          <div className="flex items-center space-x-2">
            <select
              id="algorithm"
              value={draft.algoId}
              onChange={e => edit(algorithms.find(a => a.algoId === e.target.value) ?? null)}
              className="input-field flex-grow"
            >
              {algorithms.map(algo => (
                <option key={algo.algoId} value={algo.algoId}>{algo.name || 'Unnamed Algorithm'}</option>
              ))}
            </select>
            <button onClick={() => setChoosingStart(true)} title="Create New Algorithm" aria-label="Create New Algorithm">
              <PlusCircleIcon className="h-6 w-6 text-violet-500 hover:text-white transition duration-200" />
            </button>
          </div>
        </div>
      )}
      <div className="space-y-6">
        <div className="py-2">
          <label htmlFor="name" className="block text-sm font-medium mb-2">Algorithm Name*</label>
          <input
            id="name"
            type="text"
            value={draft.name}
            onChange={e => update({ name: e.target.value })}
            className="input-field"
            placeholder="Enter algorithm name"
          />
        </div>
        {draft.people ? (
          <PickedPeople
            key={draft.algoId}
            people={draft.people}
            pool={pool}
            onChange={people => update({ people })}
            onUseFollowing={() => update({ people: undefined, byoDegrees: 1 })}
          />
        ) : (
          <div className="py-2">
            <label htmlFor="degrees" className="block text-sm font-medium mb-2">Show notes from</label>
            <select
              id="degrees"
              value={draft.byoDegrees >= 2 ? 2 : 1}
              onChange={e => update({ byoDegrees: Number(e.target.value) })}
              className="input-field"
            >
              <option value={1}>People I follow</option>
              <option value={2}>People I follow, and the people they follow most</option>
            </select>
          </div>
        )}
        <div className="card px-4 py-8 sm:p-8 relative">
          <span className="absolute -top-3 left-3 bg-[var(--color-bg-card)] p-2 text-med font-medium">Include</span>
          <div className="space-y-2">
            {INCLUDES.map(({ key, label }) => (
              <div key={key} className="flex items-center">
                <input
                  type="checkbox"
                  id={key}
                  checked={draft[key]}
                  onChange={e => update({ [key]: e.target.checked })}
                  className="mr-2"
                />
                <label htmlFor={key} className="text-sm font-medium">{label}</label>
              </div>
            ))}
          </div>
          {includesNothing && <p className="text-red-500 text-sm mt-3">Choose at least one</p>}
        </div>
        <div className="card px-4 py-8 sm:p-8 relative">
          <span className="absolute -top-3 left-3 bg-[var(--color-bg-card)] p-2 text-med font-medium">What matters</span>
          <div className="space-y-3">
            {SIGNALS.map(({ key, label }) => (
              <div key={key} className="flex items-center gap-3">
                <label htmlFor={`weight-${key}`} className="text-sm flex-1">{label}</label>
                <input
                  type="range"
                  id={`weight-${key}`}
                  min={0}
                  max={3}
                  value={draft.weights[key]}
                  aria-valuetext={LEVELS[draft.weights[key]]}
                  onChange={e => update({ weights: { ...draft.weights, [key]: Number(e.target.value) } })}
                  className="w-24 sm:w-40 accent-violet-500"
                />
                <span className="text-xs text-gray-400 w-14">{LEVELS[draft.weights[key]]}</span>
              </div>
            ))}
          </div>
          {isNewestFirst(draft) && (
            <p className="text-sm text-gray-400 mt-4">Notes are listed newest first until you turn something else up.</p>
          )}
        </div>
        <div className="card px-4 py-8 sm:p-8 relative">
          <span className="absolute -top-3 left-3 bg-[var(--color-bg-card)] p-2 text-med font-medium">Topics</span>
          <div className="space-y-5">
            {TOPIC_LISTS.map(({ key, label, placeholder }) => (
              <form
                key={key}
                onSubmit={e => {
                  e.preventDefault();
                  setDraft(withTopics(draft, { ...NOTHING_TYPED, [key]: typed[key] }));
                  setTyped({ ...typed, [key]: '' });
                }}
              >
                <label htmlFor={key} className="block text-sm font-medium mb-2">{label}</label>
                <div className="flex gap-2">
                  <input
                    id={key}
                    type="text"
                    value={typed[key]}
                    onChange={e => setTyped({ ...typed, [key]: e.target.value })}
                    className="input-field flex-1 min-w-0"
                    placeholder={placeholder}
                    autoCapitalize="none"
                    autoComplete="off"
                  />
                  <button type="submit" className="btn-secondary" disabled={!typed[key].trim()}>Add</button>
                </div>
                {draft[key].length > 0 && (
                  <ul className="flex flex-wrap gap-2 mt-3">
                    {draft[key].map(topic => (
                      <li key={topic} className="flex items-center gap-2 max-w-full bg-white/5 rounded-full py-1 px-3">
                        <span className="text-sm truncate">{topic}</span>
                        <button
                          type="button"
                          onClick={() => update({ [key]: draft[key].filter(t => t !== topic) })}
                          title="Remove"
                          aria-label={`Remove ${topic}`}
                        >
                          <XMarkIcon className="h-4 w-4 text-gray-400 hover:text-white" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </form>
            ))}
          </div>
          <p className="text-sm text-gray-400 mt-4">Matches whole words, phrases and hashtags. Start with # to match only the hashtag.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="per-person" className="block text-sm font-medium mb-2">Most notes per person</label>
            <select
              id="per-person"
              value={draft.maxPerPerson}
              onChange={e => update({ maxPerPerson: Number(e.target.value) })}
              className="input-field"
            >
              <option value={0}>No limit</option>
              {[1, 2, 3, 5].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          {isRanked(draft) && (
            <div>
              <label htmlFor="window" className="block text-sm font-medium mb-2">Look back</label>
              <select
                id="window"
                value={draft.windowHours}
                onChange={e => update({ windowHours: Number(e.target.value) })}
                className="input-field"
              >
                {LOOK_BACK.map(({ hours, label }) => <option key={hours} value={hours}>{label}</option>)}
              </select>
            </div>
          )}
        </div>
        <div className="flex space-x-4 pt-4">
          <button
            onClick={handleSave}
            className="btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={!draft.name.trim() || includesNothing || hasNobody}
          >
            {isNew ? 'Create Algorithm' : 'Update Algorithm'}
          </button>
          {isNew
            ? <button onClick={() => edit(algorithms[0] ?? null)} className="btn-secondary flex-1">Cancel</button>
            : <button onClick={handleDelete} className="btn-secondary flex-1">Delete</button>}
        </div>
        <p className="text-sm text-gray-400">Your algorithms are saved to your Nostr account, encrypted so only you can read them.</p>
        {saved && account && (
          <ShareAlgorithm
            key={saved.algoId}
            algorithm={saved}
            hasUnsavedChanges={hasUnsavedChanges}
            account={account}
            shared={shared}
            onChange={setShared}
          />
        )}
      </div>
      {!includesNothing && !hasNobody && <AlgorithmPreview algorithm={draft} pool={pool} pubkey={userPublicKey} />}
    </div>
  );
};

export default BYOAlgorithm;
