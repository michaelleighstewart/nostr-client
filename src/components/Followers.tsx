import { SimplePool } from 'nostr-tools';
import FollowPage from './FollowPage';
import { getFollowers } from '../utils/profileUtils';

interface FollowersProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

export default function Followers(props: FollowersProps) {
  return (
    <FollowPage
      {...props}
      title="Followers"
      load={getFollowers}
      describe={count => `The ${count} most recent followers found`}
      empty="No followers found"
    />
  );
}
