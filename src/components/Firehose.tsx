import { ArrowUpIcon, PauseIcon, PlayIcon } from '@heroicons/react/24/solid';
import { Event, SimplePool, nip19 } from 'nostr-tools';
import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Firehose as Stream } from '../utils/firehose';
import { shortNpub, timeAgo, toPlainText } from '../utils/format';
import { Metadata } from '../utils/interfaces';
import { useMutes } from '../utils/mutes';
import FeedPlaceholders from './FeedPlaceholders';
import FeedTabs from './FeedTabs';
import { Avatar, PageTitle } from './ui';

const MEDIA = /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|mp4|webm|mov)(?:[?#]\S*)?/i;
/** Further down than this, new notes wait so they don't move what's being read */
const NEAR_TOP = 150;

export default function Firehose({ pool }: { pool: SimplePool }) {
  const [stream] = useState(() => new Stream(pool));
  const { notes, waiting, metadata, connected } = useSyncExternalStore(stream.subscribe, stream.getState);
  const [stopped, setStopped] = useState(false);
  const [atTop, setAtTop] = useState(true);
  const muted = useMutes();
  const paused = stopped || !atTop;

  // Nothing is fetched while nobody can see it
  useEffect(() => {
    let close: (() => void) | null = null;
    const update = () => {
      if (document.hidden) {
        close?.();
        close = null;
      } else {
        close ??= stream.open();
      }
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      close?.();
    };
  }, [stream]);

  useEffect(() => {
    const onScroll = () => setAtTop(window.scrollY < NEAR_TOP);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => { stream.setPaused(paused); }, [stream, paused]);

  const resume = () => {
    setStopped(false);
    window.scrollTo(0, 0);
  };

  return (
    <div className="page">
      <PageTitle title="Firehose" />
      <FeedTabs />
      <div className="flex items-center gap-3 mb-4">
        <p className="text-sm text-gray-400 flex-1 min-w-0">
          {connected === 0 ? 'Connecting…' : 'Everything being posted right now, by anyone. Obvious spam is left out.'}
        </p>
        <button type="button" onClick={() => setStopped(!stopped)} className="btn-secondary text-sm flex items-center gap-1.5">
          {stopped ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
          {stopped ? 'Resume' : 'Pause'}
        </button>
      </div>

      {paused && waiting > 0 && (
        // Takes up no room, so nothing moves when it appears
        <div className="sticky top-4 z-30 h-0 flex justify-center">
          <button
            type="button"
            onClick={resume}
            className="h-9 flex items-center gap-2 bg-violet-600 hover:bg-violet-500 text-white text-sm font-medium rounded-lg pl-3 pr-4 py-2 shadow-lg shadow-black/40 transition-colors"
          >
            <ArrowUpIcon className="h-4 w-4" />
            {waiting} new {waiting === 1 ? 'post' : 'posts'}
          </button>
        </div>
      )}

      {notes.length === 0 && <FeedPlaceholders />}
      {/* Otherwise the browser scrolls down to make up for notes added at the top, which pauses the stream */}
      <div className="space-y-2" style={{ overflowAnchor: 'none' }}>
        {notes.filter(note => !muted.has(note.pubkey)).map(note => <Row key={note.id} note={note} author={metadata[note.pubkey]} />)}
      </div>
    </div>
  );
}

/**
 * Much lighter than a full note card, which looks up replies and likes for each one.
 * Pictures from strangers aren't shown until the note is opened.
 */
const Row = memo(function Row({ note, author }: { note: Event; author: Metadata | undefined }) {
  const name = author?.name || shortNpub(note.pubkey);
  const text = toPlainText(note.content);
  const hasMedia = MEDIA.test(note.content);
  return (
    <article className="card relative flex gap-3 p-3 motion-safe:animate-fade-in hover:bg-white/[0.03] transition-colors">
      <Avatar src={author?.picture} name={author?.name} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 text-sm">
          <Link to={`/profile/${nip19.npubEncode(note.pubkey)}`} className="relative z-10 font-semibold text-white hover:text-white hover:underline truncate">{name}</Link>
          <span className="text-xs text-gray-500 flex-shrink-0">{timeAgo(note.created_at)}</span>
        </div>
        {text && <p className="text-sm text-gray-300 line-clamp-4 break-words">{text}</p>}
        {(hasMedia || !text) && <p className="text-xs text-gray-500 mt-1">{hasMedia ? 'Has a photo or video' : 'Has a link'}</p>}
      </div>
      <Link to={`/note/${note.id}`} className="absolute inset-0" aria-label={`Open note by ${name}`} />
    </article>
  );
});
