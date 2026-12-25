import { ArrowPathRoundedSquareIcon, BoltIcon, ChatBubbleOvalLeftIcon, EllipsisHorizontalIcon, HandThumbDownIcon, HeartIcon, TrashIcon } from '@heroicons/react/24/outline';
import { BoltIcon as BoltSolidIcon, HeartIcon as HeartSolidIcon } from '@heroicons/react/24/solid';
import { SimplePool, nip19 } from 'nostr-tools';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { showCustomToast } from './CustomToast';
import { deletePost, getZapAddress, reactToPost, repostMessage, sendZap } from '../utils/helperFunctions';
import { removeFromFeed } from '../utils/feed';
import { User } from '../utils/interfaces';
import { NoteAction, addZap, getPeople, respond, useNoteStats, useViewer } from '../utils/noteStats';
import ProfilesModal from './ProfilesModal';
import { Dialog } from './ui';

interface Props {
  id: string;
  user: User;
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
  onDeleted: () => void;
}

type PeopleList = 'likes' | 'dislikes' | 'reposts' | 'zaps';

const LIST_TITLES: Record<PeopleList, string> = {
  likes: 'Liked by',
  dislikes: 'Disliked by',
  reposts: 'Reposted by',
  zaps: 'Zapped by'
};

const FAILURES: Record<NoteAction, string> = {
  like: "Couldn't post your like. Please try again.",
  dislike: "Couldn't post your dislike. Please try again.",
  repost: "Couldn't repost this. Please try again."
};

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** Replies, reposts, likes and zaps for a note, with buttons to add your own. */
export default function NoteActions({ id, user, pool, nostrExists, keyValue, onDeleted }: Props) {
  const barRef = useRef<HTMLDivElement>(null);
  const stats = useNoteStats(pool, id, barRef);
  const viewer = useViewer();
  const navigate = useNavigate();
  const [list, setList] = useState<PeopleList | null>(null);
  const [zapping, setZapping] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const isLoggedIn = nostrExists || !!keyValue;
  // The address comes from the author's profile, which has loaded once their name or picture changes
  const zapAddress = useMemo(() => getZapAddress(user), [user.pubkey, user.name, user.image, user.nip05]);
  // ProfilesModal reloads whenever it is given a new array
  const listed = useMemo(() => list ? getPeople(id, list).map(pubkey => nip19.npubEncode(pubkey)) : [], [id, list]);

  const requireLogin = (action: () => void) => () => {
    if (isLoggedIn) action();
    else showCustomToast('Sign in to respond to notes', 'error');
  };

  const send = (action: NoteAction, publish: () => Promise<string | null>) => requireLogin(async () => {
    if (!await respond(id, action, publish)) showCustomToast(FAILURES[action], 'error');
  });
  const react = (action: 'like' | 'dislike') => send(action, async () =>
    (await reactToPost(user, id, pool, nostrExists, action === 'like' ? '+' : '-', keyValue))?.liker_pubkey ?? null);

  const zap = requireLogin(async () => {
    setZapping(true);
    try {
      await sendZap(user, id);
      addZap(id);
      showCustomToast('Zap sent!');
    } catch (error) {
      console.error('Error sending zap:', error);
      showCustomToast("Couldn't send the zap. You need a Lightning wallet extension such as Alby.", 'error');
    } finally {
      setZapping(false);
    }
  });

  return (
    <div ref={barRef} className="flex items-center justify-between max-w-md -mx-2 mt-1">
      <Action
        icon={<ChatBubbleOvalLeftIcon className="h-[18px] w-[18px]" />}
        label="Reply" count={stats.replies} capped={stats.capped}
        color="hover:text-sky-400"
        onClick={() => navigate(`/note/${id}`)}
      />
      <Action
        icon={<ArrowPathRoundedSquareIcon className="h-[18px] w-[18px]" />}
        label="Repost" count={stats.reposts} capped={stats.capped}
        color="hover:text-emerald-400" activeColor="text-emerald-400" active={stats.reposted}
        onClick={send('repost', () => repostMessage(pool, nostrExists, keyValue, id, user.pubkey))}
        onShowPeople={() => setList('reposts')}
      />
      <Action
        icon={stats.liked ? <HeartSolidIcon className="h-[18px] w-[18px]" /> : <HeartIcon className="h-[18px] w-[18px]" />}
        label="Like" count={stats.likes} capped={stats.capped}
        color="hover:text-pink-500" activeColor="text-pink-500" active={stats.liked}
        onClick={react('like')}
        onShowPeople={() => setList('likes')}
      />
      <Action
        icon={zapping ? <BoltSolidIcon className="h-[18px] w-[18px] animate-pulse text-amber-400" /> : <BoltIcon className="h-[18px] w-[18px]" />}
        label={zapAddress ? 'Zap' : `${user.name} can't receive zaps`} count={stats.zaps} capped={stats.capped}
        color="hover:text-amber-400" disabled={!zapAddress || zapping}
        onClick={zap}
        onShowPeople={() => setList('zaps')}
      />
      <MoreMenu>
        <MenuItem
          icon={<HandThumbDownIcon className="h-4 w-4" />}
          onClick={react('dislike')}
          disabled={stats.disliked}
        >
          {stats.disliked ? 'Disliked' : 'Dislike'}
        </MenuItem>
        {stats.dislikes > 0 && (
          <MenuItem onClick={() => setList('dislikes')}>
            See {stats.dislikes} {stats.dislikes === 1 ? 'dislike' : 'dislikes'}
          </MenuItem>
        )}
        {viewer === user.pubkey && (
          <MenuItem icon={<TrashIcon className="h-4 w-4" />} onClick={() => setDeleting(true)} color="text-red-400">Delete</MenuItem>
        )}
      </MoreMenu>

      {deleting && (
        <DeleteDialog id={id} kind={1} pool={pool} nostrExists={nostrExists} keyValue={keyValue} onDeleted={onDeleted} onClose={() => setDeleting(false)} />
      )}

      {list && (
        <ProfilesModal npubs={listed} pool={pool} isOpen onClose={() => setList(null)} title={LIST_TITLES[list]} />
      )}
    </div>
  );
}

