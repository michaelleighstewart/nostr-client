import { ArrowUpIcon } from '@heroicons/react/24/solid';
import { SimplePool } from 'nostr-tools';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { useMutes } from '../utils/mutes';
import { useViewer } from '../utils/noteStats';
import { TopicSource, getTopicFeed } from '../utils/topicFeed';
import { topicPath } from '../utils/topics';
import { useKeepPlace } from '../utils/useFeed';
import FeedPlaceholders from './FeedPlaceholders';
import Loading from './Loading';
import NoteRow from './NoteRow';
import NotesList from './NotesList';
import ShareButton from './ShareButton';
import { EmptyState, PageHeader } from './ui';

interface TopicProps {
  pool: SimplePool;
  nostrExists: boolean | null;
  keyValue: string;
}

const NEAR_TOP = 150;
/** How far from the end of the list to start loading more */
const LOAD_AHEAD = '1500px';

// NotesList also shows how the user is linked to people, which doesn't apply here
const NO_ONE = new Set<string>();
const NOTHING = new Map<string, never>();

/** Notes with a hashtag. Works without an account. */
export default function Topic(props: TopicProps) {
  const topic = (useParams<{ topic: string }>().topic ?? '').replace(/^#/, '');
  const [params, setParams] = useSearchParams();
  const viewer = useViewer();
  const source: TopicSource = params.get('from') === 'everyone' ? 'everyone' : 'known';
  const showEveryone = () => setParams({ from: 'everyone' }, { replace: true });

  return (
    <div className="page">
      <PageHeader title={`#${topic}`} back>
        {viewer && <Link to={`/people-to-follow?hashtag=${encodeURIComponent(topic.toLowerCase())}`} className="text-sm text-violet-400 hover:text-violet-300">Find people</Link>}
        <ShareButton path={topicPath(topic)} title={`#${topic} on Nostr`} />
      </PageHeader>
      <div className="flex gap-2 mb-3">
        <button type="button" aria-pressed={source === 'known'} className={`tab ${source === 'known' ? 'tab-active' : ''}`} onClick={() => setParams({}, { replace: true })}>Popular people</button>
        <button type="button" aria-pressed={source === 'everyone'} className={`tab ${source === 'everyone' ? 'tab-active' : ''}`} onClick={showEveryone}>Everyone</button>
      </div>
      {source === 'everyone' && (
        <p className="text-sm text-gray-400 mb-4">Posts by anyone. Obvious spam is left out, and pictures only show when you open a post.</p>
      )}
      <Notes key={`${topic} ${source} ${viewer}`} {...props} topic={topic} source={source} viewer={viewer} showEveryone={showEveryone} />
    </div>
  );
}

function Notes({ pool, nostrExists, keyValue, topic, source, viewer, showEveryone }: TopicProps & {
  topic: string;
  source: TopicSource;
  viewer: string | null;
  showEveryone: () => void;
}) {
  const isNewVisit = useNavigationType() === 'PUSH';
  const [feed] = useState(() => getTopicFeed(pool, topic, source, viewer, isNewVisit));
  const { notes, pending: allPending, metadata, status, loadingMore, ended } = useSyncExternalStore(feed.subscribe, feed.getState);
  const listRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const muted = useMutes();
  const pending = allPending.filter(note => !muted.has(note.pubkey));

  useEffect(() => feed.open(() => window.scrollY < NEAR_TOP), [feed]);
  useKeepPlace(feed, listRef);

  // Watching starts over after each page, since the end can still be close by
  useEffect(() => {
    const end = endRef.current;
    if (!end || status !== 'ready' || loadingMore || ended) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) feed.loadMore();
    }, { rootMargin: `0px 0px ${LOAD_AHEAD} 0px` });
    observer.observe(end);
    return () => observer.disconnect();
  }, [feed, status, loadingMore, ended]);

  return (
    <>
      {pending.length > 0 && (
        // Takes up no room, so nothing moves when it appears
        <div className="sticky top-4 z-30 h-0 flex justify-center">
          <button
            type="button"
            onClick={() => { feed.reveal(); window.scrollTo(0, 0); }}
            className="h-9 flex items-center gap-2 bg-violet-600 hover:bg-violet-500 text-white text-sm font-medium rounded-lg pl-3 pr-4 py-2 shadow-lg shadow-black/40 transition-colors"
          >
            <ArrowUpIcon className="h-4 w-4" />
            {pending.length} new {pending.length === 1 ? 'post' : 'posts'}
          </button>
        </div>
      )}
      <div ref={listRef}>
        {source === 'known' ? (
          <NotesList
            notes={notes} metadata={metadata} following={NO_ONE} connections={NOTHING} reasons={NOTHING} highlights={NOTHING}
            pool={pool} nostrExists={nostrExists} keyValue={keyValue}
          />
        ) : (
          <div className="space-y-2">
            {notes.filter(note => !muted.has(note.pubkey)).map(note => <NoteRow key={note.id} note={note} author={metadata[note.pubkey]} />)}
          </div>
        )}
      </div>

      {status === 'loading' && (notes.length === 0 ? <FeedPlaceholders /> : <div className="py-8"><Loading vCentered={false} /></div>)}
      {status === 'failed' && (
        <EmptyState title="Can't reach any relays right now">
          <button type="button" className="btn-secondary text-sm mt-3" onClick={feed.loadMore}>Try again</button>
        </EmptyState>
      )}
      {status === 'ready' && ended && notes.length === 0 && (
        <EmptyState title={`No posts about #${topic} here`}>
          {source === 'known' && <button type="button" className="btn-secondary text-sm mt-3" onClick={showEveryone}>See posts by everyone</button>}
        </EmptyState>
      )}
      {status === 'ready' && !(ended && notes.length === 0) && (
        <div ref={endRef} className="py-8 text-center text-sm text-gray-500">
          {ended ? "That's everything" : <Loading vCentered={false} />}
        </div>
      )}
    </>
  );
}
