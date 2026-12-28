import { SimplePool } from 'nostr-tools';
import FollowPage from './FollowPage';
import { getFollowedPubkeys } from '../utils/profileUtils';
import { fetchFromOwnRelays } from '../utils/relayLists';
import { fetchLatest } from '../utils/relayPool';

interface FollowingProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const loadFollowing = async (pool: SimplePool, pubkey: string) => {
  const filter = { kinds: [3], authors: [pubkey] };
  return getFollowedPubkeys(await fetchLatest(pool, filter) ?? await fetchFromOwnRelays(pool, pubkey, filter));
};

export default function Following(props: FollowingProps) {
  return (
    <FollowPage
      {...props}
      title="Following"
      load={loadFollowing}
      describe={count => `${count} ${count === 1 ? 'person' : 'people'}`}
      empty="Not following anyone yet"
    />
  );
}
