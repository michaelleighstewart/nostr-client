import { Event, SimplePool } from 'nostr-tools';
import { RELAYS } from './constants';
import { isMachineData } from './noteUtils';

export interface Interest {
  topic: string;
  label: string;
  /** Strongest first */
  people: string[];
}

/**
 * Only about a quarter of people ever use hashtags, so topics are mostly found by
 * these words. Leave out words that are common in another sense or another
 * language: "ai" is Italian, "art" is German, "Christian" is a name.
 */
const TOPICS: Record<string, [label: string, words: string]> = {
  bitcoin: ['Bitcoin', 'bitcoin, bitcoins, btc, bitcoiner, bitcoiners, sats, satoshi, satoshis, hodl'],
  lightning: ['Lightning', 'lightning network, lightning node, lightning wallet, lightning address, lnurl, bolt11, bolt12, cashu, ecash, nutzap'],
  monero: ['Monero', 'monero, xmr'],
  nostr: ['Nostr', 'nostr, nostriches, grownostr, asknostr, plebchain, npub, nsec, zapstore, damus'],
  ai: ['AI', 'artificialintelligence, artificial intelligence, llm, llms, chatgpt, openai, anthropic, claude code, machine learning, ollama, ai agent, ai agents'],
  quantum: ['Quantum computing', 'quantum, qubit, qubits'],
  privacy: ['Privacy', 'privacy, surveillance, kyc, encryption, tor browser, vpn, grapheneos, coinjoin'],
  coding: ['Programming', 'programming, javascript, typescript, python, rustlang, golang, github, codebase, compiler, refactor, refactoring, pull request, open source, opensource, devstr'],
  selfhosting: ['Self-hosting', 'selfhosting, selfhosted, selfhost, self hosting, self hosted, self host, homelab, home server, raspberry pi, linux, docker, start9, umbrel, nixos'],
  hardware: ['Hardware', 'openhardware, open hardware, 3dprinting, 3d printing, 3d printer, esp32, arduino, soldering, pcb, meshtastic, bitaxe'],
  markets: ['Economy', 'economy, economics, economia, wirtschaft, inflation, fiat, stock market, stocks, central bank, central banks, interest rates, federal reserve, bond market'],
  politics: ['Politics', 'politics, political, politician, politicians, politik, politica, election, elections, democrats, republicans, congress, parliament, trump'],
  freedom: ['Freedom', 'freedom, liberty, libertarian, libertarians, anarchism, censorship'],
  gaming: ['Gaming', 'gaming, gamer, gamers, videogame, videogames, video game, video games, nintendo, playstation, minecraft, gamestr'],
  music: ['Music', 'music, musik, musica, música, musique, guitar, spotify, wavlake, tunestr, musicstr'],
  photography: ['Photography', 'photography, photographer, photographers, photostr, fotografie, fotografia, fotografía'],
  art: ['Art', 'artwork, artworks, artstr, artist, artists, art gallery, my art, digital art, illustration, watercolor'],
  books: ['Books', 'books, bookstr, novel, novels, bookshelf, reading list'],
  film: ['Film & TV', 'movie, movies, filmstr, netflix, tv show, tv series'],
  food: ['Food', 'foodstr, cooking, recipe, recipes, steak, steakstr, bbq, sourdough, zapcooking, carnivore'],
  coffee: ['Coffee', 'coffee, espresso, coffeechain, kaffee, caffè, café'],
  health: ['Health & fitness', 'fitness, workout, workouts, gym, nutrition, marathon, runstr, seed oils, weightlifting'],
  sports: ['Sports', 'football, soccer, fussball, fußball, futbol, fútbol, nfl, nba, hockey, formula 1'],
  travel: ['Travel', 'travel, travelling, traveling, travelstr, hiking'],
  nature: ['Gardening & nature', 'garden, gardening, gardenstr, homestead, homesteading, permaculture, naturestr, birdwatching'],
  faith: ['Faith', 'bible, christ, christians, christianity, church, gospel, islam, muslim, muslims'],
  space: ['Space', 'spacex, nasa, astronomy, telescope, astronaut, astronauts'],
  pets: ['Pets', 'catstr, dogstr, my dog, my cat, puppy, kitten']
};

