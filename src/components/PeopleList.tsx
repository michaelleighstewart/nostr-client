import { nip19, SimplePool } from 'nostr-tools';
import { ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { shortNpub, toPlainText } from '../utils/format';
import { Metadata } from '../utils/interfaces';
import { loadMetadata } from '../utils/metadataLoader';
import { Follows } from '../utils/useFollows';
import { Avatar } from './ui';

const PAGE_SIZE = 30;

interface Props {
  pubkeys: string[];
  pool: SimplePool | null;
  follows: Follows;
  /** Profiles to show until the relays' own copies arrive */
  known?: Map<string, Metadata | undefined>;
  /** Something each person wrote, shown in place of their bio */
  samples?: Map<string, string>;
  /** Shown in place of the follow button */
  action?: (pubkey: string, name: string) => ReactNode;
}

/** People, with a button to follow each. Profiles load a page at a time. */
export default function PeopleList({ pubkeys, pool, follows, known, samples, action }: Props) {
  const [shown, setShown] = useState(PAGE_SIZE);
  const [profiles, setProfiles] = useState<Record<string, Metadata>>({});
  const visible = pubkeys.slice(0, shown);
  const visibleKeys = visible.join();

  useEffect(() => {
    if (!pool || !visibleKeys) return;
    let cancelled = false;
    loadMetadata(pool, visibleKeys.split(',')).then(loaded => {
      if (!cancelled) setProfiles(current => ({ ...current, ...loaded }));
    });
    return () => { cancelled = true; };
  }, [pool, visibleKeys]);

  return (
    <>
      <ul className="card divide-y divide-white/5">
        {visible.map(pubkey => {
          const profile = profiles[pubkey] ?? known?.get(pubkey);
          const name = profile?.name || shortNpub(pubkey);
          const about = toPlainText(samples?.get(pubkey) ?? profile?.about ?? '');
          return (
            <li key={pubkey} className="flex items-center gap-3 p-4">
              <Link to={`/profile/${nip19.npubEncode(pubkey)}`} className="flex items-center gap-3 min-w-0 flex-1 group">
                <Avatar src={profile?.picture} name={profile?.name} />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-white truncate group-hover:text-violet-400 transition-colors">{name}</span>
                  {about && <span className="block text-sm font-normal text-gray-400 line-clamp-2 break-words">{about}</span>}
                </span>
              </Link>
              {action ? action(pubkey, name) : <FollowButton pubkey={pubkey} name={name} follows={follows} />}
            </li>
          );
        })}
      </ul>
      {pubkeys.length > shown && (
        <div className="text-center mt-4">
          <button type="button" className="btn-secondary text-sm" onClick={() => setShown(shown + PAGE_SIZE)}>Show more</button>
        </div>
      )}
    </>
  );
}

function FollowButton({ pubkey, name, follows: { viewer, list, busy, toggle } }: { pubkey: string; name: string; follows: Follows }) {
  if (!viewer || !list || pubkey === viewer) return null;
  const following = list.has(pubkey);
  return (
    <button
      type="button"
      disabled={busy.has(pubkey)}
      onClick={() => toggle(pubkey)}
      aria-label={`${following ? 'Unfollow' : 'Follow'} ${name}`}
      className={`group/follow text-sm py-1.5 w-24 px-0 flex-shrink-0 disabled:opacity-50 ${following ? 'btn-secondary hover:!text-red-400 hover:!border-red-500' : 'btn-primary'}`}
    >
      {following ? (
        <>
          <span className="group-hover/follow:hidden">Following</span>
          <span className="hidden group-hover/follow:inline">Unfollow</span>
        </>
      ) : 'Follow'}
    </button>
  );
}
