import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Network } from 'vis-network';
import { DataSet } from 'vis-data';
import { SimplePool, nip19 } from 'nostr-tools';
import { Link, useNavigate } from 'react-router-dom';
import { ChatBubbleLeftRightIcon, UserIcon } from '@heroicons/react/24/outline';
import { UserPlusIcon, UserMinusIcon } from '@heroicons/react/24/solid';
import ActivityTicker from './ActivityTicker';
import Loading from './Loading';
import NewMessageDialog from './NewMessageDialog';
import { MAX_SOURCES, buildFocusGraph, countFollowers, fetchFollowLists } from '../utils/followGraph';
import { handleFollowUnfollow } from '../utils/followUtils';
import { Interest, loadInterests } from '../utils/interests';
import { Metadata } from '../utils/interfaces';
import { Activity, watchActivity } from '../utils/liveActivity';
import { loadMetadata } from '../utils/metadataLoader';
import { getFollowedPubkeys, getUserPublicKey } from '../utils/profileUtils';
import { fetchLatest, useRelaysReady } from '../utils/relayPool';

const PEOPLE_PER_LOAD = 20;
// Few people share a topic, so look further for them
const INTERESTS_PEOPLE = 60;
const RANKING_TIME_LIMIT = 4000;
const SEARCH_RESULTS = 6;
const DEFAULT_IMAGE = '/ostrich.png';
const MORE_ID = 'more';
const TOPIC_PREFIX = 'topic:';

const COLORS = { border: '#7c3aed', picked: '#f59e0b', selected: '#a78bfa', background: '#1e1e2e' };

const ACTIVITY_COLORS: Record<Activity['kind'], string> = {
  post: '#38bdf8', reply: '#a78bfa', repost: '#34d399', like: '#f472b6', zap: '#fbbf24'
};
const ACTIVITIES_KEPT = 20;
const REPLAY_HOURS = 24;
const FLASH_MS = 2500;

/** Something that just happened, lit up on the graph while it fades */
interface Flash {
  from: string;
  to: string | null;
  color: string;
  start: number;
}

const NETWORK_OPTIONS = {
  nodes: {
    shape: 'circularImage',
    brokenImage: DEFAULT_IMAGE,
    borderWidth: 2,
    borderWidthSelected: 4,
    font: { color: 'white' }
  },
  edges: { smooth: false },
  physics: {
    stabilization: { iterations: 200, fit: true },
    barnesHut: { gravitationalConstant: -4000, centralGravity: 0.3, springLength: 140, springConstant: 0.04, damping: 0.5, avoidOverlap: 0.2 },
    minVelocity: 2
  },
  interaction: { hover: true }
};

