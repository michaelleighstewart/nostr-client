import React, { useState, useEffect } from 'react';
import { SimplePool } from 'nostr-tools';
import { PlusCircleIcon } from '@heroicons/react/24/outline';
import Loading from './Loading';
import AlgorithmPreview from './AlgorithmPreview';
import { AlgorithmSettings, DEFAULT_ALGORITHM, RankingWeights, deleteAlgorithm, getAlgorithms, saveAlgorithm } from '../utils/algoStorage';
import { isRanked } from '../utils/ranking';
import { showCustomToast } from './CustomToast';
import { getUserPublicKey } from '../utils/profileUtils';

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

const SIGNALS: { key: keyof RankingWeights; label: string }[] = [
  { key: 'recency', label: 'Newer notes' },
  { key: 'network', label: 'Responses from people I follow' },
  { key: 'replies', label: 'Replies' },
  { key: 'zaps', label: 'Zaps' },
  { key: 'reposts', label: 'Reposts' },
  { key: 'likes', label: 'Likes' },
  { key: 'quiet', label: "People who don't post often" },
];
const LEVELS = ['Off', 'Low', 'Medium', 'High'];

const INCLUDES = [
  { key: 'byoPosts', label: 'Posts' },
  { key: 'byoReposts', label: 'Reposts' },
  { key: 'byoReplies', label: 'Replies' },
] as const;

const BYOAlgorithm: React.FC<BYOAlgorithmProps> = ({ keyValue, pool, nostrExists }) => {
  const [userPublicKey, setUserPublicKey] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [algorithms, setAlgorithms] = useState<AlgorithmSettings[]>([]);
  // The algorithm being edited. Nothing is stored until it is saved.
  const [draft, setDraft] = useState<AlgorithmSettings | null>(null);
  const [choosingStart, setChoosingStart] = useState(false);

  useEffect(() => {
    getUserPublicKey(nostrExists ?? false, keyValue)
      .then(pubkey => {
        const saved = getAlgorithms(pubkey);
        setAlgorithms(saved);
        setDraft(saved[0] ?? null);
        setUserPublicKey(pubkey);
      })
      .catch(err => {
        console.error('Error loading algorithms:', err);
        setError(true);
      });
  }, [nostrExists, keyValue]);

  if (error) {
    return <div className="card p-8 mt-4 text-center text-red-400 text-sm">Couldn't load your algorithms. Please refresh to try again.</div>;
  }
  if (!userPublicKey) {
    return <Loading vCentered={false} />;
  }

  const isNew = draft?.algoId === 'new';
  const includesNothing = !!draft && !INCLUDES.some(({ key }) => draft[key]);
  const update = (changes: Partial<AlgorithmSettings>) => setDraft(prev => prev && { ...prev, ...changes });

  const handleSave = () => {
    if (!draft) return;
    try {
      const saved = saveAlgorithm(userPublicKey, { ...draft, name: draft.name.trim() });
      setAlgorithms(getAlgorithms(userPublicKey));
      setDraft(saved);
      showCustomToast('Algorithm saved. Choose it at the top of your feed.', 'success');
    } catch (err) {
      console.error('Error saving algorithm:', err);
      showCustomToast('Failed to save algorithm. Please try again.', 'error');
    }
  };

  const handleDelete = () => {
    if (!draft || !window.confirm(`Delete "${draft.name}"?`)) return;
    deleteAlgorithm(userPublicKey, draft.algoId);
    const remaining = getAlgorithms(userPublicKey);
    setAlgorithms(remaining);
    setDraft(remaining[0] ?? null);
  };

  if (!draft || choosingStart) {
    return (
      <div className="pt-4 pb-20 md:pb-8 px-4 max-w-2xl mx-auto">
        <h1 className="text-lg font-bold mb-1">Build your own feed</h1>
        <p className="text-sm text-gray-400 mb-4">Pick a starting point. You can change everything about it.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {STARTING_POINTS.map(({ description, settings }) => (
            <button
              key={settings.name}
              className="card p-4 text-left hover:border-violet-500 transition-colors"
              onClick={() => {
                setDraft({ ...DEFAULT_ALGORITHM, ...settings });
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
      {!isNew && (
        <div className="mb-4">
          <label htmlFor="algorithm" className="block text-sm font-medium mb-2">Select Algorithm</label>
          <div className="flex items-center space-x-2">
            <select
              id="algorithm"
              value={draft.algoId}
              onChange={e => setDraft(algorithms.find(a => a.algoId === e.target.value) ?? null)}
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
          {!isRanked(draft) && (
            <p className="text-sm text-gray-400 mt-4">Notes are listed newest first until you turn something else up.</p>
          )}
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
                <option value={6}>6 hours</option>
                <option value={24}>1 day</option>
                <option value={72}>3 days</option>
                <option value={168}>1 week</option>
              </select>
            </div>
          )}
        </div>
        <div className="flex space-x-4 pt-4">
          <button
            onClick={handleSave}
            className="btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={!draft.name.trim() || includesNothing}
          >
            {isNew ? 'Create Algorithm' : 'Update Algorithm'}
          </button>
          {isNew
            ? <button onClick={() => setDraft(algorithms[0] ?? null)} className="btn-secondary flex-1">Cancel</button>
            : <button onClick={handleDelete} className="btn-secondary flex-1">Delete</button>}
        </div>
      </div>
      {!includesNothing && <AlgorithmPreview algorithm={draft} pool={pool} pubkey={userPublicKey} />}
    </div>
  );
};

export default BYOAlgorithm;
