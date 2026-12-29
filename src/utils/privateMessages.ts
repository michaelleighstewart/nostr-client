import { Event, SimplePool, finalizeEvent, generateSecretKey, getEventHash, nip44 } from 'nostr-tools';
import { useSyncExternalStore } from 'react';
import { readJson, safeSetItem } from './cachingUtils';
import { RELAYS } from './constants';
import { Account } from './followUtils';
import { validatePrivateKey } from './helperFunctions';
import { encryptMessage, openPrivately, sealPrivately } from './messageUtils';
import { getInboxRelays, publishTo } from './relayLists';
import { QueuedPool, isSigned, publishEvent, signEvent } from './relayPool';

/*
 * NIP-17. A message is sealed by its sender, then wrapped in an event signed by a throwaway key. Relays see
 * who it's for, but not who it's from or when it was written.
 */
const MESSAGE = 14;
const FILE = 15;
const SEAL = 13;
const WRAP = 1059;

const DAY = 24 * 60 * 60;
/** Seals and wraps are dated up to this long ago, to hide when they were made */
const MAX_BACKDATE = 2 * DAY;
const HISTORY_SIZE = 500;
const RECONNECT_DELAY = 30 * 1000;
/** Each layer of encryption adds about a third, and the outer one can hold 64 KB */
const MAX_BYTES = 20000;
/** An extension that fails this often in a row has probably been told no */
const MAX_REFUSALS = 3;

export interface PrivateMessage {
  id: string;
  /** Who the conversation is with */
  other: string;
  /** Who wrote it */
  pubkey: string;
  content: string;
  created_at: number;
}

export interface MessageAccount extends Account {
  pubkey: string;
}

const now = () => Math.floor(Date.now() / 1000);
const hasModernExtension = () => typeof (window as any).nostr?.nip44?.encrypt === 'function';
const usesKey = ({ nostrExists, keyValue }: Account) => !nostrExists && validatePrivateKey(keyValue);

/** Some extensions only have the older encryption. */
export const canUsePrivateMessages = (account: Account): boolean => usesKey(account) || (!!account.nostrExists && hasModernExtension());

const backdated = () => now() - Math.floor(Math.random() * MAX_BACKDATE);

/** Wraps a message so that only `reader` can open it. */
async function wrap(message: object, reader: string, { nostrExists, keyValue, pubkey }: MessageAccount): Promise<Event> {
  const seal = await signEvent({
    kind: SEAL, created_at: backdated(), tags: [], content: await sealPrivately(reader, JSON.stringify(message), nostrExists, keyValue)
  }, nostrExists, keyValue);
  if (seal.pubkey !== pubkey) throw new Error('The extension switched to another account');
  const secret = generateSecretKey();
  const key = nip44.v2.utils.getConversationKey(Array.from(secret, byte => byte.toString(16).padStart(2, '0')).join(''), reader);
  return finalizeEvent({ kind: WRAP, created_at: backdated(), tags: [['p', reader]], content: nip44.v2.encrypt(JSON.stringify(seal), key) }, secret);
}

/** Null if it isn't a message the app can show. Throws if it can't be decrypted. */
export async function unwrap(wrapped: Event, { nostrExists, keyValue, pubkey }: MessageAccount): Promise<PrivateMessage | null> {
  const seal: Event = JSON.parse(await openPrivately(wrapped.pubkey, wrapped.content, nostrExists, keyValue));
  if (seal.kind !== SEAL || !isSigned(seal)) return null;
  const message: Event = JSON.parse(await openPrivately(seal.pubkey, seal.content, nostrExists, keyValue));
  // The message isn't signed, so its author is whoever sealed it, not whoever it claims
  if (message.pubkey !== seal.pubkey || (message.kind !== MESSAGE && message.kind !== FILE)) return null;
  const id = getEventHash(message);
  const people = new Set([message.pubkey, ...message.tags.filter(tag => tag[0] === 'p').map(tag => tag[1])]);
  if (!people.has(pubkey)) return null;
  people.delete(pubkey);
  // Showing a group's messages as if they were between two people would mislead
  if (people.size !== 1) return null;
  const [other] = people;
  return {
    id, other, pubkey: message.pubkey, created_at: Math.min(message.created_at, now()),
    content: message.kind === FILE ? "Sent a file, which can't be opened here yet." : message.content
  };
}

