import { AlgorithmSettings, DEFAULT_ALGORITHM, RankingWeights } from './algoStorage';

export const NO_WEIGHTS: RankingWeights = { recency: 0, network: 0, replies: 0, reposts: 0, likes: 0, zaps: 0, quiet: 0 };

export interface ReadyMade {
  description: string;
  algorithm: AlgorithmSettings;
}

const make = (name: string, description: string, settings: Partial<AlgorithmSettings>): ReadyMade =>
  ({ description, algorithm: { ...DEFAULT_ALGORITHM, ...settings, name } });

/** Where a new algorithm can start from */
export const STARTING_POINTS: ReadyMade[] = [
  make('Catch me up', 'The best of the last day', {
    byoReplies: false, maxPerPerson: 2, windowHours: 24,
    weights: { ...NO_WEIGHTS, network: 2, replies: 2, zaps: 2, likes: 1, reposts: 1 }
  }),
  make('Popular with my network', 'What people you follow are responding to', {
    byoDegrees: 2, byoReplies: false, maxPerPerson: 2, windowHours: 24, weights: { ...NO_WEIGHTS, recency: 1, network: 3 }
  }),
  make('Quiet voices', "People who don't post often, so you don't miss them", {
    byoReposts: false, byoReplies: false, maxPerPerson: 1, windowHours: 72, weights: { ...NO_WEIGHTS, recency: 1, quiet: 3 }
  }),
  make('Newest first', 'Everything in order, with no ranking', {}),
];

/** More ideas, listed in the gallery */
export const IDEAS: ReadyMade[] = [
  make('Photo wall', 'Only photos and videos, best first', {
    byoReplies: false, maxPerPerson: 2, windowHours: 72, mediaOnly: true,
    weights: { ...NO_WEIGHTS, recency: 1, network: 2, likes: 2, zaps: 1 }
  }),
  make('Big zaps', 'What people put real money behind', {
    byoDegrees: 2, byoReplies: false, maxPerPerson: 2, windowHours: 72, zapAmounts: true, weights: { ...NO_WEIGHTS, zaps: 3 }
  }),
  make('Good conversations', 'Notes that got people talking', {
    byoReposts: false, byoReplies: false, maxPerPerson: 2, windowHours: 24, weights: { ...NO_WEIGHTS, recency: 1, network: 1, replies: 3 }
  }),
  make('Week in review', "The highlights, for when you've been away", {
    byoReplies: false, maxPerPerson: 3, windowHours: 168, weights: { ...NO_WEIGHTS, network: 3, replies: 2, zaps: 2, likes: 1, reposts: 1 }
  }),
];
