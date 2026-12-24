import { SimplePool } from 'nostr-tools';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { shortNpub } from '../utils/format';
import { loadMetadata } from '../utils/metadataLoader';
import { toPubkey } from '../utils/relayPool';
import { useFollows } from '../utils/useFollows';
import PeopleList from './PeopleList';
import { EmptyState, PageHeader, RowPlaceholders } from './ui';

interface Props {
  title: string;
  /** Must stay the same between renders */
  load: (pool: SimplePool, pubkey: string) => Promise<string[]>;
  describe: (count: number) => string;
  empty: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

/** The people on one side of someone's follow list. */
export default function FollowPage({ title, load, describe, empty, pool, nostrExists, keyValue }: Props) {
  const { npub = '' } = useParams<{ npub: string }>();
  const pubkey = toPubkey(npub);
  const follows = useFollows(pool, nostrExists, keyValue);
  const [people, setPeople] = useState<string[] | null>(null);
  const [name, setName] = useState('');

  useEffect(() => {
    setPeople(null);
    setName('');
    if (!pool || !pubkey) return;
    let cancelled = false;
    load(pool, pubkey).then(found => { if (!cancelled) setPeople([...new Set(found)]); });
    loadMetadata(pool, [pubkey]).then(loaded => { if (!cancelled) setName(loaded[pubkey]?.name || shortNpub(pubkey)); });
    return () => { cancelled = true; };
  }, [pool, pubkey, load]);

  return (
    <div className="page">
      <PageHeader title={name ? `${name} · ${title}` : title} back />
      {!pubkey ? (
        <EmptyState title="That isn't a valid profile" />
      ) : !people ? (
        <RowPlaceholders />
      ) : people.length === 0 ? (
        <EmptyState title={empty} />
      ) : (
        <>
          <p className="text-sm text-gray-400 mb-3">{describe(people.length)}</p>
          <PeopleList pubkeys={people} pool={pool} follows={follows} />
        </>
      )}
    </div>
  );
}
