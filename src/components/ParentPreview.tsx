import { nip19 } from 'nostr-tools';
import { Link } from 'react-router-dom';
import { ExtendedEvent, Metadata } from '../utils/interfaces';

const IMAGE = /https?:\/\/[^\s]+\.(?:png|jpe?g|gif|webp)(?:[?#][^\s]*)?/i;

/** Links and mentions are long and unreadable, so a short preview does without them. */
const toPlainText = (content: string) => content
  .replace(/https?:\/\/[^\s]+/g, '')
  .replace(/nostr:(?:npub|nprofile)1\w+/g, '@…')
  .replace(/nostr:\w+/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/** What a note replies to, in brief, so conversations read from the top down. */
export default function ParentPreview({ note, author }: { note: ExtendedEvent; author: Metadata | undefined }) {
  const name = author?.name || `${nip19.npubEncode(note.pubkey).slice(0, 12)}...`;
  const image = note.content.match(IMAGE)?.[0];
  return (
    <Link
      to={`/note/${note.id}`}
      className="flex items-start gap-3 mb-3 p-3 rounded-xl bg-white/[0.03] border border-white/5 hover:bg-white/[0.06] transition-colors font-normal"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-xs text-gray-400 mb-1">
          <span className="flex-shrink-0">Replying to</span>
          {author?.picture && <img src={author.picture} alt="" loading="lazy" className="w-4 h-4 rounded-full object-cover" />}
          <span className="font-semibold text-gray-300 truncate">{name}</span>
        </div>
        <p className="text-sm text-gray-400 line-clamp-2 break-words">{toPlainText(note.content) || (image ? 'Photo' : 'View note')}</p>
      </div>
      {image && <img src={image} alt="" loading="lazy" decoding="async" className="w-14 h-14 rounded-lg object-cover flex-shrink-0 bg-white/5" />}
    </Link>
  );
}
