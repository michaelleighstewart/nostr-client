import { SimplePool } from 'nostr-tools';
import { useState } from 'react';
import { setMuted, useMutes } from '../utils/mutes';
import { useFollows } from '../utils/useFollows';
import PeopleList from './PeopleList';
import { EmptyState, PageHeader } from './ui';

interface Props {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

export default function Muted({ pool, nostrExists, keyValue }: Props) {
  const muted = useMutes();
  const follows = useFollows(pool, nostrExists, keyValue);
  const [busy, setBusy] = useState('');

  const unmute = async (pubkey: string, name: string) => {
    setBusy(pubkey);
    await setMuted({ pool, nostrExists, keyValue }, pubkey, name, false);
    setBusy('');
  };

  return (
    <div className="page">
      <PageHeader title="Muted" back />
      {muted.size === 0 ? (
        <EmptyState title="You haven't muted anyone">To mute someone, use the menu on one of their notes.</EmptyState>
      ) : (
        <>
          <p className="text-sm text-gray-400 mb-3">Their notes, replies, alerts and messages are hidden from you. Your list is public.</p>
          <PeopleList
            pubkeys={[...muted].reverse()} pool={pool} follows={follows}
            action={(pubkey, name) => (
              <button type="button" className="btn-secondary text-sm py-1.5 disabled:opacity-50" disabled={!!busy} onClick={() => unmute(pubkey, name)}
                aria-label={`Unmute ${name}`}>
                {busy === pubkey ? 'Unmuting...' : 'Unmute'}
              </button>
            )}
          />
        </>
      )}
    </div>
  );
}
