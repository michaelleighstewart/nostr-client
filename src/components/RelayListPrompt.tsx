import { useEffect, useState } from 'react';
import { readJson, safeSetItem } from '../utils/cachingUtils';
import { Account } from '../utils/followUtils';
import { hasRelayList, publishRelayList } from '../utils/relayLists';
import { showCustomToast } from './CustomToast';

const answeredKey = (pubkey: string) => `relayListAnswered_${pubkey}`;

/** Offers to publish a relay list, for accounts that don't have one. */
export default function RelayListPrompt({ account, pubkey }: { account: Account; pubkey: string }) {
  const { pool, nostrExists, keyValue } = account;
  const [needed, setNeeded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setNeeded(false);
    if (!pool || readJson(answeredKey(pubkey), false)) return;
    let cancelled = false;
    hasRelayList(pool, pubkey).then(has => {
      if (has) safeSetItem(answeredKey(pubkey), 'true');
      if (!cancelled) setNeeded(has === false);
    });
    return () => { cancelled = true; };
  }, [pool, pubkey]);

  if (!needed) return null;

  const close = () => {
    safeSetItem(answeredKey(pubkey), 'true');
    setNeeded(false);
  };

  const publish = async () => {
    if (!pool) return;
    setSaving(true);
    try {
      // Another app may have made one since the page opened
      const has = await hasRelayList(pool, pubkey);
      if (has === null) throw new Error('Not enough relays answered');
      if (!has) await publishRelayList({ pool, nostrExists, keyValue });
      showCustomToast('Other apps can now find your posts', 'success');
      close();
    } catch (error) {
      console.error('Error publishing relay list:', error);
      showCustomToast("Couldn't do that. Please try again.", 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card p-4 mb-6" aria-labelledby="relay-list-title">
      <h2 id="relay-list-title" className="text-sm font-semibold text-white mb-1">Help people in other apps find you</h2>
      <p className="text-sm text-gray-400 mb-3">
        Your account doesn't say which relays you post to, so some Nostr apps may miss your posts. You can publish the ones Ghostcopywrite uses. Anyone will be able to see the list.
      </p>
      <div className="flex gap-2">
        <button type="button" className="btn-primary text-sm disabled:opacity-50" disabled={saving} onClick={publish}>{saving ? 'Publishing...' : 'Publish list'}</button>
        <button type="button" className="btn-ghost text-sm px-3" disabled={saving} onClick={close}>No thanks</button>
      </div>
    </section>
  );
}
