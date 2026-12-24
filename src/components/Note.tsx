import { publishEvent, signEvent, useRelaysReady } from '../utils/relayPool';
import React, { useState, useEffect, useRef } from 'react';
import { SimplePool, Event, nip19 } from 'nostr-tools';
import { useNavigate, useParams } from 'react-router-dom';
import NoteCard from './NoteCard';
import { RELAYS } from '../utils/constants';
import { loadMetadata } from '../utils/metadataLoader';
import { ExtendedEvent, Metadata, Reaction } from '../utils/interfaces';
import Loading from './Loading';
import { showCustomToast } from './CustomToast';
import { Helmet } from 'react-helmet-async';
import { getParentId } from '../utils/algoUtils';
import { countEvent } from '../utils/noteStats';
import ThreadedReply from "./ThreadedReply";

interface PostProps {
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
}

interface Reply {
  id: string;
  content: string;
  pubkey: string;
  created_at: number;
  tags: string[][];
  hashtags: string[],
  reactions: Reaction[];
  replies: Reply[];
}

const toEventId = (id: string | undefined): string | undefined => {
  try {
    const decoded = nip19.decode(id ?? '');
    if (decoded.type === 'note') return decoded.data;
    if (decoded.type === 'nevent') return decoded.data.id;
  } catch { /* already hex */ }
  return id;
};

