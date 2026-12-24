import React, { useState, useEffect } from 'react';
import { SimplePool, Event } from 'nostr-tools';
import { RELAYS } from '../utils/constants';
import Loading from './Loading';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { loadMetadata } from "../utils/metadataLoader";
import { getUserPublicKey } from "../utils/profileUtils";

interface NotificationsProps {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

interface Notification {
  id: string;
  pubkey: string;
  content: string;
  created_at: number;
  kind: number;
}

interface UserMetadata {
  name?: string;
  picture?: string;
}

const Notifications: React.FC<NotificationsProps> = ({ pool, nostrExists, keyValue }) => {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [userMetadata, setUserMetadata] = useState<Record<string, UserMetadata>>({});

  useEffect(() => {
    if (!pool) return;
    let sub: ReturnType<SimplePool['subscribeMany']> | undefined;
    let cancelled = false;

    const fetchNotifications = async () => {
      const pk = await getUserPublicKey(nostrExists ?? false, keyValue);
      if (cancelled) return;

      sub = pool.subscribeMany(
        RELAYS,
        [
          {
            kinds: [1, 7], // Text notes and reactions
            '#p': [pk],
            since: Math.floor(Date.now() / 1000) - 24 * 60 * 60 // Last 24 hours
          }
        ],
        {
          onevent(event: Event) {
            setNotifications(prev => {
              const existingNotification = prev.find(n => n.id === event.id);
              if (existingNotification) {
                return prev; // Skip duplicate
              }
              return [
                ...prev,
                {
                  id: event.id,
                  pubkey: event.pubkey,
                  content: event.content,
                  created_at: event.created_at,
                  kind: event.kind
                }
              ].sort((a, b) => b.created_at - a.created_at);
            });
          },
          oneose() {
            setLoading(false);
          }
        }
      );

    };

    fetchNotifications().catch(error => {
      console.error('Error loading notifications:', error);
      setLoading(false);
    });
    return () => {
      cancelled = true;
      sub?.close();
    };
  }, [pool, nostrExists, keyValue]);

  useEffect(() => {
    if (!pool || notifications.length === 0) return;

    loadMetadata(pool, notifications.map(n => n.pubkey))
      .then(loaded => setUserMetadata(prev => ({ ...prev, ...loaded })));
  }, [pool, notifications]);

  if (loading) return <div className="h-screen"><Loading vCentered={false} /></div>;

  return (
    <div className="pt-4 pb-20 md:pb-8 px-4">
      <h2 className="text-2xl font-bold mb-4">Notifications</h2>
      {notifications.length === 0 ? (
        <p>No new notifications.</p>
      ) : (
        <ul>
          {notifications.map((notification) => {
            const userData = userMetadata[notification.pubkey] || {};
            return (
              <li key={notification.id} className="card mb-4 p-4 flex items-center">
                <div>
                  <Link to={`/profile/${nip19.npubEncode(notification.pubkey)}`} className="font-bold text-violet-400 hover:text-violet-300">
                    {userData.name || notification.pubkey.slice(0, 8) + '...'}
                  </Link>
                  {notification.kind === 1 ? (
                    <span> mentioned you in a note: </span>
                  ) : (
                    <span> reacted to your note </span>
                  )}
                  <p className="mt-2">{notification.content}</p>
                  <span className="text-sm text-gray-400">
                    {new Date(notification.created_at * 1000).toLocaleString()}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default Notifications;