// ---- The user's private messages, kept while the app is open

interface Inbox {
  messages: PrivateMessage[];
  /** Messages an extension hasn't been asked to open */
  waiting: number;
}

const EMPTY: Inbox = { messages: [], waiting: 0 };
let inbox = EMPTY;
let session: Session | null = null;
const listeners = new Set<() => void>();

const allowedKey = (pubkey: string) => `opensPrivateMessages_${pubkey}`;

function update(next: Inbox) {
  inbox = next;
  listeners.forEach(listener => listener());
}

function add(message: PrivateMessage) {
  if (inbox.messages.some(({ id }) => id === message.id)) return;
  update({ ...inbox, messages: [...inbox.messages, message].sort((a, b) => b.created_at - a.created_at) });
}

export const getInbox = (): Inbox => inbox;
export function watchInbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useInbox = (): Inbox => useSyncExternalStore(watchInbox, getInbox);

class Session {
  private known = new Map<string, Event>();
  private queue: Event[] = [];
  /** Those an extension wouldn't open, in case it was only told "not now" */
  private refused: Event[] = [];
  private working = false;
  private refusals = 0;
  private stopped = false;
  private closers = new Set<() => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private others = new QueuedPool();
  private relays: Promise<string[]>;
  private historyLoaded = false;

  constructor(private pool: SimplePool, readonly account: MessageAccount) {
    this.relays = getInboxRelays(pool, account.pubkey).catch(() => []).then(own => [...new Set([...RELAYS, ...own])]);
    this.eachRelay(relay => this.follow(relay));
  }

  private eachRelay(work: (relay: string) => void) {
    this.relays.then(relays => { if (!this.stopped) relays.forEach(work); });
  }

  private subscribe(relay: string, filter: { since?: number; limit?: number }, onEnd: () => void, closeWhenDone: boolean) {
    const pool = RELAYS.includes(relay) ? this.pool : this.others;
    const sub = pool.subscribeMany([relay], [{ kinds: [WRAP], '#p': [this.account.pubkey], ...filter }], {
      onevent: event => this.receive(event),
      // Checking signatures again would be slow
      alreadyHaveEvent: id => this.known.has(id),
      oneose: () => { if (closeWhenDone) close(); },
      onclose: () => {
        this.closers.delete(close);
        if (!this.stopped) onEnd();
      }
    });
    const close = () => sub.close();
    this.closers.add(close);
  }

  /** Recent messages, and new ones as they arrive. */
  private follow(relay: string) {
    this.subscribe(relay, { since: now() - MAX_BACKDATE - DAY }, () => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.follow(relay);
      }, RECONNECT_DELAY);
      this.timers.add(timer);
    }, false);
  }

  loadHistory() {
    if (this.historyLoaded) return;
    this.historyLoaded = true;
    this.eachRelay(relay => this.subscribe(relay, { limit: HISTORY_SIZE }, () => { /* all received */ }, true));
  }

  private get mayOpen(): boolean {
    return usesKey(this.account) || (canUsePrivateMessages(this.account) && readJson(allowedKey(this.account.pubkey), false));
  }

  private receive(event: Event) {
    if (this.stopped || this.known.has(event.id)) return;
    this.known.set(event.id, event);
    this.queue.push(event);
    this.work();
  }

  ignore(event: Event) {
    this.known.set(event.id, event);
  }

  /** One at a time, so an extension only asks one question at once. */
  async work() {
    if (this.working) return;
    this.working = true;
    let sinceBreak = Date.now();
    while (!this.stopped && this.queue.length > 0 && this.mayOpen && this.refusals < MAX_REFUSALS) {
      const event = this.queue.shift()!;
      try {
        const message = await unwrap(event, this.account);
        if (this.stopped) return;
        if (message) add(message);
        this.refusals = 0;
      } catch (error) {
        console.warn("Couldn't open a private message:", (error as Error)?.message ?? error);
        if (!usesKey(this.account)) {
          this.refusals++;
          this.refused.push(event);
        }
      }
      // Decrypting hundreds in one go would freeze the page
      if (Date.now() - sinceBreak > 12) {
        await new Promise(resolve => setTimeout(resolve));
        sinceBreak = Date.now();
      }
    }
    this.working = false;
    const waiting = this.queue.length + (this.refusals >= MAX_REFUSALS ? this.refused.length : 0);
    if (!this.stopped && inbox.waiting !== waiting) update({ ...inbox, waiting });
  }

  retry() {
    this.refusals = 0;
    this.queue.push(...this.refused.splice(0));
    this.work();
  }

  stop() {
    this.stopped = true;
    this.closers.forEach(close => close());
    this.timers.forEach(clearTimeout);
    this.relays.then(relays => this.others.close(relays.filter(relay => !RELAYS.includes(relay))));
  }
}

