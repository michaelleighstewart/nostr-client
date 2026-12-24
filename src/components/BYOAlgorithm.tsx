import React, { useState, useEffect } from 'react';
import { SimplePool } from 'nostr-tools';
import { PlusCircleIcon } from '@heroicons/react/24/outline';
import Loading from './Loading';
import { AlgorithmSettings, deleteAlgorithm, getAlgorithms, saveAlgorithm } from '../utils/algoStorage';
import { showCustomToast } from './CustomToast';
import { getUserPublicKey } from '../utils/profileUtils';

interface BYOAlgorithmProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const NEW_ALGORITHM: AlgorithmSettings = {
  algoId: 'new',
  name: '',
  byoDegrees: 1,
  byoPosts: true,
  byoReposts: true,
  byoReplies: true,
  basedOn: 'Following',
};

const INCLUDES = [
  { key: 'byoPosts', label: 'Posts' },
  { key: 'byoReposts', label: 'Reposts' },
  { key: 'byoReplies', label: 'Replies' },
] as const;

const BYOAlgorithm: React.FC<BYOAlgorithmProps> = ({ keyValue, nostrExists }) => {
  const [userPublicKey, setUserPublicKey] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [algorithms, setAlgorithms] = useState<AlgorithmSettings[]>([]);
  // The algorithm being edited. Nothing is stored until it is saved.
  const [draft, setDraft] = useState<AlgorithmSettings | null>(null);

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

  if (!draft) {
    return (
      <div className="card p-8 mt-4 text-center max-w-2xl mx-auto">
        <p className="text-sm text-gray-400 mb-4">Build your own feed: choose whose notes you see and what kind.</p>
        <button className="btn-primary" onClick={() => setDraft(NEW_ALGORITHM)}>Create an algorithm</button>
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
            <button onClick={() => setDraft(NEW_ALGORITHM)} title="Create New Algorithm" aria-label="Create New Algorithm">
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
        <div className="card p-8 relative">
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
    </div>
  );
};

export default BYOAlgorithm;