/** For a repost, which has nothing to respond to but can be taken back. Empty unless it's the user's own. */
export function RepostMenu({ id, user, pool, nostrExists, keyValue, onDeleted }: Props) {
  const [deleting, setDeleting] = useState(false);
  if (useViewer() !== user.pubkey) return null;
  return (
    <>
      <MoreMenu>
        <MenuItem icon={<TrashIcon className="h-4 w-4" />} onClick={() => setDeleting(true)} color="text-red-400">Undo repost</MenuItem>
      </MoreMenu>
      {deleting && (
        <DeleteDialog id={id} kind={6} pool={pool} nostrExists={nostrExists} keyValue={keyValue} onDeleted={onDeleted} onClose={() => setDeleting(false)} />
      )}
    </>
  );
}

function DeleteDialog({ id, kind, pool, nostrExists, keyValue, onDeleted, onClose }: Omit<Props, 'user'> & { kind: 1 | 6; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const isRepost = kind === 6;

  const remove = async () => {
    setBusy(true);
    const { success } = await deletePost(id, kind, pool, nostrExists, keyValue);
    if (!success) {
      showCustomToast(`Couldn't ${isRepost ? 'undo your repost' : 'delete your post'}. Please try again.`, 'error');
      setBusy(false);
      return;
    }
    showCustomToast(isRepost ? 'Repost undone' : 'Post deleted', 'success');
    onClose();
    onDeleted();
    removeFromFeed(id);
  };

  return (
    <Dialog title={isRepost ? 'Undo this repost?' : 'Delete this post?'} onClose={onClose}>
      <p className="text-sm text-gray-300 leading-relaxed mb-5">
        {isRepost
          ? 'It will be taken off your profile.'
          : "This can't be undone. Relays are asked to remove it, but some may keep a copy."}
      </p>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary text-sm" onClick={onClose} autoFocus>Cancel</button>
        <button type="button" className="btn-danger text-sm disabled:opacity-50" onClick={remove} disabled={busy}>
          {isRepost ? (busy ? 'Undoing...' : 'Undo repost') : (busy ? 'Deleting...' : 'Delete')}
        </button>
      </div>
    </Dialog>
  );
}

function Action({ icon, label, count, capped, color, activeColor = '', active, disabled, onClick, onShowPeople }: {
  icon: ReactNode;
  label: string;
  count: number;
  capped: boolean;
  /** Tailwind class for hovering */
  color: string;
  activeColor?: string;
  /** Already done by the user, so the button does nothing more */
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  /** Without this, the count does the same as the icon */
  onShowPeople?: () => void;
}) {
  const number = count > 0 ? compact.format(count) + (capped && count >= 500 ? '+' : '') : '';
  const tone = active ? activeColor : disabled ? 'text-gray-600' : `text-gray-400 ${color}`;
  return (
    <div className={`flex items-center transition-colors ${tone}`}>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={active ? undefined : onClick}
        className={`p-2 rounded-full transition ${disabled ? 'cursor-not-allowed' : active ? 'cursor-default' : 'hover:bg-white/5 active:scale-75'}`}
      >
        {icon}
      </button>
      {/* Always takes up space, so nothing moves when counts arrive */}
      <button
        type="button"
        disabled={!number}
        onClick={onShowPeople ?? onClick}
        aria-label={number ? `${number} ${label}` : undefined}
        aria-hidden={!number}
        className={`min-w-[1.25rem] sm:min-w-[2rem] py-2 text-left text-xs tabular-nums ${number ? 'hover:underline' : 'cursor-default'}`}
      >
        {number}
      </button>
    </div>
  );
}

function MoreMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        title="More"
        aria-label="More"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
        className="p-2 rounded-full text-gray-400 hover:text-white hover:bg-white/5 transition-colors"
      >
        <EllipsisHorizontalIcon className="h-[18px] w-[18px]" />
      </button>
      {open && (
        <div className="card absolute right-0 bottom-full mb-1 z-20 py-1 min-w-[10rem] shadow-xl" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

function MenuItem({ icon, onClick, disabled, color = 'text-gray-200', children }: {
  icon?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  color?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex items-center gap-2 w-full px-3 py-2 text-sm text-left ${disabled ? 'text-gray-500 cursor-default' : `${color} hover:bg-white/5`}`}
    >
      {icon}
      {children}
    </button>
  );
}
