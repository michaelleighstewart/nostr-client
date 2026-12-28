import { Event, nip19 } from 'nostr-tools';
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { shortNpub, timeAgo, toPlainText } from '../utils/format';
import { Metadata } from '../utils/interfaces';
import { Avatar } from './ui';

const MEDIA = /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|mp4|webm|mov)(?:[?#]\S*)?/i;

/**
 * Much lighter than a full note card, which looks up replies and likes for each one.
 * Pictures from strangers aren't shown until the note is opened.
 */
const NoteRow = memo(function NoteRow({ note, author }: { note: Pick<Event, 'id' | 'pubkey' | 'created_at' | 'content'>; author: Metadata | undefined }) {
  const name = author?.name || shortNpub(note.pubkey);
  const text = toPlainText(note.content);
  const hasMedia = MEDIA.test(note.content);
  return (
    <article data-note={note.id} className="card relative flex gap-3 p-3 motion-safe:animate-fade-in hover:bg-white/[0.03] transition-colors">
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

export default NoteRow;
