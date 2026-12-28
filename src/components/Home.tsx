import { AdjustmentsHorizontalIcon } from '@heroicons/react/24/outline';
import { ArrowUpIcon, XMarkIcon } from '@heroicons/react/24/solid';
import { SimplePool } from 'nostr-tools';
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import { User } from '../utils/interfaces';
import { fetchUserMetadata } from '../utils/profileUtils';
import { useFeed } from '../utils/useFeed';
import { useMutes } from '../utils/mutes';
import Composer from './Composer';
import FeedPlaceholders from './FeedPlaceholders';
import FeedTabs from './FeedTabs';
import Loading from './Loading';
import NotesList from './NotesList';

/** How far from the end of the list to start loading more */
const LOAD_AHEAD = '1500px';

interface HomeProps {
  keyValue: string;
  pool: SimplePool;
  nostrExists: boolean | null;
}

export default function Home({ keyValue, pool, nostrExists }: HomeProps) {
  const isLoggedIn = nostrExists || !!keyValue;
  const listRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const feed = useFeed({ pool, isLoggedIn, nostrExists: !!nostrExists, keyValue }, listRef);
  const {
    notes, pending: allPending, status, loadingMore, stalled, ended, pubkey, algorithm, algorithms, following, connections,
    isPublic, reasons, metadata, highlights, tuned
  } = feed.state;
  const muted = useMutes();
  const pending = allPending.filter(note => !muted.has(note.pubkey) && !muted.has(note.repostedEvent?.pubkey ?? ''));
  const [ownProfile, setOwnProfile] = useState<Record<string, typeof metadata[string]>>({});
  const [needsProfile, setNeedsProfile] = useState(false);

  useEffect(() => {
    if (pubkey) fetchUserMetadata(pool, pubkey, setNeedsProfile, setOwnProfile);
  }, [pool, pubkey]);

  // Watching starts over after each page, since the end can still be close by
  useEffect(() => {
    const end = endRef.current;
    if (!end || status !== 'ready' || loadingMore || stalled || ended) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) feed.loadMore();
    }, { rootMargin: `0px 0px ${LOAD_AHEAD} 0px` });
    observer.observe(end);
    return () => observer.disconnect();
  }, [feed, status, loadingMore, stalled, ended, notes.length]);

  const showPending = useCallback(() => {
    feed.reveal();
    window.scrollTo(0, 0);
  }, [feed]);

  const profile = pubkey ? ownProfile[pubkey] ?? metadata[pubkey] : undefined;
  const pendingPictures = [...new Set(pending.map(note => metadata[note.pubkey]?.picture).filter(Boolean))].slice(0, 3);
  const user: User = { name: profile?.name || '', image: profile?.picture, pubkey: pubkey || '', nip05: profile?.nip05 };

  return (
    <div className="page">
      <Helmet>
        <title>Ghostcopywrite | Nostr Client</title>
        <meta property="og:title" content="Ghostcopywrite | Nostr Client" />
        <meta property="og:description" content="Let Freedom Ring" />
        <meta property="og:image" content="https://ghostcopywrite.com/ostrich.png" />
        <meta property="og:url" content="https://ghostcopywrite.com" />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary_large_image" />
      </Helmet>
      <h1 className="sr-only">{isLoggedIn ? 'Your feed' : 'Popular on Nostr'}</h1>

      {isLoggedIn ? (
        <>
          {needsProfile && (
            <Welcome onClose={() => setNeedsProfile(false)}>
              Hey! Please <Link to="/edit-profile" className="text-violet-400 hover:text-violet-300">set up your profile</Link> to
              let people know who you are.
            </Welcome>
          )}
          <Composer user={user} pool={pool} nostrExists={nostrExists} keyValue={keyValue} onPosted={event => {
            feed.addOwn(event);
            window.scrollTo(0, 0);
          }} />
        </>
      ) : (
        <Welcome>
          Nostr is the future of communication on the internet! Have a look around, then{' '}
          <Link to="/generate-key" className="text-violet-400 hover:text-violet-300">create an account or sign in</Link> to join the conversation.
        </Welcome>
      )}

      {!isLoggedIn && <FeedTabs />}

      {pubkey && (
        <div className="flex gap-2 mb-4 overflow-x-auto pb-1">
          {[null, ...algorithms].map(algo => (
            <button
              key={algo?.algoId ?? 'following'}
              onClick={() => feed.select(algo)}
              className={`tab ${algorithm?.algoId === algo?.algoId ? 'tab-active' : ''}`}
            >
              {algo ? algo.name || 'Algorithm' : 'Following'}
            </button>
          ))}
          <Link to="/firehose" className="tab hover:text-white">Firehose</Link>
          <Link to="/byo-algorithm" state={{ edit: algorithm?.algoId }} className="tab flex items-center gap-1.5">
            <AdjustmentsHorizontalIcon className="h-4 w-4" /> {algorithms.length > 0 ? 'Edit' : 'Build your own feed'}
          </Link>
        </div>
      )}

      {tuned && (
        <div className="card flex items-center gap-3 p-3 mb-4 sticky top-4 z-20 shadow-lg shadow-black/40">
          <p className="text-sm text-gray-200 flex-1 min-w-0">Your changes to "{tuned.name}" are ready.</p>
          <button type="button" className="btn-primary text-sm" onClick={() => { feed.select(tuned); window.scrollTo(0, 0); }}>Refresh feed</button>
        </div>
      )}

      {pubkey && isPublic && (
        <p className="text-sm text-gray-400 text-center mb-4">
          You're not following anyone yet, so here are some popular notes.{' '}
          <Link to="/people-to-follow" className="text-violet-400 hover:text-violet-300">Find people to follow</Link>
        </p>
      )}

      {pending.length > 0 && (
        // Takes up no room, so nothing moves when it appears
        <div className="sticky top-4 z-30 h-0 flex justify-center">
        <button
          type="button"
          onClick={showPending}
          className="h-9 flex items-center gap-2 bg-violet-600 hover:bg-violet-500 text-white text-sm font-medium rounded-lg pl-3 pr-4 py-2 shadow-lg shadow-black/40 transition-colors"
        >
          <ArrowUpIcon className="h-4 w-4" />
          {pendingPictures.length > 0 && (
            <span className="flex -space-x-2">
              {pendingPictures.map(picture => (
                <img key={picture} src={picture} alt="" className="h-5 w-5 rounded-full object-cover ring-2 ring-violet-600" />
              ))}
            </span>
          )}
          {pending.length} new {pending.length === 1 ? 'post' : 'posts'}
        </button>
        </div>
      )}

      <div ref={listRef}>
        <NotesList
          notes={notes}
          metadata={metadata}
          following={following}
          connections={connections}
          reasons={reasons}
          highlights={highlights}
          pool={pool}
          nostrExists={nostrExists}
          keyValue={keyValue}
        />
      </div>

      {notes.length === 0 && status === 'loading' && <FeedPlaceholders />}

      {status === 'failed' && (
        <div className="card p-6 mt-3 text-center">
          <p className="text-sm text-gray-400 mb-3">Can't reach any relays right now. Trying again shortly.</p>
          <button className="btn-secondary text-sm" onClick={feed.retry}>Try now</button>
        </div>
      )}

      {status === 'ready' && (
        <div ref={endRef} className="py-8 text-center text-sm text-gray-500">
          {ended ? (
            notes.length > 0 ? "You're all caught up" : 'No notes to show'
          ) : stalled ? (
            <button className="btn-secondary text-sm" onClick={feed.loadMore}>Load more</button>
          ) : (
            <Loading vCentered={false} />
          )}
        </div>
      )}
    </div>
  );
}

function Welcome({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return (
    <div className="card flex items-center gap-4 p-4 mb-4">
      <img src="/ostrich.png" alt="" className="h-16 w-16 object-contain flex-shrink-0" />
      <p className="text-sm text-gray-200 leading-relaxed flex-1">{children}</p>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Dismiss" className="btn-ghost p-1.5 self-start">
          <XMarkIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
