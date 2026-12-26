import { Event } from 'nostr-tools';
import { isMachineData } from './noteUtils';

/** How many notes one account can add within a minute */
const PER_AUTHOR = 3;
const AUTHOR_WINDOW = 60 * 1000;
const MAX_HASHTAGS = 8;
const MAX_MENTIONS = 10;
/** Enough to recognise copies for a good while, without growing for as long as the page is open */
const REMEMBERED = 5000;

const ADULT = /\b(?:nsfw|porn\w*|xxx|hentai|onlyfans|nudes?|naked|sex|sexy|boobs?|milf)\b/i;
const GIVEAWAY = /\b(?:air ?drops?|give ?aways?|(?:free|win|claim)\s+(?:\S+\s+){0,2}(?:eth|btc|sol|usdt|crypto|bitcoin|tokens?))\b/i;
const LINK = /https?:\/\/\S+/g;

/** What's left when links, mentions, emoji, numbers and punctuation are taken out, as spammers vary those. */
const wording = (content: string) =>
  content.toLowerCase().replace(LINK, ' ').replace(/nostr:\w+/g, ' ').replace(/[^\p{L}]+/gu, ' ').trim();

/** Whether a note is spam, adult or not meant for people, judging by nothing but itself. */
export function isJunk({ content, tags }: Pick<Event, 'content' | 'tags'>): boolean {
  if (!content.trim() || isMachineData(content)) return true;
  if (tags.some(([name]) => name === 'content-warning')) return true;
  const hashtags = tags.filter(([name]) => name === 't').map(([, topic]) => topic ?? '');
  if (hashtags.length > MAX_HASHTAGS || (content.match(/(?:^|\s)#\p{L}/gu)?.length ?? 0) > MAX_HASHTAGS) return true;
  if (tags.filter(([name]) => name === 'p').length > MAX_MENTIONS) return true;
  if (ADULT.test(content) || hashtags.some(topic => ADULT.test(topic))) return true;
  return GIVEAWAY.test(content) && content.search(LINK) >= 0;
}

function remember(seen: Set<string>, item: string) {
  seen.add(item);
  if (seen.size > REMEMBERED) seen.delete(seen.values().next().value!);
}

/** Decides which notes get through, remembering earlier ones to catch copies and accounts that flood. */
export function createFirehoseFilter() {
  const ids = new Set<string>();
  const texts = new Set<string>();
  let counts = new Map<string, number>();
  let countingSince = 0;

  return (event: Event, now = Date.now()): boolean => {
    // Every relay sends its own copy
    if (ids.has(event.id)) return false;
    remember(ids, event.id);
    if (isJunk(event)) return false;

    const text = wording(event.content);
    // People do say "good morning" at the same time, so only longer texts count as copies
    if (text.length >= 20) {
      if (texts.has(text)) return false;
      remember(texts, text);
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
