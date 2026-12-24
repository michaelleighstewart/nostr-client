import { SimplePool } from 'nostr-tools';
import { AlgorithmSettings, SyncState, getAlgorithms, getSyncState, parseSettings, setAlgorithms } from './algoStorage';
import { RELAYS } from './constants';
import { decryptFromSelf, encryptToSelf } from './messageUtils';
import { countConnectedRelays, fetchLatest, publishEvent, signEvent } from './relayPool';

export interface Account {
  pool: SimplePool;
  pubkey: string;
  nostrExists: boolean | null;
  keyValue: string;
}

/** App data (NIP-78): one event per name, which each new version replaces */
export const APP_DATA_KIND = 30078;
const LIST_NAME = 'ghostcopywrite:algorithms';
const VERSION = 1;
const MAX_DELETED = 200;

export interface AlgorithmList {
  algorithms: AlgorithmSettings[];
  deleted: Record<string, number>;
}

/** Combines two copies. For each algorithm the latest change wins, including deleting it. */
export function mergeLists(local: AlgorithmList, remote: AlgorithmList): AlgorithmList {
  const deleted = { ...local.deleted };
  Object.entries(remote.deleted).forEach(([id, at]) => { deleted[id] = Math.max(at, deleted[id] ?? 0); });

  const newest = new Map(local.algorithms.map(a => [a.algoId, a]));
  remote.algorithms.forEach(a => {
    const mine = newest.get(a.algoId);
    if (!mine || (a.updatedAt ?? 0) >= (mine.updatedAt ?? 0)) newest.set(a.algoId, a);
  });
  return {
    algorithms: [...newest.values()].filter(a => !(deleted[a.algoId] >= (a.updatedAt ?? 0))),
    deleted: Object.fromEntries(Object.entries(deleted).sort((a, b) => b[1] - a[1]).slice(0, MAX_DELETED))
  };
}

/** Identifies which version of each algorithm a list has, whatever order they're in. */
const fingerprint = ({ algorithms, deleted }: AlgorithmList) => JSON.stringify([
  algorithms.map(a => `${a.algoId}:${a.updatedAt ?? 0}`).sort(),
  Object.entries(deleted).map(([id, at]) => `${id}:${at}`).sort()
]);

function parseList(text: string): AlgorithmList {
  const { version, algorithms, deleted } = JSON.parse(text);
  // Replacing something this version can't read would lose it
  if (version !== VERSION || !Array.isArray(algorithms)) throw new Error('Unknown format');
  return {
    algorithms: algorithms.flatMap(raw => {
      // Names weren't always required, and dropping the algorithm would delete it
      const settings = parseSettings({ ...raw, name: raw?.name?.trim() || 'Unnamed Algorithm' });
      if (!settings || typeof raw.algoId !== 'string') return [];
      return [{ ...settings, algoId: raw.algoId, updatedAt: Number(raw.updatedAt) || 0 }];
    }),
    deleted: Object.fromEntries(Object.entries(deleted ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
  };
}

const readLocal = (pubkey: string): AlgorithmList & { state: SyncState } => {
  const state = getSyncState(pubkey);
  return { algorithms: getAlgorithms(pubkey), deleted: state.deleted, state };
};

/** Brings in changes made on other devices. */
async function pull({ pool, pubkey, nostrExists, keyValue }: Account): Promise<void> {
  const remote = await fetchLatest(pool, { kinds: [APP_DATA_KIND], authors: [pubkey], '#d': [LIST_NAME] });
  const { eventId, createdAt = 0 } = getSyncState(pubkey);
  // Only decrypt something new, since an extension can ask the user each time
  if (!remote || remote.id === eventId || remote.created_at < createdAt) return;

  const list = parseList(await decryptFromSelf(pubkey, remote.content, nostrExists, keyValue));
  // Read after decrypting, which can wait on the user while they change something else
  const merged = mergeLists(readLocal(pubkey), list);
  setAlgorithms(pubkey, merged.algorithms, {
    eventId: remote.id,
    createdAt: remote.created_at,
    deleted: merged.deleted,
    pending: fingerprint(merged) !== fingerprint(list)
  });
}

async function push({ pool, pubkey, nostrExists, keyValue }: Account): Promise<void> {
  const { algorithms, deleted, state } = readLocal(pubkey);
  if (!state.pending) return;
  // The first time here, "nothing found" has to mean there is nothing, not that relays are down
  if (!state.eventId && await countConnectedRelays(pool) <= RELAYS.length / 2) {
    throw new Error("Couldn't check for algorithms already on the account");
  }

  const content = await encryptToSelf(pubkey, JSON.stringify({ version: VERSION, algorithms, deleted }), nostrExists, keyValue);
  const event = await signEvent({
    kind: APP_DATA_KIND,
    created_at: Math.max(Math.floor(Date.now() / 1000), (state.createdAt ?? 0) + 1),
    tags: [['d', LIST_NAME]],
    content
  }, nostrExists, keyValue);
  if (event.pubkey !== pubkey) throw new Error('The extension switched to another account');
  await publishEvent(pool, event);

  const now = readLocal(pubkey);
  setAlgorithms(pubkey, now.algorithms, {
    ...now.state,
    eventId: event.id,
    createdAt: event.created_at,
    pending: fingerprint(now) !== fingerprint({ algorithms, deleted })
  });
}

// One at a time, so two quick saves can't overwrite each other
let queue: Promise<unknown> = Promise.resolve();
function enqueue(task: () => Promise<void>): Promise<void> {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

/** Brings this browser and the user's Nostr account up to date with each other. Throws if it can't. */
export const syncAlgorithms = (account: Account) => enqueue(async () => {
  await pull(account);
  await push(account);
});

// Accounts whose copy couldn't be read, so each page doesn't ask the user again
const unreadable = new Set<string>();

/** Brings in changes from other devices without publishing anything. Never throws. */
export const pullAlgorithms = (account: Account) => enqueue(async () => {
  if (unreadable.has(account.pubkey)) return;
  try {
    await pull(account);
  } catch (error) {
    unreadable.add(account.pubkey);
    console.warn("Couldn't load algorithms from the Nostr account:", error);
  }
});
