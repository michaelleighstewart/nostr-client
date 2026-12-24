import { useRelaysReady } from '../utils/relayPool';
import '../App.css';
import { nip19, SimplePool } from "nostr-tools";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import NotesList from "./NotesList";
import { UploadError, uploadFile, sendMessage } from "../utils/helperFunctions";
import { ConnectionInfo, ExtendedEvent, Metadata, User } from "../utils/interfaces";
import Loading from "./Loading";
import { fetchUserMetadata, getFollowing, getUserPublicKey } from "../utils/profileUtils";
import { fetchData } from '../utils/noteUtils';
import Ostrich from "./Ostrich";
import { showCustomToast } from "./CustomToast";
import { PhotoIcon, VideoCameraIcon } from '@heroicons/react/24/solid';
import NoteCard from "./NoteCard";
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import { cacheNotes, clearCachedNotesOlderThanOneDay, getMetadataFromCache } from '../utils/cachingUtils';
import { AlgorithmSettings, getAlgorithms } from '../utils/algoStorage';
import { pullAlgorithms } from '../utils/algoSync';
import { FeedSource, buildFeedFilter, getFeedSource } from '../utils/algoUtils';
import { fetchWindow, rankWindow, takeNotes } from '../utils/rankedFeed';
import { RankedNote, isRanked } from '../utils/ranking';
import { loadMetadata } from '../utils/metadataLoader';
import { getPublicFeedAuthors } from '../utils/publicFeed';

// How far back to look, in seconds, widening until there is enough to show
const TIME_RANGES = [[0, 3600], [3600, 21600], [21600, 86400], [86400, 604800]];
const NOTES_PER_LOAD = 5;
const RANKED_PER_LOAD = 15;

interface HomeProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const Home : React.FC<HomeProps> = (props: HomeProps) => {
    const [streamedEvents, setStreamedEvents] = useState<ExtendedEvent[]>([]);
    const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [posting, setPosting] = useState(false);
    const [message, setMessage] = useState('');
    const [initialLoadComplete, setInitialLoadComplete] = useState(false);
    const [showOstrich, setShowOstrich] = useState(false);
    const [deletedNoteIds, setDeletedNoteIds] = useState<Set<string>>(new Set());
    const [userPublicKey, setUserPublicKey] = useState<string | null>(null);
    const [uploadingImage, setUploadingImage] = useState(false);
    const [uploadingVideo, setUploadingVideo] = useState(false);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const videoInputRef = useRef<HTMLInputElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [followers, setFollowers] = useState<string[]>([]);
    const followingRef = useRef<string[]>([]);
    const [byoAlgo, setByoAlgo] = useState<AlgorithmSettings[]>([]);
    const [selectedAlgorithm, setSelectedAlgorithm] = useState<AlgorithmSettings | null>(null);
    const isLoggedIn = useMemo(() => props.nostrExists || !!props.keyValue, [props.nostrExists, props.keyValue]);
    const keyValueRef = useRef<string | null>(props.keyValue);
    // Signed in, but with nobody to build a feed from, so the public feed is shown instead
    const [showingPublicFeed, setShowingPublicFeed] = useState(false);
    const [connections, setConnections] = useState<Map<string, string>>(new Map());
    // What the feed on screen was built from, so Load More continues the same feed
    const feedRef = useRef<FeedSource & { algorithm: AlgorithmSettings | null }>();
    // Ranked notes still to be shown, best first
    const rankedRef = useRef<RankedNote[]>([]);
    const [reasons, setReasons] = useState<Map<string, string[]>>(new Map());
    // Goes up with each load, so results from a feed the user has left are dropped
    const loadIdRef = useRef(0);
    const isPoolReady = useRelaysReady(props.pool);


    const batchFetchMetadata = useCallback((pubkeys: string[]) => {
      if (!props.pool) return;
      const cachedKeys: Record<string, Metadata> = {};
      const uncached: string[] = [];
      pubkeys.forEach(pk => {
        const cached = getMetadataFromCache(pk);
        if (cached) { cachedKeys[pk] = cached; }
        else { uncached.push(pk); }
      });
      if (Object.keys(cachedKeys).length > 0) {
        setMetadata(prev => ({...prev, ...cachedKeys}));
      }
      if (uncached.length > 0) {
        loadMetadata(props.pool, uncached).then(loaded => setMetadata(prev => ({...prev, ...loaded})));
      }
    }, [props.pool, isLoggedIn]);

