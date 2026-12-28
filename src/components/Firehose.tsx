import { ArrowUpIcon, PauseIcon, PlayIcon } from '@heroicons/react/24/solid';
import { SimplePool } from 'nostr-tools';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Firehose as Stream } from '../utils/firehose';
import { useMutes } from '../utils/mutes';
import FeedPlaceholders from './FeedPlaceholders';
import FeedTabs from './FeedTabs';
import NoteRow from './NoteRow';
import ShareButton from './ShareButton';
import { PageTitle } from './ui';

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
          {connected === 0 ? 'Connecting…' : 'Everything being posted right now, by anyone. Spam and bots are mostly left out.'}
        </p>
        <button type="button" onClick={() => setStopped(!stopped)} className="btn-secondary text-sm flex items-center gap-1.5">
          {stopped ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
          {stopped ? 'Resume' : 'Pause'}
        </button>
        <ShareButton path="/firehose" title="The Nostr firehose" />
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
        {notes.filter(note => !muted.has(note.pubkey)).map(note => <NoteRow key={note.id} note={note} author={metadata[note.pubkey]} />)}
      </div>
    </div>
  );
}
