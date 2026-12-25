import { PhotoIcon, VideoCameraIcon } from '@heroicons/react/24/solid';
import { Event, SimplePool } from 'nostr-tools';
import { ChangeEvent, useMemo, useRef, useState } from 'react';
import { getContentTags, publishNote, toContent, useDraft } from '../utils/compose';
import { UploadError, uploadFile } from '../utils/helperFunctions';
import { ExtendedEvent, User } from '../utils/interfaces';
import { showCustomToast } from './CustomToast';
import Loading from './Loading';
import MentionInput from './MentionInput';
import NoteCard from './NoteCard';

interface Props {
  user: User;
  pool: SimplePool;
  nostrExists: boolean | null;
  keyValue: string;
  /** The note being answered. Give the composer a key when this can change. */
  replyTo?: Pick<Event, 'id' | 'pubkey' | 'tags'>;
  onPosted: (event: Event) => void;
}

type Media = 'image' | 'video';

/** Writes a new note or a reply. Separate from the feed, so typing doesn't redraw every note in it. */
export default function Composer({ user, pool, nostrExists, keyValue, replyTo, onPosted }: Props) {
  const [draft, setDraft] = useDraft(replyTo?.id ?? 'post');
  const [posting, setPosting] = useState(false);
  const [uploading, setUploading] = useState<Media | null>(null);
  // State only changes with the next render, too late for a second click straight after the first
  const sending = useRef(false);
  const isEmpty = !draft.text.trim();
  const canPost = !posting && !uploading && !isEmpty;

  const post = async () => {
    if (!canPost || sending.current) return;
    sending.current = true;
    setPosting(true);
    try {
      const event = await publishNote(pool, nostrExists, keyValue, draft, replyTo);
      setDraft({ text: '', mentions: {} });
      onPosted(event);
    } catch (error) {
      console.error('Error posting:', error);
      showCustomToast(`Couldn't send your ${replyTo ? 'reply' : 'post'}. Please try again.`, 'error');
    } finally {
      sending.current = false;
      setPosting(false);
    }
  };

  const upload = async (file: File, type: Media) => {
    setUploading(type);
    try {
      const url = await uploadFile(file, nostrExists, keyValue);
      setDraft(current => ({ ...current, text: `${current.text.trimEnd()} ${url} `.trimStart() }));
    } catch (error) {
      console.error(`Error uploading ${type}:`, error);
      showCustomToast(error instanceof UploadError ? error.message : `Failed to upload ${type}. Please try again.`, 'error');
    } finally {
      setUploading(null);
    }
  };

  const preview = useMemo((): ExtendedEvent => {
    const content = toContent(draft);
    return {
      id: 'preview', pubkey: user.pubkey, created_at: Math.floor(Date.now() / 1000), tags: getContentTags(content), content,
      deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null
    };
  }, [draft, user.pubkey]);

  return (
    <div className="card p-4 mb-6">
      <MentionInput
        draft={draft} onChange={setDraft} onSubmit={post} pool={pool} disabled={posting}
        label={replyTo ? 'Write your reply...' : "What's on your mind?"}
      />
      <div className="flex justify-between items-center">
        <div className="flex gap-1">
          <UploadButton type="image" icon={PhotoIcon} uploading={uploading} disabled={posting} onFile={upload} />
          <UploadButton type="video" icon={VideoCameraIcon} uploading={uploading} disabled={posting} onFile={upload} />
        </div>
        <button
          type="button"
          className="btn-primary text-sm px-5 py-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
          onClick={post}
          disabled={!canPost}
        >
          {replyTo ? (posting ? 'Replying...' : 'Reply') : (posting ? 'Posting...' : 'Post')}
        </button>
      </div>

      {!isEmpty && (
        <div className="border-t border-[var(--color-border)] mt-3 pt-3">
          <span className="text-xs text-gray-500 mb-2 block">Preview</span>
          <NoteCard
            referencedNoteInput={null}
            isPreview={true}
            event={preview}
            id={preview.id}
            content={preview.content}
            user={user}
            created_at={preview.created_at}
            hashtags={[]}
            pool={pool}
            nostrExists={nostrExists}
            keyValue={keyValue}
            deleted={undefined}
            repostedEvent={null}
            repliedEvent={null}
            connectionInfo={null}
            rootEvent={null}
            onUserClick={() => {}}
          />
        </div>
      )}
    </div>
  );
}

function UploadButton({ type, icon: Icon, uploading, disabled, onFile }: {
  type: Media;
  icon: typeof PhotoIcon;
  uploading: Media | null;
  disabled: boolean;
  onFile: (file: File, type: Media) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Otherwise choosing the same file again does nothing
    event.target.value = '';
    if (file) onFile(file, type);
  };
  return (
    <>
      <input type="file" accept={`${type}/*`} onChange={choose} className="hidden" ref={inputRef} />
      <button
        type="button"
        className="btn-ghost p-2 text-gray-400 hover:text-violet-400 disabled:opacity-50 disabled:cursor-not-allowed"
        onClick={() => inputRef.current?.click()}
        disabled={disabled || !!uploading}
        title={`Upload ${type}`}
        aria-label={`Upload ${type}`}
      >
        {uploading === type ? <Loading vCentered={false} tiny={true} /> : <Icon className="h-5 w-5" />}
      </button>
    </>
  );
}