const Note: React.FC<PostProps> = ({ pool, nostrExists, keyValue }) => {
  const { id: idParam } = useParams<{ id: string }>();
  const id = toEventId(idParam);
  const [post, setPost] = useState<Reply | null>(null);
  const [loading, setLoading] = useState(true);
  const [replyContent, setReplyContent] = useState('');
  const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
  const [allRepliesNew, setAllRepliesNew] = useState<Record<string, Reply>>({});
  const [threadedReplies, setThreadedReplies] = useState<Record<string, Reply>>({});
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isPoolReady = useRelaysReady(pool);
  const [event, setEvent] = useState<ExtendedEvent | null>(null);

  const navigate = useNavigate();

  useEffect(() => {
    if (!pool || !id || !isPoolReady) return;
  
    const allReplies: Record<string, Reply> = {};
  
    const sub = pool.subscribeManyEose(
      RELAYS,
      [
        { kinds: [1], ids: [id] },
        { kinds: [1], '#e': [id] }
      ],
      {
        onevent: (event: Event) => {
          if (event.kind === 1) {
            const newReply: Reply = {
              id: event.id,
              content: event.content,
              pubkey: event.pubkey,
              created_at: event.created_at,
              tags: event.tags,
              reactions: [],
              replies: [],
              hashtags: []
            };
            const newReplyExtendedEvent: ExtendedEvent = {
              ...event,
              deleted: false,
              repostedEvent: null,
              repliedEvent: null,
              rootEvent: null
            }
    
            if (event.id === id) {
              setPost(newReply);
              setEvent(newReplyExtendedEvent);
            } else {
              allReplies[event.id] = newReply;
            }
          }
        },
        onclose: () => {
          setAllRepliesNew(allReplies);
          setLoading(false);
  
          loadMetadata(pool, Object.values(allReplies).map(reply => reply.pubkey))
            .then(loaded => setMetadata(prev => ({ ...prev, ...loaded })));
        },
      }
    );
  
    return () => {
      sub.close();
    };
  }, [id, pool, isPoolReady]);



  useEffect(() => {
    if (!allRepliesNew || Object.keys(allRepliesNew).length === 0) return;
  
    const threadedReplies: Record<string, Reply> = {};
    const replyMap: Record<string, Reply> = {};
  
    // First pass: Create a map of all replies
    Object.values(allRepliesNew).forEach(reply => {
      replyMap[reply.id] = { ...reply, replies: [] };
    });
  
    // Second pass: Construct the threaded structure
    Object.values(allRepliesNew).forEach(reply => {
      const parentId = getParentId(reply.tags);
      if (parentId && parentId !== id && replyMap[parentId]) {
        replyMap[parentId].replies.push(replyMap[reply.id]);
      } else {
        threadedReplies[reply.id] = replyMap[reply.id];
      }
    });
    setThreadedReplies(threadedReplies);
  }, [allRepliesNew, id]);
  
  useEffect(() => {
    if (!pool || !post) return;
    loadMetadata(pool, [post.pubkey]).then(loaded => setMetadata(prev => ({ ...prev, ...loaded })));
  }, [pool, post]);

  const handleReplyClick = (_replyId: string) => {
    //window.location.href = `/note/${replyId}`;
  };

  const handleReply = async () => {
    if (!pool || !id || !replyContent.trim()) return;

    const postETags = post?.tags.filter(tag => tag[0] === 'e') ?? [];
    const rootId = (postETags.find(tag => tag[3] === 'root') ?? postETags[0])?.[1] ?? id;
    const participants = new Set([
      ...(post ? [post.pubkey] : []),
      ...(post?.tags.filter(tag => tag[0] === 'p').map(tag => tag[1]) ?? [])
    ]);

    try {
      const signedEvent = await signEvent({
        kind: 1,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['e', rootId, '', 'root'],
          ...(rootId === id ? [] : [['e', id, '', 'reply']]),
          ...[...participants].map(pubkey => ['p', pubkey])
        ],
        content: replyContent,
      }, nostrExists, keyValue);
      await publishEvent(pool, signedEvent);
      countEvent(signedEvent);
      // Add the new reply to the replies state
      const newReply: Reply = {
        id: signedEvent.id,
        content: replyContent,
        pubkey: signedEvent.pubkey,
        created_at: signedEvent.created_at,
        replies: [],
        tags: signedEvent.tags,
        reactions: [],
        hashtags: [],
      };
      setAllRepliesNew(prevReplies => ({ ...prevReplies, [newReply.id]: newReply }));
      loadMetadata(pool, [newReply.pubkey]).then(loaded => setMetadata(prev => ({ ...prev, ...loaded })));
      
      setReplyContent('');
      showCustomToast('Reply posted successfully!');
    } catch (error) {
      console.error('Failed to post reply:', error);
      showCustomToast('Failed to post reply. Please try again.', 'error');
    }
  };

  const handleUserClick = (userPubkey: string) => {
    const userNpub = nip19.npubEncode(userPubkey);
    navigate(`/profile/${userNpub}`);
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setReplyContent(e.target.value);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
    }
  };

  if (!loading && !post) {
    return (
      <div className="card p-8 mt-4 text-center">
        <p className="text-sm text-gray-500">This note couldn't be found on any connected relay.</p>
      </div>
    );
  }

  if (loading || !post) {
    return <div className="h-screen"><Loading vCentered={false} /></div>;
  }

  const title = `Note by ${metadata[post.pubkey]?.name || post.pubkey.slice(0, 8)} on Ghostcopywrite`;
  const description = post.content.slice(0, 200) + (post.content.length > 200 ? '...' : '');
  const url = `https://ghostcopywrite.com/note/${id}`;
  const image = metadata[post.pubkey]?.picture || 'https://ghostcopywrite.com/ostrich.png';

  return (
    <div className="space-y-4 pt-4 pb-20 md:pb-8">
        <Helmet>
          <meta name="description" content={description} />
          <meta property="og:title" content={title} />
          <meta property="og:description" content={description} />
          <meta property="og:url" content={url} />
          <meta property="og:type" content="article" />
          <meta property="og:image" content={image} />
          <meta name="twitter:card" content="summary_large_image" />
      </Helmet>
      <NoteCard
        referencedNoteInput={null}
        isPreview={false}
        expanded
        id={post.id}
        event={event}
        content={post.content}
        user={{
          pubkey: post.pubkey,
          name: metadata[post.pubkey]?.name || '',
          image: metadata[post.pubkey]?.picture || '',
          nip05: metadata[post.pubkey]?.nip05 || '',
        }}
        created_at={post.created_at}
        hashtags={[]}
        pool={pool}
        nostrExists={nostrExists}
        keyValue={keyValue}
        deleted={false}
        repostedEvent={null}
        repliedEvent={null}
        connectionInfo={null}
        rootEvent={null}
        onUserClick={() => handleUserClick(post.pubkey)}
        />
      <div className="card mt-8 p-4">
        <textarea
          ref={textareaRef}
          value={replyContent}
          onChange={handleTextareaChange}
          placeholder="Write your reply..."
          className="input-field resize-none overflow-hidden"
          style={{ minHeight: '100px' }}
        />
        <div className="flex items-center space-x-2 mt-2">
          <button 
            className={`btn-primary mr-2 ${!replyContent.trim() ? 'opacity-50 cursor-not-allowed' : ''}`}
            onClick={handleReply}
            disabled={!replyContent.trim()}
          >
            {'Reply'}
          </button>
        </div>
      </div>
      <h2 className="text-xl font-bold mt-6 mb-4">Replies</h2>
{Object.keys(threadedReplies).length === 0 ? (
  <p>No replies yet</p>
) : (
  Object.values(threadedReplies)
    .sort((a, b) => a.created_at - b.created_at)
    .map(reply => (
      <ThreadedReply
        key={reply.id}
        reply={reply}
        depth={0}
        handleReplyClick={handleReplyClick}
        pool={pool}
        nostrExists={nostrExists}
        keyValue={keyValue}
        metadata={metadata}
        setMetadata={setMetadata}
      />
    ))
)}
    </div>
  );
};

export default Note;
