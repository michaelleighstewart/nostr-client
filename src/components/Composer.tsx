import { PhotoIcon, VideoCameraIcon } from '@heroicons/react/24/solid';
import { Event, SimplePool } from 'nostr-tools';
import { useRef, useState } from 'react';
import { UploadError, sendMessage, uploadFile } from '../utils/helperFunctions';
import { ExtendedEvent, User } from '../utils/interfaces';
import { showCustomToast } from './CustomToast';
import Loading from './Loading';
import NoteCard from './NoteCard';

interface Props {
  user: User;
  pool: SimplePool;
  nostrExists: boolean | null;
  keyValue: string;
  onPosted: (event: Event) => void;
}

/** Writes a new note. Separate from the feed, so typing doesn't redraw every note in it. */
export default function Composer({ user, pool, nostrExists, keyValue, onPosted }: Props) {
  const [posting, setPosting] = useState(false);
  const [message, setMessage] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleSendMessage = async () => {
    const event = await sendMessage(pool, nostrExists, keyValue, message, setPosting, setMessage);
    if (event) onPosted(event);
    else showCustomToast('Failed to send post. Please try again.', 'error');
  };

  const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setUploadingImage(true);
    try {
      const imageUrl = await uploadFile(file, nostrExists, keyValue);
      setMessage(prevMessage => prevMessage + ' ' + imageUrl);
    } catch (error) {
      console.error('Error uploading image:', error);
      showCustomToast(error instanceof UploadError ? error.message : "Failed to upload image. Please try again.", "error");
    } finally {
      setUploadingImage(false);
    }
  };

  const handleVideoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setUploadingVideo(true);
    try {
      const videoUrl = await uploadFile(file, nostrExists, keyValue);
      setMessage(prevMessage => prevMessage + ' ' + videoUrl);
    } catch (error) {
      console.error('Error uploading video:', error);
      showCustomToast(error instanceof UploadError ? error.message : "Failed to upload video. Please try again.", "error");
    } finally {
      setUploadingVideo(false);
    }
  };

  const triggerImageInput = () => {
    imageInputRef.current?.click();
  };

  const triggerVideoInput = () => {
    videoInputRef.current?.click();
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setMessage(e.target.value);
    adjustTextareaHeight();
  };

  const adjustTextareaHeight = () => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
    }
  };

  const previewNote: ExtendedEvent = {
    id: 'preview',
    pubkey: user.pubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content: message,
    deleted: false,
    repostedEvent: null,
    repliedEvent: null,
    rootEvent: null
  };

  return (
    <div className="card p-4 mb-6">
      <textarea
        ref={textareaRef}
        id="message" 
        className="input-field resize-none overflow-hidden mb-3"
        placeholder="What's on your mind?" 
        required
        value={message}
        onChange={handleTextareaChange}
        rows={2}
      />
      <div className="flex justify-between items-center">
        <div className="flex gap-1">
          <input type="file" accept="image/*" onChange={handleImageUpload} disabled={uploadingImage} className="hidden" id="image-upload" ref={imageInputRef} />
          <button 
            className={`btn-ghost p-2 text-gray-400 hover:text-violet-400 ${uploadingImage ? 'opacity-50 cursor-not-allowed' : ''}`}
            onClick={triggerImageInput}
            disabled={uploadingImage}
            title="Upload image"
          >
            {uploadingImage ? <Loading vCentered={false} tiny={true} /> : <PhotoIcon className="h-5 w-5" />}
          </button>
          <input type="file" accept="video/*" onChange={handleVideoUpload} disabled={uploadingVideo} className="hidden" id="video-upload" ref={videoInputRef} />
          <button 
            className={`btn-ghost p-2 text-gray-400 hover:text-violet-400 ${uploadingVideo ? 'opacity-50 cursor-not-allowed' : ''}`}
            onClick={triggerVideoInput}
            disabled={uploadingVideo}
            title="Upload video"
          >
            {uploadingVideo ? <Loading vCentered={false} tiny={true} /> : <VideoCameraIcon className="h-5 w-5" />}
          </button>
        </div>
        <button 
          className={`btn-primary text-sm px-5 py-1.5 ${(posting || uploadingImage || uploadingVideo || !message.trim()) ? 'opacity-50 cursor-not-allowed' : ''}`}
          onClick={handleSendMessage}
          disabled={posting || uploadingImage || uploadingVideo || !message.trim()}
        >
          {posting ? 'Posting...' : 'Post'}
        </button>
      </div>

      {/* Preview (only when typing) */}
      {message.trim() && (
        <div className="border-t border-[var(--color-border)] mt-3 pt-3">
          <span className="text-xs text-gray-500 mb-2 block">Preview</span>
          <NoteCard 
            referencedNoteInput={null}
            isPreview={true}
            event={previewNote}
            id={previewNote.id}
            content={previewNote.content}
            user={user}
            created_at={previewNote.created_at}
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
