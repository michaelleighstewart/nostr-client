import React, { useState } from 'react';
import AlgorithmDetails from './AlgorithmDetails';
import { showCustomToast } from './CustomToast';
import { AlgorithmSettings } from '../utils/algoStorage';
import { SharedAlgorithm, isListed, isUpToDate, shareAlgorithm, shareLink, stopSharing } from '../utils/algoShare';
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
  const isInGallery = !!shared?.algorithm && isListed(shared);
  const [listed, setListed] = useState(true);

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
    <section className="card p-4">
      <h2 className="text-sm font-semibold text-white mb-3">Share</h2>
      {published && (
        <div className="mb-4">
          <label htmlFor="share-link" className="block text-sm font-medium mb-2">Anyone with this link can use a copy</label>
          <div className="flex gap-2">
            <input id="share-link" readOnly value={link} onFocus={e => e.target.select()} className="input-field flex-1 min-w-0" />
            <button onClick={copy} className="btn-secondary text-sm">Copy</button>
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
          <label className="flex items-start gap-2 text-sm text-gray-300 cursor-pointer mt-4">
            <input type="checkbox" checked={listed} onChange={event => setListed(event.target.checked)} className="h-4 w-4 mt-0.5 accent-violet-500" />
            List it in the gallery, where anyone can find it
          </label>
          <div className="flex gap-3 mt-5">
            <button
              onClick={() => run(() => shareAlgorithm(account, algorithm, shared ?? null, listed), 'Algorithm shared', "Couldn't share the algorithm")}
              className="btn-primary text-sm disabled:opacity-50"
              disabled={busy || hasUnsavedChanges}
            >
              {busy ? 'Sharing...' : 'Share publicly'}
            </button>
            <button onClick={() => setReviewing(false)} className="btn-secondary text-sm" disabled={busy}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-gray-400 mb-4">
            {!published && 'Give others a link to use this algorithm with the people they follow.'}
            {outdated && "You've changed this algorithm since sharing it. The link still has the old version."}
            {published && !outdated && `The link has your latest saved version.${isInGallery ? ' It\'s also in the gallery.' : ''}`}
          </p>
          <div className="flex flex-wrap gap-3">
            {(!published || outdated) && (
              <button
                onClick={() => { setListed(published ? isInGallery : true); setReviewing(true); }}
                className="btn-secondary text-sm disabled:opacity-50"
                disabled={shared === undefined || hasUnsavedChanges || busy}
              >
                {published ? 'Update shared copy' : 'Share'}
              </button>
            )}
            {published && !outdated && (
              <button
                onClick={() => run(() => shareAlgorithm(account, algorithm, shared, !isInGallery),
                  isInGallery ? 'Removed from the gallery' : 'Added to the gallery', "Couldn't update the gallery")}
                className="btn-secondary text-sm disabled:opacity-50"
                disabled={busy || hasUnsavedChanges}
              >
                {isInGallery ? 'Remove from gallery' : 'List in gallery'}
              </button>
            )}
            {published && (
              <button
                onClick={() => run(() => stopSharing(account, algorithm.algoId, shared), 'No longer shared', "Couldn't stop sharing")}
                className="btn-secondary text-sm disabled:opacity-50"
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
    </section>
  );
};

export default ShareAlgorithm;
