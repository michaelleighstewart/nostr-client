import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SimplePool } from 'nostr-tools';
import { PlusIcon } from '@heroicons/react/24/outline';
import Loading from './Loading';
import AlgorithmForm, { NO_WEIGHTS, TypedTopics } from './AlgorithmForm';
import AlgorithmPreview from './AlgorithmPreview';
import ShareAlgorithm from './ShareAlgorithm';
import { Dialog, EmptyState, PageHeader } from './ui';
import {
  AlgorithmSettings, DEFAULT_ALGORITHM, clearDraft, deleteAlgorithm, draftFromState, getAlgorithms, getSyncState, keepDraft, readDraft, saveAlgorithm
} from '../utils/algoStorage';
import { INCLUDES } from '../utils/algoDescription';
import { SharedAlgorithm, fetchOwnShared, stopSharing } from '../utils/algoShare';
import { Account, pullAlgorithms, syncAlgorithms } from '../utils/algoSync';
import { getFeed } from '../utils/feed';
import { addTopics } from '../utils/topics';
import { showCustomToast } from './CustomToast';
import { getUserPublicKey } from '../utils/profileUtils';
import { useRelaysReady } from '../utils/relayPool';

interface BYOAlgorithmProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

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

const NOTHING_TYPED: TypedTopics = { boost: '', mute: '' };

