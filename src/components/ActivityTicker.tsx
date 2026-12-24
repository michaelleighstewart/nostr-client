import React, { useEffect, useState } from 'react';
import { Activity } from '../utils/liveActivity';

const SHOWN = 5;

interface Props {
  activities: Activity[];
  nameOf: (pubkey: string) => string;
  onSelect: (pubkey: string) => void;
}

// [with a known person, without one]
const WORDING: Record<Activity['kind'], [string, string]> = {
  post: ['posted', 'posted'],
  reply: ['replied to', 'replied to a note'],
  repost: ['reposted', 'reposted a note'],
  like: ['liked a note by', 'liked a note'],
  zap: ['zapped', 'sent a zap']
};

const age = (at: number) => {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - at) / 60));
  if (minutes < 1) return 'now';
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
};

/** The latest few things people did, newest first. */
const ActivityTicker: React.FC<Props> = ({ activities, nameOf, onSelect }) => {
  // Keeps the ages right when nothing new arrives
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(tick => tick + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  const latest = [...activities].sort((a, b) => b.at - a.at).slice(0, SHOWN);
  const person = (pubkey: string) => (
    <button type="button" onClick={() => onSelect(pubkey)} className="font-semibold text-white hover:underline">
      {nameOf(pubkey)}
    </button>
  );

  if (latest.length === 0) return <p className="text-xs text-gray-400">No recent activity</p>;
  return (
    <ul aria-label="Recent activity" className="space-y-1 text-xs text-gray-300">
      {latest.map(({ id, kind, from, to, at }) => (
        <li key={id} className="flex gap-2">
          <span className="min-w-0 flex-1 truncate">
            {person(from)} {WORDING[kind][to ? 0 : 1]} {to && person(to)}
          </span>
          <span className="text-gray-500 shrink-0">{age(at)}</span>
        </li>
      ))}
    </ul>
  );
};

export default ActivityTicker;