interface SocialGraphProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const SocialGraph: React.FC<SocialGraphProps> = ({ keyValue, pool, nostrExists }) => {
  const isPoolReady = useRelaysReady(pool);
  const navigate = useNavigate();
  const [root, setRoot] = useState<string | null>(null);
  // Who the user went through to get here. The last one is at the centre of the graph.
  const [trail, setTrail] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [follows, setFollows] = useState<Record<string, string[]>>({});
  // For each person explored, how many of their follows follow each other person
  const [connectedness, setConnectedness] = useState<Record<string, Map<string, number>>>({});
  const [limits, setLimits] = useState<Record<string, number>>({});
  // People found through search, shown even if they are past the limit
  const [pinned, setPinned] = useState<Record<string, string[]>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [showInterests, setShowInterests] = useState(false);
  const [interests, setInterests] = useState<Interest[] | null>(null);
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [showActivity, setShowActivity] = useState(true);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
  const [error, setError] = useState<string | null>(null);
  const [changingFollow, setChangingFollow] = useState(false);
  const [modalImage, setModalImage] = useState<string | null>(null);
  const [isMessageDialogOpen, setIsMessageDialogOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const networkRef = useRef<Network | null>(null);
  const nodesRef = useRef(new DataSet<any>());
  const edgesRef = useRef(new DataSet<any>());
  const flashesRef = useRef<Flash[]>([]);
  // Off once the user has moved the view themself
  const autoFitRef = useRef(true);
  // People whose last day has been replayed, so coming back to them doesn't repeat it
  const replayedRef = useRef(new Set<string>());
  const requestedProfiles = useRef(new Set<string>());

  const focus = trail[trail.length - 1] ?? null;

  const loadFollows = async (pubkey: string): Promise<string[]> => {
    const contacts = await fetchLatest(pool!, { kinds: [3], authors: [pubkey] });
    const list = getFollowedPubkeys(contacts).filter(pk => pk !== pubkey);
    setFollows(prev => ({ ...prev, [pubkey]: list }));
    return list;
  };

  const loadProfiles = (pubkeys: string[]) => {
    const wanted = pubkeys.filter(id => !requestedProfiles.current.has(id));
    if (!pool || wanted.length === 0) return;
    wanted.forEach(id => requestedProfiles.current.add(id));
    loadMetadata(pool, wanted).then(loaded => setMetadata(prev => ({ ...prev, ...loaded })));
  };

  useEffect(() => {
    if (!pool || !isPoolReady) return;
    let cancelled = false;
    getUserPublicKey(nostrExists ?? false, keyValue)
      .then(pubkey => {
        if (cancelled) return;
        setRoot(pubkey);
        setTrail([pubkey]);
        setSelected(pubkey);
      })
      .catch(err => {
        console.error('Error loading social graph:', err);
        if (!cancelled) setError("Couldn't load your social graph. Please refresh to try again.");
      });
    return () => { cancelled = true; };
  }, [pool, isPoolReady, keyValue, nostrExists]);

  // Load the person at the centre, then work out which of their follows matter most
  useEffect(() => {
    if (!pool || !focus || connectedness[focus]) return;
    (async () => {
      const list = follows[focus] ?? await loadFollows(focus);
      const lists = await fetchFollowLists(pool, list.slice(-MAX_SOURCES), RANKING_TIME_LIMIT);
      setFollows(prev => ({ ...Object.fromEntries(lists), ...prev }));
      setConnectedness(prev => ({ ...prev, [focus]: countFollowers(lists.values()) }));
    })().catch(err => {
      console.error('Error loading follows:', err);
      if (!follows[focus] && focus === root) setError("Couldn't load your social graph. Please refresh to try again.");
      setConnectedness(prev => ({ ...prev, [focus]: new Map() }));
    });
  }, [focus, pool]);

  useEffect(() => {
    if (!selected || !pool || follows[selected] || selected === focus) return;
    loadFollows(selected).catch(err => console.error('Error loading follows:', err));
  }, [selected, pool]);

  const isRanked = !!focus && !!connectedness[focus];

  /** Everyone the centre follows, best connected first */
  const focusFollows = focus ? follows[focus] : undefined;
  const counts = focus ? connectedness[focus] : undefined;
  // Only these two, or loading someone else's follows would restart everything below
  const everyone = useMemo(() => (
    focusFollows && counts ? [...focusFollows].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0)) : []
  ), [focusFollows, counts]);

  const limit = Math.max((focus && limits[focus]) || PEOPLE_PER_LOAD, showInterests ? INTERESTS_PEOPLE : 0);
  const candidates = useMemo(() => (
    focus ? [...new Set([...everyone.slice(0, limit), ...pinned[focus] ?? []])] : []
  ), [focus, everyone, limit, pinned]);

  // Group people by what they post about
  useEffect(() => {
    if (!showInterests || !pool || candidates.length === 0) return;
    let cancelled = false;
    setInterests(null);
    setSelectedTopic(null);
    loadInterests(pool, candidates).then(found => { if (!cancelled) setInterests(found); });
    return () => { cancelled = true; };
  }, [showInterests, candidates, pool]);

  const topics = useMemo(() => {
    const known = new Set(candidates);
    // The previous person's topics can still be here while the next ones load
    return showInterests ? (interests ?? []).filter(({ people: fans }) => fans.every(pk => known.has(pk))) : [];
  }, [showInterests, interests, candidates]);

  /** Who to draw: with interests on, only people who share one */
  const people = useMemo(() => {
    if (topics.length > 0) return [...new Set(topics.flatMap(t => t.people))];
    return showInterests ? candidates.slice(0, PEOPLE_PER_LOAD) : candidates;
  }, [topics, candidates, showInterests]);
  const topic = topics.find(t => t.topic === selectedTopic);

  const hiddenCount = everyone.length - people.length;
  const edges = useMemo(() => {
    if (!focus) return [];
    if (topics.length === 0) return buildFocusGraph(focus, people, selected, follows);
    return [
      ...topics.map(t => ({ from: focus, to: TOPIC_PREFIX + t.topic, isCross: false })),
      ...topics.flatMap(t => t.people.map(to => ({ from: TOPIC_PREFIX + t.topic, to, isCross: false }))),
    ];
  }, [focus, people, selected, follows, topics]);

  const nameOf = (pubkey: string) => metadata[pubkey]?.name || `${nip19.npubEncode(pubkey).slice(0, 10)}...`;
  const imageOf = (pubkey: string) => metadata[pubkey]?.picture || DEFAULT_IMAGE;

  const goTo = (pubkey: string) => {
    setTrail(prev => (prev.includes(pubkey) ? prev.slice(0, prev.indexOf(pubkey) + 1) : [...prev, pubkey]));
    setSelected(pubkey);
    setSearch('');
  };

  const showMore = () => {
    if (focus) setLimits(prev => ({ ...prev, [focus]: limit + PEOPLE_PER_LOAD }));
  };

  useEffect(() => {
    if (focus) loadProfiles([...trail, ...people, ...(selected ? [selected] : [])]);
  }, [trail, people, selected, pool]);

  // Apply only what changed, so the people already on screen stay put
  useEffect(() => {
    if (!focus) return;
    const nodes = nodesRef.current;
    const wanted = new Map<string, any>();
    const addPerson = (id: string, size: number) => {
      const border = picked.includes(id) ? COLORS.picked : COLORS.border;
      wanted.set(id, {
        id, size,
        label: nameOf(id) + (id === root ? ' (You)' : ''),
        image: imageOf(id),
        color: { border, background: COLORS.background, highlight: { border: picked.includes(id) ? COLORS.picked : COLORS.selected, background: COLORS.background } },
      });
    };
    addPerson(focus, 32);
    people.forEach(id => addPerson(id, 20));
    topics.forEach(t => {
      const isActive = t.topic === selectedTopic;
      wanted.set(TOPIC_PREFIX + t.topic, {
        id: TOPIC_PREFIX + t.topic, label: `${t.label}\n${t.people.length}`, shape: 'circle', image: undefined, size: 20, mass: 4,
        // A circle grows to fit its text, so the font sets the size of the bubble
        font: { color: 'white', size: 12 + Math.min(t.people.length, 10) },
        color: { border: isActive ? COLORS.picked : '#0d9488', background: '#134e4a', highlight: { border: COLORS.picked, background: '#134e4a' } },
      });
    });
    if (hiddenCount > 0) {
      wanted.set(MORE_ID, {
        id: MORE_ID, label: `+${hiddenCount} more`, shape: 'circle', image: undefined, size: 20,
        color: { border: COLORS.border, background: '#2e1065' },
      });
    }

    nodes.remove(nodes.getIds().filter(id => !wanted.has(String(id))));
    const centre = networkRef.current?.getPositions()[focus] ?? { x: 0, y: 0 };
    const changes = [...wanted.values()].flatMap((node, i) => {
      const existing = nodes.get(node.id as string);
      if (!existing) {
        // Start people evenly around the centre, so the layout has little left to do
        const angle = (2 * Math.PI * i) / wanted.size;
        const distance = node.id === focus ? 0 : i % 2 ? 170 : 260;
        return [{ ...node, x: centre.x + Math.cos(angle) * distance, y: centre.y + Math.sin(angle) * distance }];
      }
      const isSame = existing.label === node.label && existing.image === node.image
        && existing.size === node.size && existing.color.border === node.color.border;
      return isSame ? [] : [node];
    });
    nodes.update(changes);
  }, [focus, people, hiddenCount, metadata, picked, root, topics, selectedTopic]);

  useEffect(() => {
    if (!focus) return;
    const wanted = new Map(edges.map(edge => [`${edge.from}-${edge.to}`, {
      id: `${edge.from}-${edge.to}`, from: edge.from, to: edge.to,
      width: edge.isCross ? 2 : 1,
      // Links between people shouldn't pull the layout around as the selection changes
      physics: !edge.isCross,
      length: edge.from.startsWith(TOPIC_PREFIX) ? 70 : edge.to.startsWith(TOPIC_PREFIX) ? 220 : 140,
      color: { color: edge.isCross ? COLORS.selected : edge.from.startsWith(TOPIC_PREFIX) ? '#0d9488' : 'rgba(255,255,255,0.2)', highlight: COLORS.selected, hover: COLORS.selected },
    }]));
    if (hiddenCount > 0) {
      wanted.set(MORE_ID, {
        id: MORE_ID, from: focus, to: MORE_ID, width: 1, physics: true, length: 140,
        color: { color: 'rgba(255,255,255,0.2)', highlight: COLORS.selected, hover: COLORS.selected }
      });
    }
    const current = edgesRef.current;
    current.remove(current.getIds().filter(id => !wanted.has(String(id))));
    current.update([...wanted.values()].filter(edge => current.get(edge.id)?.width !== edge.width));
  }, [focus, edges, hiddenCount]);

  // Light up what the people on screen are doing, starting with the last day
  useEffect(() => {
    if (!showActivity || !pool || !focus || !isRanked) return;
    const shown = new Set([focus, ...people]);
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const animate = () => {
      const now = performance.now();
      flashesRef.current = flashesRef.current.filter(flash => now - flash.start < FLASH_MS);
      networkRef.current?.redraw();
      frame = flashesRef.current.length > 0 ? requestAnimationFrame(animate) : 0;
    };
    let stop = () => {};
    // Wait for the group to settle, since each change starts a new subscription
    const timer = setTimeout(() => {
      const replayHours = replayedRef.current.has(focus) ? 0 : REPLAY_HOURS;
      replayedRef.current.add(focus);
      stop = watchActivity(pool, [...shown], activity => {
        setActivities(prev => [activity, ...prev].slice(0, ACTIVITIES_KEPT));
        loadProfiles([activity.from, ...(activity.to ? [activity.to] : [])]);
        if (reduceMotion) return;
        flashesRef.current.push({
          from: activity.from,
          to: activity.to && shown.has(activity.to) ? activity.to : null,
          color: ACTIVITY_COLORS[activity.kind],
          start: performance.now()
        });
        frame ||= requestAnimationFrame(animate);
      }, replayHours);
    }, 1500);
    return () => {
      clearTimeout(timer);
      stop();
      cancelAnimationFrame(frame);
      flashesRef.current = [];
      setActivities([]);
    };
  }, [showActivity, pool, focus, isRanked, people]);

  // Zoom to fit as people spread out, unless the user has started moving the view
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const timers = [300, 1500, 3500, 6000, 9000].map(delay =>
      setTimeout(() => networkRef.current?.fit({ animation: true }), delay));
    autoFitRef.current = true;
    const stop = () => {
      autoFitRef.current = false;
      timers.forEach(clearTimeout);
    };
    container.addEventListener('pointerdown', stop);
    container.addEventListener('wheel', stop);
    return () => {
      stop();
      container.removeEventListener('pointerdown', stop);
      container.removeEventListener('wheel', stop);
    };
  }, [focus, people.length, topics]);

  // The network outlives renders, so its handlers go through a ref to stay current
  const handlers = useRef({ goTo, showMore });
  handlers.current = { goTo, showMore };

  const hasPeople = isRanked && everyone.length > 0;
  // Known before it's worked out who matters most, so an empty graph is never drawn first
  const isRootKnown = !!root && !!follows[root];
  const isEmptyRoot = isRootKnown && follows[root!].length === 0;

  useEffect(() => {
    if (!isRootKnown || isEmptyRoot || !containerRef.current) return;
    const network = new Network(containerRef.current, { nodes: nodesRef.current, edges: edgesRef.current }, NETWORK_OPTIONS);
    networkRef.current = network;
    // Drawn over the graph rather than added to it, so nobody gets moved around
    network.on('afterDrawing', (canvas: CanvasRenderingContext2D) => {
      const ids = [...new Set(flashesRef.current.flatMap(({ from, to }) => (to ? [from, to] : [from])))]
        .filter(id => nodesRef.current.get(id));
      if (ids.length === 0) return;
      const positions = network.getPositions(ids);
      canvas.save();
      for (const { from, to, color, start } of flashesRef.current) {
        const age = Math.min(1, (performance.now() - start) / FLASH_MS);
        const source = positions[from];
        const target = to ? positions[to] : undefined;
        if (!source) continue;
        canvas.globalAlpha = 1 - age;
        canvas.strokeStyle = canvas.fillStyle = canvas.shadowColor = color;
        canvas.shadowBlur = 15;
        canvas.lineWidth = 4;
        canvas.beginPath();
        canvas.arc(source.x, source.y, 24 + age * 16, 0, 2 * Math.PI);
        canvas.stroke();
        if (!target) continue;
        canvas.beginPath();
        canvas.moveTo(source.x, source.y);
        canvas.lineTo(target.x, target.y);
        canvas.stroke();
        // A spark that travels to the person being responded to
        const progress = Math.min(1, age * 2);
        canvas.beginPath();
        canvas.arc(source.x + (target.x - source.x) * progress, source.y + (target.y - source.y) * progress, 7, 0, 2 * Math.PI);
        canvas.fill();
      }
      canvas.restore();
    });
    network.on('stabilized', () => { if (autoFitRef.current) network.fit({ animation: true }); });
    const onPress = ({ nodes }: { nodes: string[] }) => {
      if (nodes.length === 0) return;
      const id = nodes[0];
      if (id === MORE_ID) {
        network.unselectAll();
        handlers.current.showMore();
      } else if (id.startsWith(TOPIC_PREFIX)) {
        setSelectedTopic(id.slice(TOPIC_PREFIX.length));
      } else {
        setSelected(id);
      }
    };
    network.on('click', onPress);
    // A slightly slow click counts as a hold instead
    network.on('hold', onPress);
    network.on('doubleClick', ({ nodes }) => {
      if (nodes.length > 0 && nodes[0] !== MORE_ID && !String(nodes[0]).startsWith(TOPIC_PREFIX)) handlers.current.goTo(nodes[0]);
    });
    return () => {
      networkRef.current = null;
      network.destroy();
    };
  }, [root, isRootKnown, isEmptyRoot]);

  if (error) {
    return <div className="card p-8 mt-4 text-center text-red-400 text-sm">{error}</div>;
  }

  if (!isRootKnown || !focus || !selected) {
    return (
      <div className="h-[60vh] flex flex-col items-center justify-center">
        <Loading vCentered={false} />
        <p className="mt-2 text-sm text-gray-500">Loading social graph...</p>
      </div>
    );
  }

  if (isEmptyRoot) {
    return (
      <div className="card p-8 mt-4 text-center">
        <p className="text-sm text-gray-400 mb-4">Follow some people to see your social graph.</p>
        <Link to="/people-to-follow" className="btn-primary inline-block">Find people to follow</Link>
      </div>
    );
  }

  const ownFollows = follows[root] ?? [];
  const isFollowing = ownFollows.includes(selected);
  const isPicked = picked.includes(selected);
  const followedBy = ownFollows.filter(pk => pk !== selected && follows[pk]?.includes(selected));
  const query = search.trim().toLowerCase();
  const matches = query
    ? everyone.filter(pk => metadata[pk]?.name?.toLowerCase().includes(query)).slice(0, SEARCH_RESULTS)
    : [];

  const changeFollow = async () => {
    setChangingFollow(true);
    const success = await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, selected, isFollowing, ownFollows);
    if (success) {
      setFollows(prev => ({
        ...prev,
        [root]: isFollowing ? prev[root].filter(pk => pk !== selected) : [...prev[root], selected]
      }));
    }
    setChangingFollow(false);
  };

  return (
    <div className="page">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <nav aria-label="People you came through" className="flex flex-wrap items-center gap-1 text-sm">
          {trail.map((pubkey, i) => (
            <React.Fragment key={pubkey}>
              {i > 0 && <span className="text-gray-500">/</span>}
              <button
                onClick={() => goTo(pubkey)}
                className={i === trail.length - 1 ? 'text-white font-semibold' : 'text-violet-400 hover:text-violet-300'}
              >
                {pubkey === root ? 'You' : nameOf(pubkey)}
              </button>
            </React.Fragment>
          ))}
        </nav>
        {hasPeople && (
          <div className="relative w-full sm:w-56">
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              onFocus={() => loadProfiles(everyone)}
              placeholder={`Search ${everyone.length} people`}
              aria-label="Search the people they follow"
              className="input-field text-sm"
            />
            {query && (
              <ul className="card absolute z-10 mt-1 w-full p-1">
                {matches.map(pubkey => (
                  <li key={pubkey}>
                    <button
                      className="w-full text-left px-3 py-2 text-sm rounded hover:bg-white/5 truncate"
                      onClick={() => {
                        setPinned(prev => ({ ...prev, [focus]: [...prev[focus] ?? [], pubkey] }));
                        setSelected(pubkey);
                        setSearch('');
                      }}
                    >
                      {nameOf(pubkey)}
                    </button>
                  </li>
                ))}
                {matches.length === 0 && <li className="px-3 py-2 text-sm text-gray-400">Nobody by that name</li>}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="relative">
        <div ref={containerRef} className="card overflow-hidden" style={{ height: 'min(600px, 65vh)' }} />
        {!hasPeople && (
          <p className="absolute bottom-4 inset-x-0 text-center text-sm text-gray-400 pointer-events-none">
            {isRanked ? `${nameOf(focus)} doesn't follow anyone` : 'Finding the best connected people...'}
          </p>
        )}
      </div>

      {hasPeople && (
        <div className="flex flex-wrap items-center gap-3 mt-3 text-sm">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={showInterests} onChange={e => setShowInterests(e.target.checked)} />
            Shared interests
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={showActivity} onChange={e => setShowActivity(e.target.checked)} />
            Activity
          </label>
          {showInterests && !interests && <span className="text-gray-400">Reading what they post about...</span>}
          {showInterests && interests?.length === 0 && <span className="text-gray-400">No shared interests found</span>}
          {topics.map(t => (
            <button
              key={t.topic}
              onClick={() => setSelectedTopic(t.topic === selectedTopic ? null : t.topic)}
              aria-pressed={t.topic === selectedTopic}
              className={`px-3 py-1 rounded-full border text-white ${t.topic === selectedTopic ? 'border-amber-500' : 'border-teal-600'} bg-teal-900`}
            >
              {t.label} {t.people.length}
            </button>
          ))}
          {topic && (
            <button
              className="btn-secondary px-3 py-1"
              onClick={() => setPicked(prev => [...new Set([...prev, ...topic.people])])}
            >
              Pick these {topic.people.length} people
            </button>
          )}
        </div>
      )}

      {hasPeople && (
        <div className="flex flex-wrap items-center gap-3 mt-3 text-sm">
          <span className="text-gray-400">{picked.length === 0 ? 'Pick people to build an algorithm from' : `${picked.length} picked`}</span>
          <button
            className="btn-ghost px-3 py-1"
            onClick={() => setPicked(prev => [...new Set([...prev, ...people])])}
          >
            Pick everyone shown
          </button>
          {picked.length > 0 && (
            <>
              <button className="btn-ghost px-3 py-1" onClick={() => setPicked([])}>Clear</button>
              <button
                className="btn-primary px-3 py-1 text-sm"
                onClick={() => navigate('/byo-algorithm', { state: { people: picked, name: topic?.label } })}
              >
                Build algorithm
              </button>
            </>
          )}
        </div>
      )}

      {showActivity && activities.length > 0 && (
        <div className="card mt-4 p-4">
          <h3 className="text-sm font-semibold mb-2">Last 24 hours and live</h3>
          <ActivityTicker activities={activities} nameOf={nameOf} onSelect={setSelected} />
        </div>
      )}

      <div className="card mt-4 p-4">
        <div className="py-4 flex flex-col items-center">
          <h3 className="text-xl font-bold mb-2 text-center">{nameOf(selected)}{selected === root && ' (You)'}</h3>
          <img
            src={imageOf(selected)}
            alt={nameOf(selected)}
            className="w-[64px] h-[64px] rounded-full object-cover mb-2 cursor-pointer"
            onClick={() => setModalImage(imageOf(selected))}
            onError={e => { if (!e.currentTarget.src.endsWith(DEFAULT_IMAGE)) e.currentTarget.src = DEFAULT_IMAGE; }}
          />
          <p className="text-sm text-gray-400 text-center">
            {follows[selected] ? `Follows ${follows[selected].length} people` : 'Loading who they follow...'}
          </p>
          {selected !== root && followedBy.length > 0 && (
            <p className="text-sm text-gray-400 text-center">
              Followed by {followedBy.slice(0, 3).map(nameOf).join(', ')}
              {followedBy.length > 3 && ` and ${followedBy.length - 3} more`} you follow
            </p>
          )}
          <div className="flex flex-wrap justify-center gap-3 mt-4">
            {selected !== focus && (
              <button className="btn-primary" onClick={() => goTo(selected)}>Explore their network</button>
            )}
            <button
              className="btn-secondary"
              onClick={() => setPicked(prev => (isPicked ? prev.filter(pk => pk !== selected) : [...prev, selected]))}
            >
              {isPicked ? 'Remove from picked' : 'Pick for algorithm'}
            </button>
            <Link to={`/profile/${nip19.npubEncode(selected)}`} className="btn-secondary flex items-center">
              <UserIcon className="h-5 w-5 mr-2" />
              View Profile
            </Link>
            {selected !== root && (
              <>
                <button
                  onClick={changeFollow}
                  disabled={changingFollow || !follows[root]}
                  className={`flex items-center justify-center disabled:opacity-50 ${isFollowing
                    ? 'px-4 py-2 bg-red-500 text-white rounded hover:bg-red-600 transition duration-200 font-medium'
                    : 'btn-primary'}`}
                >
                  {isFollowing ? <UserMinusIcon className="h-5 w-5 mr-2" /> : <UserPlusIcon className="h-5 w-5 mr-2" />}
                  {isFollowing ? 'Unfollow' : 'Follow'}
                </button>
                <button onClick={() => setIsMessageDialogOpen(true)} className="btn-secondary flex items-center">
                  <ChatBubbleLeftRightIcon className="h-5 w-5 mr-2" />
                  Message
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      {modalImage && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={() => setModalImage(null)}>
          <img src={modalImage} alt="Enlarged profile" className="max-w-full max-h-full object-contain" />
        </div>
      )}
      <NewMessageDialog
        isOpen={isMessageDialogOpen}
        onClose={() => setIsMessageDialogOpen(false)}
        initialRecipientNpub={selected}
        pool={pool}
        keyValue={keyValue}
        nostrExists={nostrExists}
      />
    </div>
  );
};

export default SocialGraph;
