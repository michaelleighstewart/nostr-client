import { useRelaysReady } from '../utils/relayPool';
import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { RELAYS } from '../utils/constants';
import { getUserPublicKey } from '../utils/profileUtils';
import Loading from './Loading';
import { SimplePool, Event } from 'nostr-tools';
import NewMessageDialog from './NewMessageDialog';
import { loadMetadata } from '../utils/metadataLoader';

interface MessagesProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

interface MessageGroup {
  pubkey: string;
  messages: Event[];
  userInfo: UserInfo | null;
}

interface UserInfo {
  name: string;
  picture: string;
}

const Messages: React.FC<MessagesProps> = ({ keyValue, pool, nostrExists }) => {
  const [messageGroups, setMessageGroups] = useState<MessageGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const isPoolReady = useRelaysReady(pool);


  useEffect(() => {
    if (!isPoolReady) return;
    if (!pool) return;
    let sub: ReturnType<SimplePool['subscribeMany']> | undefined;
    let cancelled = false;

    getUserPublicKey(nostrExists ?? false, keyValue).then(userPubkey => {
      if (cancelled) return;
      sub = pool.subscribeMany(
        RELAYS,
        [
          { kinds: [4], authors: [userPubkey] },
          { kinds: [4], '#p': [userPubkey] }
        ],
        {
          onevent(event: Event) {
            const otherPubkey = event.pubkey === userPubkey ? event.tags.find(tag => tag[0] === 'p')?.[1] : event.pubkey;
            if (!otherPubkey) return;
            setMessageGroups(prevGroups => {
              const group = prevGroups.find(g => g.pubkey === otherPubkey);
              if (!group) return [...prevGroups, { pubkey: otherPubkey, messages: [event], userInfo: null }];
              if (group.messages.some(m => m.id === event.id)) return prevGroups;
              const messages = [...group.messages, event].sort((a, b) => a.created_at - b.created_at);
              return prevGroups.map(g => g === group ? { ...g, messages } : g);
            });
          },
          oneose() {
            setLoading(false);
          },
        }
      );
    }).catch(error => {
      console.error('Error loading messages:', error);
      setLoading(false);
    });

    return () => {
      cancelled = true;
      sub?.close();
    };
  }, [nostrExists, isPoolReady]);


  const contactKeys = messageGroups.map(group => group.pubkey).join();
  useEffect(() => {
    if (!pool || !contactKeys) return;
    loadMetadata(pool, contactKeys.split(',')).then(loaded => {
      setMessageGroups(prevGroups => prevGroups.map(group => {
        const m = loaded[group.pubkey];
        return m ? { ...group, userInfo: { name: m.name || '', picture: m.picture || '' } } : group;
      }));
    });
  }, [pool, contactKeys]);

  const latest = (group: MessageGroup) => group.messages[group.messages.length - 1].created_at;
  const sortedGroups = [...messageGroups].sort((a, b) => latest(b) - latest(a));

  if (loading) return <div className="h-screen"><Loading vCentered={false} /></div>;

  return (
    <div className="container mx-auto px-4 pt-4 pb-20 md:pb-8">
      <h1 className="text-2xl font-bold mb-4">Messages</h1>
      <div>
      <button
        onClick={() => setIsDialogOpen(true)}
        className="mb-4 btn-primary mt-[16px] mb-[16px]"
      >
          Send New Message
        </button>
      </div>
      <div className="p-[16px]">
        {sortedGroups.map((group) => (
          <Link
            key={group.pubkey}
            to={`/conversation/${group.pubkey}`}
            className="card block p-4 hover:bg-[var(--color-bg-card)]/80 transition-colors mb-2"
          >
            <div className="flex items-center pl-[16px] pr-[16px]">
              {group.userInfo?.picture && (
                <img
                  src={group.userInfo.picture}
                  alt={group.userInfo.name || "User"}
                  className="w-[64px] h-[64px] rounded-full object-cover mr-4"
                />
              )}
              <div className="flex-grow">
                <div className="flex justify-between items-center">
                  <span className="font-semibold">{group.userInfo?.name || group.pubkey.slice(0, 8)}</span>
                  <span className="text-sm text-gray-500">
                    {new Date(group.messages[group.messages.length - 1].created_at * 1000).toLocaleString()}
                  </span>
                </div>
              </div>
            </div>
          </Link>
        ))}
      </div>
      <NewMessageDialog
        isOpen={isDialogOpen}
        onClose={() => setIsDialogOpen(false)}
        pool={pool}
        nostrExists={nostrExists}
        keyValue={keyValue}
      />
    </div>
  );
};

export default Messages;