const BYOAlgorithm: React.FC<BYOAlgorithmProps> = ({ keyValue, pool, nostrExists }) => {
  const [userPublicKey, setUserPublicKey] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [algorithms, setAlgorithms] = useState<AlgorithmSettings[]>([]);
  // The algorithm being edited. Nothing is stored until it is saved.
  const [draft, setDraft] = useState<AlgorithmSettings | null>(null);
  const [choosingStart, setChoosingStart] = useState(false);
  // What to do once the user agrees to lose their changes
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const [deleting, setDeleting] = useState(false);
  // On phones there's only room for one at a time
  const [view, setView] = useState<'settings' | 'preview'>('settings');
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
        const wanted = saved.find(({ algoId }) => algoId === location.state?.edit);
        setDraft(prev => (prev?.algoId === 'new' ? prev : wanted ?? readDraft(pubkey) ?? saved[0] ?? null));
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

  // Kept while looking at a note from the preview, or another page
  const saved = savedId ? algorithms.find(a => a.algoId === savedId) : undefined;
  const isNew = draft?.algoId === 'new';
  const isEdited = !!draft && !!saved && JSON.stringify(saved) !== JSON.stringify(draft);
  useEffect(() => {
    if (!userPublicKey) return;
    if (draft && (isNew || isEdited)) keepDraft(userPublicKey, draft);
    else clearDraft(userPublicKey);
  }, [userPublicKey, draft, isNew, isEdited]);

  if (error) {
    return <div className="page"><EmptyState title="Couldn't load your algorithms">Please refresh to try again.</EmptyState></div>;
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
      sync('Algorithm saved');
    } catch (err) {
      console.error('Error saving algorithm:', err);
      showCustomToast('Failed to save algorithm. Please try again.', 'error');
    }
  };

  const handleDelete = async () => {
    if (!draft) return;
    setDeleting(false);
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
  const hasUnsavedChanges = isEdited || !!typed.boost.trim() || !!typed.mute.trim();
  const canSave = !!draft?.name.trim() && !includesNothing && !hasNobody;
  /** Checks first if that would lose something */
  const leave = (go: () => void) => {
    if (hasUnsavedChanges || (isNew && !choosingStart)) setLeaving({ go });
    else go();
  };

  if (!draft || choosingStart) {
    return (
      <div className="page mx-auto max-w-2xl">
        <PageHeader title="Build your own feed" />
        {syncNote}
        <p className="text-sm text-gray-400 mb-4">You decide what your feed shows, not a company. Pick a starting point, then change anything you like.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {STARTING_POINTS.map(({ description, settings }) => (
            <button
              key={settings.name}
              type="button"
              className="card p-4 text-left hover:border-violet-500 transition-colors"
              onClick={() => {
                edit({ ...DEFAULT_ALGORITHM, ...settings });
                setChoosingStart(false);
                setView('settings');
              }}
            >
              <span className="block font-semibold text-white">{settings.name}</span>
              <span className="block text-sm text-gray-400">{description}</span>
            </button>
          ))}
        </div>
        {draft && <button type="button" onClick={() => setChoosingStart(false)} className="btn-secondary text-sm mt-4">Cancel</button>}
      </div>
    );
  }

  const showInFeed = () => {
    if (!pool || !saved) return;
    getFeed({ pool, isLoggedIn: true, nostrExists: !!nostrExists, keyValue }).use(saved);
    navigate('/');
  };

  return (
    <div className="page">
      <PageHeader title="Algorithms">
        <button type="button" onClick={() => leave(() => setChoosingStart(true))} className="btn-secondary text-sm flex items-center gap-1.5">
          <PlusIcon className="h-4 w-4" /> New
        </button>
      </PageHeader>
      {syncNote}
      {algorithms.length > 0 && (
        <div className="flex gap-2 mb-4 overflow-x-auto pb-1" role="group" aria-label="Your algorithms">
          {isNew && <span className="tab tab-active">{draft.name || 'New algorithm'}</span>}
          {algorithms.map(algorithm => (
            <button
              key={algorithm.algoId}
              type="button"
              aria-pressed={algorithm.algoId === draft.algoId}
              onClick={() => { if (algorithm.algoId !== draft.algoId) leave(() => edit(algorithm)); }}
              className={`tab ${algorithm.algoId === draft.algoId ? 'tab-active' : ''}`}
            >
              {algorithm.name || 'Unnamed Algorithm'}
            </button>
          ))}
        </div>
      )}

      <div className="lg:hidden sticky top-0 z-20 -mx-4 px-4 py-2 mb-2 bg-[var(--color-bg-primary)] flex gap-2" role="group" aria-label="View">
        {(['settings', 'preview'] as const).map(name => (
          <button key={name} type="button" aria-pressed={view === name} onClick={() => { setView(name); window.scrollTo(0, 0); }}
            className={`tab flex-1 capitalize ${view === name ? 'tab-active' : ''}`}>
            {name}
          </button>
        ))}
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)] lg:gap-6 lg:items-start">
        <div className={`${view === 'settings' ? '' : 'hidden'} lg:block min-w-0`}>
          <AlgorithmForm
            key={draft.algoId}
            algorithm={draft}
            pool={pool}
            pubkey={userPublicKey}
            typed={typed}
            onChange={update}
            onType={setTyped}
            onAddTopics={key => {
              setDraft(withTopics(draft, { ...NOTHING_TYPED, [key]: typed[key] }));
              setTyped({ ...typed, [key]: '' });
            }}
          />
          {saved && account && (
            <div className="mt-4 space-y-4">
              <ShareAlgorithm
                key={saved.algoId}
                algorithm={saved}
                hasUnsavedChanges={hasUnsavedChanges}
                account={account}
                shared={shared}
                onChange={setShared}
              />
              <button type="button" onClick={() => setDeleting(true)} className="text-sm text-red-400 hover:text-red-300">Delete this algorithm</button>
            </div>
          )}
          <p className="text-xs text-gray-500 my-4">Saved to your Nostr account, encrypted so only you can read them.</p>
        </div>
        <div className={`${view === 'preview' ? '' : 'hidden'} lg:block min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100vh-6.5rem)] lg:overflow-y-auto lg:pr-1`}>
          {includesNothing || hasNobody
            ? <EmptyState title="Nothing to preview yet">{hasNobody ? 'Add someone to see their notes.' : 'Choose what to include.'}</EmptyState>
            : <AlgorithmPreview algorithm={draft} pool={pool} pubkey={userPublicKey} nostrExists={nostrExists} keyValue={keyValue} />}
        </div>
      </div>

      <div className="sticky bottom-14 md:bottom-0 z-20 -mx-4 px-4 pt-3 pb-5 md:pb-3 bg-[var(--color-bg-primary)] border-t border-white/5 flex items-center gap-3">
        <p className="text-sm text-gray-400 flex-1 min-w-0 truncate">
          {isNew ? (draft.name.trim() ? 'Not saved yet' : 'Give it a name to save it') : hasUnsavedChanges ? 'Unsaved changes' : 'Saved'}
        </p>
        {isNew || hasUnsavedChanges ? (
          <>
            <button type="button" onClick={() => leave(() => edit(saved ?? algorithms[0] ?? null))} className="btn-ghost text-sm py-2 px-3">
              {isNew ? 'Cancel' : 'Discard'}
            </button>
            <button type="button" onClick={handleSave} disabled={!canSave} className="btn-primary text-sm disabled:opacity-50 disabled:cursor-not-allowed">
              {isNew ? 'Create' : 'Save'}
            </button>
          </>
        ) : (
          <button type="button" onClick={showInFeed} className="btn-primary text-sm">Use in my feed</button>
        )}
      </div>

      {leaving && (
        <Dialog title={isNew ? 'Discard this algorithm?' : 'Discard your changes?'} onClose={() => setLeaving(null)}>
          <p className="text-sm text-gray-300 mb-5">
            {isNew ? "It hasn't been saved, so it will be lost." : `"${draft.name}" will go back to how it was last saved.`}
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary text-sm" onClick={() => setLeaving(null)} autoFocus>Keep editing</button>
            <button type="button" className="btn-danger text-sm" onClick={() => { setLeaving(null); setTyped(NOTHING_TYPED); if (!isNew && saved) setDraft(saved); leaving.go(); }}>Discard</button>
          </div>
        </Dialog>
      )}
      {deleting && (
        <Dialog title={`Delete "${draft.name}"?`} onClose={() => setDeleting(false)}>
          <p className="text-sm text-gray-300 mb-5">
            This can't be undone.{shared?.algorithm && ' Its share link will stop working.'}
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary text-sm" onClick={() => setDeleting(false)} autoFocus>Cancel</button>
            <button type="button" className="btn-danger text-sm" onClick={handleDelete}>Delete</button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

export default BYOAlgorithm;
