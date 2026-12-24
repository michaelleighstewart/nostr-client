import { Event, SimplePool } from 'nostr-tools';
import { readJson, safeSetItem } from './cachingUtils';
import { RELAYS } from './constants';
import { getFollowedPubkeys } from './profileUtils';

export interface GraphNode {
  id: string;
  /** 0 is the root, 1 is followed by the root, 2 is anyone else */
  degree: number;
  /** The node this one was first reached from */
  parent: string | null;
}

export interface GraphEdge {
  from: string;
  to: string;
}

/**
 * Works out what to draw: starting from the root, each person brings in the
 * first `shown[person]` people they follow. Everyone visible is then linked
 * wherever a loaded follow list says one follows the other.
 */
export function buildGraph(root: string, follows: Record<string, string[]>, shown: Record<string, number>) {
  const direct = new Set(follows[root] ?? []);
  const nodes = new Map<string, GraphNode>([[root, { id: root, degree: 0, parent: null }]]);
  // A Map visits entries added while it is being looped over
  for (const { id } of nodes.values()) {
    for (const target of (follows[id] ?? []).slice(0, shown[id] ?? 0)) {
      if (!nodes.has(target)) nodes.set(target, { id: target, degree: direct.has(target) ? 1 : 2, parent: id });
    }
  }

  const edges: GraphEdge[] = [];
  for (const from of nodes.keys()) {
    for (const to of follows[from] ?? []) {
      if (to !== from && nodes.has(to)) edges.push({ from, to });
    }
  }
  return { nodes: [...nodes.values()], edges };
}

const LISTS_PER_REQUEST = 50;

/**
 * Follow lists are large, so this asks one relay at a time and only for the ones
 * still missing. A list may be slightly old; use fetchLatest where that matters.
 */
async function fetchFollowLists(pool: SimplePool, pubkeys: string[]): Promise<Map<string, string[]>> {
  const newest = new Map<string, Event>();
  for (const relay of RELAYS) {
    const missing = pubkeys.filter(pubkey => !newest.has(pubkey));
    for (let i = 0; i < missing.length; i += LISTS_PER_REQUEST) {
      const authors = missing.slice(i, i + LISTS_PER_REQUEST);
      const events = await pool.querySync([relay], { kinds: [3], authors }).catch(() => []);
      for (const event of events) {
        const existing = newest.get(event.pubkey);
        if (!existing || event.created_at > existing.created_at) newest.set(event.pubkey, event);
      }
    }
  }
  return new Map([...newest].map(([pubkey, event]) => [pubkey, getFollowedPubkeys(event)]));
}

/** Someone followed by people you follow, and one of the people who follows them. */
export interface Connection {
  pubkey: string;
  via: string;
}

const MAX_SOURCES = 150;
const MAX_CONNECTIONS = 500;
const CACHE_EXPIRY = 24 * 60 * 60 * 1000;

/** People most followed by the given lists, leaving out anyone in `exclude`. */
export function rankConnections(lists: Map<string, string[]>, exclude: Set<string>): Connection[] {
  const found = new Map<string, { via: string; count: number }>();
  for (const [via, follows] of lists) {
    for (const pubkey of follows) {
      if (exclude.has(pubkey)) continue;
      const entry = found.get(pubkey);
      if (entry) entry.count++;
      else found.set(pubkey, { via, count: 1 });
    }
  }
  return [...found]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, MAX_CONNECTIONS)
    .map(([pubkey, { via }]) => ({ pubkey, via }));
}

/** Second-degree connections, from the most recent follows. Cached for a day because it is slow to build. */
export async function getSecondDegree(pool: SimplePool, pubkey: string, following: string[]): Promise<Connection[]> {
  const exclude = new Set([pubkey, ...following]);
  const cacheKey = `secondDegree_${pubkey}`;
  const cached = readJson<{ timestamp: number; connections: Connection[] } | null>(cacheKey, null);
  if (cached && Date.now() - cached.timestamp < CACHE_EXPIRY) {
    return cached.connections.filter(c => !exclude.has(c.pubkey) && exclude.has(c.via));
  }

  const sources = following.filter(pk => pk !== pubkey).slice(-MAX_SOURCES);
  const lists = await fetchFollowLists(pool, sources);
  const connections = rankConnections(lists, exclude);
  // Don't hold on to a poor result for a day when the relays were struggling
  if (connections.length > 0 && lists.size >= sources.length / 2) {
    safeSetItem(cacheKey, JSON.stringify({ timestamp: Date.now(), connections }));
  }
  return connections;
}
