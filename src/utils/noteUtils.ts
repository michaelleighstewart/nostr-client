import { SimplePool, Event } from "nostr-tools";
import { RELAYS } from "./constants";
import { ExtendedEvent } from "./interfaces";
import { queryFast } from "./relayPool";
import { embeddedNote } from "./reposts";
import { isReply } from "./algoUtils";

const AUTHORS_PER_REQUEST = 200;

/** Bots post JSON and encoded blobs as ordinary notes, which floods the public feed. */
export const isMachineData = (content: string) => {
    const text = content.trim();
    if (/^[[{]/.test(text)) {
        try {
            JSON.parse(text);
            return true;
        } catch { /* just text that starts with a bracket */ }
    }
    return text.length > 100 && !/\s/.test(text) && /^[\w+/=:.-]+$/.test(text) && !/^(?:https?|nostr):/.test(text);
};

export const fetchData = async (pool: SimplePool | null, _since: number, append: boolean = false, _until: number = 0,
    isLoggedIn: boolean, _nostrExists: boolean | null, _keyValue: string | null,
    setLoading: React.Dispatch<React.SetStateAction<boolean>>,
    setLoadingMore: React.Dispatch<React.SetStateAction<boolean>>,
    setError: React.Dispatch<React.SetStateAction<string | null>>,
    _setEvents: React.Dispatch<React.SetStateAction<ExtendedEvent[]>>,
    events: ExtendedEvent[],
    repostEvents: ExtendedEvent[],
    _replyEvents: ExtendedEvent[],
    setLastFetchedTimestamp: React.Dispatch<React.SetStateAction<number>>,
    setDeletedNoteIds: React.Dispatch<React.SetStateAction<Set<string>>>,
    _setUserPublicKey: React.Dispatch<React.SetStateAction<string | null>>,
    setInitialLoadComplete: React.Dispatch<React.SetStateAction<boolean>>,
    filter: any,
    onEventReceived: (event: ExtendedEvent) => void,
    selectedAlgorithm: any,
    isRecentSubscription: boolean = false
) => {
    try {
        if (!append) {
            setLoading(true);
        } else {
            setLoadingMore(true);
        }
        setError(null);
        let fetchedEvents: ExtendedEvent[] = [];
        let initialEventsReceived = false;

        const chunkArray = (array: string[], chunkSize: number) => {
            const chunks = [];
            for (let i = 0; i < array.length; i += chunkSize) {
                chunks.push(array.slice(i, i + chunkSize));
            }
            return chunks;
        };

        const authorChunks = filter.authors && filter.authors.length > AUTHORS_PER_REQUEST
            ? chunkArray(filter.authors, AUTHORS_PER_REQUEST)
            : [filter.authors];

            const resolvedEventsCache = new Map<string, ExtendedEvent>();

            const handleKind1Event = async (event: Event, extendedEventToAdd: ExtendedEvent, callEventReceived: boolean) => {
                if (selectedAlgorithm && !(isReply(event.tags) ? selectedAlgorithm.byoReplies : selectedAlgorithm.byoPosts)) return;
                const rootTag = event.tags.find(tag => tag[0] === 'e' && tag[3] === 'root');
                const replyTag = event.tags.find(tag => tag[0] === 'e' && tag[3] === 'reply');

                const idsToFetch = [rootTag?.[1], replyTag?.[1]]
                    .filter((id): id is string => !!id && !resolvedEventsCache.has(id));

                if (idsToFetch.length > 0 && pool) {
                    const resolved = await pool.querySync(RELAYS, { kinds: [1], ids: idsToFetch });
                    resolved.forEach(e => {
                        resolvedEventsCache.set(e.id, {
                            ...e, deleted: false, repostedEvent: null, repliedEvent: null, rootEvent: null
                        });
                    });
                }

                const rootEvent = rootTag?.[1] ? resolvedEventsCache.get(rootTag[1]) || null : null;
                const replyEvent = replyTag?.[1] ? resolvedEventsCache.get(replyTag[1]) || null : null;
            
                const extendedEvent: ExtendedEvent = {
                  ...event,
                  id: event.id,
                  pubkey: event.pubkey,
                  created_at: event.created_at,
                  content: event.content,
                  tags: event.tags,
                  deleted: false,
                  repostedEvent: null,
                  repliedEvent: replyEvent,
                  rootEvent: rootEvent
                };
                extendedEventToAdd = extendedEvent;
                if (!fetchedEvents.some(event => event.id === extendedEventToAdd.id)) {
                  repostEvents.push(extendedEventToAdd);
                  fetchedEvents.push(extendedEventToAdd);
                  if (callEventReceived) onEventReceived(extendedEventToAdd);
                }
            };
            
            const handleKind6Event = async (event: Event, extendedEventToAdd: ExtendedEvent, callEventReceived: boolean) => {
                if (!events.some(e => e.id === event.id)) {
                    const repostedId = event.tags.find(tag => tag[0] === 'e')?.[1];
                    if (repostedId) {
                        try {
                            // Many clients leave the content empty and rely on the e tag
                            const repostedContent = embeddedNote(event)
                                ?? (pool && (await queryFast(pool, { ids: [repostedId] }, found => found > 0))[0]);
                            if (!repostedContent?.pubkey) return;
                            const repostedEvent: ExtendedEvent = {
                                ...event,
                                id: repostedContent.id,
                                pubkey: repostedContent.pubkey,
                                created_at: repostedContent.created_at,
                                content: repostedContent.content,
                                tags: repostedContent.tags,
                                deleted: false,
                                repostedEvent: null,
                                repliedEvent: null,
                                rootEvent: null
                            };
                            const extendedEvent: ExtendedEvent = {
                                id: event.id,
                                pubkey: event.pubkey,
                                created_at: event.created_at,
                                content: "",
                                tags: event.tags,
                                deleted: false,
                                repostedEvent: repostedEvent,
                                repliedEvent: null,
                                rootEvent: null
                            };
                            extendedEventToAdd = extendedEvent;
                            
                            if (!isLoggedIn) {
                                repostEvents.push(extendedEventToAdd);
                                fetchedEvents.push(extendedEventToAdd);
                                if (callEventReceived) onEventReceived(extendedEventToAdd);
                            }
                            else {
                                if (selectedAlgorithm) {
                                    if (selectedAlgorithm.byoReposts) {
                                        if (!fetchedEvents.some(event => event.id === extendedEventToAdd.id)) {
                                            repostEvents.push(extendedEventToAdd);
                                            fetchedEvents.push(extendedEventToAdd);
                                            if (callEventReceived) onEventReceived(extendedEvent);
                                        }
                                    }
                                }
                                else {
                                    if (!fetchedEvents.some(event => event.id === extendedEventToAdd.id)) {
                                        repostEvents.push(extendedEventToAdd);
                                        fetchedEvents.push(extendedEventToAdd);
                                        if (callEventReceived) onEventReceived(extendedEvent);
                                    }
                                }
                            }
                        } catch (error) {
                            console.error("Error loading reposted note:", error);
                        }
                    }
                }
            };

            const pendingEvents: Promise<void>[] = [];
            let newLastFetchedTimestamp = Infinity;
            let newDeletedNoteIds = new Set<string>();

            const handleEvent = (event: Event, callEventReceieved: boolean) => {
                if (fetchedEvents.some(e => e.id === event.id)) {
                    return;
                }
                if (fetchedEvents.length >= 10 && !callEventReceieved) {
                    return;
                }
                if (event.kind === 1 && isMachineData(event.content)) {
                    return;
                }
                let extendedEventToAdd: ExtendedEvent = {
                    ...event,
                    deleted: false,
                    repostedEvent: null,
                    repliedEvent: null,
                    rootEvent: null
                };
    
                newLastFetchedTimestamp = Math.min(newLastFetchedTimestamp, event.created_at);
                if (callEventReceieved) {
                    setInitialLoadComplete(true);
                }
                if (event.kind === 1) {
                    pendingEvents.push(handleKind1Event(event, extendedEventToAdd, callEventReceieved));
                } else if (event.kind === 5) {
                    const deletedIds = event.tags
                        .filter(tag => tag[0] === 'e')
                        .map(tag => tag[1]);
                    deletedIds.forEach(id => newDeletedNoteIds.add(id));
                } else if (event.kind === 6) {
                    pendingEvents.push(handleKind6Event(event, extendedEventToAdd, callEventReceieved));
                }
    
                if (!initialEventsReceived && fetchedEvents.length >= 10 && !callEventReceieved) {
                    initialEventsReceived = true;
                    setInitialLoadComplete(true);
                }
            };


        const createSubscription = (authorChunk: string[]) => {
            return new Promise<void>((resolve) => {
                const chunkFilter = { ...filter, authors: authorChunk };
                if (isRecentSubscription) {
                    const sub = pool?.subscribeMany(RELAYS, [chunkFilter], {
                        onevent: (event) => handleEvent(event, true),
                        oneose() {
                            sub?.close();
                            resolve();
                        }
                    });
                } else {
                    const sub = pool?.subscribeManyEose(RELAYS, [chunkFilter], {
                        onevent: (event) => handleEvent(event, false),
                        onclose() {
                            sub?.close();
                            resolve();
                        }
                    });
                }
            });
        };

        await Promise.all(authorChunks.map(createSubscription));
        // Replies and reposts look up the note they refer to, so wait for those too
        await Promise.all(pendingEvents);

        // Batch update states
        setLastFetchedTimestamp(newLastFetchedTimestamp);
        setDeletedNoteIds(prev => new Set([...prev, ...newDeletedNoteIds]));
        setLoading(false);
        setLoadingMore(false);
        setInitialLoadComplete(true);

        return fetchedEvents;
    } catch (error) {
        console.error("Error fetching data: ", error);
        setError("An error occurred while fetching posts. Please try again later.");
        setLoading(false);
        setLoadingMore(false);
    }
};
