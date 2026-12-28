import { Avatar } from './ui';
import { fetchLatest, toPubkey, useRelaysReady } from '../utils/relayPool';
import { useState, useEffect, useCallback, useRef } from "react";
import { SimplePool } from "nostr-tools";
import { Link, useParams, useNavigate } from "react-router-dom";
import { ExtendedEvent, Metadata } from "../utils/interfaces";
import { nip19 } from "nostr-tools";
import Loading from "./Loading";
import NoteCard from "./NoteCard";
import { UserPlusIcon, ChatBubbleLeftRightIcon, UserMinusIcon, PencilSquareIcon, ClipboardDocumentIcon, SpeakerWaveIcon, SpeakerXMarkIcon } from '@heroicons/react/24/outline';
import { fetchData } from "../utils/noteUtils";
import NewMessageDialog from "./NewMessageDialog";
import { Helmet } from 'react-helmet-async';
import { countFollowers, getFollowedPubkeys, getUserPublicKey } from "../utils/profileUtils";
import { loadMetadata } from "../utils/metadataLoader";
import { lookUpProfile, parseProfile, relayNames } from "../utils/profileLoader";
import { normalizeMetadata, setMetadataToCache } from "../utils/cachingUtils";
import { RELAYS } from "../utils/constants";
import ProfileEditor from "./ProfileEditor";
import ShareButton from "./ShareButton";
import { showCustomToast } from "./CustomToast";
import { useLayoutEffect } from "react";
import { setMuted, useMutes } from "../utils/mutes";
import { handleFollowUnfollow } from "../utils/followUtils";

interface ProfileProps {
    keyValue: string;
    pool: SimplePool | null;
    nostrExists: boolean | null;
}

/** How long to wait for a first relay before saying so. The page keeps retrying. */
const CONNECT_NOTICE_DELAY = 10000;

