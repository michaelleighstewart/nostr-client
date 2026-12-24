import React, { useState } from 'react';
import AlgorithmDetails from './AlgorithmDetails';
import { showCustomToast } from './CustomToast';
import { AlgorithmSettings } from '../utils/algoStorage';
import { SharedAlgorithm, isUpToDate, shareAlgorithm, shareLink, stopSharing } from '../utils/algoShare';
import { Account } from '../utils/algoSync';

interface Props {
  /** The saved version, which is what gets shared */
  algorithm: AlgorithmSettings;
  hasUnsavedChanges: boolean;
  account: Account;
  /** The public copy, null if there is none, undefined while checking */
  shared: SharedAlgorithm | null | undefined;
  onChange: (shared: SharedAlgorithm) => void;
}

/** Publishes an algorithm behind a link, after showing exactly what will be public. */
const ShareAlgorithm: React.FC<Props> = ({ algorithm, hasUnsavedChanges, account, shared, onChange }) => {
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);

  const published = shared?.algorithm;
  const outdated = !!published && !isUpToDate(published, algorithm);
  const link = shareLink(account.pubkey, algorithm.algoId);

  const run = async (action: () => Promise<SharedAlgorithm>, done: string, failed: string) => {
    setBusy(true);
    try {
      onChange(await action());
      setReviewing(false);
      showCustomToast(done);
    } catch (error) {
      console.error(failed, error);
      showCustomToast(`${failed}. Please try again.`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      showCustomToast('Link copied');
    } catch {
      showCustomToast("Couldn't copy. Select the link and copy it instead.", 'error');
    }
  };

  return (
    <div className="card px-4 py-8 sm:p-8 relative">
      <span className="absolute -top-3 left-3 bg-[var(--color-bg-card)] p-2 text-med font-medium">Share</span>
      {published && (
        <div className="mb-4">
          <label htmlFor="share-link" className="block text-sm font-medium mb-2">Anyone with this link can use a copy</label>
          <div className="flex gap-2">
            <input id="share-link" readOnly value={link} onFocus={e => e.target.select()} className="input-field flex-1 min-w-0" />
            <button onClick={copy} className="btn-secondary">Copy</button>
          </div>
        </div>
      )}
      {reviewing ? (
        <>
          <p className="text-sm mb-4">
            This will be public on Nostr under your name. Anyone can read it, and copies may remain after you stop sharing.
          </p>
          <p className="font-semibold mb-2 break-words">{algorithm.name}</p>
          <AlgorithmDetails algorithm={algorithm} />
          <div className="flex gap-3 mt-5">
            <button
              onClick={() => run(() => shareAlgorithm(account, algorithm, shared ?? null), 'Algorithm shared', "Couldn't share the algorithm")}
              className="btn-primary disabled:opacity-50"
              disabled={busy || hasUnsavedChanges}
            >
              {busy ? 'Sharing...' : 'Share publicly'}
            </button>
            <button onClick={() => setReviewing(false)} className="btn-secondary" disabled={busy}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-gray-400 mb-4">
            {!published && 'Give others a link to use this algorithm with the people they follow.'}
            {outdated && "You've changed this algorithm since sharing it. The link still has the old version."}
            {published && !outdated && 'The link has your latest saved version.'}
          </p>
          <div className="flex flex-wrap gap-3">
            {(!published || outdated) && (
              <button
                onClick={() => setReviewing(true)}
                className="btn-secondary disabled:opacity-50"
                disabled={shared === undefined || hasUnsavedChanges || busy}
              >
                {published ? 'Update shared copy' : 'Share'}
              </button>
            )}
            {published && (
              <button
                onClick={() => run(() => stopSharing(account, algorithm.algoId, shared), 'No longer shared', "Couldn't stop sharing")}
                className="btn-secondary disabled:opacity-50"
                disabled={busy}
              >
                {busy ? 'Stopping...' : 'Stop sharing'}
              </button>
            )}
          </div>
        </>
      )}
      {hasUnsavedChanges && (reviewing || !published || outdated) && (
        <p className="text-sm text-gray-400 mt-3">Update the algorithm first, so your changes are included.</p>
      )}
    </div>
  );
};

export default ShareAlgorithm;
