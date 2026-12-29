import { PencilSquareIcon } from '@heroicons/react/24/outline';
import { Event, SimplePool } from 'nostr-tools';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { markMessagesViewed } from '../utils/alerts';
import { RELAYS } from '../utils/constants';
import { shortNpub, timeAgo } from '../utils/format';
import { validatePrivateKey } from '../utils/helperFunctions';
import { Metadata } from '../utils/interfaces';
import { decryptMessage } from '../utils/messageUtils';
import { loadMetadata } from '../utils/metadataLoader';
import { useMutes } from '../utils/mutes';
import { useViewer } from '../utils/noteStats';
import { canUsePrivateMessages, loadInboxHistory, useInbox } from '../utils/privateMessages';
import { INBOX_LIST_KIND } from '../utils/relayLists';
import { queryRelay } from '../utils/relayPool';
import ListOffer from './ListOffer';
import NewMessageDialog from './NewMessageDialog';
import WaitingMessages from './WaitingMessages';
import { Avatar, EmptyState, PageHeader, RowPlaceholders } from './ui';

/** The last thing said in a conversation. Messages of the older kind still need decrypting. */
interface Latest {
  id: string;
  pubkey: string;
  created_at: number;
  encrypted?: string;
  text?: string;
}

interface MessagesProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

export default function Messages({ keyValue, pool, nostrExists }: MessagesProps) {
  const viewer = useViewer();
  const muted = useMutes();
  const inbox = useInbox();
  const [events, setEvents] = useState<Map<string, Event>>(new Map());
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [profiles, setProfiles] = useState<Record<string, Metadata>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  useEffect(() => {
    if (!pool || !viewer) return;
    loadInboxHistory();
    let cancelled = false;
    let anyAnswered = false;
    const asking = RELAYS.flatMap(relay => [{ kinds: [4], authors: [viewer] }, { kinds: [4], '#p': [viewer] }].map(async filter => {
      const { events: found, answered } = await queryRelay(pool, relay, filter);
      if (cancelled) return;
      if (found.length > 0) setEvents(current => new Map([...current, ...found.map((event): [string, Event] => [event.id, event])]));
      if (answered) {
        anyAnswered = true;
        markMessagesViewed(viewer);
      }
      if (found.length > 0) setStatus('ready');
    }));
    // One relay having nothing doesn't mean there's nothing
    Promise.all(asking).then(() => { if (!cancelled) setStatus(anyAnswered ? 'ready' : 'failed'); });
    return () => { cancelled = true; };
  }, [pool, viewer]);

  /** The latest message with each person, newest first */
  const conversations = useMemo(() => {
    const latest = new Map<string, Latest>();
    const consider = (other: string | undefined, message: Latest) => {
      if (other && !muted.has(other) && /^[0-9a-f]{64}$/.test(other) && (latest.get(other)?.created_at ?? 0) < message.created_at) latest.set(other, message);
    };
    for (const event of events.values()) {
      const other = event.pubkey === viewer ? event.tags.find(tag => tag[0] === 'p')?.[1] : event.pubkey;
      consider(other, { id: event.id, pubkey: event.pubkey, created_at: event.created_at, encrypted: event.content });
    }
    inbox.messages.forEach(({ id, other, pubkey, created_at, content }) => consider(other, { id, pubkey, created_at, text: content }));
    return [...latest].sort((a, b) => b[1].created_at - a[1].created_at);
  }, [events, inbox.messages, viewer, muted]);

  useEffect(() => { if (viewer && inbox.messages.length > 0) markMessagesViewed(viewer); }, [viewer, inbox.messages.length]);

  const people = conversations.map(([pubkey]) => pubkey).join();
  useEffect(() => {
    if (!pool || !people) return;
    let cancelled = false;
    loadMetadata(pool, people.split(',')).then(loaded => { if (!cancelled) setProfiles(current => ({ ...current, ...loaded })); });
    return () => { cancelled = true; };
  }, [pool, people]);

  // Extensions can ask the user to approve each message, so previews are only for those using a key
  useEffect(() => {
    if (nostrExists || !validatePrivateKey(keyValue)) return;
    let cancelled = false;
    conversations.forEach(([other, { id, encrypted }]) => {
      if (!encrypted) return;
      decryptMessage(other, encrypted, false, keyValue)
        .then(text => { if (!cancelled) setPreviews(current => ({ ...current, [id]: text })); })
        .catch(() => { /* shown without a preview */ });
    });
    return () => { cancelled = true; };
  }, [conversations, nostrExists, keyValue]);

  return (
    <div className="page">
      <PageHeader title="Messages">
        <button type="button" onClick={() => setIsDialogOpen(true)} className="btn-primary text-sm flex items-center gap-2">
          <PencilSquareIcon className="h-4 w-4" />
          New message
        </button>
      </PageHeader>
      {viewer && <WaitingMessages pubkey={viewer} />}
      {viewer && canUsePrivateMessages({ pool, nostrExists, keyValue }) && (
        <ListOffer account={{ pool, nostrExists, keyValue }} pubkey={viewer} kind={INBOX_LIST_KIND}
          title="Get more private messages" action="Turn on" done="You can now get more private messages">
          Relays can see who sends you ordinary messages. Turn this on and people with newer apps can hide that. You'd need a newer app too: anything you use besides Ghostcopywrite may not show these messages.
        </ListOffer>
      )}
      {conversations.length === 0 ? (
        status === 'loading' ? <RowPlaceholders />
          : status === 'failed' ? <EmptyState title="Can't reach any relays right now">Try again in a moment.</EmptyState>
            : <EmptyState title="No messages yet">Start a conversation with someone you know.</EmptyState>
      ) : (
        <ul className="card divide-y divide-white/5 overflow-hidden">
          {conversations.map(([other, event]) => {
            const preview = event.text ?? previews[event.id];
            return (
            <li key={other}>
              <Link to={`/conversation/${other}`} className="flex items-center gap-3 p-4 hover:bg-white/[0.03] transition-colors">
                <Avatar src={profiles[other]?.picture} name={profiles[other]?.name} size="lg" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="text-sm font-semibold text-white truncate flex-1">{profiles[other]?.name || shortNpub(other)}</span>
                    <span className="text-xs font-normal text-gray-500 flex-shrink-0">{timeAgo(event.created_at)}</span>
                  </span>
                  {preview && (
                    <span className="block text-sm font-normal text-gray-400 truncate">
                      {event.pubkey === viewer && 'You: '}{preview}
                    </span>
                  )}
                </span>
              </Link>
            </li>
            );
          })}
        </ul>
      )}
      <NewMessageDialog isOpen={isDialogOpen} onClose={() => setIsDialogOpen(false)} pool={pool} nostrExists={nostrExists} keyValue={keyValue} />
    </div>
  );
}
