import React, { useEffect, useRef, useState } from 'react';
import { SimplePool, nip19 } from 'nostr-tools';
import { Link } from 'react-router-dom';
import { FeedSource, getFeedSource } from '../utils/algoUtils';
import { AlgorithmSettings } from '../utils/algoStorage';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { getFollowing } from '../utils/profileUtils';
import { FIRST_CANDIDATES, ShownNote, fetchActivity, rankWindow, takeNotes } from '../utils/rankedFeed';
import { Engagement, needsEngagement } from '../utils/ranking';
import { useRelaysReady } from '../utils/relayPool';

const NOTES_SHOWN = 8;
const UPDATE_DELAY = 400;

interface Props {
  algorithm: AlgorithmSettings;
  pool: SimplePool | null;
  pubkey: string;
}

const age = (createdAt: number) => {
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - createdAt) / 60));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
};

/** The top of the feed an algorithm would make, updated as its settings change. */
const AlgorithmPreview: React.FC<Props> = ({ algorithm, pool, pubkey }) => {
  const isPoolReady = useRelaysReady(pool);
  const [notes, setNotes] = useState<ShownNote[] | null>(null);
  const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
  const [updating, setUpdating] = useState(true);
  const [failed, setFailed] = useState(false);

  // Kept between changes, so moving a slider re-ranks without asking the relays again
  const following = useRef<Promise<string[]>>();
  const sources = useRef(new Map<string, Promise<FeedSource>>());
  const windows = useRef(new Map<string, ReturnType<typeof fetchActivity>>());
  const engagement = useRef(new Map<string, Engagement>());

  // The name doesn't affect the result
  const { people, byoDegrees, byoPosts, byoReposts, byoReplies, weights, maxPerPerson, windowHours, boost, mute } = algorithm;
  const settings = JSON.stringify({ people, byoDegrees, byoPosts, byoReposts, byoReplies, weights, maxPerPerson, windowHours, boost, mute });
  const sourceKey = people?.length ? people.join() : String(byoDegrees);

  useEffect(() => {
    if (!pool || !isPoolReady) return;
    let cancelled = false;
    setUpdating(true);
    const timer = setTimeout(async () => {
      try {
        following.current ??= getFollowing(pool, true, null, null, () => {}, pubkey);
        const followed = await following.current;
        if (!sources.current.has(sourceKey)) {
          sources.current.set(sourceKey, getFeedSource(pool, algorithm, pubkey, followed));
        }
        const source = await sources.current.get(sourceKey)!;
        const key = `${sourceKey}:${windowHours}:${needsEngagement(algorithm)}`;
        if (!windows.current.has(key)) windows.current.set(key, fetchActivity(pool, algorithm, source.authors, followed));
        const activity = await windows.current.get(key)!;
        if (cancelled) return;

        const ranked = await rankWindow(pool, activity, algorithm, followed, engagement.current, FIRST_CANDIDATES);
        const shown = await takeNotes(pool, ranked, algorithm, NOTES_SHOWN);
        if (cancelled) return;
        setNotes(shown);
        setFailed(false);
        setUpdating(false);
        const people = shown.flatMap(({ note }) => [note.pubkey, note.repostedEvent?.pubkey ?? '']);
        const loaded = await loadMetadata(pool, people);
        if (!cancelled) setMetadata(prev => ({ ...prev, ...loaded }));
      } catch (error) {
        console.error('Error previewing algorithm:', error);
        // Start clean next time rather than reusing a failed request
        following.current = undefined;
        sources.current.clear();
        windows.current.clear();
        if (!cancelled) {
          setFailed(true);
          setUpdating(false);
        }
      }
    }, UPDATE_DELAY);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pool, isPoolReady, pubkey, settings]);

  const nameOf = (pk: string) => metadata[pk]?.name || `${nip19.npubEncode(pk).slice(0, 12)}...`;

  return (
    <div className="mt-10">
      <h2 className="text-lg font-bold mb-3">
        Preview {updating && <span className="text-sm font-normal text-gray-400 ml-2">Updating...</span>}
      </h2>
      {failed && <p className="text-sm text-red-400">Couldn't load a preview. Change a setting to try again.</p>}
      {!failed && notes?.length === 0 && !updating && (
        <p className="text-sm text-gray-400">Nothing matches. Try a longer time window, including more kinds of note, or muting less.</p>
      )}
      <ol className={`space-y-2 transition-opacity ${updating ? 'opacity-50' : ''}`}>
        {notes?.map(({ note, reasons }) => (
          <li key={note.id}>
            <Link to={`/note/${(note.repostedEvent ?? note).id}`} className="card p-3 block">
              <p className="text-sm">
                <span className="font-semibold text-white">{nameOf((note.repostedEvent ?? note).pubkey)}</span>
                <span className="text-gray-500 ml-2">{age(note.created_at)}</span>
                {note.repostedEvent && <span className="text-gray-500 ml-2">Reposted by {nameOf(note.pubkey)}</span>}
              </p>
              <p className="text-sm text-gray-300 line-clamp-2 break-words">{(note.repostedEvent ?? note).content}</p>
              {reasons.length > 0 && <p className="text-xs text-violet-400 mt-1">{reasons.join(' · ')}</p>}
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
};

export default AlgorithmPreview;
