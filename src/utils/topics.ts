import { Event } from 'nostr-tools';

type Note = Pick<Event, 'kind' | 'content' | 'tags'>;

const MAX_LENGTH = 50;

/** Suggestions for people who don't know where to start */
export const POPULAR_TOPICS = ['bitcoin', 'nostr', 'art', 'photography', 'music', 'foodstr', 'travel'];

export const topicPath = (hashtag: string) => `/topic/${encodeURIComponent(hashtag.replace(/^#/, ''))}`;

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
/** Hashtags can't have spaces, so "world cup" is written #worldcup */
const asHashtag = (text: string) => normalize(text).replace(/^#/, '').replace(/[\s_-]/g, '');

/** Adds what someone typed, which can be several topics separated by commas. */
export function addTopics(topics: string[], typed: string): string[] {
  const added = typed.split(/[,\n]/)
    .map(topic => normalize(topic).trim().replace(/^#+\s*/, '#').replace(/\s+/g, ' ').slice(0, MAX_LENGTH).trim())
    .filter(topic => topic && topic !== '#');
  return [...new Set([...topics, ...added])];
}

const WORD = /[\p{L}\p{M}\p{N}_]/u;
/** Written without spaces between words, or with endings attached to them */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/** Finds a word or phrase, but not inside a longer word: "art" isn't in "start". */
function wordPattern(topic: string): RegExp {
  const letters = [...topic];
  const isEdge = (letter: string) => WORD.test(letter) && !NO_SPACES.test(letter);
  const escaped = topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const before = isEdge(letters[0]) ? '(?<![\\p{L}\\p{M}\\p{N}_])' : '';
  const after = isEdge(letters[letters.length - 1]) ? '(?![\\p{L}\\p{M}\\p{N}_])' : '';
  return new RegExp(before + escaped + after, 'u');
}

/** What a repost is of, from the copy it usually carries. */
export function subject(note: Note): Pick<Event, 'content' | 'tags'> {
  if (note.kind !== 6) return note;
  try {
    const { content, tags } = JSON.parse(note.content);
    if (typeof content === 'string' && Array.isArray(tags)) return { content, tags };
  } catch {
    // Some reposts have no copy
  }
  return { content: '', tags: [] };
}

/** Makes a function that lists which of the topics a note is about. "#topic" only matches hashtags. */
export function topicMatcher(topics: string[]): (note: Note) => string[] {
  if (topics.length === 0) return () => [];
  const patterns = topics.map(topic => ({
    topic,
    hashtag: asHashtag(topic),
    words: topic.startsWith('#') ? null : wordPattern(topic)
  }));
  return note => {
    const { content, tags } = subject(note);
    // Links aren't something the author said
    const text = normalize(content.replace(/(https?:\/\/|nostr:)\S+/gi, ' '));
    const hashtags = new Set([
      ...tags.filter(tag => tag[0] === 't' && typeof tag[1] === 'string').map(tag => asHashtag(tag[1])),
      ...(text.match(/#[\p{L}\p{M}\p{N}_-]+/gu) ?? []).map(asHashtag)
    ]);
    return patterns
      .filter(({ hashtag, words }) => (hashtag && hashtags.has(hashtag)) || words?.test(text))
      .map(({ topic }) => topic);
  };
}
