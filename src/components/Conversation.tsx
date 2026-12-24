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
    let gotAnyMessages = false;
    const sub = pool.subscribeMany(
      RELAYS,
      [
        {
          kinds: [4],
          authors: [userPubkey],
          '#p': [id],
          until,
          limit: 10,
        },
        {
          kinds: [4],
          authors: [id],
          '#p': [userPubkey],
          until,
          limit: 10,
        }
      ],
      {
        async onevent(event: Event) {
          gotAnyMessages = true;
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
            if (updatedMessages.length > 0) {
              setHasOlderMessages(true);
              // Store the timestamp of the latest message
              localStorage.setItem(`lastViewedMessage_${userPubkey}`, String(Math.max(...updatedMessages.map(m => m.created_at))));
            }
            return updatedMessages;
          });

          setOldestMessageTimestamp(prevTimestamp => Math.min(prevTimestamp, event.created_at));
          
        },
        oneose() {
          if (!gotAnyMessages) {
            setHasOlderMessages(false);
          }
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
            // Store the timestamp of the latest message
            localStorage.setItem(`lastViewedMessage_${userPubkey}`, String(Math.max(...updatedMessages.map(m => m.created_at))));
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
    if (!pool || !id || !userPubkey) return;
    loadMetadata(pool, [userPubkey, id]).then(setUserMetadata);
  }, [pool, id, userPubkey]);

  const handleSendMessage = async () => {
    if (!pool || !id || !userPubkey || !newMessage.trim()) return;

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
    }

    // Add the new message to the messages state
    const newMessageObj: Message = {
      id: signedEvent.id,
      content: newMessage,
      created_at: signedEvent.created_at,
      pubkey: userPubkey,
    };

    setMessages(prevMessages => {
      const updatedMessages = [newMessageObj, ...prevMessages];
      // Store the timestamp of the latest message
      localStorage.setItem(`lastViewedMessage_${userPubkey}`, String(Math.max(...updatedMessages.map(m => m.created_at))));
      return updatedMessages;
    });
    setNewMessage('');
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

  const renderMessageContent = (content: string) => {
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const imageRegex = /\.(jpeg|jpg|gif|png)$/i;
    const youtubeRegex = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com|youtu\.be)\/(?:watch\?v=)?([^\s&]+)/;
    const videoRegex = /\.(mp4|webm|ogg)$/i;
  
    let youtubeVideoId = null;
    const parts = content.split(urlRegex);
  
    const processedContent = parts.map((part, index) => {
      if (part.match(urlRegex)) {
        if (part.match(imageRegex)) {
          return <img key={index} src={part} alt="Embedded content" className="max-w-full h-auto cursor-pointer" onClick={() => setModalImage(part)} />;
        } else if (part.match(youtubeRegex)) {
          const match = part.match(youtubeRegex);
          if (match && match[1]) {
            youtubeVideoId = match[1];
          }
          return <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">{part}</a>;
        } else if (part.match(videoRegex)) {
          return <video key={index} src={part} controls className="max-w-full h-auto" />;
        } else {
          return <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">{part}</a>;
        }
      } else {
        return part;
      }
    });
  
    return (
      <>
        <p>{processedContent}</p>
        {youtubeVideoId && (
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
        )}
      </>
    );
  };

  if (loading) return <div className="h-screen"><Loading vCentered={false} /></div>;

  const conversationPartner = id && userMetadata[id]?.name || id?.slice(0, 8) || 'Unknown';

  return (
    <div className="container mx-auto px-4 pt-4 pb-20 md:pb-8">
      <h1 className="text-2xl font-bold mb-4 pb-4">Conversation with {conversationPartner}</h1>
      <div className="flex mb-4 pb-[64px]">
        <textarea
          ref={textareaRef}
          value={newMessage}
          onChange={handleTextareaChange}
          className="input-field flex-grow rounded-r-none resize-none overflow-hidden"
          placeholder="Type your message..."
          rows={1}
          style={{ minHeight: '40px' }}
        />
        <button
          onClick={handleSendMessage}
          className="btn-primary rounded-l-none"
        >
          Send
        </button>
      </div>
      <div className="space-y-[16px] mb-[16px]">
        {messages.map((message) => (
          <div
            key={message.id}
            className={`p-[16px] rounded-xl flex ${
              message.pubkey === userPubkey
                ? 'bg-violet-600/20 border border-violet-500/30 ml-auto text-white'
                : 'card text-white'
            } max-w-[70%]`}
          >
            <Link to={`/profile/${message.pubkey}`}>
              <img
                src={userMetadata[message.pubkey]?.picture || '/ostrich.png'}
                alt={userMetadata[message.pubkey]?.name || 'User'}
                className="w-[32px] h-[32px] rounded-full object-cover mr-[32px]"
              />
            </Link>
            <div className="pl-8">
              {renderMessageContent(message.content)}
              <span className="text-xs text-gray-500">
                {new Date(message.created_at * 1000).toLocaleString()}
              </span>
            </div>
          </div>
        ))}
      </div>
      <button
        onClick={handleLoadOlderMessages}
        className="w-full btn-secondary py-2"
        disabled={loadingOlderMessages || !hasOlderMessages}
      >
        {loadingOlderMessages ? 'Loading...' : hasOlderMessages ? 'Load Older Messages' : 'No Older Messages'}
      </button>
      {modalImage && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={() => setModalImage(null)}>
          <img src={modalImage} alt="Enlarged view" className="max-w-[90%] max-h-[90%] object-contain" />
        </div>
      )}
    </div>
  );
};

export default Conversation;