/** Starts listening for private messages, or stops if nobody who can read them is signed in. */
export function startInbox(pool: SimplePool, account: MessageAccount | null): void {
  session?.stop();
  session = null;
  update(EMPTY);
  if (account && canUsePrivateMessages(account)) session = new Session(pool, account);
}

export const loadInboxHistory = () => session?.loadHistory();

/** Lets an extension be asked to open messages, now and on later visits. */
export function openWaitingMessages(pubkey: string): void {
  safeSetItem(allowedKey(pubkey), 'true');
  session?.retry();
}

// ---- Sending

export class MessageTooLongError extends Error {}
/** None of the relays where someone reads private messages took it. */
export class InboxUnreachableError extends Error {}

/** Whether messages to this person can hide who sent them. */
export async function canSendPrivately(pool: SimplePool, account: Account, to: string): Promise<boolean> {
  return canUsePrivateMessages(account) && (await getInboxRelays(pool, to)).length > 0;
}

/** The older kind (NIP-04), where relays can see who is messaging whom. */
async function sendOldStyle(pool: SimplePool, { nostrExists, keyValue }: Account, to: string, text: string): Promise<Event> {
  const event = await signEvent({
    kind: 4, created_at: now(), tags: [['p', to]], content: await encryptMessage(to, text, nostrExists, keyValue)
  }, nostrExists, keyValue);
  await publishEvent(pool, event);
  return event;
}

/** Sends in the most private way the other person can read, unless `oldStyle` is asked for. Returns the older kind of event if it used that. */
export async function sendMessage(pool: SimplePool, account: MessageAccount, to: string, text: string, oldStyle = false): Promise<Event | null> {
  const relays = !oldStyle && canUsePrivateMessages(account) ? await getInboxRelays(pool, to) : [];
  if (relays.length === 0) return sendOldStyle(pool, account, to, text);
  if (new TextEncoder().encode(text).length > MAX_BYTES) throw new MessageTooLongError();

  const message = { kind: MESSAGE, pubkey: account.pubkey, created_at: now(), tags: [['p', to]], content: text };
  const complete = { ...message, id: getEventHash(message) };
  // Both are made before either is sent, so refusing one doesn't leave half a conversation
  const theirs = await wrap(complete, to, account);
  const ours = to === account.pubkey ? null : await wrap(complete, account.pubkey, account);
  try {
    await publishTo(pool, relays, theirs);
  } catch (error) {
    console.warn('Private message not accepted:', error);
    throw new InboxUnreachableError();
  }
  if (ours) {
    session?.ignore(ours);
    getInboxRelays(pool, account.pubkey).then(own => publishTo(pool, own.length > 0 ? own : RELAYS, ours))
      .catch(error => console.warn("Couldn't keep a copy of a sent message:", error));
  }
  add({ id: complete.id, other: to, pubkey: account.pubkey, content: text, created_at: message.created_at });
  return null;
}
