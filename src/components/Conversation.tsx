import { publishEvent, signEvent, useRelaysReady } from '../utils/relayPool';
import React, { useState, useEffect, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { SimplePool, Event } from 'nostr-tools';
import { RELAYS } from '../utils/constants';
import { decryptMessage, encryptMessage } from '../utils/messageUtils';
import { getUserPublicKey } from '../utils/profileUtils';
import { loadMetadata } from '../utils/metadataLoader';
import { showCustomToast } from './CustomToast';
import Loading from './Loading';
import { Avatar, PageHeader } from './ui';
import { markMessagesViewed } from '../utils/alerts';
import { shortNpub, timeAgo } from '../utils/format';
import { PaperAirplaneIcon } from '@heroicons/react/24/solid';

interface ConversationProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

interface Message {
  id: string;
  content: string;
  created_at: number;
  pubkey: string;
}

interface UserMetadata {
  picture?: string;
  name?: string;
}

/** Fetching media tells whoever hosts it the reader's IP address, and that they've opened the message. */
function TapToShow({ what, url, children }: { what: string; url: string; children: React.ReactNode }) {
  const [shown, setShown] = useState(false);
  if (shown) return <>{children}</>;
  let host = '';
  try { host = new URL(url).hostname; } catch { /* not a real address */ }
  return (
    <button type="button" onClick={() => setShown(true)} className="block w-full text-left rounded-lg border border-white/10 bg-black/20 hover:bg-black/30 px-3 py-2 my-1">
      <span className="block text-sm font-medium">Show {what}</span>
      {host && <span className="block text-xs text-gray-400">From {host}, which will see your IP address</span>}
    </button>
  );
}

/** Messages asked for at a time, in each direction */
const PAGE_SIZE = 20;

const Conversation: React.FC<ConversationProps> = ({ keyValue, pool, nostrExists }) => {
  const { id } = useParams<{ id: string }>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [userPubkey, setUserPubkey] = useState<string>('');
  const [newMessage, setNewMessage] = useState<string>('');
  const [oldestMessageTimestamp, setOldestMessageTimestamp] = useState<number>(Math.floor(Date.now() / 1000));
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [userMetadata, setUserMetadata] = useState<Record<string, UserMetadata>>({});
  const [hasOlderMessages, setHasOlderMessages] = useState(true);
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [modalImage, setModalImage] = useState<string | null>(null);
  const isPoolReady = useRelaysReady(pool);

  useEffect(() => {
    getUserPublicKey(nostrExists ?? false, keyValue).then(setUserPubkey).catch(error => {
      console.error('Error getting public key:', error);
      setLoading(false);
    });
  }, [keyValue, nostrExists]);

  const fetchMessages = async (until: number) => {
    if (!pool || !id || !userPubkey) return;
    const received = new Set<string>();
    const sub = pool.subscribeMany(
      RELAYS,
      [
        {
          kinds: [4],
          authors: [userPubkey],
          '#p': [id],
          until,
          limit: PAGE_SIZE,
        },
        {
          kinds: [4],
          authors: [id],
          '#p': [userPubkey],
          until,
          limit: PAGE_SIZE,
        }
      ],
      {
        async onevent(event: Event) {
          received.add(event.id);
          let decryptedContent: string;
          try {
            decryptedContent = await decryptMessage(id, event.content, nostrExists, keyValue);
          } catch (error) {
            console.error("Error decrypting message:", error);
            decryptedContent = "Error decrypting message";
          }

          const newMessage: Message = {
            id: event.id,
            content: decryptedContent,
            created_at: event.created_at,
            pubkey: event.pubkey,
          };

          setMessages(prevMessages => {
            if (prevMessages.some(m => m.id === newMessage.id)) return prevMessages;
            const updatedMessages = [...prevMessages, newMessage]
              .sort((a, b) => b.created_at - a.created_at);
            return updatedMessages;
          });

          setOldestMessageTimestamp(prevTimestamp => Math.min(prevTimestamp, event.created_at));
          
        },
        oneose() {
          // Fewer than a relay was asked for means that's all of them
          setHasOlderMessages(received.size >= PAGE_SIZE);
          setLoading(false);
          setLoadingOlderMessages(false);
          sub.close();
        },
      }
    );

    return () => {
      sub.close();
    };
  };


  useEffect(() => {
    if (!isPoolReady || !userPubkey) return;
    const initialFetch = fetchMessages(Math.floor(Date.now() / 1000));
    
    // Set up a subscription for new messages
    const newMessagesSub = pool?.subscribeMany(
      RELAYS,
      [
        {
          kinds: [4],
          authors: [id ?? ''],
          '#p': [userPubkey ?? ''],
          since: Math.floor(Date.now() / 1000),
        }
      ],
      {
        async onevent(event: Event) {
          let decryptedContent: string;
          try {
            decryptedContent = await decryptMessage(event.pubkey, event.content, nostrExists, keyValue);
          } catch (error) {
            console.error("Error decrypting new message:", error);
            decryptedContent = "Error decrypting message";
          }

          const newMessage: Message = {
            id: event.id,
            content: decryptedContent,
            created_at: event.created_at,
            pubkey: event.pubkey,
          };

          setMessages(prevMessages => {
            if (prevMessages.some(m => m.id === newMessage.id)) return prevMessages;
            const updatedMessages = [newMessage, ...prevMessages];
            return updatedMessages;
          });
        },
      }
    );

    return () => {
      initialFetch.then(unsubscribe => unsubscribe?.());
      newMessagesSub?.close();
    };
  }, [pool, isPoolReady, id, userPubkey, nostrExists, keyValue]);

  useEffect(() => {
    if (userPubkey && messages.length > 0) markMessagesViewed(userPubkey);
  }, [userPubkey, messages.length]);

  useEffect(() => {
    if (!pool || !id || !userPubkey) return;
    loadMetadata(pool, [userPubkey, id]).then(setUserMetadata);
  }, [pool, id, userPubkey]);

  const handleSendMessage = async () => {
    if (!pool || !id || !userPubkey || !newMessage.trim() || sending) return;
    setSending(true);

    let signedEvent: Event;
    try {
      signedEvent = await signEvent({
        kind: 4,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', id]],
        content: await encryptMessage(id, newMessage, nostrExists, keyValue),
      }, nostrExists, keyValue);
      await publishEvent(pool, signedEvent);
    } catch (error) {
      console.error('Error sending message:', error);
      showCustomToast('Failed to send message. Please try again.', 'error');
      return;
    } finally {
      setSending(false);
    }

    // Add the new message to the messages state
    const newMessageObj: Message = {
      id: signedEvent.id,
      content: newMessage,
      created_at: signedEvent.created_at,
      pubkey: userPubkey,
    };

    setMessages(prevMessages => {
      if (prevMessages.some(m => m.id === newMessageObj.id)) return prevMessages;
      const updatedMessages = [newMessageObj, ...prevMessages];
      return updatedMessages;
    });
    setNewMessage('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
  };

  const handleLoadOlderMessages = () => {
    setLoadingOlderMessages(true);
    fetchMessages(oldestMessageTimestamp - 1);
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setNewMessage(e.target.value);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
    }
  };

  const renderMessageContent = (content: string, own: boolean) => {
    const guard = (what: string, url: string, media: JSX.Element, key?: number) =>
      own ? media : <TapToShow key={key} what={what} url={url}>{media}</TapToShow>;
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const imageRegex = /\.(jpeg|jpg|gif|png|webp|avif)$/i;
    const youtubeRegex = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com|youtu\.be)\/(?:watch\?v=)?([^\s&]+)/;
    const videoRegex = /\.(mp4|webm|ogg)$/i;
  
    let youtubeVideoId = null;
    const parts = content.split(urlRegex);
  
    const processedContent = parts.map((part, index) => {
      if (part.match(urlRegex)) {
        if (part.match(imageRegex)) {
          return guard('picture', part, <img key={index} src={part} alt="Embedded content" className="max-w-full h-auto cursor-pointer" onClick={() => setModalImage(part)} />, index);
        } else if (part.match(youtubeRegex)) {
          const match = part.match(youtubeRegex);
          if (match && match[1]) {
            youtubeVideoId = match[1];
          }
          return <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">{part}</a>;
        } else if (part.match(videoRegex)) {
          return guard('video', part, <video key={index} src={part} controls className="max-w-full h-auto" />, index);
        } else {
          return <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">{part}</a>;
        }
      } else {
        return part;
      }
    });
  
    return (
      <>
        <div>{processedContent}</div>
        {youtubeVideoId && guard('YouTube video', 'https://www.youtube.com', (
          <div className="mt-2">
            <iframe
              width="100%"
              height="315"
              src={`https://www.youtube.com/embed/${youtubeVideoId}`}
              frameBorder="0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            ></iframe>
          </div>
        ))}
      </>
    );
  };

  const inOrder = [...messages].reverse();
  const newestId = messages[0]?.id;

  // Follows the conversation, but stays put when older messages load above
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [newestId, loading]);

  const partner = id ? userMetadata[id] : undefined;
  const partnerName = partner?.name || (id && /^[0-9a-f]{64}$/.test(id) ? shortNpub(id) : 'Unknown');

  return (
    // The full height of the screen, less the bar at the bottom on phones
    <div className="flex flex-col h-[calc(100dvh-4rem)] md:h-screen pt-4 pb-2 md:pb-4">
      <PageHeader title={partnerName} back>
        <Link to={`/profile/${id}`} aria-label={`${partnerName}'s profile`}>
          <Avatar src={partner?.picture} name={partner?.name} />
        </Link>
      </PageHeader>
      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5 pr-1">
        {loading ? <Loading vCentered={false} /> : (
          <>
            {messages.length === 0 ? (
              <p className="m-auto text-sm text-gray-500">No messages yet. Say hello!</p>
            ) : hasOlderMessages && (
              <button type="button" onClick={handleLoadOlderMessages} disabled={loadingOlderMessages} className="btn-ghost self-center text-xs px-3 py-1.5 mb-2">
                {loadingOlderMessages ? 'Loading...' : 'Load older messages'}
              </button>
            )}
            {/* Keeps a short conversation at the bottom */}
            <div className="mt-auto" />
            {inOrder.map((message, index) => {
              const own = message.pubkey === userPubkey;
              const next = inOrder[index + 1];
              // One time for a run of messages sent close together
              const endsRun = !next || next.pubkey !== message.pubkey || next.created_at - message.created_at > 5 * 60;
              return (
                <div key={message.id} className={`flex flex-col max-w-[80%] ${own ? 'self-end items-end' : 'self-start items-start'} ${endsRun ? 'mb-2' : ''}`}>
                  <div className={`px-3.5 py-2 rounded-xl text-[15px] leading-relaxed break-words whitespace-pre-wrap max-w-full ${own ? 'bg-violet-600 text-white [&_a]:text-white [&_a]:underline' : 'bg-[var(--color-bg-input)] text-gray-100'}`}>
                    {renderMessageContent(message.content, own)}
                  </div>
                  {endsRun && (
                    <time className="text-xs text-gray-500 mt-1 px-1" title={new Date(message.created_at * 1000).toLocaleString()}>{timeAgo(message.created_at)}</time>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
      <form className="flex items-end gap-2 pt-3" onSubmit={event => { event.preventDefault(); handleSendMessage(); }}>
        <textarea
          ref={textareaRef}
          value={newMessage}
          onChange={handleTextareaChange}
          onKeyDown={event => {
            // Enter also confirms a word in some keyboards, such as Japanese ones
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              handleSendMessage();
            }
          }}
          className="input-field resize-none max-h-40"
          placeholder="Message"
          aria-label="Message"
          rows={1}
        />
        <button type="submit" disabled={sending || !newMessage.trim()} aria-label="Send" title="Send" className="btn-primary !p-2.5 disabled:opacity-50">
          <PaperAirplaneIcon className="h-5 w-5" />
        </button>
      </form>
      {modalImage && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50" onClick={() => setModalImage(null)}>
          <img src={modalImage} alt="" className="max-w-[90%] max-h-[90%] object-contain" />
        </div>
      )}
    </div>
  );
};

export default Conversation;