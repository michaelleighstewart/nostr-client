import { ArrowPathRoundedSquareIcon, BoltIcon, ChatBubbleOvalLeftIcon, EllipsisHorizontalIcon, FlagIcon, HandThumbDownIcon, HeartIcon, MinusCircleIcon, PlusCircleIcon, SpeakerWaveIcon, SpeakerXMarkIcon, TrashIcon } from '@heroicons/react/24/outline';
import { BoltIcon as BoltSolidIcon, HeartIcon as HeartSolidIcon } from '@heroicons/react/24/solid';
import { Event, SimplePool, nip19 } from 'nostr-tools';
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { showCustomToast } from './CustomToast';
import { deleteEvents, reactToPost, repostMessage } from '../utils/helperFunctions';
import { removeFromFeed } from '../utils/feed';
import { compactNumber } from '../utils/format';
import { User } from '../utils/interfaces';
import { isMuted, setMuted, useMutes } from '../utils/mutes';
import { NoteAction, checkZaps, getPeople, getZappers, respond, setZapAddress, undo, useNoteStats, useViewer } from '../utils/noteStats';
import { Direction } from '../utils/tuning';
import { getZapAddress } from '../utils/zaps';
import ProfilesModal from './ProfilesModal';
import ReportDialog from './ReportDialog';
import ShareButton from './ShareButton';
import TuneDialog from './TuneDialog';
import ZapDialog from './ZapDialog';
import { Dialog } from './ui';

interface Props {
  id: string;
  user: User;
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
  onDeleted: () => void;
  /** Lets the user ask for more or less like it */
  note?: { content: string; tags: string[][] };
}

type PeopleList = 'likes' | 'dislikes' | 'reposts' | 'zaps';

const LIST_TITLES: Record<PeopleList, string> = {
  likes: 'Liked by',
  dislikes: 'Disliked by',
  reposts: 'Reposted by',
  zaps: 'Zapped'
};

const FAILURES: Record<NoteAction, string> = {
  like: "Couldn't post your like. Please try again.",
  dislike: "Couldn't post your dislike. Please try again.",
  repost: "Couldn't repost this. Please try again."
};

const inSats = (sats: number) => `${sats.toLocaleString('en')} ${sats === 1 ? 'sat' : 'sats'}`;

