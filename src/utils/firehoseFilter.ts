import { Event } from 'nostr-tools';
import { Metadata } from './interfaces';
import { isMachineData } from './noteUtils';

/** How many notes one account can add within a minute */
const PER_AUTHOR = 3;
const AUTHOR_WINDOW = 60 * 1000;
const MAX_HASHTAGS = 8;
const MAX_MENTIONS = 10;
/** Enough to recognise copies for a good while, without growing for as long as the page is open */
const REMEMBERED = 5000;

const ADULT = /\b(?:nsfw|porn\w*|xxx|hentai|onlyfans|nudes?|naked|sex|sexy|boobs?|milf|wank\w*|cumming|fc2-ppv\S*)\b|无码|無修正|무수정/i;
/** Adverts for abuse material, which turn up under ordinary hashtags */
const ABUSE = /\b(?:incest|underage|jailbait|preteens?|child ?porn)\b/i;
const GIVEAWAY = /\b(?:air ?drops?|give ?aways?|(?:free|win|claim)\s+(?:\S+\s+){0,2}(?:eth|btc|sol|usdt|crypto|bitcoin|tokens?))\b/i;
const LINK = /https?:\/\/\S+/g;
const SLUR = /\b\w*(?:faggot|nigger|kike)\w*\b/i;
/** Prices, blocks, trades and other messages that programs post around the clock */
const READINGS = [
  /\bblock ?height\b/i, /\bblock \d{6}\b/i, /\bnew block\b/i, /\bmempool:/i,
  /\b(?:bitcoin|btc) price:/i, /\bsats\/(?:usd|eur)\b/i, /\$1 usd =/i, /\bmarketcap\b/i, /\$\w+usdt?\b/i, /\bwhale bet\b/i,
  /\bheight: ?\d/i, /\bfear & greed index\b/i, /\blightning network report\b/i, /\bcoinjoin #\d/i, /\b[0-9a-f]{64}\b/,
  // Sent by a bot that says so, or by one that's broken
  /^\s*🤖/u, /(\p{L}{2})\1{14}/u
];
/** Such as "------ 12:30 ------" */
const CLOCK = /^[^\p{L}\d]{4,}\d{1,2}:\d{2}[^\p{L}\d]{4,}$/u;
/** How much of the beginning has to match for two notes to be from the same template */
const TEMPLATE = 20;

/** What's left when links, mentions, emoji, numbers, codes and punctuation are taken out, as spammers vary those. */
const wording = (content: string) =>
  content.toLowerCase().replace(LINK, ' ').replace(/nostr:\w+/g, ' ').replace(/[\p{L}\d]*\d[\p{L}\d]*/gu, ' ').replace(/[^\p{L}]+/gu, ' ').trim();

const isGiveaway = (content: string) => GIVEAWAY.test(content) && content.search(LINK) >= 0;

function hasTooManyHashtags({ content, tags }: Pick<Event, 'content' | 'tags'>): boolean {
  return tags.filter(([name]) => name === 't').length > MAX_HASHTAGS || (content.match(/(?:^|\s)#\p{L}/gu)?.length ?? 0) > MAX_HASHTAGS;
}

/**
 * Whether a reply is a scam or advert. Less strict than for notes from strangers, as replies
 * in a long conversation mention many people, and may well use words that adverts do.
 */
export const isSpamReply = (reply: Pick<Event, 'content' | 'tags'>): boolean =>
  isGiveaway(reply.content) || hasTooManyHashtags(reply) || ABUSE.test(reply.content) || isMachineData(reply.content);

/** Whether a note is spam, adult or not meant for people, judging by nothing but itself. */
export function isJunk(note: Pick<Event, 'content' | 'tags'>): boolean {
  const { content, tags } = note;
  if (!content.trim() || isMachineData(content)) return true;
  if (tags.some(([name]) => name === 'content-warning')) return true;
  const hashtags = tags.filter(([name]) => name === 't').map(([, topic]) => topic ?? '');
  if (hasTooManyHashtags(note)) return true;
  if (tags.filter(([name]) => name === 'p').length > MAX_MENTIONS) return true;
  if (ABUSE.test(content) || ADULT.test(content) || hashtags.some(topic => ADULT.test(topic))) return true;
  return isGiveaway(content);
}

const isAutomated = ({ content, tags }: Event): boolean => {
  const text = content.replace(LINK, ' ').replace(/nostr:\w+/g, ' ');
  return CLOCK.test(text.trim()) || READINGS.some(reading => reading.test(text)) || tags.some(([name, , source]) => name === 'proxy' && source === 'rss');
};

/**
 * Whether a note seems to come from a program, going by who posted it. `profile` is null when they
 * don't have one, as with most accounts that flood. New people may not either, but unlike those
 * accounts they use apps, which tend to put their name on what they post.
 */
export function isFromBot(note: Pick<Event, 'tags'>, profile: Metadata | null): boolean {
  if (note.tags.some(([name, value]) => name === 'client' && /\bbot\b/i.test(value ?? ''))) return true;
  if (profile) return !!profile.bot || /\bbot\b/i.test(profile.name ?? '');
  return !note.tags.some(([name, , source]) => name === 'client' || (name === 'proxy' && source === 'activitypub'));
}

function remember(seen: Set<string>, item: string) {
  seen.add(item);
  if (seen.size > REMEMBERED) seen.delete(seen.values().next().value!);
}

/** Decides which notes get through, remembering earlier ones to catch copies and accounts that flood. */
export function createFirehoseFilter() {
  const ids = new Set<string>();
  const texts = new Set<string>();
  const openings = new Set<string>();
  let counts = new Map<string, number>();
  let countingSince = 0;

  return (event: Event, now = Date.now()): boolean => {
    // Every relay sends its own copy
    if (ids.has(event.id)) return false;
    remember(ids, event.id);
    if (isJunk(event) || SLUR.test(event.content) || isAutomated(event)) return false;

    const text = wording(event.content);
    // People do say "good morning" at the same time, so only longer texts count as copies
    if (text.length >= 20) {
      if (texts.has(text)) return false;
      remember(texts, text);
      const opening = event.pubkey + text.slice(0, TEMPLATE);
      if (openings.has(opening)) return false;
      remember(openings, opening);
    }

    if (now - countingSince > AUTHOR_WINDOW) {
      counts = new Map();
      countingSince = now;
    }
    const count = (counts.get(event.pubkey) ?? 0) + 1;
    counts.set(event.pubkey, count);
    return count <= PER_AUTHOR;
  };
}
