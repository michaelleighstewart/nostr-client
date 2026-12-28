import { queryFast, queryRelay, useRelaysReady } from '../utils/relayPool';
import React, { useState, useEffect, useMemo } from 'react';
import { SimplePool, Event, nip19 } from 'nostr-tools';
import { Link, useNavigate, useParams } from 'react-router-dom';
import NoteCard from './NoteCard';
import { RELAYS } from '../utils/constants';
import { loadMetadata } from '../utils/metadataLoader';
import { ExtendedEvent, Metadata, Reaction } from '../utils/interfaces';
import { shortNpub } from '../utils/format';
import Loading from './Loading';
import { showCustomToast } from './CustomToast';
import { Helmet } from 'react-helmet-async';
import { getParentId } from '../utils/algoUtils';
import { isSpamReply } from '../utils/firehoseFilter';
import { useMutes } from '../utils/mutes';
import { countEvent, useViewer } from '../utils/noteStats';
import Composer from './Composer';
import { PageTitle } from './ui';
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

const toReply = ({ id, content, pubkey, created_at, tags }: Event): Reply =>
  ({ id, content, pubkey, created_at, tags, reactions: [], replies: [], hashtags: [] });

const toEventId = (id: string | undefined): string | undefined => {
  try {
    const decoded = nip19.decode(id ?? '');
    if (decoded.type === 'note') return decoded.data;
    if (decoded.type === 'nevent') return decoded.data.id;
  } catch { /* already hex */ }
  return id;
};

/** Takes out spam, along with anything said in answer to it. */
function separateSpam(replies: Reply[], isSpam: (reply: Reply) => boolean): { kept: Reply[]; spam: Reply[] } {
  const spam = replies.filter(isSpam);
  const kept = replies.filter(reply => !isSpam(reply)).map(reply => {
    const nested = separateSpam(reply.replies, isSpam);
    spam.push(...nested.spam);
    return { ...reply, replies: nested.kept };
  });
  return { kept, spam };
}

/** Starts afresh for each note, so nothing is left over from the one before. */
const Note: React.FC<PostProps> = props => {
  const { id: idParam } = useParams<{ id: string }>();
  const id = toEventId(idParam);
  return <NotePage key={id} {...props} id={id} />;
};

