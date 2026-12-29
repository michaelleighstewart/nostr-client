import { Event, Filter, SimplePool } from 'nostr-tools';
import { useEffect, useState } from 'react';
import { getParentId } from './algoUtils';
import { safeSetItem } from './cachingUtils';
import { isMuted } from './mutes';
import { getZapRequest } from './zapTrust';
import { isMachineData } from './noteUtils';
import { getInbox, watchInbox } from './privateMessages';
import { queryFast } from './relayPool';

const DAY = 24 * 60 * 60;
export const ALERT_DAYS = 14;
const CHECK_INTERVAL = 2 * 60 * 1000;

const now = () => Math.floor(Date.now() / 1000);
const lastTag = (event: Event, name: string) => event.tags.filter(tag => tag[0] === name).pop()?.[1];

export const alertFilter = (pubkey: string): Filter =>
  ({ kinds: [1, 6, 7, 9735], '#p': [pubkey], since: now() - ALERT_DAYS * DAY, limit: 300 });

/** Being tagged isn't enough: reactions tag everyone in a thread, not only the person they're for. */
export function isAlertFor(event: Event, pubkey: string): boolean {
  if (event.pubkey === pubkey) return false;
  if (event.kind === 7) return lastTag(event, 'p') === pubkey && event.content !== '-';
  if (event.kind === 1) return !isMachineData(event.content);
  return true;
}

/** Zaps are signed by a wallet service, with the sender's request inside. */
export const getSender = (event: Event): string => (event.kind === 9735 ? getZapRequest(event)?.pubkey : undefined) ?? event.pubkey;

export type AlertType = 'reply' | 'mention' | 'like' | 'repost' | 'zap';

export interface Alert {
  id: string;
  type: AlertType;
  /** Newest first */
  people: string[];
  /** The user's note this is about, if any */
  noteId: string | undefined;
  /** What was written, for replies and mentions */
  note: Event | undefined;
  emojis: string[];
  sats: number;
  at: number;
}

const TYPES: Record<number, AlertType> = { 6: 'repost', 7: 'like', 9735: 'zap' };

/** Newest first, with everyone who responded to a note in the same way brought together. */
export function groupAlerts(events: Event[], ownNotes: Map<string, Event>, pubkey: string): Alert[] {
  const alerts = new Map<string, Alert>();
  for (const event of [...events].sort((a, b) => b.created_at - a.created_at)) {
    if (event.kind === 1) {
      const parentId = getParentId(event.tags);
      const isReply = !!parentId && ownNotes.get(parentId)?.pubkey === pubkey;
      alerts.set(event.id, {
        id: event.id, type: isReply ? 'reply' : 'mention', people: [event.pubkey], noteId: isReply ? parentId : undefined,
        note: event, emojis: [], sats: 0, at: event.created_at
      });
      continue;
    }
    const noteId = lastTag(event, 'e');
    const note = noteId ? ownNotes.get(noteId) : undefined;
    if (note && note.pubkey !== pubkey) continue;
    const zap = event.kind === 9735 ? getZapRequest(event) : null;
    if (event.kind === 9735 && (!zap || zap.pubkey === pubkey)) continue;

    const type = TYPES[event.kind];
    const id = `${type}_${noteId ?? 'profile'}`;
    const alert: Alert = alerts.get(id) ?? { id, type, people: [], noteId, note: undefined, emojis: [], sats: 0, at: event.created_at };
    const person = zap?.pubkey ?? event.pubkey;
    if (!alert.people.includes(person)) alert.people.push(person);
    // Relays allow anything as a reaction, but short ones are what people mean by an emoji
    if (event.kind === 7 && event.content && event.content !== '+' && [...event.content].length <= 4 && !alert.emojis.includes(event.content)) {
      alert.emojis.push(event.content);
    }
    if (zap) alert.sats += Math.floor(Number(zap.tags.find(tag => tag[0] === 'amount')?.[1] ?? 0) / 1000) || 0;
    alerts.set(id, alert);
  }
  return [...alerts.values()].sort((a, b) => b.at - a.at);
}

// ---- What's new since the user last looked

const alertsKey = (pubkey: string) => `lastViewedAlerts_${pubkey}`;
const messagesKey = (pubkey: string) => `lastViewedMessage_${pubkey}`;
const seenListeners = new Set<() => void>();

export const lastViewedAlerts = (pubkey: string): number => Number(localStorage.getItem(alertsKey(pubkey))) || 0;

export function markAlertsViewed(pubkey: string): void {
  safeSetItem(alertsKey(pubkey), String(now()));
  seenListeners.forEach(listener => listener());
}

export function markMessagesViewed(pubkey: string): void {
  safeSetItem(messagesKey(pubkey), String(now()));
  seenListeners.forEach(listener => listener());
}

/** Whether there are alerts or messages the user hasn't seen, checked every so often. */
export function useUnread(pool: SimplePool | null, pubkey: string | null): { alerts: boolean; messages: boolean } {
  const [unread, setUnread] = useState({ alerts: false, messages: false });

  useEffect(() => {
    setUnread({ alerts: false, messages: false });
    if (!pool || !pubkey) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = { alerts: 0, messages: 0 };

    const newestPrivate = () => getInbox().messages.find(message => message.pubkey !== pubkey && !isMuted(message.pubkey))?.created_at ?? 0;
    const update = () => {
      if (cancelled) return;
      setUnread({
        alerts: latest.alerts > lastViewedAlerts(pubkey),
        messages: Math.max(latest.messages, newestPrivate()) > (Number(localStorage.getItem(messagesKey(pubkey))) || 0)
      });
    };
    const check = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const since = now() - DAY;
      const [alerts, messages] = await Promise.all([
        queryFast(pool, { ...alertFilter(pubkey), since, limit: 30 }),
        queryFast(pool, { kinds: [4], '#p': [pubkey], since, limit: 20 })
      ]);
      if (cancelled) return;
      const newest = (events: Event[]) => Math.max(0, ...events.map(event => event.created_at));
      latest = { alerts: newest(alerts.filter(event => isAlertFor(event, pubkey) && !isMuted(getSender(event)))), messages: newest(messages.filter(event => !isMuted(event.pubkey))) };
      update();
      timer = setTimeout(check, CHECK_INTERVAL);
    };
    check();
    seenListeners.add(update);
    const stopWatching = watchInbox(update);
    document.addEventListener('visibilitychange', check);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      seenListeners.delete(update);
      stopWatching();
      document.removeEventListener('visibilitychange', check);
    };
  }, [pool, pubkey]);

  return unread;
}
