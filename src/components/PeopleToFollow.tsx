import { SimplePool } from 'nostr-tools';
import { FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { isMachineData } from '../utils/noteUtils';
import { getPublicFeedAuthors } from '../utils/publicFeed';
import { queryFast } from '../utils/relayPool';
import { Follows, useFollows } from '../utils/useFollows';
import { useMutes } from '../utils/mutes';
import PeopleList from './PeopleList';
import { EmptyState, PageHeader, RowPlaceholders } from './ui';

interface PeopleToFollowProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const TOPICS = ['bitcoin', 'nostr', 'art', 'photography', 'music', 'food', 'travel'];
const POSTS_PER_TOPIC = 60;

export default function PeopleToFollow({ keyValue, pool, nostrExists }: PeopleToFollowProps) {
  const [params, setParams] = useSearchParams();
  const topic = params.get('hashtag') ?? '';
  const [text, setText] = useState('');
  const follows = useFollows(pool, nostrExists, keyValue);

  const choose = (event: FormEvent) => {
    event.preventDefault();
    const chosen = text.trim().replace(/^#/, '').toLowerCase();
    if (chosen) setParams({ hashtag: chosen });
    setText('');
  };

  return (
    <div className="page">
      <PageHeader title="Discover" />
      <div className="flex flex-wrap gap-2 mb-3">
        {['', ...new Set([...TOPICS, ...(topic ? [topic] : [])])].map(name => (
          <button
            key={name}
            type="button"
            onClick={() => setParams(name ? { hashtag: name } : {})}
            aria-pressed={topic === name}
            className={`tab ${topic === name ? 'tab-active' : ''}`}
          >
            {name ? `#${name}` : 'Suggested'}
          </button>
        ))}
      </div>
      <form onSubmit={choose} className="flex gap-2 mb-4">
        <input
          value={text}
          onChange={event => setText(event.target.value)}
          placeholder="Another topic"
          aria-label="Another topic"
          className="input-field"
        />
        <button type="submit" className="btn-secondary text-sm">Find</button>
      </form>
      {pool && <Suggestions key={topic} topic={topic} pool={pool} follows={follows} />}
    </div>
  );
}

/** Active people in the public feed, or those posting about a topic. */
function Suggestions({ topic, pool, follows }: { topic: string; pool: SimplePool; follows: Follows }) {
  const [people, setPeople] = useState<string[] | null>(null);
  const [samples, setSamples] = useState<Map<string, string>>();
  // Who was followed at the start, so people don't vanish from the list when followed from it
  const [alreadyFollowed, setAlreadyFollowed] = useState<Set<string> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!topic) {
        const authors = await getPublicFeedAuthors(pool);
        if (!cancelled) setPeople(authors);
        return;
      }
      const posts = (await queryFast(pool, { kinds: [1], '#t': [topic], limit: POSTS_PER_TOPIC }))
        .filter(post => !isMachineData(post.content))
        .sort((a, b) => b.created_at - a.created_at);
      if (cancelled) return;
      setSamples(new Map(posts.map((post): [string, string] => [post.pubkey, post.content]).reverse()));
      setPeople([...new Set(posts.map(post => post.pubkey))]);
    };
    load();
    return () => { cancelled = true; };
  }, [topic, pool]);

  useEffect(() => {
    if (follows.list) setAlreadyFollowed(current => current ?? follows.list);
  }, [follows.list]);

  const muted = useMutes();
  if (!people || !alreadyFollowed) return <RowPlaceholders />;
  const suggestions = people.filter(pubkey => pubkey !== follows.viewer && !muted.has(pubkey) && !alreadyFollowed.has(pubkey));
  return suggestions.length > 0
    ? <PeopleList pubkeys={suggestions} pool={pool} follows={follows} samples={samples} />
    : <EmptyState title={topic ? `Nobody new is posting about #${topic}` : 'No new suggestions'}>Try another topic.</EmptyState>;
}
