import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Network } from 'vis-network';
import { DataSet } from 'vis-data';
import { SimplePool, nip19 } from 'nostr-tools';
import { Link } from 'react-router-dom';
import { ChatBubbleLeftRightIcon, UserIcon } from '@heroicons/react/24/outline';
import { UserPlusIcon, UserMinusIcon } from '@heroicons/react/24/solid';
import Loading from './Loading';
import NewMessageDialog from './NewMessageDialog';
import { buildGraph } from '../utils/followGraph';
import { handleFollowUnfollow } from '../utils/followUtils';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { getFollowedPubkeys, getUserPublicKey } from '../utils/profileUtils';
import { fetchLatest, useRelaysReady } from '../utils/relayPool';

const NODES_PER_LOAD = 10;
const DEFAULT_IMAGE = '/ostrich.png';

const NETWORK_OPTIONS = {
  nodes: {
    shape: 'circularImage',
    brokenImage: DEFAULT_IMAGE,
    borderWidth: 2,
    borderWidthSelected: 4,
    color: { border: '#7c3aed', background: '#1e1e2e', highlight: { border: '#a78bfa', background: '#1e1e2e' } },
    font: { color: 'white' }
  },
  edges: {
    width: 1,
    smooth: false,
    color: { color: 'rgba(255,255,255,0.25)', highlight: '#a78bfa', hover: '#a78bfa' }
  },
  physics: {
    stabilization: { iterations: 200, fit: true },
    barnesHut: { gravitationalConstant: -4000, centralGravity: 0.3, springLength: 120, springConstant: 0.04, damping: 0.3 },
    minVelocity: 0.75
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
  const [root, setRoot] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Follow lists loaded so far, and how many of each to draw
  const [follows, setFollows] = useState<Record<string, string[]>>({});
  const [shown, setShown] = useState<Record<string, number>>({});
  const [metadata, setMetadata] = useState<Record<string, Metadata>>({});
  const [error, setError] = useState<string | null>(null);
  const [changingFollow, setChangingFollow] = useState(false);
  const [modalImage, setModalImage] = useState<string | null>(null);
  const [isMessageDialogOpen, setIsMessageDialogOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const networkRef = useRef<Network | null>(null);
  const nodesRef = useRef(new DataSet<any>());
  const edgesRef = useRef(new DataSet<any>());
  const requestedProfiles = useRef(new Set<string>());

  const loadFollows = async (pubkey: string) => {
    const contacts = await fetchLatest(pool!, { kinds: [3], authors: [pubkey] });
    setFollows(prev => ({ ...prev, [pubkey]: getFollowedPubkeys(contacts).filter(pk => pk !== pubkey) }));
  };

  useEffect(() => {
    if (!pool || !isPoolReady) return;
    let cancelled = false;
    (async () => {
      try {
        const pubkey = await getUserPublicKey(nostrExists ?? false, keyValue);
        await loadFollows(pubkey);
        if (cancelled) return;
        setShown({ [pubkey]: NODES_PER_LOAD });
        setSelected(pubkey);
        setRoot(pubkey);
      } catch (err) {
        console.error('Error loading social graph:', err);
        if (!cancelled) setError("Couldn't load your social graph. Please refresh to try again.");
      }
    })();
    return () => { cancelled = true; };
  }, [pool, isPoolReady, keyValue, nostrExists]);

  const graph = useMemo(
    () => (root ? buildGraph(root, follows, shown) : { nodes: [], edges: [] }),
    [root, follows, shown]);

  const nameOf = (pubkey: string) => metadata[pubkey]?.name || `${nip19.npubEncode(pubkey).slice(0, 10)}...`;
  const imageOf = (pubkey: string) => metadata[pubkey]?.picture || DEFAULT_IMAGE;

  // Load profiles only for people on screen
  useEffect(() => {
    if (!pool) return;
    const wanted = graph.nodes.map(node => node.id).filter(id => !requestedProfiles.current.has(id));
    if (wanted.length === 0) return;
    wanted.forEach(id => requestedProfiles.current.add(id));
    loadMetadata(pool, wanted).then(loaded => setMetadata(prev => ({ ...prev, ...loaded })));
  }, [graph, pool]);

  // Apply only what changed, so the people already on screen stay put
  useEffect(() => {
    if (!root) return;
    const nodes = nodesRef.current;
    const edges = edgesRef.current;
    const nodeIds = new Set(graph.nodes.map(node => node.id));
    const edgeId = (edge: { from: string; to: string }) => `${edge.from}-${edge.to}`;
    const edgeIds = new Set(graph.edges.map(edgeId));
    edges.remove(edges.getIds().filter(id => !edgeIds.has(String(id))));
    nodes.remove(nodes.getIds().filter(id => !nodeIds.has(String(id))));

    const added: any[] = [];
    const changed: any[] = [];
    const positions = networkRef.current?.getPositions() ?? {};
    graph.nodes.forEach(({ id, degree, parent }) => {
      const label = nameOf(id) + (id === root ? ' (You)' : '');
      const image = imageOf(id);
      const size = [30, 20, 14][degree];
      const existing = nodes.get(id);
      if (!existing) {
        // Start new people beside whoever brought them in
        const near = parent ? positions[parent] : undefined;
        const spread = () => (Math.random() - 0.5) * 100;
        added.push({ id, label, image, size, ...(near && { x: near.x + spread(), y: near.y + spread() }) });
      } else if (existing.label !== label || existing.image !== image || existing.size !== size) {
        changed.push({ id, label, image, size });
      }
    });
    nodes.add(added);
    nodes.update(changed);
    edges.add(graph.edges.filter(edge => !edges.get(edgeId(edge))).map(edge => ({ id: edgeId(edge), ...edge })));

  }, [graph, metadata, root]);

  // Zoom to fit as people spread out, unless the user has started moving the view
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const timers = [1500, 4000].map(delay =>
      setTimeout(() => networkRef.current?.fit({ animation: true }), delay));
    const stop = () => timers.forEach(clearTimeout);
    container.addEventListener('pointerdown', stop);
    container.addEventListener('wheel', stop);
    return () => {
      stop();
      container.removeEventListener('pointerdown', stop);
      container.removeEventListener('wheel', stop);
    };
  }, [graph.nodes.length]);

  useEffect(() => {
    if (!root || !containerRef.current) return;
    const network = new Network(containerRef.current, { nodes: nodesRef.current, edges: edgesRef.current }, NETWORK_OPTIONS);
    networkRef.current = network;
    network.on('click', ({ nodes }) => {
      if (nodes.length > 0) setSelected(nodes[0]);
    });
    return () => {
      networkRef.current = null;
      network.destroy();
    };
  }, [root]);

  useEffect(() => {
    if (!selected || !pool || follows[selected]) return;
    loadFollows(selected).catch(err => console.error('Error loading follows:', err));
  }, [selected, pool]);

  if (error) {
    return <div className="card p-8 mt-4 text-center text-red-400 text-sm">{error}</div>;
  }

  if (!root || !selected) {
    return (
      <div className="h-screen flex flex-col items-center justify-center">
        <Loading vCentered={false} />
        <p className="mt-2 text-sm text-gray-500">Loading social graph...</p>
      </div>
    );
  }

  const ownFollows = follows[root] ?? [];
  if (ownFollows.length === 0) {
    return (
      <div className="card p-8 mt-4 text-center">
        <p className="text-sm text-gray-400 mb-4">Follow some people to see your social graph.</p>
        <Link to="/people-to-follow" className="btn-primary inline-block">Find people to follow</Link>
      </div>
    );
  }

  const isFollowing = ownFollows.includes(selected);
  const selectedFollows = follows[selected];
  const shownCount = Math.min(shown[selected] ?? 0, selectedFollows?.length ?? 0);
  const canExpand = selected === root || isFollowing;
  const followedBy = ownFollows.filter(pk => pk !== selected && follows[pk]?.includes(selected));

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

  const setShownCount = (count: number) => setShown(prev => ({ ...prev, [selected]: count }));

  return (
    <div className="pt-4 pb-20 md:pb-8">
      <div ref={containerRef} className="card overflow-hidden" style={{ height: 'min(600px, 65vh)' }} />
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
          {!isFollowing && followedBy.length > 0 && (
            <p className="text-sm text-gray-400 text-center">
              Followed by {followedBy.slice(0, 3).map(nameOf).join(', ')}
              {followedBy.length > 3 && ` and ${followedBy.length - 3} more`}
            </p>
          )}
          <Link
            to={`/profile/${nip19.npubEncode(selected)}`}
            className="btn-primary mt-4 mb-4 flex items-center justify-center"
          >
            <UserIcon className="h-5 w-5 mr-2" />
            View Profile
          </Link>
          {selected !== root && (
            <div className="flex space-x-4">
              <button
                onClick={changeFollow}
                disabled={changingFollow}
                className={`flex items-center justify-center disabled:opacity-50 ${isFollowing
                  ? 'px-4 py-2 bg-red-500 text-white rounded hover:bg-red-600 transition duration-200 font-medium'
                  : 'btn-primary'}`}
              >
                {isFollowing ? <UserMinusIcon className="h-5 w-5 mr-2" /> : <UserPlusIcon className="h-5 w-5 mr-2" />}
                {isFollowing ? 'Unfollow' : 'Follow'}
              </button>
              <button
                onClick={() => setIsMessageDialogOpen(true)}
                className="btn-primary flex items-center justify-center"
              >
                <ChatBubbleLeftRightIcon className="h-5 w-5 mr-2" />
                Message
              </button>
            </div>
          )}
        </div>
        <div className="border border-[var(--color-border)] p-4 rounded-lg my-4">
          <p className="text-sm text-gray-400 text-center">
            {!selectedFollows ? 'Loading who they follow...'
              : canExpand ? `Following ${selectedFollows.length}, showing ${shownCount}`
              : `Following ${selectedFollows.length}. Follow them to explore their connections`}
          </p>
          {canExpand && !!selectedFollows?.length && (
            <div className="flex justify-center space-x-4 mt-4">
              <button
                onClick={() => setShownCount(shownCount + NODES_PER_LOAD)}
                disabled={shownCount === selectedFollows.length}
                className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {shownCount === selectedFollows.length ? 'All shown'
                  : `Show ${Math.min(NODES_PER_LOAD, selectedFollows.length - shownCount)}${shownCount ? ' More' : ''}`}
              </button>
              {shownCount > 0 && (
                <button onClick={() => setShownCount(0)} className="btn-ghost px-6 py-2">Hide</button>
              )}
            </div>
          )}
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