    const calculateConnectionInfo = useCallback((note: ExtendedEvent): ConnectionInfo | null => {
      const why = reasons.get(note.id);
      if (followers.includes(note.pubkey)) return { degree: 1, reasons: why };
      const via = connections.get(note.pubkey);
      if (!via) return why ? { reasons: why } : null;
      return {
        degree: 2,
        reasons: why,
        connectedThrough: {
          name: metadata[via]?.name || `${nip19.npubEncode(via).slice(0, 12)}...`,
          picture: metadata[via]?.picture || ''
        }
      };
    }, [followers, connections, metadata, reasons]);

    const loadFeedMetadata = useCallback((notes: ExtendedEvent[], via: Map<string, string>) => {
      batchFetchMetadata([...new Set(notes.flatMap(note =>
        [note.pubkey, note.repostedEvent?.pubkey, note.repliedEvent?.pubkey, note.rootEvent?.pubkey, via.get(note.pubkey)]
          .filter((pk): pk is string => !!pk)))]);
    }, [batchFetchMetadata]);

    /** Takes the next notes off the ranked list and shows them below the ones already there. */
    const showNextRanked = useCallback(async (
      pool: SimplePool, algorithm: AlgorithmSettings, via: Map<string, string>, isCurrent: () => boolean
    ) => {
      const next = await takeNotes(pool, rankedRef.current, algorithm, RANKED_PER_LOAD);
      if (!isCurrent()) return;
      const notes = next.map(({ note }) => note);
      setReasons(prev => new Map([...prev, ...next.map(({ note, reasons }): [string, string[]] => [note.id, reasons])]));
      setStreamedEvents(prev => [...prev, ...notes]);
      loadFeedMetadata(notes, via);
    }, [loadFeedMetadata]);

    /** Loads the feed. Pass null for the plain following feed; omit to reload the current one. */
    const fetchFollowingAndData = useCallback(async (algorithm?: AlgorithmSettings | null) => {
      if (!props.pool || !isPoolReady) return;
      const loadId = ++loadIdRef.current;
      const isCurrent = () => loadId === loadIdRef.current;
      setLoading(true);
      setLoadingMore(false);

      try {
        let activeAlgorithm = algorithm === undefined ? feedRef.current?.algorithm : algorithm;
        let source: FeedSource;
        const pk = isLoggedIn
          ? await getUserPublicKey(props.nostrExists ?? false, keyValueRef.current).catch(err => {
              // The user can refuse to share their key with the site
              console.warn('Could not get public key:', err);
              return null;
            })
          : null;
        if (pk) {
          const algorithms = getAlgorithms(pk);
          if (activeAlgorithm === undefined) activeAlgorithm = algorithms[0] ?? null;
          if (!isCurrent()) return;
          setByoAlgo(algorithms);
          setSelectedAlgorithm(activeAlgorithm);
          const following = await getFollowing(props.pool, true, props.nostrExists ?? false, keyValueRef.current, setUserPublicKey, null);
          source = await getFeedSource(props.pool, activeAlgorithm, pk, following);
          if (!isCurrent()) return;
          setFollowers(following);
          followingRef.current = following;
        } else {
          activeAlgorithm = null;
          source = { authors: await getPublicFeedAuthors(props.pool), connections: [], isPublic: true };
          if (!isCurrent()) return;
        }
        setShowingPublicFeed(!!pk && source.isPublic);
        feedRef.current = { ...source, algorithm: activeAlgorithm };
        const via = new Map(source.connections.map(c => [c.pubkey, c.via]));
        setConnections(via);

        if (activeAlgorithm && isRanked(activeAlgorithm)) {
          const window = await fetchWindow(props.pool, source.authors, activeAlgorithm.windowHours);
          const ranked = await rankWindow(props.pool, window, activeAlgorithm, followingRef.current, new Map());
          if (!isCurrent()) return;
          rankedRef.current = ranked;
          setStreamedEvents([]);
          await showNextRanked(props.pool, activeAlgorithm, via, isCurrent);
          return;
        }

        const showNotes = (notes: ExtendedEvent[]) => {
          if (!isCurrent() || notes.length === 0) return;
          setStreamedEvents(prev => {
            const known = new Set(prev.map(note => note.id));
            const merged = [...prev, ...notes.filter(note => !known.has(note.id))].sort((a, b) => b.created_at - a.created_at);
            cacheNotes(merged, activeAlgorithm?.algoId ?? null);
            return merged;
          });
          setInitialLoadComplete(true);
          loadFeedMetadata(notes, via);
        };

        const now = Math.floor(Date.now() / 1000);
        const found = new Set<string>();
        for (const [start, end] of TIME_RANGES) {
          const since = now - end;
          const until = now - start;
          const filter = buildFeedFilter(activeAlgorithm, source.authors, since, until);
          if (!isLoggedIn) filter.kinds = [1];
          const notes = await fetchData(props.pool, since, false, until, isLoggedIn, props.nostrExists ?? false, keyValueRef.current,
            () => {}, () => {}, setError, () => {}, [], [], [], () => {}, setDeletedNoteIds,
            setUserPublicKey, () => {}, filter, note => showNotes([note]), activeAlgorithm, start === 0);
          if (!isCurrent()) return;
          showNotes(notes ?? []);
          notes?.forEach(note => found.add(note.id));
          if (found.size >= NOTES_PER_LOAD) break;
        }
      } catch (error) {
        console.error("Error fetching data:", error);
        if (isCurrent()) setError("Couldn't load your feed. Please refresh to try again.");
      } finally {
        if (isCurrent()) {
          setInitialLoadComplete(true);
          setLoading(false);
        }
      }
    }, [props.pool, isPoolReady, isLoggedIn, props.nostrExists, loadFeedMetadata, showNextRanked]);

