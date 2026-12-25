/** Languages that can be told apart well enough to filter by */
export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'de', label: 'German' },
  { code: 'fr', label: 'French' },
  { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'ja', label: 'Japanese' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ko', label: 'Korean' },
  { code: 'ru', label: 'Russian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'th', label: 'Thai' },
];

/** Japanese comes first, as it also uses Chinese characters */
const SCRIPTS: [code: string, letters: RegExp][] = [
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ['ko', /\p{Script=Hangul}/gu],
  ['zh', /\p{Script=Han}/gu],
  ['ru', /\p{Script=Cyrillic}/gu],
  ['ar', /\p{Script=Arabic}/gu],
  ['th', /\p{Script=Thai}/gu],
];

/** The small words that make up much of any sentence */
const COMMON_WORDS: Record<string, Set<string>> = Object.fromEntries(Object.entries({
  en: 'a i me no as do get got like up out into being only don done some any the and is of to in that it you for with this are was be have not on my your they we what at just from will can all has but if so about how an or as by more when who there their been would do don\'t it\'s i\'m',
  es: 'el la los las de que y en un una es por con para no se su al lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también me hasta hay donde quien desde todo nos eso del mi está son qué',
  pt: 'o a os as de que e em um uma é por com para não se sua ao como mais mas seu ou quando muito nos já eu também só pelo pela até isso ela entre depois sem mesmo aos seus quem nas me esse eles você essa num nem meu minha são dos das do da no na está foi',
  de: 'der die das und ist nicht ich ein eine zu mit den von auf für es im dem sich auch als an wie so aber wir man noch nur nach war wird bei einen oder wenn hat dass sind einer mir mich du sie er was kann schon mal haben',
  fr: 'le la les de des et est un une que qui dans pour pas ce il sur au avec plus je ne se par sont mais nous vous tout cette être du elle on son leur ou si même aussi comme fait c\'est très ça bien mon',
  it: 'il lo la gli le di che e è un una per non in con si da come più ma anche del della sono questo ho mi ha nel alla se io ci cosa tutti molto quando solo dei essere questa perché al delle ti',
  nl: 'de het een en van ik is dat die in niet te op zijn voor met als maar om aan er ook bij nog naar dan wat je we ze hij wel geen dit deze heeft hebben wordt kan meer door over mijn moet jij',
}).map(([code, words]) => [code, new Set(words.split(' '))]));

/** Fewer words than this don't say much about the language */
const MIN_WORDS = 4;
/** How much of a text has to be in another script to count as that language */
const MIN_SCRIPT_SHARE = 0.2;

const plainText = (content: string) =>
  content.replace(/(https?:\/\/|nostr:)\S+/g, ' ').replace(/[#@]\S+/g, ' ').toLowerCase();

/** Whether there's anything to read, beyond links, tags and emoji. */
export const hasWords = (content: string): boolean => /\p{L}{2}/u.test(plainText(content));

/** The language a note is written in, or null when it's too short or unclear to tell. */
export function detectLanguage(content: string): string | null {
  const text = plainText(content);
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return null;
  for (const [code, pattern] of SCRIPTS) {
    if ((text.match(pattern)?.length ?? 0) / letters >= MIN_SCRIPT_SHARE) return code;
  }

  const words = text.replace(/’/g, "'").match(/[\p{L}\p{M}']+/gu) ?? [];
  if (words.length < MIN_WORDS) return null;
  const scores = Object.entries(COMMON_WORDS)
    .map(([code, common]) => ({ code, hits: words.filter(word => common.has(word)).length }))
    .sort((a, b) => b.hits - a.hits);
  const [first, second] = scores;
  return first.hits >= 2 && first.hits > second.hits ? first.code : null;
}
