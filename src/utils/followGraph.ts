import { Event, SimplePool } from 'nostr-tools';
import { readJson, safeSetItem } from './cachingUtils';
import { RELAYS } from './constants';
import { getFollowedPubkeys } from './profileUtils';

export interface GraphEdge {
  from: string;
  to: string;
  /** Between two people around the centre, rather than from the centre itself */
  isCross: boolean;
}

/**
 * Drawing every link between everyone soon buries the graph in lines, so this
 * links the centre to each person, plus only the selected person's own links.
 */
export function buildFocusGraph(
  focus: string, people: string[], selected: string | null, follows: Record<string, string[]>
): GraphEdge[] {
  const edges: GraphEdge[] = people.map(to => ({ from: focus, to, isCross: false }));
  if (!selected || selected === focus || !people.includes(selected)) return edges;
  const theirs = new Set(follows[selected] ?? []);
  for (const other of people) {
    if (other === selected) continue;
    if (theirs.has(other)) edges.push({ from: selected, to: other, isCross: true });
    else if (follows[other]?.includes(selected)) edges.push({ from: other, to: selected, isCross: true });
  }
  return edges;
}

/** How many of the given follow lists each person appears in. */
export function countFollowers(lists: Iterable<string[]>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const list of lists) {
    for (const pubkey of list) counts.set(pubkey, (counts.get(pubkey) ?? 0) + 1);
  }
  return counts;
}

const LISTS_PER_REQUEST = 50;

/**
 * Follow lists are large, so this asks one relay at a time and only for the ones
 * still missing. A list may be slightly old; use fetchLatest where that matters.
 * With a time limit it settles for the relays it got through.
 */
export async function fetchFollowLists(
  pool: SimplePool, pubkeys: string[], timeLimit = Infinity
): Promise<Map<string, string[]>> {
  const started = Date.now();
  const newest = new Map<string, Event>();
  for (const relay of RELAYS) {
    if (Date.now() - started > timeLimit) break;
    const missing = pubkeys.filter(pubkey => !newest.has(pubkey));
    const chunks: string[][] = [];
    for (let i = 0; i < missing.length; i += LISTS_PER_REQUEST) chunks.push(missing.slice(i, i + LISTS_PER_REQUEST));
    const results = await Promise.all(chunks.map(authors =>
      pool.querySync([relay], { kinds: [3], authors }).catch(() => [])));
    for (const event of results.flat()) {
      const existing = newest.get(event.pubkey);
      if (!existing || event.created_at > existing.created_at) newest.set(event.pubkey, event);
    }
  }
  return new Map([...newest].map(([pubkey, event]) => [pubkey, getFollowedPubkeys(event)]));
}

/** Someone followed by people you follow, and one of the people who follows them. */
export interface Connection {
  pubkey: string;
  via: string;
}

export const MAX_SOURCES = 150;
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
