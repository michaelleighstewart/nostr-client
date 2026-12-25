import { shortNpub } from "../utils/format";
import { useMutes } from "../utils/mutes";
import { ExtendedEvent, Metadata, Reply } from "../utils/interfaces";
import { nip19, SimplePool } from "nostr-tools";
import NoteCard from "./NoteCard";
import React, { useMemo } from "react";
import { useNavigate } from "react-router-dom";

interface ThreadedReplyProps {
    reply: Reply;
    depth: number;
    pool: SimplePool | null;
    nostrExists: boolean | null;
    keyValue: string;
    metadata: Record<string, Metadata>;
    setMetadata: React.Dispatch<React.SetStateAction<Record<string, Metadata>>>;
  }
  
  const ThreadedReply: React.FC<ThreadedReplyProps> = React.memo(({
    reply,
    depth,
    pool,
    nostrExists,
    keyValue,
    metadata,
    setMetadata
  }) => {
    const nestedReplies = useMemo(() => {
      return reply.replies
        .filter(Boolean)
        .flat();
    }, [reply.replies]);

    // Kept the same between renders, as the card loads things when it changes
    const event = useMemo((): ExtendedEvent => ({
      id: reply.id, pubkey: reply.pubkey, created_at: reply.created_at, content: reply.content, tags: reply.tags,
      deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null
    }), [reply.id, reply.pubkey, reply.created_at, reply.content, reply.tags]);

    const navigate = useNavigate();
    const muted = useMutes();

    const handleUserClick = (userPubkey: string) => {
      const userNpub = nip19.npubEncode(userPubkey);
      navigate(`/profile/${userNpub}`);
    };
  
    if (muted.has(reply.pubkey)) return null;

    return (
      <div style={{ marginLeft: `${depth * 20}px` }}>
        <div>
          <NoteCard
            referencedNoteInput={null}
            isPreview={false}
            id={reply.id}
            reply={reply}
            event={event}
            content={reply.content}
            user={{
              pubkey: reply.pubkey,
              name: metadata[reply.pubkey]?.name || shortNpub(reply.pubkey),
              image: metadata[reply.pubkey]?.picture,
              nip05: metadata[reply.pubkey]?.nip05 || '',
            }}
            created_at={reply.created_at}
            hashtags={reply.hashtags}
            pool={pool}
            nostrExists={nostrExists}
            keyValue={keyValue}
            deleted={false}
            repostedEvent={null}
            repliedEvent={null} 
            connectionInfo={null}
            rootEvent={null}
            onUserClick={() => {handleUserClick(reply.pubkey)}}
          />
        </div>
        {nestedReplies.map((nestedReply: Reply) => (
          <ThreadedReply
            key={nestedReply.id}
            reply={{
              ...nestedReply,
              replies: nestedReply.replies,
              hashtags: nestedReply.hashtags
            } as Reply}
            depth={depth + 1}
            pool={pool}
            nostrExists={nostrExists}
            keyValue={keyValue}
            metadata={metadata}
            setMetadata={setMetadata}
          />
        ))}
      </div>
    );
  });
  export default ThreadedReply;