/** Replies, reposts, likes and zaps for a note, with buttons to add your own. */
export default function NoteActions({ id, user, pool, nostrExists, keyValue, onDeleted, note }: Props) {
  const barRef = useRef<HTMLDivElement>(null);
  const stats = useNoteStats(pool, id, barRef);
  const viewer = useViewer();
  const navigate = useNavigate();
  const [list, setList] = useState<PeopleList | null>(null);
  const [zapping, setZapping] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [tuning, setTuning] = useState<Direction | null>(null);
  const isAuthorMuted = useMutes().has(user.pubkey);
  const account = { pool, nostrExists, keyValue };
  const isLoggedIn = nostrExists || !!keyValue;
  // The address comes from the author's profile, which has loaded once their name or picture changes
  const zapAddress = useMemo(() => getZapAddress(user), [user.pubkey, user.name, user.image, user.nip05]);
  // ProfilesModal reloads whenever it is given a new array
  const zappers = useMemo(() => list === 'zaps' ? getZappers(id) : [], [id, list]);
  const listed = useMemo(() => (list === 'zaps' ? zappers.map(({ person }) => person) : list ? getPeople(id, list) : [])
    .map(pubkey => nip19.npubEncode(pubkey)), [id, list, zappers]);
  const zapDetails = useMemo(() => new Map(zappers.map(({ person, sats, message }) =>
    [nip19.npubEncode(person), { note: sats ? inSats(sats) : '', message: isMuted(person) ? '' : message }])), [zappers]);

  useEffect(() => setZapAddress(id, zapAddress), [id, zapAddress]);
  useEffect(() => { if (stats.hasDoubtfulZaps) checkZaps(id); }, [id, zapAddress, stats.hasDoubtfulZaps]);

  const requireLogin = (action: () => void) => () => {
    if (isLoggedIn) action();
    else showCustomToast('Sign in to respond to notes', 'error');
  };

  /** Does it, or takes it back if that's already done */
  const toggle = (action: NoteAction, isDone: boolean, publish: () => Promise<Event | null>) => requireLogin(async () => {
    if (!isDone) {
      if (!await respond(id, action, publish)) showCustomToast(FAILURES[action], 'error');
      return;
    }
    const undone = await undo(id, action, async eventIds => {
      const { success } = await deleteEvents(eventIds, action === 'repost' ? 6 : 7, pool, nostrExists, keyValue);
      if (success && action === 'repost') eventIds.forEach(removeFromFeed);
      return success;
    });
    if (!undone) showCustomToast(`Couldn't undo your ${action}. Please try again.`, 'error');
  });
  const react = (action: 'like' | 'dislike', isDone: boolean) =>
    toggle(action, isDone, () => reactToPost(user, id, pool, nostrExists, action === 'like' ? '+' : '-', keyValue));

  const closeZap = useCallback(() => setZapping(false), []);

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
        onClick={toggle('repost', stats.reposted, () => repostMessage(pool, nostrExists, keyValue, id, user.pubkey))}
        onShowPeople={() => setList('reposts')}
      />
      <Action
        icon={stats.liked ? <HeartSolidIcon className="h-[18px] w-[18px]" /> : <HeartIcon className="h-[18px] w-[18px]" />}
        label="Like" count={stats.likes} capped={stats.capped}
        color="hover:text-pink-500" activeColor="text-pink-500" active={stats.liked}
        onClick={react('like', stats.liked)}
        onShowPeople={() => setList('likes')}
      />
      <Action
        icon={stats.zapped ? <BoltSolidIcon className="h-[18px] w-[18px] text-amber-400" /> : <BoltIcon className="h-[18px] w-[18px]" />}
        label={zapAddress ? 'Zap' : `${user.name} can't receive zaps`} count={stats.sats} capped={stats.capped}
        countLabel={`Zapped ${inSats(stats.sats)} by ${stats.zaps} ${stats.zaps === 1 ? 'person' : 'people'}`}
        color="hover:text-amber-400" disabled={!zapAddress}
        onClick={requireLogin(() => setZapping(true))}
        onShowPeople={() => setList('zaps')}
      />
      <ShareButton path={`/note/${id}`} title={`Note by ${user.name}`} />
      <MoreMenu>
        {note && viewer && viewer !== user.pubkey && (
          <>
            <MenuItem icon={<PlusCircleIcon className="h-4 w-4" />} onClick={() => setTuning('more')}>More like this</MenuItem>
            <MenuItem icon={<MinusCircleIcon className="h-4 w-4" />} onClick={() => setTuning('less')}>Less like this</MenuItem>
          </>
        )}
        <MenuItem
          icon={<HandThumbDownIcon className="h-4 w-4" />}
          onClick={react('dislike', stats.disliked)}
        >
          {stats.disliked ? 'Undo dislike' : 'Dislike'}
        </MenuItem>
        {stats.dislikes > 0 && (
          <MenuItem onClick={() => setList('dislikes')}>
            See {stats.dislikes} {stats.dislikes === 1 ? 'dislike' : 'dislikes'}
          </MenuItem>
        )}
        {viewer && viewer !== user.pubkey && (
          <>
            <MenuItem
              icon={isAuthorMuted ? <SpeakerWaveIcon className="h-4 w-4" /> : <SpeakerXMarkIcon className="h-4 w-4" />}
              onClick={() => { setMuted(account, user.pubkey, user.name, !isAuthorMuted); }}
            >
              {isAuthorMuted ? 'Unmute' : 'Mute'} {user.name}
            </MenuItem>
            <MenuItem icon={<FlagIcon className="h-4 w-4" />} onClick={() => setReporting(true)}>Report</MenuItem>
          </>
        )}
        {viewer === user.pubkey && (
          <MenuItem icon={<TrashIcon className="h-4 w-4" />} onClick={() => setDeleting(true)} color="text-red-400">Delete</MenuItem>
        )}
      </MoreMenu>

      {tuning && note && viewer && (
        <TuneDialog direction={tuning} note={{ id, ...note }} user={user} viewer={viewer} account={account} onClose={() => setTuning(null)} />
      )}

      {zapping && <ZapDialog address={zapAddress} recipient={user.pubkey} name={user.name} noteId={id} pool={pool} account={account} onClose={closeZap} />}

      {reporting && <ReportDialog noteId={id} author={user.pubkey} name={user.name} account={account} onClose={() => setReporting(false)} />}

      {deleting && (
        <DeleteDialog id={id} kind={1} pool={pool} nostrExists={nostrExists} keyValue={keyValue} onDeleted={onDeleted} onClose={() => setDeleting(false)} />
      )}

      {list && (
        <ProfilesModal npubs={listed} pool={pool} isOpen onClose={() => setList(null)} details={zapDetails}
          title={list === 'zaps' ? `${LIST_TITLES.zaps} ${inSats(stats.sats)}` : LIST_TITLES[list]} />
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
    const { success } = await deleteEvents([id], kind, pool, nostrExists, keyValue);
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

function Action({ icon, label, count, countLabel = `${count} ${label}`, capped, color, activeColor = '', active, disabled, onClick, onShowPeople }: {
  icon: ReactNode;
  label: string;
  count: number;
  /** Describes the count, for anything that isn't simply how many */
  countLabel?: string;
  capped: boolean;
  /** Tailwind class for hovering */
  color: string;
  activeColor?: string;
  /** Already done by the user, so the button takes it back */
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  /** Without this, the count does the same as the icon */
  onShowPeople?: () => void;
}) {
  const number = count > 0 ? compactNumber(count) + (capped && count >= 500 ? '+' : '') : '';
  const tone = active ? activeColor : disabled ? 'text-gray-600' : `text-gray-400 ${color}`;
  return (
    <div className={`flex items-center transition-colors ${tone}`}>
      <button
        type="button"
        title={active ? `Undo ${label.toLowerCase()}` : label}
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}
        className={`p-2 rounded-full transition ${disabled ? 'cursor-not-allowed' : 'hover:bg-white/5 active:scale-75'}`}
      >
        {icon}
      </button>
      {/* Always takes up space, so nothing moves when counts arrive */}
      <button
        type="button"
        disabled={!number}
        onClick={onShowPeople ?? onClick}
        aria-label={number ? countLabel : undefined}
        title={number ? countLabel : undefined}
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
        <div className="card absolute right-0 bottom-full mb-1 z-20 py-1 min-w-[10rem] max-w-[15rem] w-max shadow-xl" onClick={() => setOpen(false)}>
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
      {icon && <span className="flex-shrink-0">{icon}</span>}
      <span className="truncate">{children}</span>
    </button>
  );
}
