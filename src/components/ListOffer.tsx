import { PropsWithChildren, useEffect, useState } from 'react';
import { readJson, safeSetItem } from '../utils/cachingUtils';
import { Account } from '../utils/followUtils';
import { INBOX_LIST_KIND, RELAY_LIST_KIND, hasList, publishList } from '../utils/relayLists';
import { showCustomToast } from './CustomToast';

interface Props {
  account: Account;
  pubkey: string;
  kind: typeof RELAY_LIST_KIND | typeof INBOX_LIST_KIND;
  title: string;
  /** What the button says */
  action: string;
  /** What to say afterwards */
  done: string;
}

/** Offers to publish a list of relays, for accounts that don't have one. The children explain what it's for. */
export default function ListOffer({ account, pubkey, kind, title, action, done, children }: PropsWithChildren<Props>) {
  const answeredKey = `${kind === INBOX_LIST_KIND ? 'inboxList' : 'relayList'}Answered_${pubkey}`;
  const { pool, nostrExists, keyValue } = account;
  const [needed, setNeeded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setNeeded(false);
    if (!pool || readJson(answeredKey, false)) return;
    let cancelled = false;
    hasList(pool, pubkey, kind).then(has => {
      if (has) safeSetItem(answeredKey, 'true');
      if (!cancelled) setNeeded(has === false);
    });
    return () => { cancelled = true; };
  }, [pool, pubkey, kind, answeredKey]);

  if (!needed) return null;

  const close = () => {
    safeSetItem(answeredKey, 'true');
    setNeeded(false);
  };

  const publish = async () => {
    if (!pool) return;
    setSaving(true);
    try {
      // Another app may have made one since the page opened
      const has = await hasList(pool, pubkey, kind);
      if (has === null) throw new Error('Not enough relays answered');
      if (!has) await publishList({ pool, nostrExists, keyValue }, kind);
      showCustomToast(done, 'success');
      close();
    } catch (error) {
      console.error('Error publishing relay list:', error);
      showCustomToast("Couldn't do that. Please try again.", 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card p-4 mb-6" aria-labelledby={`offer-${kind}`}>
      <h2 id={`offer-${kind}`} className="text-sm font-semibold text-white mb-1">{title}</h2>
      <p className="text-sm text-gray-400 mb-3">
        {children}
      </p>
      <div className="flex gap-2">
        <button type="button" className="btn-primary text-sm disabled:opacity-50" disabled={saving} onClick={publish}>{saving ? 'Publishing...' : action}</button>
        <button type="button" className="btn-ghost text-sm px-3" disabled={saving} onClick={close}>No thanks</button>
      </div>
    </section>
  );
}
