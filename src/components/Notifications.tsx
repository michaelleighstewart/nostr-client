import { ArrowPathRoundedSquareIcon, AtSymbolIcon, BoltIcon, ChatBubbleOvalLeftIcon, HeartIcon } from '@heroicons/react/24/solid';
import { Event, SimplePool, nip19 } from 'nostr-tools';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ALERT_DAYS, Alert, AlertType, alertFilter, getSender, groupAlerts, isAlertFor, lastViewedAlerts, markAlertsViewed } from '../utils/alerts';
import { getParentId } from '../utils/algoUtils';
import { RELAYS } from '../utils/constants';
import { shortNpub, timeAgo, toPlainText } from '../utils/format';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { useMutes } from '../utils/mutes';
import { useViewer } from '../utils/noteStats';
import { queryFast, queryRelay } from '../utils/relayPool';
import { Avatar, EmptyState, PageHeader, RowPlaceholders } from './ui';

interface NotificationsProps {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

const PAGE_SIZE = 30;
const FACES = 5;

const LOOKS: Record<AlertType, { icon: typeof HeartIcon; color: string; text: string }> = {
  reply: { icon: ChatBubbleOvalLeftIcon, color: 'text-sky-400', text: 'replied to you' },
  mention: { icon: AtSymbolIcon, color: 'text-violet-400', text: 'mentioned you' },
  like: { icon: HeartIcon, color: 'text-pink-500', text: 'liked your note' },
  repost: { icon: ArrowPathRoundedSquareIcon, color: 'text-emerald-400', text: 'reposted your note' },
  zap: { icon: BoltIcon, color: 'text-amber-400', text: 'zapped you' }
};

export default function Notifications({ pool }: NotificationsProps) {
  const viewer = useViewer();
  const muted = useMutes();
  const [events, setEvents] = useState<Map<string, Event>>(new Map());
  const [notes, setNotes] = useState<Map<string, Event>>(new Map());
  const [profiles, setProfiles] = useState<Record<string, Metadata>>({});
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [shown, setShown] = useState(PAGE_SIZE);
  // Remembered from before this visit marked everything as seen
  const seenBefore = useMemo(() => viewer ? lastViewedAlerts(viewer) : 0, [viewer]);

  useEffect(() => {
    if (!pool || !viewer) return;
    let cancelled = false;
    let answeredCount = 0;
    // Shown as soon as the first relay answers, and added to by the others
    const asking = RELAYS.map(async relay => {
      const { events: found, answered } = await queryRelay(pool, relay, alertFilter(viewer));
      const relevant = found.filter(event => isAlertFor(event, viewer));
      const ids = [...new Set(relevant.map(event =>
        event.kind === 1 ? getParentId(event.tags) : event.tags.filter(tag => tag[0] === 'e').pop()?.[1]))]
        .filter((id): id is string => /^[0-9a-f]{64}$/.test(id ?? ''));
      const about = ids.length > 0 ? await queryFast(pool, { ids }, count => count >= ids.length) : [];
      if (cancelled) return;
      setNotes(current => new Map([...current, ...about.map((note): [string, Event] => [note.id, note])]));
      setEvents(current => new Map([...current, ...relevant.map((event): [string, Event] => [event.id, event])]));
      if (answered) {
        answeredCount++;
        markAlertsViewed(viewer);
      }
    });
    // One relay having nothing doesn't mean there's nothing
    Promise.all(asking).then(() => { if (!cancelled) setStatus(answeredCount > 0 ? 'ready' : 'failed'); });
    return () => { cancelled = true; };
  }, [pool, viewer]);

  const alerts = useMemo(() => viewer ? groupAlerts([...events.values()].filter(event => !muted.has(getSender(event))), notes, viewer) : [], [events, notes, viewer, muted]);
  const visible = alerts.slice(0, shown);
  const people = [...new Set(visible.flatMap(alert => alert.people.slice(0, FACES)))].join();

  useEffect(() => {
    if (!pool || !people) return;
    let cancelled = false;
    loadMetadata(pool, people.split(',')).then(loaded => { if (!cancelled) setProfiles(current => ({ ...current, ...loaded })); });
    return () => { cancelled = true; };
  }, [pool, people]);

  return (
    <div className="page">
      <PageHeader title="Alerts" />
      {alerts.length === 0 ? (
        status === 'loading' ? <RowPlaceholders />
          : status === 'failed' ? <EmptyState title="Can't reach any relays right now">Try again in a moment.</EmptyState>
            : <EmptyState title="Nothing in the last two weeks">Likes, replies, reposts and zaps show up here.</EmptyState>
      ) : (
        <>
          <ul className="card divide-y divide-white/5 overflow-hidden">
            {visible.map(alert => (
              <AlertRow key={alert.id} alert={alert} own={alert.noteId ? notes.get(alert.noteId) : undefined}
                profiles={profiles} isNew={seenBefore > 0 && alert.at > seenBefore} />
            ))}
          </ul>
          {alerts.length > shown ? (
            <div className="text-center mt-4">
              <button type="button" className="btn-secondary text-sm" onClick={() => setShown(shown + PAGE_SIZE)}>Show more</button>
            </div>
          ) : (
            <p className="text-center text-sm text-gray-500 py-6">That's everything from the last {ALERT_DAYS} days</p>
          )}
        </>
      )}
    </div>
  );
}

function AlertRow({ alert, own, profiles, isNew }: { alert: Alert; own: Event | undefined; profiles: Record<string, Metadata>; isNew: boolean }) {
  const { icon: Icon, color, text } = LOOKS[alert.type];
  const [first, ...others] = alert.people;
  const name = (pubkey: string) => profiles[pubkey]?.name || shortNpub(pubkey);
  const target = alert.note?.id ?? alert.noteId;
  const written = alert.note && (toPlainText(alert.note.content) || 'Shared a link or picture');
  const about = own && (toPlainText(own.content) || 'Your picture or link');
  return (
    <li className={`relative flex gap-3 p-4 transition-colors hover:bg-white/[0.03] ${isNew ? 'bg-violet-500/[0.07]' : ''}`}>
      <Icon className={`h-5 w-5 mt-1.5 flex-shrink-0 ${color}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1 mb-1.5">
          {alert.people.slice(0, FACES).map(pubkey => (
            // Above the link that covers the row
            <Link key={pubkey} to={`/profile/${nip19.npubEncode(pubkey)}`} title={name(pubkey)} className="relative z-10">
              <Avatar src={profiles[pubkey]?.picture} name={profiles[pubkey]?.name} size="sm" />
            </Link>
          ))}
          <span className="ml-auto text-xs text-gray-500 flex-shrink-0">{timeAgo(alert.at)}</span>
        </div>
        <p className="text-sm text-gray-300 break-words">
          <span className="font-semibold text-white">{name(first)}</span>
          {others.length > 0 && ` and ${others.length} ${others.length === 1 ? 'other' : 'others'}`} {text}
          {alert.sats > 0 && <span className="text-amber-400 font-semibold"> {alert.sats.toLocaleString()} sats</span>}
          {alert.emojis.length > 0 && <span> {alert.emojis.slice(0, 5).join(' ')}</span>}
        </p>
        {written && <p className="text-[15px] text-gray-100 mt-1 line-clamp-3 break-words">{written}</p>}
        {about && <p className="text-sm text-gray-500 mt-1 line-clamp-2 break-words">{about}</p>}
      </div>
      {target && <Link to={`/note/${target}`} className="absolute inset-0" aria-label="Open note" />}
    </li>
  );
}
