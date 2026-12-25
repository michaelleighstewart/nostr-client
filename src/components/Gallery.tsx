import { SimplePool } from 'nostr-tools';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { describeAlgorithm } from '../utils/algoDescription';
import { GalleryEntry, fetchGallery, sharePath } from '../utils/algoShare';
import { AlgorithmSettings, getAlgorithms, saveAlgorithm } from '../utils/algoStorage';
import { syncAlgorithms } from '../utils/algoSync';
import { shortNpub, timeAgo } from '../utils/format';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { useMutes } from '../utils/mutes';
import { useViewer } from '../utils/noteStats';
import { IDEAS, STARTING_POINTS } from '../utils/readyMade';
import { useRelaysReady } from '../utils/relayPool';
import { useFollows } from '../utils/useFollows';
import { showCustomToast } from './CustomToast';
import { Avatar, EmptyState, PageHeader, RowPlaceholders } from './ui';

interface Props {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

/** Algorithms to try: ready-made ones, and those people have chosen to list. */
export default function Gallery({ pool, nostrExists, keyValue }: Props) {
  const isPoolReady = useRelaysReady(pool);
  const viewer = useViewer();
  const muted = useMutes();
  const follows = useFollows(pool, nostrExists, keyValue);
  const [entries, setEntries] = useState<GalleryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [profiles, setProfiles] = useState<Record<string, Metadata>>({});

  useEffect(() => {
    if (!pool || !isPoolReady) return;
    let cancelled = false;
    fetchGallery(pool).then(async found => {
      if (cancelled) return;
      setEntries(found);
      const loaded = await loadMetadata(pool, found.map(({ event }) => event.pubkey));
      if (!cancelled) setProfiles(loaded);
    }).catch(error => {
      console.warn('Could not load the gallery:', error);
      if (!cancelled) setFailed(true);
    });
    return () => { cancelled = true; };
  }, [pool, isPoolReady]);

  /** Saves a copy without opening the builder */
  const add = pool && viewer ? (algorithm: AlgorithmSettings) => {
    try {
      saveAlgorithm(viewer, { ...algorithm, algoId: 'new' });
    } catch (error) {
      console.error('Error adding algorithm:', error);
      showCustomToast("Couldn't add it. Please try again.", 'error');
      return false;
    }
    syncAlgorithms({ pool, pubkey: viewer, nostrExists, keyValue })
      .then(() => showCustomToast(`Added "${algorithm.name}" to your feeds`))
      .catch(error => {
        console.warn('Saved in this browser only:', error);
        showCustomToast("Added in this browser, but couldn't update your Nostr account.", 'error');
      });
    return true;
  } : undefined;

  const owned = useMemo(() => new Set(viewer ? getAlgorithms(viewer).map(({ name }) => name) : []), [viewer]);
  const isFollowed = ({ event }: GalleryEntry) => !!follows.list?.has(event.pubkey);
  const shown = entries?.filter(({ event }) => !muted.has(event.pubkey))
    .sort((a, b) => Number(isFollowed(b)) - Number(isFollowed(a)) || b.event.created_at - a.event.created_at);

  return (
    <div className="page">
      <PageHeader title="Algorithm gallery" back />
      <p className="text-sm text-gray-400 mb-5">Different ways to see your feed. Try one, or add it and switch between them at the top of your feed.</p>

      <h2 className="text-sm font-semibold text-white mb-3">Ready-made</h2>
      <div className="grid gap-3 sm:grid-cols-2 mb-8">
        {[...STARTING_POINTS.slice(0, 3), ...IDEAS].map(({ algorithm, description }) => (
          <Card key={algorithm.name} algorithm={algorithm} description={description} isOwned={owned.has(algorithm.name)} onAdd={add} />
        ))}
      </div>

      <h2 className="text-sm font-semibold text-white mb-3">Shared by others</h2>
      {failed ? <EmptyState title="Couldn't load the gallery">Please try again in a moment.</EmptyState>
        : !shown ? <RowPlaceholders rows={3} />
        : shown.length === 0 ? (
          <EmptyState title="Nothing here yet">
            Be the first: <Link to="/byo-algorithm" className="text-violet-400 hover:text-violet-300">make an algorithm</Link> and share it.
          </EmptyState>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {shown.map(entry => {
              const { pubkey, created_at } = entry.event;
              const name = profiles[pubkey]?.name || shortNpub(pubkey);
              return (
                <Card
                  key={entry.event.id}
                  algorithm={entry.algorithm}
                  description={describeAlgorithm(entry.algorithm).filter(({ label }) => ['What matters', 'Only', 'Shows more about'].includes(label)).map(({ value }) => value).join(' · ')}
                  path={sharePath(entry.event)}
                  onAdd={pubkey === viewer ? undefined : add}
                >
                  <p className="flex items-center gap-2 text-xs text-gray-400 min-w-0">
                    <Avatar src={profiles[pubkey]?.picture} name={name} size="xs" />
                    <span className="truncate">{pubkey === viewer ? 'You' : name}</span>
                    <span className="flex-shrink-0">{isFollowed(entry) ? 'Following' : timeAgo(created_at)}</span>
                  </p>
                </Card>
              );
            })}
          </div>
        )}
    </div>
  );
}

function Card({ algorithm, description, path, isOwned = false, onAdd, children }: {
  algorithm: AlgorithmSettings;
  description: string;
  /** Its own page, for a shared one */
  path?: string;
  isOwned?: boolean;
  /** Missing when it can't be added, such as when signed out */
  onAdd?: (algorithm: AlgorithmSettings) => boolean;
  children?: JSX.Element;
}) {
  const navigate = useNavigate();
  const [justAdded, setJustAdded] = useState(false);
  const added = isOwned || justAdded;
  return (
    <article className="card p-4 flex flex-col gap-2">
      <h3 className="font-semibold text-white break-words">
        {path ? <Link to={path} className="text-white hover:text-violet-300">{algorithm.name}</Link> : algorithm.name}
      </h3>
      {children}
      <p className="text-sm text-gray-400 flex-1 break-words line-clamp-3">{description}</p>
      <div className="flex gap-2 mt-1">
        <button type="button" className="btn-secondary text-sm" onClick={() => navigate('/byo-algorithm', { state: { algorithm } })}>Try it</button>
        {onAdd && (
          <button type="button" disabled={added} onClick={() => setJustAdded(onAdd(algorithm))} className="btn-ghost text-sm px-3 py-2 disabled:opacity-60">
            {added ? 'Added' : 'Add'}
          </button>
        )}
      </div>
    </article>
  );
}