    // Algorithms made on other devices join the list when they arrive. The feed on screen stays as it is.
    useEffect(() => {
      if (!props.pool || !isPoolReady || !userPublicKey || !isLoggedIn) return;
      let cancelled = false;
      pullAlgorithms({ pool: props.pool, pubkey: userPublicKey, nostrExists: props.nostrExists, keyValue: props.keyValue })
        .then(() => { if (!cancelled) setByoAlgo(getAlgorithms(userPublicKey)); });
      return () => { cancelled = true; };
    }, [props.pool, isPoolReady, userPublicKey, isLoggedIn, props.nostrExists]);

    const selectFeed = (algorithm: AlgorithmSettings | null) => {
      setSelectedAlgorithm(algorithm);
      setStreamedEvents([]);
      setInitialLoadComplete(false);
      fetchFollowingAndData(algorithm);
    };

    useEffect(() => {
      fetchUserMetadata(props.pool, userPublicKey ?? "", setShowOstrich, setMetadata);
    }, [userPublicKey]);

    useEffect(() => {
      if (props.keyValue) {
        keyValueRef.current = props.keyValue;
      }
    }, [props.keyValue]);


    useEffect(() => {
      // Until the extension check finishes, a signed-in user can look signed out
      if (!props.pool || !isPoolReady || props.nostrExists === null) return;
      clearCachedNotesOlderThanOneDay(null);
      fetchFollowingAndData();
    }, [props.pool, isPoolReady, props.nostrExists, fetchFollowingAndData]);

    const loadMore = async () => {
      const feed = feedRef.current;
      if (!props.pool || !feed || loadingMore || streamedEvents.length === 0) return;
      const loadId = loadIdRef.current;
      const isCurrent = () => loadId === loadIdRef.current;
      setLoadingMore(true);

      if (feed.algorithm && isRanked(feed.algorithm)) {
        if (rankedRef.current.length === 0) showCustomToast("That's everything from this time window");
        await showNextRanked(props.pool, feed.algorithm, connections, isCurrent);
        if (isCurrent()) setLoadingMore(false);
        return;
      }

      const oldest = Math.min(...streamedEvents.map(e => e.created_at));
      const known = new Set(streamedEvents.map(e => e.id));
      const added: ExtendedEvent[] = [];
      for (const [start, end] of TIME_RANGES) {
        const since = oldest - end;
        const until = oldest - start;
        const filter = buildFeedFilter(feed.algorithm, feed.authors, since, until);
        await fetchData(props.pool, since, true, until, isLoggedIn, props.nostrExists ?? false, props.keyValue,
          () => {}, () => {}, setError, () => {}, streamedEvents, [], [], () => {}, setDeletedNoteIds,
          setUserPublicKey, () => {}, filter, note => {
            if (known.has(note.id)) return;
            known.add(note.id);
            added.push(note);
          }, feed.algorithm, true);
        if (!isCurrent()) return;
        if (added.length >= NOTES_PER_LOAD) break;
      }

      setStreamedEvents(prev => [...prev, ...added].sort((a, b) => b.created_at - a.created_at));
      loadFeedMetadata(added, connections);
      if (added.length === 0) showCustomToast('No older notes found');
      setLoadingMore(false);
    };

