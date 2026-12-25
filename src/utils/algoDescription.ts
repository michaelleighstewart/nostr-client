import { AlgorithmSettings, RankingWeights } from './algoStorage';
import { LANGUAGES } from './language';
import { isNewestFirst, isRanked } from './ranking';

export const SIGNALS: { key: keyof RankingWeights; label: string }[] = [
  { key: 'recency', label: 'Newer notes' },
  { key: 'network', label: 'Responses from people I follow' },
  { key: 'replies', label: 'Replies' },
  { key: 'zaps', label: 'Zaps' },
  { key: 'reposts', label: 'Reposts' },
  { key: 'likes', label: 'Likes' },
  { key: 'quiet', label: "People who don't post often" },
];
export const LEVELS = ['Off', 'Low', 'Medium', 'High'];

export const INCLUDES = [
  { key: 'byoPosts', label: 'Posts' },
  { key: 'byoReposts', label: 'Reposts' },
  { key: 'byoReplies', label: 'Replies' },
] as const;

export const LOOK_BACK = [
  { hours: 6, label: '6 hours' },
  { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '1 week' },
];

/** Every setting in words, for someone deciding whether to share or use an algorithm. */
export function describeAlgorithm(algorithm: AlgorithmSettings): { label: string; value: string }[] {
  const { people, byoDegrees, weights, boost, mute, maxPerPerson, windowHours, mediaOnly, language, zapAmounts } = algorithm;
  const from = people
    ? `${people.length} picked ${people.length === 1 ? 'person' : 'people'}`
    : byoDegrees >= 2 ? 'People you follow, and the people they follow most' : 'People you follow';
  const order = SIGNALS.filter(({ key }) => weights[key] > 0)
    .map(({ key, label }) => `${key === 'zaps' && zapAmounts ? 'Amount zapped' : label.replace(' I ', ' you ')} (${LEVELS[weights[key]].toLowerCase()})`);
  return [
    { label: 'Notes from', value: from },
    { label: 'Includes', value: INCLUDES.filter(({ key }) => algorithm[key]).map(({ label }) => label).join(', ') },
    { label: 'Only', value: [mediaOnly && 'With photos or video', LANGUAGES.find(({ code }) => code === language)?.label].filter(Boolean).join(', ') },
    { label: 'What matters', value: isNewestFirst(algorithm) ? 'Newest first' : order.join(', ') },
    { label: 'Shows more about', value: boost.join(', ') },
    { label: 'Hides notes about', value: mute.join(', ') },
    { label: 'Most per person', value: maxPerPerson ? String(maxPerPerson) : '' },
    { label: 'Looks back', value: isRanked(algorithm) ? LOOK_BACK.find(l => l.hours === windowHours)?.label ?? `${windowHours} hours` : '' },
  ].filter(({ value }) => value);
}
