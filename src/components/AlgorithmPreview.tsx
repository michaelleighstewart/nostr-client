import React, { useEffect, useRef, useState } from 'react';
import { SimplePool } from 'nostr-tools';
import FeedPlaceholders from './FeedPlaceholders';
import NoteCard from './NoteCard';
import { FeedSource, getFeedSource } from '../utils/algoUtils';
import { AlgorithmSettings } from '../utils/algoStorage';
import { shortNpub } from '../utils/format';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { getFollowing } from '../utils/profileUtils';
import { FIRST_CANDIDATES, ShownNote, fetchActivity, rankWindow, takeNotes } from '../utils/rankedFeed';
import { Engagement, needsEngagement } from '../utils/ranking';
import { useMutes } from '../utils/mutes';
import { useRelaysReady } from '../utils/relayPool';

const NOTES_SHOWN = 8;
const REASONS_SHOWN = 3;
const UPDATE_DELAY = 400;

interface Props {
  algorithm: AlgorithmSettings;
  pool: SimplePool | null;
  pubkey: string;
  nostrExists: boolean | null;
  keyValue: string;
}

/** The top of the feed an algorithm would make, updated as its settings change. */
const AlgorithmPreview: React.FC<Props> = ({ algorithm, pool, pubkey, nostrExists, keyValue }) => {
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
  const { people, byoDegrees, windowHours } = algorithm;
  const settings = JSON.stringify({ ...algorithm, name: '', algoId: '', updatedAt: 0 });
  // Notes by muted people disappear straight away
  const muted = useMutes();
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
  }, [pool, isPoolReady, pubkey, settings, muted]);

  const isLoading = notes === null && !failed;
  return (
    <section aria-label="Preview">
      <h2 className="flex items-baseline gap-2 text-sm font-semibold text-white mb-3">
        Preview
        <span className="text-xs font-normal text-gray-400" role="status">
          {isLoading ? 'Finding notes...' : updating ? 'Updating...' : ''}
        </span>
      </h2>
      {failed && <p className="card p-4 text-sm text-gray-400">Couldn't load a preview. Change a setting to try again.</p>}
      {!failed && notes?.length === 0 && !updating && (
        <p className="card p-4 text-sm text-gray-400">Nothing matches. Try looking further back, including more kinds of note, or hiding less.</p>
      )}
      {isLoading && <FeedPlaceholders />}
      {!failed && (
        <ol className={`compact-media space-y-4 transition-opacity ${updating ? 'opacity-50' : ''}`}>
          {notes?.map(({ note, reasons }) => (
            <li key={note.id}>
              {reasons.length > 0 && <p className="text-xs text-violet-300 mb-1.5 px-1">{reasons.slice(0, REASONS_SHOWN).join(' · ')}</p>}
              <NoteCard
                id={note.id}
                event={note}
                content={note.content}
                user={{
                  name: metadata[note.pubkey]?.name || shortNpub(note.pubkey), image: metadata[note.pubkey]?.picture,
                  pubkey: note.pubkey, nip05: metadata[note.pubkey]?.nip05
                }}
                created_at={note.created_at}
                hashtags={note.tags.filter(tag => tag[0] === 't').map(tag => tag[1])}
                pool={pool}
                nostrExists={nostrExists}
                keyValue={keyValue}
                deleted={false}
                repostedEvent={note.repostedEvent}
                repliedEvent={note.repliedEvent}
                rootEvent={note.rootEvent}
                referencedNoteInput={null}
                connectionInfo={null}
                onUserClick={() => {}}
                isPreview
              />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};

export default AlgorithmPreview;
