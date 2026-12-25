import { useState } from 'react';
import { Account } from '../utils/followUtils';
import { ReportType, isMuted, reportNote, setMuted } from '../utils/mutes';
import { showCustomToast } from './CustomToast';
import { Dialog } from './ui';

const REASONS: { type: ReportType; label: string }[] = [
  { type: 'spam', label: 'Spam or a scam' },
  { type: 'impersonation', label: 'Pretending to be someone else' },
  { type: 'malware', label: 'Links to something harmful' },
  { type: 'nudity', label: 'Nudity or sexual content' },
  { type: 'illegal', label: 'Something illegal' },
  { type: 'other', label: 'Something else' }
];

interface Props {
  noteId: string;
  author: string;
  name: string;
  account: Account;
  onClose: () => void;
}

export default function ReportDialog({ noteId, author, name, account, onClose }: Props) {
  const [reason, setReason] = useState<ReportType>('spam');
  const [alsoMute, setAlsoMute] = useState(true);
  const [busy, setBusy] = useState(false);
  const canMute = !isMuted(author);

  const send = async () => {
    setBusy(true);
    if (!await reportNote(account, noteId, author, reason)) {
      showCustomToast("Couldn't send your report. Please try again.", 'error');
      setBusy(false);
      return;
    }
    showCustomToast('Report sent');
    // Closes first, as muting can take the note off the page
    onClose();
    if (alsoMute && canMute) setMuted(account, author, name, true);
  };

  return (
    <Dialog title="Report this note" onClose={onClose}>
      <fieldset className="space-y-1 mb-4">
        <legend className="text-sm text-gray-400 mb-2">What's wrong with it?</legend>
        {REASONS.map(({ type, label }) => (
          <label key={type} className="flex items-center gap-3 py-1.5 text-sm text-gray-200 cursor-pointer">
            <input type="radio" name="reason" checked={reason === type} onChange={() => setReason(type)} className="accent-violet-500" />
            {label}
          </label>
        ))}
      </fieldset>
      {canMute && (
        <label className="flex items-center gap-3 py-3 border-t border-white/10 text-sm text-gray-200 cursor-pointer">
          <input type="checkbox" checked={alsoMute} onChange={event => setAlsoMute(event.target.checked)} className="accent-violet-500" />
          <span className="truncate">Also mute {name}</span>
        </label>
      )}
      <p className="text-xs text-gray-500 mb-5">Reports go to the relays and, like everything on Nostr, are public.</p>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-danger text-sm disabled:opacity-50" onClick={send} disabled={busy}>{busy ? 'Sending...' : 'Send report'}</button>
      </div>
    </Dialog>
  );
}
