import { Event, SimplePool, nip19 } from 'nostr-tools';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useViewer } from './noteStats';
import { publishPublicly } from './relayLists';
import { signEvent, toPubkey } from './relayPool';

/** A note being written. Mentions are written as @name, so this says who each name is. */
export interface Draft {
  text: string;
  mentions: Record<string, string>;
}

const EMPTY: Draft = { text: '', mentions: {} };

const LINK = /(https?:\/\/[^\s]+)/g;
export const HASHTAG = /#([\p{L}\p{M}\p{N}_]+)/gu;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces only outside links, which can contain # and @ too. */
const outsideLinks = (text: string, change: (part: string) => string) =>
  text.split(LINK).map((part, index) => index % 2 === 1 ? part : change(part)).join('');

/** What gets published: mentions as nostr: links (NIP-27). */
export function toContent({ text, mentions }: Draft): string {
  // Longest first, so @Ann doesn't replace the start of @Annie
  const names = Object.keys(mentions).sort((a, b) => b.length - a.length);
  return outsideLinks(text.trim(), part => {
    let result = part.replace(/(^|[^\w:/])@?((?:npub|nprofile)1[02-9ac-hj-np-z]{50,})\b/g, (whole, before, id) =>
      toPubkey(id) ? `${before}nostr:${id}` : whole);
    names.forEach(name => {
      const mention = new RegExp(`(^|[^\\p{L}\\p{N}_])@${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'gu');
      result = result.replace(mention, (_, before) => `${before}nostr:${nip19.npubEncode(mentions[name])}`);
    });
    return result;
  });
}

/** Tags for the people and topics in a note, so mentions notify and topics can be browsed. */
export function getContentTags(content: string): string[][] {
  const text = content.replace(LINK, ' ');
  const people = [...text.matchAll(/nostr:((?:npub|nprofile)1\w+)/g)].flatMap(match => toPubkey(match[1]) ?? []);
  const topics = [...text.matchAll(/(?:^|[^\p{L}\p{N}_&#/])#([\p{L}\p{M}\p{N}_]+)/gu)]
    .map(match => match[1].toLowerCase())
    // "We're #1" isn't about a topic
    .filter(topic => !/^\d+$/.test(topic));
  return [...[...new Set(people)].map(pubkey => ['p', pubkey]), ...[...new Set(topics)].map(topic => ['t', topic])];
}

/** Tags that make a note a reply (NIP-10), naming the thread's first note and everyone taking part. */
export function getReplyTags(parent: Pick<Event, 'id' | 'pubkey' | 'tags'>): string[][] {
  const threadTags = parent.tags.filter(tag => tag[0] === 'e' && tag[3] !== 'mention');
  const rootId = (threadTags.find(tag => tag[3] === 'root') ?? threadTags[0])?.[1] ?? parent.id;
  const participants = new Set([parent.pubkey, ...parent.tags.filter(tag => tag[0] === 'p').map(tag => tag[1])]);
  return [
    ['e', rootId, '', 'root'],
    ...(rootId === parent.id ? [] : [['e', parent.id, '', 'reply']]),
    ...[...participants].map(pubkey => ['p', pubkey])
  ];
}

/** Throws if it couldn't be signed or no relay accepted it. */
export async function publishNote(
  pool: SimplePool, nostrExists: boolean | null, keyValue: string, draft: Draft, replyTo?: Pick<Event, 'id' | 'pubkey' | 'tags'>
): Promise<Event> {
  const content = toContent(draft);
  const tags = replyTo ? getReplyTags(replyTo) : [];
  getContentTags(content).forEach(tag => {
    if (!tags.some(([name, value]) => name === tag[0] && value === tag[1])) tags.push(tag);
  });
  const event = await signEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags, content }, nostrExists, keyValue);
  await publishPublicly(pool, event);
  return event;
}

function readDraft(key: string | null): Draft {
  try {
    const saved = key && JSON.parse(sessionStorage.getItem(key) ?? 'null');
    return typeof saved?.text === 'string' ? { text: saved.text, mentions: saved.mentions ?? {} } : EMPTY;
  } catch {
    return EMPTY;
  }
}

type Change = Draft | ((current: Draft) => Draft);

/** Text being written, kept for the visit so that leaving the page doesn't lose it. `place` must not change. */
export function useDraft(place: string): [Draft, (change: Change) => void] {
  const viewer = useViewer();
  const key = viewer && `draft_${viewer}_${place}`;
  const [draft, setDraft] = useState(() => readDraft(key));
  const latest = useRef(draft);
  const keyRef = useRef(key);

  // Works after the page has closed too, as when an upload finishes later
  const change = useCallback((next: Change) => {
    latest.current = typeof next === 'function' ? next(latest.current) : next;
    if (keyRef.current) {
      try {
        if (latest.current.text) sessionStorage.setItem(keyRef.current, JSON.stringify(latest.current));
        else sessionStorage.removeItem(keyRef.current);
      } catch { /* storage is full or blocked, so it's only kept while the page is open */ }
    }
    setDraft(latest.current);
  }, []);

  useEffect(() => {
    if (keyRef.current === key) return;
    const typedBeforeSignIn = keyRef.current === null && !!latest.current.text;
    keyRef.current = key;
    change(typedBeforeSignIn ? latest.current : readDraft(key));
  }, [key, change]);

  return [draft, change];
}