const compact = (text: string) => text.toLowerCase().replace(/[\s_-]/g, '');

const WORDS = new Map<string, string>();
/** The same words the way they are written as hashtags, plus the topic names themselves */
const TAGS = new Map<string, string>();
for (const [topic, [, words]] of Object.entries(TOPICS)) {
  TAGS.set(topic, topic);
  words.split(', ').forEach(word => {
    WORDS.set(word, topic);
    TAGS.set(compact(word), topic);
  });
}

const MAX_HASHTAGS = 5;
/** An unknown hashtag becomes a topic of its own, marked like this to keep it apart from the known ones */
const tagTopic = (tag: string): string | null => {
  const name = compact(tag.replace(/^#/, ''));
  return TAGS.get(name) ?? (/^(?=.*\p{L})[\p{L}\p{M}\p{N}]{3,25}$/u.test(name) ? `#${name}` : null);
};

/** What one note is about. `tagged` are the topics its author labelled it with. */
export function topicsInNote({ content, tags }: Pick<Event, 'content' | 'tags'>): { tagged: Set<string>; mentioned: Set<string> } {
  const tagged = new Set<string>();
  const mentioned = new Set<string>();
  if (isMachineData(content)) return { tagged, mentioned };

  const text = content.replace(/(https?:\/\/|nostr:)\S+/g, ' ');
  const hashtags = new Set([
    ...tags.filter(tag => tag[0] === 't' && tag[1]).map(tag => compact(tag[1])),
    ...[...text.matchAll(/(?:^|\s)#([\p{L}\p{M}\p{N}_-]+)/gu)].map(match => compact(match[1]))
  ]);
  // A long list of hashtags is there to be found, not to describe the note
  if (hashtags.size <= MAX_HASHTAGS) {
    hashtags.forEach(tag => {
      const topic = tagTopic(tag);
      if (topic) tagged.add(topic);
    });
  }

  // Latin letters only, so that a name is still found inside Japanese or Chinese text, which has no spaces
  const words = text.replace(/#\S+/g, ' ').match(/[\p{Script=Latin}\p{N}]+/gu) ?? [];
  const shouting = !/\p{Ll}/u.test(text);
  words.forEach((word, i) => {
    const lower = word.toLowerCase();
    const topic = WORDS.get(lower) ?? WORDS.get(`${lower} ${words[i + 1]?.toLowerCase()}`);
    if (topic) mentioned.add(topic);
    if (word === 'AI' && !shouting) mentioned.add('ai');
  });
  return { tagged, mentioned };
}

const MAX_NAMED = 6;

/** The topics a note mentions, in the words it used, for matching other notes that use them too. */
export function wordsInNote({ content, tags }: Pick<Event, 'content' | 'tags'>): string[] {
  const text = content.replace(/(https?:\/\/|nostr:)\S+/g, ' ');
  const hashtags = [...new Set([
    ...[...text.matchAll(/(?:^|\s)#([\p{L}\p{M}\p{N}_-]+)/gu)].map(match => match[1].toLowerCase()),
    ...tags.filter(tag => tag[0] === 't' && tag[1]).map(tag => tag[1].toLowerCase())
  ])].filter(tag => /\p{L}/u.test(tag));
  const words = text.replace(/#\S+/g, ' ').toLowerCase().match(/[\p{Script=Latin}\p{N}]+/gu) ?? [];
  const known = words.flatMap((word, i) => {
    const pair = `${word} ${words[i + 1]}`;
    return WORDS.has(pair) ? [pair] : WORDS.has(word) ? [word] : [];
  });
  return [...new Set([...known, ...hashtags])].slice(0, MAX_NAMED);
}

const MIN_SHARE = 0.05;

/**
 * How strongly one person is into each topic, from 0 to 1. It takes a hashtag or two
 * separate notes, and a fair share of what they write, so that neither a passing
 * remark nor sheer volume counts as an interest.
 */
export function personInterests(notes: Pick<Event, 'content' | 'tags'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  // Repeating the same text doesn't make it more of an interest
  const distinct = [...new Map(notes.map(note => [note.content.trim(), note])).values()];
  for (const note of distinct) {
    const { tagged, mentioned } = topicsInNote(note);
    new Set([...tagged, ...mentioned]).forEach(topic =>
      counts.set(topic, (counts.get(topic) ?? 0) + (tagged.has(topic) ? 2 : 1)));
  }
  return new Map([...counts]
    .filter(([, count]) => count >= 2 && count / distinct.length >= MIN_SHARE)
    // The extra 10 keeps someone with only two or three notes from outranking everyone
    .map(([topic, count]) => [topic, Math.min(1, count / (distinct.length + 10))]));
}

const MAX_INTERESTS = 12;
const MAX_CROWD_SHARE = 0.5;
const SMALL_CROWD = 10;

/**
 * Topics at least two people share, most shared first. `byPerson` includes people with
 * no known interests. In a larger crowd, a topic shared by over half of everyone says
 * nothing about who belongs together, so it is left out.
 */
export function groupInterests(byPerson: Map<string, Map<string, number>>): Interest[] {
  const topics = new Map<string, [person: string, strength: number][]>();
  byPerson.forEach((interests, person) => interests.forEach((strength, topic) => {
    if (!topics.has(topic)) topics.set(topic, []);
    topics.get(topic)!.push([person, strength]);
  }));
  const crowd = byPerson.size;
  return [...topics]
    .filter(([, people]) => people.length >= 2 && (crowd < SMALL_CROWD || people.length <= crowd * MAX_CROWD_SHARE))
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, MAX_INTERESTS)
    .map(([topic, people]) => ({
      topic,
      label: TOPICS[topic]?.[0] ?? topic,
      people: people.sort((a, b) => b[1] - a[1]).map(([person]) => person)
    }));
}

const HISTORY = 365 * 24 * 60 * 60;
// Checking signatures takes about 4 ms a note, and a request that has to wait over 4 seconds for that is cut short
const REQUESTS_AT_ONCE = 5;
// nos.lol, the last one, holds by far the most notes from ordinary people
const RELAYS_BY_COVERAGE = [...RELAYS].reverse();

const cache = new Map<string, Map<string, number>>();
let loading = Promise.resolve();

const chunk = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Asks one relay at a time, and the next only about people the ones before knew nothing of. */
async function loadPeople(pool: SimplePool, pubkeys: string[]): Promise<void> {
  const since = Math.floor(Date.now() / 1000) - HISTORY;
  let missing = pubkeys.filter(pubkey => !cache.has(pubkey));
  const silent = new Set<string>();
  let answered = false;
  for (const relay of RELAYS_BY_COVERAGE) {
    // Small groups, or a few busy people use up the limit and hide the rest. Leftovers rarely have much.
    const [size, limit] = answered ? [50, 250] : [10, 100];
    for (const groups of chunk(chunk(missing, size), REQUESTS_AT_ONCE)) {
      await Promise.all(groups.map(async authors => {
        const notes = await pool.querySync([relay], { kinds: [1], authors, since, limit }).catch(() => []);
        if (notes.length === 0) return;
        answered = true;
        for (const author of authors) {
          const own = notes.filter(note => note.pubkey === author);
          if (own.length > 0) cache.set(author, personInterests(own));
          else silent.add(author);
        }
      }));
    }
    missing = missing.filter(pubkey => !cache.has(pubkey));
  }
  // An empty answer may be a relay failing, so only remember silence from a relay that had notes by others
  missing.filter(pubkey => silent.has(pubkey)).forEach(pubkey => cache.set(pubkey, new Map()));
}

/** What groups of these people have in common, judged by their notes of the past year. */
export async function loadInterests(pool: SimplePool, pubkeys: string[]): Promise<Interest[]> {
  const people = [...new Set(pubkeys)];
  // One load at a time, so overlapping calls don't fetch the same people twice
  loading = loading.then(() => loadPeople(pool, people));
  await loading;
  return groupInterests(new Map(people.map(pubkey => [pubkey, cache.get(pubkey) ?? new Map()])));
}
