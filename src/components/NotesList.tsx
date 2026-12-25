import { nip19, SimplePool } from "nostr-tools";
import React, { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { FeedState } from "../utils/feed";
import { ConnectionInfo, ExtendedEvent, Metadata } from "../utils/interfaces";
import { useMutes } from "../utils/mutes";
import NoteCard from "./NoteCard";

interface Props extends Pick<FeedState, 'notes' | 'metadata' | 'following' | 'connections' | 'reasons'> {
    pool: SimplePool;
    nostrExists: boolean | null;
    keyValue: string;
}

const shortName = (pubkey: string) => `${nip19.npubEncode(pubkey).slice(0, 12)}...`;

export default function NotesList({ notes, metadata, following, connections, reasons, pool, nostrExists, keyValue }: Props) {
    const muted = useMutes();
    const visible = notes.filter(note => !muted.has(note.pubkey) && !muted.has(note.repostedEvent?.pubkey ?? ''));
    return (
        <div className="w-full space-y-3">
            {visible.map(note => {
                const via = following.has(note.pubkey) ? undefined : connections.get(note.pubkey);
                return (
                    <ListedNote
                        key={note.id}
                        note={note}
                        author={metadata[note.pubkey]}
                        isFollowed={following.has(note.pubkey)}
                        via={via}
                        viaProfile={via ? metadata[via] : undefined}
                        reasons={reasons.get(note.id)}
                        pool={pool}
                        nostrExists={nostrExists}
                        keyValue={keyValue}
                    />
                );
            })}
        </div>
    );
}

interface ListedNoteProps {
    note: ExtendedEvent;
    author: Metadata | undefined;
    isFollowed: boolean;
    via: string | undefined;
    viaProfile: Metadata | undefined;
    reasons: string[] | undefined;
    pool: SimplePool;
    nostrExists: boolean | null;
    keyValue: string;
}

/** Only redrawn when something about this note changes, however long the list gets. */
const ListedNote = React.memo(function ListedNote({
    note, author, isFollowed, via, viaProfile, reasons, pool, nostrExists, keyValue
}: ListedNoteProps) {
    const navigate = useNavigate();

    const user = useMemo(() => ({
        name: author?.name || shortName(note.pubkey),
        image: author?.picture,
        pubkey: note.pubkey,
        nip05: author?.nip05
    }), [author, note.pubkey]);

    const hashtags = useMemo(() => note.tags.filter(tag => tag[0] === "t").map(tag => tag[1]), [note]);

    const connectionInfo = useMemo((): ConnectionInfo | null => {
        if (isFollowed) return { degree: 1, reasons };
        if (!via) return reasons ? { reasons } : null;
        return {
            degree: 2,
            reasons,
            connectedThrough: { name: viaProfile?.name || shortName(via), picture: viaProfile?.picture || '' }
        };
    }, [isFollowed, via, viaProfile, reasons]);

    return (
        <div data-note={note.id} data-posted-at={note.created_at}>
            <NoteCard
                event={note}
                referencedNoteInput={null}
                isPreview={false}
                id={note.id}
                created_at={note.created_at}
                user={user}
                content={note.content}
                hashtags={hashtags}
                pool={pool}
                nostrExists={nostrExists}
                keyValue={keyValue}
                deleted={note.deleted}
                repostedEvent={note.repostedEvent}
                repliedEvent={note.repliedEvent}
                connectionInfo={connectionInfo}
                rootEvent={note.rootEvent}
                onUserClick={() => navigate(`/profile/${nip19.npubEncode(note.pubkey)}`)}
            />
        </div>
    );
});