const Profile: React.FC<ProfileProps> = ({ keyValue, pool, nostrExists }) => {
    const [profileData, setProfileData] = useState<Metadata | null>(null);
    const [ownPubkey, setOwnPubkey] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [unreachable, setUnreachable] = useState<string[]>([]);
    const [connectingSlowly, setConnectingSlowly] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [streamedEvents, setStreamedEvents] = useState<ExtendedEvent[]>([]);
    const [pubkey, setPubkey] = useState<string>('');
    const [isFollowing, setIsFollowing] = useState(false);
    const [followingList, setFollowingList] = useState<string[]>([]);
    const [loadingProfile, setLoadingProfile] = useState(true);
    const [loadingPosts, setLoadingPosts] = useState(true);
    const [deletedNoteIds, setDeletedNoteIds] = useState<Set<string>>(new Set());
    const [_userPublicKey, setUserPublicKey] = useState<string | null>(null);
    const [_initialLoadComplete, setInitialLoadComplete] = useState(false);
    const [_loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [_error, setError] = useState<string | null>(null);
    const [_lastFetchedTimestamp, setLastFetchedTimestamp] = useState<number>(Math.floor(Date.now() / 1000));
    const [repostEvents, _setRepostEvents] = useState<ExtendedEvent[]>([]);
    const [replyEvents, _setReplyEvents] = useState<ExtendedEvent[]>([]);
    const [isLoggedIn, _setIsLoggedIn] = useState<boolean | null>(nostrExists || !!keyValue);
    const [isMessageDialogOpen, setIsMessageDialogOpen] = useState(false);
    const [selectedImage, setSelectedImage] = useState<string | null>(null);
    const [npubFromUrl, setNpubFromUrl] = useState<string | undefined>(undefined);
    const [followingCount, setFollowingCount] = useState<number | string>('…');
    const [followersCount, setFollowersCount] = useState<string>('…');
    const poolRef = useRef(pool);
    const keyValueRef = useRef(keyValue);
    const isPoolReady = useRelaysReady(pool);

    const muted = useMutes();
    const [changingMute, setChangingMute] = useState(false);

    const { npub } = useParams<{ npub: string }>();
    const navigate = useNavigate();

    const defaultAlgorithm = {
        byoDegrees: 1,
        byoPosts: true,
        byoReposts: true,
        byoReplies: true
    };

    const handleEventReceived = useCallback(async (event: ExtendedEvent) => {
        setStreamedEvents(prev => {
            if (prev.some(e => e.id === event.id)) {
                return prev;
            }
            const newEvents = [...prev, event].sort((a, b) => b.created_at - a.created_at);
            return newEvents;
        });
        if (pool) {
            const repliesToFetch = [];
            if (event.repliedEvent) repliesToFetch.push(event.repliedEvent);
            if (event.rootEvent) repliesToFetch.push(event.rootEvent);
        }
    }, []);

    useEffect(() => {
        setStreamedEvents([]);
        setLoadingPosts(true);
        setEditing(false);
      }, [npub]);

    useEffect(() => {
        if (isPoolReady) return;
        const timer = setTimeout(() => setConnectingSlowly(true), CONNECT_NOTICE_DELAY);
        return () => clearTimeout(timer);
    }, [isPoolReady]);

    useLayoutEffect(() => {
        window.scrollTo(0, 0);
      }, []);


    useEffect(() => {
        if (!isPoolReady) return;
        poolRef.current = pool;
        keyValueRef.current = keyValue;
        let cancelled = false;
        const fetchProfileData = async () => {
            setLoadingProfile(true);
            setLoadingPosts(true);
            setProfileData(null);
            setPubkey('');
            setUnreachable([]);
            if (!pool) return;
        
            setNpubFromUrl(npub);
            setIsFollowing(false);
            setFollowingCount('…');
            setFollowersCount('…');

            // Signed-out visitors can still view a profile from its link
            const currentUserPubkey = await getUserPublicKey(nostrExists ?? false, keyValue).catch(() => null);
            const fetchedPubkey = npub ? toPubkey(npub) : currentUserPubkey;
            if (cancelled) return;
            setOwnPubkey(currentUserPubkey);
            if (!fetchedPubkey) {
                setLoadingProfile(false);
                setLoadingPosts(false);
                return;
            }
            setPubkey(fetchedPubkey);

            loadMetadata(pool, [fetchedPubkey]).then(async loaded => {
                let metadata: Metadata | null = loaded[fetchedPubkey] ?? null;
                if (!metadata) {
                    // Nothing found: is there no profile, or could the relays not tell us?
                    const lookup = await lookUpProfile(pool, fetchedPubkey);
                    if (cancelled) return;
                    setUnreachable(lookup.unreachable);
                    if (lookup.event) {
                        metadata = normalizeMetadata(parseProfile(lookup.event));
                        setMetadataToCache(fetchedPubkey, metadata);
                    }
                }
                if (cancelled) return;
                // Never undo a save made while this was loading
                setProfileData(current => current ?? metadata);
                setLoadingProfile(false);
            });
            if (currentUserPubkey) {
                fetchLatest(pool, { kinds: [3], authors: [currentUserPubkey] }).then(contacts => {
                    if (cancelled) return;
                    const follows = getFollowedPubkeys(contacts);
                    setFollowingList(follows);
                    setIsFollowing(follows.includes(fetchedPubkey));
                });
            }
            fetchLatest(pool, { kinds: [3], authors: [fetchedPubkey] }).then(contacts => {
                if (!cancelled) setFollowingCount(getFollowedPubkeys(contacts).length);
            });

            const showFollowers = (count: string) => { if (!cancelled) setFollowersCount(count); };
            countFollowers(pool, fetchedPubkey, showFollowers).then(showFollowers);

            const filter = { kinds: [1, 5, 6], authors: [fetchedPubkey], limit: 5 };
            let newEvents = await fetchData(pool, 0, false, 0, isLoggedIn ?? false, nostrExists ?? false, keyValue ?? "",
                setLoading, setLoadingMore, setError, setStreamedEvents, [], repostEvents, replyEvents, setLastFetchedTimestamp, 
                setDeletedNoteIds, setUserPublicKey, setInitialLoadComplete, filter, handleEventReceived, defaultAlgorithm, false);
            if (cancelled) return;
            setLoadingPosts(false);
            setStreamedEvents(prevEvents => {
                const combinedEvents = prevEvents.concat(newEvents || []);
                return combinedEvents
                  .filter((event, index, self) => 
                    index === self.findIndex((e) => e.id === event.id)
                  )
                  .sort((a, b) => b.created_at - a.created_at);
              });
              if (pool) {
                for (const event of newEvents || []) {
                    const repliesToFetch = [];
                    if (event.repliedEvent) repliesToFetch.push(event.repliedEvent);
                    if (event.rootEvent) repliesToFetch.push(event.rootEvent);
                }
            }
        };

        fetchProfileData();
        return () => { cancelled = true; };
    }, [nostrExists, npub, pool, isPoolReady, attempt]);

    const handleUnfollow = async () => {
        if (!pool) return;
        const success = await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, nip19.npubEncode(pubkey),
            true,  followingList);
        if (success) {
            setFollowingList(prevList => prevList.filter(pk => pk !== pubkey));
            setIsFollowing(false);
        }
    };

    const handleFollow = async () => {
        if (!pool) return;
        const success = await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, nip19.npubEncode(pubkey), false, followingList);
        if (success) {
            setFollowingList(prevList => [...prevList, pubkey]);
            setIsFollowing(true);
        }
    }

    const toggleMute = async () => {
        setChangingMute(true);
        await setMuted({ pool, nostrExists, keyValue }, pubkey, profileData?.name || 'them', !muted.has(pubkey));
        setChangingMute(false);
    };

    const handleLoadMore = async () => {
        if (!pool) return;
        setLoadingMore(true);
        const oldestTimestamp = Math.min(...streamedEvents.map(e => e.created_at));
        const filter = { kinds: [1, 5, 6], authors: [pubkey], limit: 10, until: oldestTimestamp - 1 };
        
        const fetchedEvents = await fetchData(pool, 0, true, oldestTimestamp - 1, isLoggedIn ?? false, nostrExists ?? false, keyValue ?? "",
            setLoading, setLoadingMore, setError, setStreamedEvents, streamedEvents, repostEvents, replyEvents, setLastFetchedTimestamp, 
            setDeletedNoteIds, setUserPublicKey, setInitialLoadComplete, filter, handleEventReceived, defaultAlgorithm);
        
        if (fetchedEvents && Array.isArray(fetchedEvents) && fetchedEvents.length > 0) {
            setStreamedEvents(prevEvents => {
                const newEvents = [...prevEvents, ...fetchedEvents];
                return newEvents.sort((a, b) => b.created_at - a.created_at);
            });
            const newLastFetchedTimestamp = Math.min(...fetchedEvents.map(event => event.created_at));
            setLastFetchedTimestamp(newLastFetchedTimestamp);
        }
        
        setLoadingMore(false);
    };
    const sortedPosts = [...streamedEvents].sort((a, b) => {
        const dateA = a.repostedEvent ? a.repostedEvent.created_at : a.created_at;
        const dateB = b.repostedEvent ? b.repostedEvent.created_at : b.created_at;
        return dateB - dateA;
    });

    const isOwnProfile = !!pubkey && pubkey === ownPubkey;
    const profileNpub = pubkey ? nip19.npubEncode(pubkey) : '';
    const retry = () => setAttempt(n => n + 1);

    if (!isPoolReady && connectingSlowly) {
        return (
            <div className="page">
                <div className="card p-8 text-center" role="alert">
                    <p className="text-sm text-gray-400">Couldn't reach any relays. Still trying...</p>
                </div>
            </div>
        );
    }

    if (loadingProfile) {
        return (
            <div className="page">
                <div className="card p-8 animate-pulse">
                    <div className="flex flex-col items-center gap-4">
                        <div className="w-24 h-24 rounded-full bg-gray-700" />
                        <div className="h-5 bg-gray-700 rounded w-32" />
                        <div className="h-3 bg-gray-700 rounded w-48" />
                    </div>
                </div>
            </div>
        );
    }

    let title = '';
    let description = '';
    let image = '';
    let url = '';
    if (npubFromUrl) {
        title = profileData?.name ? `${profileData.name} on Ghostcopywrite` : "Ghostcopywrite | Profile";
        description = profileData?.about ? profileData.about : "Let Freedom Ring";
        image = profileData?.picture ? profileData.picture : "https://ghostcopywrite.com/ostrich.png";
        url = `https://ghostcopywrite.com/profile/${npubFromUrl}`;
    }
    else {
        title = "Ghostcopywrite | Profile";
        description = "Let Freedom Ring";
        image = "https://ghostcopywrite.com/ostrich.png";
        url = "https://ghostcopywrite.com";
    }

    const handleUserClick = (userPubkey: string) => {
        const userNpub = nip19.npubEncode(userPubkey);
        navigate(`/profile/${userNpub}`);
    };

    const handleSaved = (metadata: Metadata) => {
        setProfileData(metadata);
        setEditing(false);
    };

    const copyNpub = async () => {
        try {
            await navigator.clipboard.writeText(profileNpub);
            showCustomToast('Public key copied to clipboard!', 'success');
        } catch {
            showCustomToast("Couldn't copy the key. Please select and copy it instead.", 'error');
        }
    };

    const renderMissingProfile = () => {
        if (!pubkey) {
            return npub ? (
                <p className="text-sm text-gray-400">This profile link isn't valid.</p>
            ) : (
                <>
                    <p className="text-sm text-gray-400 mb-4">
                        Couldn't read your key. If you use a Nostr extension, unlock it and approve the request.
                    </p>
                    <button className="btn-primary text-sm" onClick={retry}>Try again</button>
                </>
            );
        }
        if (unreachable.length === RELAYS.length) {
            return (
                <>
                    <p className="text-sm text-gray-400 mb-4">Couldn't reach any relays to load this profile.</p>
                    <button className="btn-primary text-sm" onClick={retry}>Try again</button>
                </>
            );
        }
        return (
            <>
                <h1 className="text-lg font-semibold text-white mb-2">
                    {isOwnProfile ? "You haven't set up a profile yet" : "This person hasn't set up a profile"}
                </h1>
                {isOwnProfile && (
                    <p className="text-sm text-gray-400 mb-4">Add a name and picture so people can recognise you.</p>
                )}
                <div className="flex items-center justify-center gap-2 mb-4">
                    <code className="text-xs text-gray-500 break-all">{profileNpub}</code>
                    <button className="btn-ghost p-2" onClick={copyNpub} aria-label="Copy public key" title="Copy public key">
                        <ClipboardDocumentIcon className="h-4 w-4" />
                    </button>
                </div>
                {isOwnProfile && (
                    <>
                        <p className="text-xs text-gray-500 mb-4">
                            Expected to see your profile? Check that this is the right key.
                        </p>
                        <button className="btn-primary text-sm" onClick={() => setEditing(true)}>Set up your profile</button>
                    </>
                )}
                {unreachable.length > 0 && (
                    <p className="text-xs text-amber-200 mt-4">
                        We couldn't reach {relayNames(unreachable)}, so there may be a profile we can't see.{' '}
                        <button className="underline hover:text-white" onClick={retry}>Try again</button>
                    </p>
                )}
            </>
        );
    };

    return (
        <div className="page">
            <Helmet>
                <title>{title}</title>
                <meta property="og:title" content={title} />
                <meta property="og:description" content={description} />
                <meta property="og:image" content={image} />
                <meta property="og:url" content={url} />
                <meta property="og:type" content="profile" />
                <meta name="twitter:card" content="summary_large_image" />
            </Helmet>
            {editing && isOwnProfile ? (
                <ProfileEditor pool={pool} nostrExists={nostrExists} keyValue={keyValue}
                    onSaved={handleSaved} onCancel={() => setEditing(false)} />
            ) : profileData ? (
                <div className="card p-6 mb-6 relative">
                    <div className="absolute top-3 right-3">
                        <ShareButton path={`/profile/${profileNpub}`} title={profileData.name || 'A profile on Nostr'} />
                    </div>
                    <div className="flex flex-col items-center text-center">
                        <button type="button" className="p-0 mb-4 bg-transparent rounded-full" disabled={!profileData.picture}
                            aria-label="View picture" onClick={() => setSelectedImage(profileData.picture ?? null)}>
                            <Avatar src={profileData.picture} name={profileData.name} size="xl" />
                        </button>
                        <h1 className="text-2xl font-bold text-white mb-1">{profileData.name || `${profileNpub.slice(0, 12)}...`}</h1>
                        {profileData?.about && (
                            <p className="text-sm text-gray-400 mb-4 max-w-md leading-relaxed whitespace-pre-line break-words">{profileData.about}</p>
                        )}

                        <div className="flex items-center gap-6 mb-4">
                            <Link to={`/profile/${npubFromUrl ? npubFromUrl : nip19.npubEncode(pubkey)}/following/`} className="flex flex-col items-center group">
                                <span className="text-lg font-bold text-white group-hover:text-violet-400 transition-colors">{followingCount}</span>
                                <span className="text-xs text-gray-500">Following</span>
                            </Link>
                            <div className="w-px h-8 bg-gray-700" />
                            <Link to={`/profile/${npubFromUrl || nip19.npubEncode(pubkey)}/followers`} className="flex flex-col items-center group">
                                <span className="text-lg font-bold text-white group-hover:text-violet-400 transition-colors">{followersCount}</span>
                                <span className="text-xs text-gray-500">Followers</span>
                            </Link>
                        </div>

                        {isOwnProfile && (
                            <button onClick={() => setEditing(true)} className="btn-secondary flex items-center gap-2 text-sm">
                                <PencilSquareIcon className="h-4 w-4" />
                                Edit profile
                            </button>
                        )}
                        {isOwnProfile && muted.size > 0 && (
                            <Link to="/muted" className="mt-3 text-sm text-gray-400 hover:text-white">Muted people ({muted.size})</Link>
                        )}
                        {isLoggedIn && !isOwnProfile && muted.has(pubkey) && (
                            <p className="text-sm text-gray-400 mb-3">You've muted this person, so you only see their notes here.</p>
                        )}
                        {isLoggedIn && !isOwnProfile && <div className="flex flex-wrap justify-center gap-2">
                            {!isFollowing ? (
                                <button onClick={handleFollow} className="btn-primary flex items-center gap-2 text-sm">
                                    <UserPlusIcon className="h-4 w-4" />
                                    Follow
                                </button>
                            ) : (
                                <button onClick={handleUnfollow} className="btn-danger flex items-center gap-2 text-sm">
                                    <UserMinusIcon className="h-4 w-4" />
                                    Unfollow
                                </button>
                            )}
                            <button onClick={() => setIsMessageDialogOpen(true)} className="btn-secondary flex items-center gap-2 text-sm">
                                <ChatBubbleLeftRightIcon className="h-4 w-4" />
                                Message
                            </button>
                            <button onClick={toggleMute} disabled={changingMute} className="btn-ghost flex items-center gap-2 text-sm px-3 disabled:opacity-50">
                                {muted.has(pubkey) ? <SpeakerWaveIcon className="h-4 w-4" /> : <SpeakerXMarkIcon className="h-4 w-4" />}
                                {muted.has(pubkey) ? 'Unmute' : 'Mute'}
                            </button>
                        </div>}
                    </div>
                </div>
            ) : (
                <div className="card p-8 mb-6 text-center">{renderMissingProfile()}</div>
            )}

            {!pubkey || unreachable.length === RELAYS.length ? null : loadingPosts ? (
                <div className="space-y-3">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="card p-4 animate-pulse">
                            <div className="flex items-center gap-3 mb-3">
                                <div className="w-10 h-10 rounded-full bg-gray-700" />
                                <div className="space-y-2 flex-1">
                                    <div className="h-3 bg-gray-700 rounded w-24" />
                                    <div className="h-2 bg-gray-700 rounded w-16" />
                                </div>
                            </div>
                            <div className="space-y-2">
                                <div className="h-3 bg-gray-700 rounded w-full" />
                                <div className="h-3 bg-gray-700 rounded w-3/4" />
                            </div>
                        </div>
                    ))}
                </div>
            ) : (
                <div>
                    <h2 className="text-lg font-semibold text-white mb-4">Recent Notes</h2>
                    {sortedPosts.length === 0 ? (
                        <div className="card p-8 text-center">
                            {isOwnProfile && unreachable.length === 0 ? (
                                <>
                                    <p className="text-sm text-gray-400 mb-4">You haven't posted any notes yet.</p>
                                    <Link to="/" className="btn-secondary text-sm">Write your first note</Link>
                                </>
                            ) : (
                                <p className="text-sm text-gray-500">No notes found.</p>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {streamedEvents
                                .filter(post => !deletedNoteIds.has(post.id))
                                .sort((a, b) => b.created_at - a.created_at)
                                .map((post) => (
                                    <NoteCard
                                        key={post.id}
                                        referencedNoteInput={null}
                                        isPreview={false}
                                        id={post.id}
                                        event={post}
                                        rootEvent={post.rootEvent}
                                        content={post.content}
                                        user={{
                                            name: profileData?.name || 'Unknown',
                                            image: profileData?.picture,
                                            pubkey: post.pubkey,
                                            nip05: profileData?.nip05
                                        }}
                                        created_at={post.created_at}
                                        hashtags={post.tags.filter(tag => tag[0] === 't').map(tag => tag[1])}
                                        pool={pool}
                                        nostrExists={nostrExists}
                                        keyValue={keyValue}
                                        deleted={post.deleted === true}
                                        repostedEvent={post.repostedEvent || null}
                                        repliedEvent={post.repliedEvent || null}
                                        connectionInfo={null}
                                        onUserClick={handleUserClick}
                                    />
                                ))}
                            {!loadingMore && (
                                <div className="mt-6 text-center">
                                    <button onClick={handleLoadMore} className="btn-secondary">
                                        Load more
                                    </button>
                                </div>
                            )}
                            {loadingMore && <Loading vCentered={false} />}
                        </div>
                    )}
                </div>
            )}
            {isLoggedIn && pubkey && <NewMessageDialog
                isOpen={isMessageDialogOpen}
                onClose={() => setIsMessageDialogOpen(false)}
                pool={pool}
                nostrExists={nostrExists}
                keyValue={keyValue}
                initialRecipientNpub={nip19.npubEncode(pubkey)}
            />}
            {selectedImage && (
                <div 
                    className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50"
                    onClick={() => setSelectedImage(null)}
                >
                    <img 
                        src={selectedImage} 
                        alt="Full size profile" 
                        className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg"
                        onClick={(e) => e.stopPropagation()}
                    />
                </div>
            )}
        </div>
    );
};

export default Profile;