    const handleSendMessage = async () => {
      if (!props.pool) return;
      setPosting(true);
      try {
        const success = await sendMessage(props.pool, props.nostrExists, props.keyValue, message, setPosting, setMessage);
        if (success) {
          showCustomToast("Posted note successfully!");
          await fetchFollowingAndData();
        } else {
          showCustomToast("Failed to send post. Please try again.", "error");
        }
      } catch (error) {
        console.error("Error sending message:", error);
        showCustomToast("An error occurred. Please try again.", "error");
      } finally {
        setPosting(false);
      }
    };

    const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setUploadingImage(true);
      try {
        const imageUrl = await uploadFile(file, props.nostrExists, props.keyValue);
        setMessage(prevMessage => prevMessage + ' ' + imageUrl);
      } catch (error) {
        console.error('Error uploading image:', error);
        showCustomToast(error instanceof UploadError ? error.message : "Failed to upload image. Please try again.", "error");
      } finally {
        setUploadingImage(false);
      }
    };

    const handleVideoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setUploadingVideo(true);
      try {
        const videoUrl = await uploadFile(file, props.nostrExists, props.keyValue);
        setMessage(prevMessage => prevMessage + ' ' + videoUrl);
      } catch (error) {
        console.error('Error uploading video:', error);
        showCustomToast(error instanceof UploadError ? error.message : "Failed to upload video. Please try again.", "error");
      } finally {
        setUploadingVideo(false);
      }
    };

    const triggerImageInput = () => {
      imageInputRef.current?.click();
    };

    const triggerVideoInput = () => {
      videoInputRef.current?.click();
    };

    const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setMessage(e.target.value);
      adjustTextareaHeight();
    };

    const adjustTextareaHeight = () => {
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
        textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
      }
    };


    if (props.nostrExists === null) return null;

    const previewUser: User = {
      name: metadata[userPublicKey || '']?.name || '',
      image: metadata[userPublicKey || '']?.picture || '',
      pubkey: userPublicKey || '',
      nip05: metadata[userPublicKey || '']?.nip05 || '',
    };

    const previewNote: ExtendedEvent = {
      id: 'preview',
      pubkey: userPublicKey || '',
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: message,
      deleted: false,
      repostedEvent: null,
      repliedEvent: null,
      rootEvent: null
    };

    return (
      <div className="pt-4 pb-20 md:pb-8">
        <Helmet>
          <title>Ghostcopywrite | Nostr Client</title>
          <meta property="og:title" content="Ghostcopywrite | Nostr Client" />
          <meta property="og:description" content="Let Freedom Ring" />
          <meta property="og:image" content="https://ghostcopywrite.com/ostrich.png" />
          <meta property="og:url" content="https://ghostcopywrite.com" />
          <meta property="og:type" content="website" />
          <meta name="twitter:card" content="summary_large_image" />
        </Helmet>

        {/* Composer */}
        {isLoggedIn && (
          <div className="card p-4 mb-6">
            <textarea
              ref={textareaRef}
              id="message" 
              className="input-field resize-none overflow-hidden mb-3"
              placeholder="What's on your mind?" 
              required
              value={message}
              onChange={handleTextareaChange}
              rows={2}
            />
            <div className="flex justify-between items-center">
              <div className="flex gap-1">
                <input type="file" accept="image/*" onChange={handleImageUpload} disabled={uploadingImage} className="hidden" id="image-upload" ref={imageInputRef} />
                <button 
                  className={`btn-ghost p-2 text-gray-400 hover:text-violet-400 ${uploadingImage ? 'opacity-50 cursor-not-allowed' : ''}`}
                  onClick={triggerImageInput}
                  disabled={uploadingImage}
                  title="Upload image"
                >
                  {uploadingImage ? <Loading vCentered={false} tiny={true} /> : <PhotoIcon className="h-5 w-5" />}
                </button>
                <input type="file" accept="video/*" onChange={handleVideoUpload} disabled={uploadingVideo} className="hidden" id="video-upload" ref={videoInputRef} />
                <button 
                  className={`btn-ghost p-2 text-gray-400 hover:text-violet-400 ${uploadingVideo ? 'opacity-50 cursor-not-allowed' : ''}`}
                  onClick={triggerVideoInput}
                  disabled={uploadingVideo}
                  title="Upload video"
                >
                  {uploadingVideo ? <Loading vCentered={false} tiny={true} /> : <VideoCameraIcon className="h-5 w-5" />}
                </button>
              </div>
              <button 
                className={`btn-primary text-sm px-5 py-1.5 ${(posting || uploadingImage || uploadingVideo || !message.trim()) ? 'opacity-50 cursor-not-allowed' : ''}`}
                onClick={(_e) => handleSendMessage()}
                disabled={posting || uploadingImage || uploadingVideo || !message.trim()}
              >
                {posting ? 'Posting...' : 'Post'}
              </button>
            </div>

            {/* Preview (only when typing) */}
            {message.trim() && (
              <div className="border-t border-[var(--color-border)] mt-3 pt-3">
                <span className="text-xs text-gray-500 mb-2 block">Preview</span>
                <NoteCard 
                  referencedNoteInput={null}
                  isPreview={true}
                  event={previewNote}
                  id={previewNote.id}
                  content={previewNote.content}
                  user={previewUser}
                  created_at={previewNote.created_at}
                  hashtags={[]}
                  pool={props.pool}
                  nostrExists={props.nostrExists}
                  keyValue={props.keyValue} 
                  deleted={undefined} 
                  repostedEvent={null} 
                  repliedEvent={null} 
                  connectionInfo={null}
                  rootEvent={null}
                  onUserClick={() => {}}         
                />
              </div>
            )}
          </div>
        )}

        {byoAlgo.length > 0 && (
          <div className="flex gap-2 mb-4 overflow-x-auto pb-1">
            {[null, ...byoAlgo].map(algo => (
              <button
                key={algo?.algoId ?? 'following'}
                onClick={() => selectFeed(algo)}
                className={`px-4 py-1.5 rounded-full text-sm font-medium whitespace-nowrap transition-colors ${
                  selectedAlgorithm?.algoId === algo?.algoId
                    ? 'bg-violet-600 text-white'
                    : 'bg-[var(--color-bg-card)] text-gray-400 hover:text-white border border-[var(--color-border)]'
                }`}
              >
                {algo ? algo.name || 'Algorithm' : 'Following'}
              </button>
            ))}
          </div>
        )}

        {showingPublicFeed && (
          <p className="text-sm text-gray-400 text-center mb-4">
            You're not following anyone yet, so here are some popular notes.{' '}
            <Link to="/people-to-follow" className="text-violet-400 hover:text-violet-300">Find people to follow</Link>
          </p>
        )}

        {/* Feed */}
        {loading && !initialLoadComplete ? (
          <div className="space-y-4">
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
        ) : error ? (
          <div className="card p-8 text-center">
            <p className="text-red-400 text-sm">{error}</p>
          </div>
        ) : (
          <>
            <div className={`w-full ${!isLoggedIn ? 'pointer-events-none opacity-50' : ''}`}>
              <NotesList 
                metadata={metadata} 
                notes={streamedEvents.filter(e => !deletedNoteIds.has(e.id)).filter((e, index, self) =>
                  index === self.findIndex((t) => t.id === e.id)
                )}
                pool={props.pool} 
                nostrExists={props.nostrExists} 
                keyValue={props.keyValue}
                setMetadata={setMetadata}
                initialLoadComplete={initialLoadComplete}
                calculateConnectionInfo={calculateConnectionInfo}
              />
              {streamedEvents.length > 0 && initialLoadComplete && isLoggedIn && (
                <div className="mt-6 mb-6 text-center">
                  {loadingMore ? (
                    <Loading vCentered={false} />
                  ) : (
                    <button className="btn-secondary" onClick={loadMore}>
                      Load More
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        <Ostrich show={showOstrich} onClose={() => setShowOstrich(false)} 
            text="Hey! Please " linkText="set up your profile to let users know who you are" 
            linkUrl="/edit-profile" />
      </div>
    )
  }
  export default Home;