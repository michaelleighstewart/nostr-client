import { Event, SimplePool } from "nostr-tools";
import { RELAYS } from "./constants";
import { getFollowedPubkeys } from "./profileUtils";

// Second-degree networks run to tens of thousands of people, more than relays will search
const MAX_AUTHORS = 1000;

interface BYOAlgo {
    byoDegrees: number;
    byoPosts: boolean;
    byoReposts: boolean;
    byoReplies: boolean;
}

interface FollowingStructure {
    id: string;
    following: string[];
}

interface FilterAndFollowing {
    filter: any;
    followingStructure: FollowingStructure[];
}

export async function constructFilterFromBYOAlgo(byoAlgo: BYOAlgo | null, followers: string[], since: number,
    until: number, pool: SimplePool
): Promise<FilterAndFollowing> {
    const filter: any = {
        kinds: [],
        authors: followers,
        limit: 5,
        since,
        until
    };

    if (!byoAlgo) {
        filter.kinds = [1, 5, 6];
        return { filter, followingStructure: [] };
    }

    if (byoAlgo.byoPosts) filter.kinds.push(1);
    if (byoAlgo.byoReposts) filter.kinds.push(6);
    if (byoAlgo.byoReplies) filter.kinds.push(1);
    filter.kinds.push(5);

    if (filter.kinds.length === 0) filter.kinds.push(1);

    const followingStructure: FollowingStructure[] = [];

    if (byoAlgo.byoDegrees > 1) {
        const allFollowers = new Set(followers);
        const newest = new Map<string, Event>();
        const chunks: string[][] = [];
        for (let i = 0; i < followers.length; i += 50) chunks.push(followers.slice(i, i + 50));

        const events = (await Promise.all(
            chunks.map(chunk => pool.querySync(RELAYS, { kinds: [3], authors: chunk }))
        )).flat();
        events.forEach(event => {
            const existing = newest.get(event.pubkey);
            if (!existing || event.created_at > existing.created_at) newest.set(event.pubkey, event);
        });
        newest.forEach((event, id) => {
            const following = getFollowedPubkeys(event);
            followingStructure.push({ id, following });
            following.forEach(f => allFollowers.add(f));
        });

        filter.authors = Array.from(allFollowers).slice(0, MAX_AUTHORS);
    }

    return { filter, followingStructure };
}