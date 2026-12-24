import { SimplePool } from "nostr-tools";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import React from "react";
import { RELAYS } from "../utils/constants";
import { ConnectionInfo, Metadata, User, ExtendedEvent, Reply } from "../utils/interfaces";
import VideoEmbed from "./VideoEmbed";
import ConnectionInfoDialog from './ConnectionInfoDialog';
import { QuestionMarkCircleIcon } from '@heroicons/react/24/solid';
import { ArrowPathRoundedSquareIcon } from '@heroicons/react/24/outline';
import NoteActions, { RepostMenu } from './NoteActions';
import { loadMetadata } from '../utils/metadataLoader';
import NoteImages from './NoteImages';
import ParentPreview from './ParentPreview';
import AudioEmbed from "./AudioEmbed";

interface Props {
    id: string;
    event?: ExtendedEvent | null;
    content: string;
    user: User;
    created_at: number;
    hashtags: string[];
    pool: SimplePool | null;
    nostrExists: boolean | null;
    keyValue: string;
    deleted: boolean | undefined;
    repostedEvent: ExtendedEvent | null;
    repliedEvent: ExtendedEvent | null;
    isPreview: boolean;
    connectionInfo: ConnectionInfo | null;
    replyDepth?: number;
    rootEvent: ExtendedEvent | null;
    onUserClick: (pubkey: string) => void;
    referencedNoteInput: ExtendedEvent | null;
    reply?: Reply | null;
    /** Shows long notes in full */
    expanded?: boolean;
  }

  const NoteCard = React.memo(function NoteCard({
    id,
    event,
    content,
    user,
    created_at,
    hashtags,
    pool,
    nostrExists,
    keyValue,
    deleted,
    repostedEvent,
    repliedEvent,
    isPreview, 
    connectionInfo,
    replyDepth,
    rootEvent,
    onUserClick,
    referencedNoteInput,
    expanded = false
  }: Props) {
    const [localDeleted, setLocalDeleted] = useState(deleted);
    const [userNpub, setUserNpub] = useState<string>('');
    const [imageUrls, setImageUrls] = useState<string[]>([]);
    const [processedContent, setProcessedContent] = useState<React.ReactNode[]>([]);
    const [showAll, setShowAll] = useState(expanded);
    const [youtubeVideoId, setYoutubeVideoId] = useState<string | null>(null);
    const [isConnectionInfoOpen, setIsConnectionInfoOpen] = useState(false);
    const [referencedNote, setReferencedNote] = useState<ExtendedEvent | null>(referencedNoteInput);
    const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
    const contentSubsRef = useRef<any[]>([]);
    const fetchedEntityIdsRef = useRef<Set<string>>(new Set());

    useEffect(() => {
      const fetchUserMetadata = async () => {
        if (!pool || !user.pubkey) return;
        if (event) {
          const metaData = await loadMetadata(pool, [event, event.repostedEvent, event.repliedEvent, event.rootEvent]
            .flatMap(note => note ? [note.pubkey] : []));
          setMetadata(prev => ({...prev, ...metaData}));
        }
      };
    
      fetchUserMetadata();
    }, [pool, user.pubkey, event, repostedEvent, repliedEvent]);


    const openConnectionInfo = (e: React.MouseEvent) => {
      e.stopPropagation();
      setIsConnectionInfoOpen(true);
    };

    // Before painting, so notes don't appear empty and then grow
    useLayoutEffect(() => {
      contentSubsRef.current.forEach(s => s?.close());
      contentSubsRef.current = [];

      const linkRegex = /(https?:\/\/[^\s]+)/g;
      const links = content.match(linkRegex) ?? [];
      const linksEndingIn = (extensions: RegExp) => links.filter(link => extensions.test(link.split(/[?#]/)[0]));
      const imageMatches = linksEndingIn(/\.(png|jpe?g|gif|webp)$/i);
      setImageUrls(imageMatches);
      const videoMatches = linksEndingIn(/\.(mp4|avi|mov|webm)$/i);
      const audioMatches = linksEndingIn(/\.(mp3|wav|ogg|m4a)$/i);

      const youtubeRegex = /(?:youtube\.com\/(?:watch\?(?:[^\s]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/;
      const youtubeLink = links.find(link => youtubeRegex.test(link));
      setYoutubeVideoId(youtubeLink?.match(youtubeRegex)?.[1] ?? null);

      const nostrBech32Regex = /(nostr:(naddr|npub|note|nsec|nprofile|nevent)1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+)\b/g;
      const hashtagRegex = /#(\w+)/g;

      const eventIdsToFetch: string[] = [];
      const pubkeysToFetch: string[] = [];
      const naddrToFetch: {pubkey: string, identifier: string}[] = [];

      // Shown separately below, so they shouldn't leave gaps in the text
      const text = content.split(linkRegex)
        .filter(part => !imageMatches.includes(part) && part !== youtubeLink)
        .join('')
        .replace(/\n\s*\n\s*\n/g, '\n\n')
        .trim();
      const parts: string[] = text.split(linkRegex);
      
      const processed = parts.map((part, index) => {
        if (part.match(linkRegex)) {
          if (audioMatches.includes(part)) return <AudioEmbed key={index} url={part} />;
          if (videoMatches.includes(part)) return <VideoEmbed key={index} url={part} />;
          return <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-violet-400 hover:text-violet-300 hover:underline break-all">{part}</a>;
        }
        const result: (string | JSX.Element)[] = [];
        let lastIndex = 0;
        let match;

        while ((match = nostrBech32Regex.exec(part)) !== null) {
          const [fullMatch, nostrEntity] = match;
          const beforeText = part.slice(lastIndex, match.index);
          if (beforeText) result.push(beforeText);

          try {
            const decoded = nip19.decode(nostrEntity.slice(6));
            if (decoded.type === 'nevent') {
              if (!fetchedEntityIdsRef.current.has(decoded.data.id)) {
                eventIdsToFetch.push(decoded.data.id);
              }
            } else if (decoded.type === 'naddr' && decoded.data.kind === 30023) {
              naddrToFetch.push({pubkey: decoded.data.pubkey, identifier: decoded.data.identifier});
            }
            if (decoded.type === 'npub' || decoded.type === 'nprofile') {
              const pubkey = decoded.type === 'npub' ? decoded.data : decoded.data.pubkey;
              if (!metadata?.[pubkey]) pubkeysToFetch.push(pubkey);
              const npub = nip19.npubEncode(pubkey);
              const name = metadata?.[pubkey]?.name || `${npub.slice(0, 12)}...`;
              result.push(
                <Link key={`npub-${index}-${match.index}`} to={`/profile/${npub}`}
                  className="text-violet-400 hover:underline font-medium" onClick={(e) => e.stopPropagation()}>
                  @{name}
                </Link>
              );
            } else if (decoded.type === 'note') {
              if (!fetchedEntityIdsRef.current.has(decoded.data)) {
                eventIdsToFetch.push(decoded.data);
              }
            } else if (decoded.type !== 'nevent' && decoded.type !== 'naddr') {
              result.push(fullMatch);
            }
          } catch (error) {
            console.error("Error decoding Nostr entity:", error);
            result.push(fullMatch);
          }
          lastIndex = match.index + fullMatch.length;
        }
        if (lastIndex < part.length) result.push(part.slice(lastIndex));

        return result.map((item: string | JSX.Element, i) => {
          if (typeof item === 'string') {
            const lines = item.split('\n');
            return (
              <span key={`${index}-${i}`}>
                {lines.map((line, lineIndex) => (
                  <React.Fragment key={lineIndex}>
                    {lineIndex > 0 && <br />}
                    {line.split(hashtagRegex).map((segment, segmentIndex) => {
                      if (segmentIndex % 2 === 1) {
                        return (
                          <Link key={segmentIndex} to={`/people-to-follow?hashtag=${segment}`}
                            className="text-violet-400 hover:underline" onClick={(e) => e.stopPropagation()}>
                            #{segment}
                          </Link>
                        );
                      }
                      return segment;
                    })}
                  </React.Fragment>
                ))}
              </span>
            );
          }
          return item;
        });
      });

      setProcessedContent(processed.flat().filter(Boolean));

      if (!pool) return;

      const newEventIds = [...new Set(eventIdsToFetch)].filter(id => !fetchedEntityIdsRef.current.has(id));
      if (newEventIds.length > 0) {
        newEventIds.forEach(id => fetchedEntityIdsRef.current.add(id));
        const sub = pool.subscribeManyEose(RELAYS, [{ids: newEventIds}], {
          onevent(event) {
            setReferencedNote({
              id: event.id, content: event.content, created_at: event.created_at,
              pubkey: event.pubkey, tags: event.tags, deleted: false,
              repostedEvent: null, repliedEvent: null, rootEvent: null
            });
            if (!metadata?.[event.pubkey]) pubkeysToFetch.push(event.pubkey);
          },
          onclose() {
            sub?.close();
            const uncached = [...new Set(pubkeysToFetch)].filter(pk => !metadata?.[pk]);
            if (uncached.length > 0 && pool) {
              const metaSub = pool.subscribeManyEose(RELAYS, [{kinds: [0], authors: uncached}], {
                onevent(e) {
                  try {
                    const m = JSON.parse(e.content);
                    setMetadata(prev => ({...prev, [e.pubkey]: {name: m.name || m.display_name || m.username || 'Unknown', picture: m.picture}}));
                  } catch {}
                },
                onclose() { metaSub?.close(); }
              });
              contentSubsRef.current.push(metaSub);
            }
          }
        });
        contentSubsRef.current.push(sub);
      } else {
        const uncached = [...new Set(pubkeysToFetch)].filter(pk => !metadata?.[pk]);
        if (uncached.length > 0) {
          const sub = pool.subscribeManyEose(RELAYS, [{kinds: [0], authors: uncached}], {
            onevent(event) {
              try {
                const m = JSON.parse(event.content);
                setMetadata(prev => ({...prev, [event.pubkey]: {name: m.name || m.display_name || m.username || 'Unknown', picture: m.picture}}));
              } catch {}
            },
            onclose() { sub?.close(); }
          });
          contentSubsRef.current.push(sub);
        }
      }

      if (naddrToFetch.length > 0) {
        const sub = pool.subscribeManyEose(RELAYS,
          naddrToFetch.map(ref => ({kinds: [30023], authors: [ref.pubkey], '#d': [ref.identifier]})),
          {
            onevent(event) {
              const npub = nip19.npubEncode(event.pubkey);
              setProcessedContent(prevContent => {
                if (prevContent.some(item => item !== null && typeof item === 'object' && 'key' in item && item.key === `preview-${event.id}`)) return prevContent;
                return [...prevContent,
                  <div key={`preview-${event.id}`} className="card p-4 my-3">
                    <h3 className="text-base font-semibold text-white">{event.tags.find(tag => tag[0] === 'title')?.[1] || 'Untitled'}</h3>
                    <p className="text-sm text-gray-400 my-2">{event.tags.find(tag => tag[0] === 'summary')?.[1] || 'No summary available'}</p>
                    {event.tags.find(tag => tag[0] === 'image')?.[1] && (
                      <img src={event.tags.find(tag => tag[0] === 'image')?.[1]} alt={event.tags.find(tag => tag[0] === 'title')?.[1] || 'Untitled'} className="w-full h-auto max-h-96 object-contain rounded-lg my-2" />
                    )}
                    <a href={`https://highlighter.com/${npub}`} target="_blank" rel="noopener noreferrer" className="text-violet-400 hover:underline text-sm">View on Highlighter</a>
                  </div>
                ];
              });
            },
            onclose() { sub?.close(); }
          }
        );
        contentSubsRef.current.push(sub);
      }

      return () => {
        contentSubsRef.current.forEach(s => s?.close());
        contentSubsRef.current = [];
      };
    }, [content, metadata]);
  
    useEffect(() => {
      if (user.pubkey) {
        const npub = nip19.npubEncode(user.pubkey);
        setUserNpub(npub);
      }
    }, [user.pubkey]);
  
    const formatTime = (timestamp: number) => {
      const now = Date.now() / 1000;
      const diff = now - timestamp;
      if (diff < 60) return 'just now';
      if (diff < 3600) return `${Math.floor(diff / 60)}m`;
      if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
      if (diff < 604800) return `${Math.floor(diff / 86400)}d`;
      return new Date(timestamp * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    };

    if (localDeleted) {
      return (
        <div className="card p-4 opacity-60">
          <p className="text-sm text-gray-500 italic">This post has been deleted</p>
        </div>
      );
    }

    if (repostedEvent) {
      return (
        <div>
          <div className="flex items-center justify-between h-8 px-4">
            <Link to={`/profile/${userNpub}`} className="flex items-center gap-2 min-w-0 text-xs font-medium text-gray-400 hover:text-gray-200">
              <ArrowPathRoundedSquareIcon className="h-4 w-4 flex-shrink-0" />
              <span className="truncate">{user.name} reposted</span>
            </Link>
            {!isPreview && (
              <RepostMenu id={id} user={user} pool={pool} nostrExists={nostrExists} keyValue={keyValue} onDeleted={() => setLocalDeleted(true)} />
            )}
          </div>
          <NoteCard
            referencedNoteInput={null}
            event={repostedEvent}
            isPreview={isPreview}
            id={repostedEvent.id}
            content={repostedEvent.content}
            user={{
              name: metadata?.[repostedEvent.pubkey]?.name || `${nip19.npubEncode(repostedEvent.pubkey).slice(0, 12)}...`,
              image: metadata?.[repostedEvent.pubkey]?.picture,
              pubkey: repostedEvent.pubkey,
              nip05: metadata?.[repostedEvent.pubkey]?.nip05
            }}
            created_at={repostedEvent.created_at}
            hashtags={repostedEvent.tags.filter(tag => tag[0] === 't').map(tag => tag[1])}
            pool={pool}
            nostrExists={nostrExists}
            keyValue={keyValue}
            deleted={repostedEvent.deleted}
            repostedEvent={null}
            repliedEvent={null}
            connectionInfo={connectionInfo}
            rootEvent={null}
            onUserClick={onUserClick}
          />
        </div>
      );
    }

    const parent = repliedEvent ?? rootEvent;
    const isLong = content.length > 700 || content.split('\n').length > 14;
    const extraHashtags = [...new Set(hashtags.filter(Boolean))].filter(tag => !content.toLowerCase().includes(`#${tag.toLowerCase()}`));

    return (
      <div className="card p-4 hover:border-[var(--color-border-light)] transition-colors duration-150">
        {/* Header */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3 min-w-0">
            {user.image ? (
              <Link to={`/profile/${userNpub}`} className="flex-shrink-0">
                <img
                  src={user.image}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="w-10 h-10 rounded-full object-cover ring-1 ring-white/10"
                />
              </Link>
            ) : (
              <Link to={`/profile/${userNpub}`} className="flex-shrink-0 w-10 h-10 rounded-full bg-violet-600/20 flex items-center justify-center">
                <span className="text-violet-400 text-sm font-bold">
                  {(user.name || '?')[0]?.toUpperCase()}
                </span>
              </Link>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Link to={`/profile/${userNpub}`} className="text-sm font-semibold text-white hover:text-violet-400 truncate transition-colors">
                  {user.name}
                </Link>
                {connectionInfo && (
                  <button
                    onClick={openConnectionInfo}
                    className="flex-shrink-0 text-violet-400/60 hover:text-violet-400 transition-colors"
                    title="Why am I seeing this?"
                  >
                    <QuestionMarkCircleIcon className="w-4 h-4" />
                  </button>
                )}
              </div>
              <Link to={`/note/${id}`} className="text-xs text-gray-500 hover:text-gray-400 transition-colors">
                {formatTime(created_at)}
              </Link>
            </div>
          </div>
        </div>

        {parent && <ParentPreview note={parent} author={metadata[parent.pubkey]} />}

        {/* Content */}
        <div className="text-[15px] text-gray-100 leading-relaxed mb-3 break-words">
          <div className={isLong && !showAll ? 'max-h-72 overflow-hidden [mask-image:linear-gradient(black_70%,transparent)]' : undefined}>
            {processedContent}
          </div>
          {isLong && !showAll && (
            <button type="button" onClick={() => setShowAll(true)} className="mt-1 text-sm font-medium text-violet-400 hover:text-violet-300">
              Show more
            </button>
          )}
        </div>

        {imageUrls.length > 0 && <NoteImages urls={imageUrls} tags={event?.tags ?? []} />}

        {/* YouTube */}
        {youtubeVideoId && (
          <div className="mb-3 rounded-lg overflow-hidden">
            <iframe
              width="100%"
              height="315"
              loading="lazy"
              title="YouTube video"
              src={`https://www.youtube.com/embed/${youtubeVideoId}`}
              frameBorder="0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              className="rounded-lg"
            />
          </div>
        )}

        {/* Quoted note */}
        {referencedNote && (
          <div className="mb-3">
            <NoteCard
              id={referencedNote.id}
              event={referencedNote}
              content={referencedNote.content}
              user={{
                name: metadata?.[referencedNote.pubkey]?.name ?? `${nip19.npubEncode(referencedNote.pubkey).slice(0, 12)}...`,
                image: metadata?.[referencedNote.pubkey]?.picture,
                pubkey: referencedNote.pubkey,
                nip05: metadata?.[referencedNote.pubkey]?.nip05
              }}
              created_at={referencedNote.created_at}
              hashtags={[]}
              isPreview={true}
              pool={pool}
              nostrExists={nostrExists}
              keyValue={keyValue}
              connectionInfo={null}
              onUserClick={onUserClick}
              deleted={false}
              repostedEvent={null}
              repliedEvent={null}
              rootEvent={null}
              referencedNoteInput={null}
            />
          </div>
        )}

        {/* Reply depth indicator */}
        {replyDepth && replyDepth > 0 && (
          <div 
            className="absolute left-0 top-0 bottom-0 border-l-2 border-violet-500/20"
            style={{ left: `${(replyDepth - 1) * 20}px` }}
          />
        )}

        {/* Hashtags */}
        {extraHashtags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-3">
            {extraHashtags
              .map((hashtag) => (
                <Link
                  key={hashtag}
                  to={`/people-to-follow?hashtag=${hashtag}`}
                  className="text-xs text-violet-400 bg-violet-500/10 rounded-full px-2.5 py-0.5 hover:bg-violet-500/20 transition-colors"
                  onClick={(e) => e.stopPropagation()}
                >
                  #{hashtag}
                </Link>
              ))}
          </div>
        )}

        {!isPreview && (
          <NoteActions id={id} user={user} pool={pool} nostrExists={nostrExists} keyValue={keyValue} onDeleted={() => setLocalDeleted(true)} />
        )}

        <ConnectionInfoDialog
          isOpen={isConnectionInfoOpen}
          onClose={() => setIsConnectionInfoOpen(false)}
          user={{
            name: user.name || 'Unknown',
            picture: user.image || '',
            about: metadata?.[user.pubkey]?.about || '',
          }}
          connectionInfo={connectionInfo}
        />
      </div>
    );
  })

export default NoteCard;