const NotePage: React.FC<PostProps & { id: string | undefined }> = ({ pool, nostrExists, keyValue, id }) => {
  const muted = useMutes();
  const [parent, setParent] = useState<ExtendedEvent | null>(null);
  const [post, setPost] = useState<Reply | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingReplies, setLoadingReplies] = useState(true);
  const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
  const [allRepliesNew, setAllRepliesNew] = useState<Record<string, Reply>>({});
  const [threadedReplies, setThreadedReplies] = useState<Record<string, Reply>>({});
  const viewer = useViewer();
  const isLoggedIn = nostrExists || !!keyValue;
  const isPoolReady = useRelaysReady(pool);
  const [event, setEvent] = useState<ExtendedEvent | null>(null);
  const [showSpam, setShowSpam] = useState(false);

  const navigate = useNavigate();

  // Shows each relay's answer as it comes, because some take many seconds or never reply
  useEffect(() => {
    if (!pool || !id || !isPoolReady) return;
    let cancelled = false;

    Promise.all(RELAYS.map(async relay => {
      const { events: [found] } = await queryRelay(pool, relay, { kinds: [1], ids: [id] });
      if (cancelled || !found) return;
      setPost(prev => prev ?? toReply(found));
      setEvent(prev => prev ?? { ...found, deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null });
      setLoading(false);
    })).then(() => { if (!cancelled) setLoading(false); });

    Promise.all(RELAYS.map(async relay => {
      const { events } = await queryRelay(pool, relay, { kinds: [1], '#e': [id] });
      const replies = events.filter(event => event.id !== id);
      if (cancelled || replies.length === 0) return;
      setAllRepliesNew(prev => ({ ...Object.fromEntries(replies.map(reply => [reply.id, toReply(reply)])), ...prev }));
      loadMetadata(pool, replies.map(reply => reply.pubkey)).then(loaded => {
        if (!cancelled) setMetadata(prev => ({ ...prev, ...loaded }));
      });
    })).then(() => { if (!cancelled) setLoadingReplies(false); });

    return () => { cancelled = true; };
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
    loadMetadata(pool, [post.pubkey, ...(viewer ? [viewer] : [])]).then(loaded => setMetadata(prev => ({ ...prev, ...loaded })));
  }, [pool, post, viewer]);

  // What this replies to, so opening a reply doesn't lose the conversation
  const parentId = post ? getParentId(post.tags) : undefined;
  const rootId = post?.tags.find(tag => tag[0] === 'e' && tag[3] === 'root')?.[1];
  useEffect(() => {
    if (!pool || !parentId || !/^[0-9a-f]{64}$/.test(parentId)) return;
    let cancelled = false;
    queryFast(pool, { ids: [parentId] }, found => found > 0).then(([found]) => {
      if (!cancelled && found) setParent({ ...found, deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null });
    });
    return () => { cancelled = true; };
  }, [pool, parentId]);
  const shownEvent = useMemo(() => event && { ...event, repliedEvent: parent }, [event, parent]);

  const { kept, spam } = useMemo(() => separateSpam(
    Object.values(threadedReplies),
    // The user's own replies shouldn't seem to have gone missing
    reply => reply.pubkey !== viewer && reply.pubkey !== post?.pubkey && isSpamReply(reply)
  ), [threadedReplies, viewer, post?.pubkey]);

  const addReply = (event: Event) => {
    countEvent(event);
    setAllRepliesNew(prevReplies => ({ ...prevReplies, [event.id]: { ...event, reactions: [], replies: [], hashtags: [] } }));
    showCustomToast('Reply posted');
  };

  const handleUserClick = (userPubkey: string) => {
    const userNpub = nip19.npubEncode(userPubkey);
    navigate(`/profile/${userNpub}`);
  };

  if (!loading && !post) {
    return (
      <div className="card p-8 mt-4 text-center">
        <PageTitle title="Note not found" />
        <p className="text-sm text-gray-500">This note couldn't be found on any connected relay.</p>
      </div>
    );
  }

  if (loading || !post) {
    return <div className="h-screen"><Loading vCentered={false} /></div>;
  }

  const oldestFirst = (replies: Reply[]) => replies.filter(reply => !muted.has(reply.pubkey)).sort((a, b) => a.created_at - b.created_at);
  const visibleReplies = oldestFirst(kept);
  const hiddenReplies = oldestFirst(spam);
  const showReply = (reply: Reply) => (
    <ThreadedReply
      key={reply.id}
      reply={reply}
      depth={0}
      pool={pool}
      nostrExists={nostrExists}
      keyValue={keyValue}
      metadata={metadata}
      setMetadata={setMetadata}
    />
  );
  const title = `Note by ${metadata[post.pubkey]?.name || shortNpub(post.pubkey)} on Ghostcopywrite`;
  const description = post.content.slice(0, 200) + (post.content.length > 200 ? '...' : '');
  const url = `https://ghostcopywrite.com/note/${id}`;
  const image = metadata[post.pubkey]?.picture || 'https://ghostcopywrite.com/ostrich.png';

  return (
    <div className="space-y-4 page">
        <Helmet>
          <title>{title}</title>
          <meta name="description" content={description} />
          <meta property="og:title" content={title} />
          <meta property="og:description" content={description} />
          <meta property="og:url" content={url} />
          <meta property="og:type" content="article" />
          <meta property="og:image" content={image} />
          <meta name="twitter:card" content="summary_large_image" />
      </Helmet>
      {rootId && rootId !== parentId && rootId !== id && (
        <Link to={`/note/${rootId}`} className="block text-sm text-violet-400 hover:text-violet-300">See the start of this conversation</Link>
      )}
      <NoteCard
        referencedNoteInput={null}
        isPreview={false}
        expanded
        id={post.id}
        event={shownEvent}
        content={post.content}
        user={{
          pubkey: post.pubkey,
          name: metadata[post.pubkey]?.name || shortNpub(post.pubkey),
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
        repliedEvent={parent}
        connectionInfo={null}
        rootEvent={null}
        onUserClick={() => handleUserClick(post.pubkey)}
        />
      {viewer && pool ? (
        <Composer
          key={post.id}
          replyTo={post}
          user={{ pubkey: viewer, name: metadata[viewer]?.name || 'You', image: metadata[viewer]?.picture, nip05: metadata[viewer]?.nip05 }}
          pool={pool}
          nostrExists={nostrExists}
          keyValue={keyValue}
          onPosted={addReply}
        />
      ) : !isLoggedIn && (
        <div className="card p-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-400">Want to join in? Sign in to reply.</p>
          <Link to="/generate-key" className="btn-primary text-sm hover:text-white">Join or sign in</Link>
        </div>
      )}
      <h2 className="text-xl font-bold mt-6 mb-4">Replies</h2>
{visibleReplies.length === 0 ? (
  <p>{loadingReplies ? 'Looking for replies...' : 'No replies yet'}</p>
) : (
  visibleReplies.map(showReply)
)}
      {hiddenReplies.length > 0 && (
        <button type="button" onClick={() => setShowSpam(!showSpam)} aria-expanded={showSpam} className="btn-ghost text-sm text-gray-400">
          {showSpam ? 'Hide' : 'Show'} {hiddenReplies.length} {hiddenReplies.length === 1 ? 'reply that looks' : 'replies that look'} like spam
        </button>
      )}
      {showSpam && hiddenReplies.map(showReply)}
    </div>
  );
};

export default Note;
