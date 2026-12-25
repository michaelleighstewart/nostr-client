import { SimplePool } from 'nostr-tools';
import { validPeople } from './algoStorage';
import { queryFast } from './relayPool';

export interface PersonList {
  id: string;
  name: string;
  people: string[];
}

/** Follow sets and starter packs (NIP-51) */
const KINDS = [30000, 39089];

/** The lists of people someone has made, newest first. Private entries can't be read, so lists of only those are left out. */
export async function fetchPeopleLists(pool: SimplePool, pubkey: string): Promise<PersonList[]> {
  const newest = new Map<string, { at: number; list: PersonList }>();
  for (const { kind, created_at, tags } of await queryFast(pool, { kinds: KINDS, authors: [pubkey] })) {
    const value = (name: string) => tags.find(tag => tag[0] === name)?.[1]?.trim();
    const id = `${kind}:${value('d') ?? ''}`;
    if ((newest.get(id)?.at ?? 0) >= created_at) continue;
    const people = validPeople(tags.filter(tag => tag[0] === 'p').map(tag => tag[1]));
    newest.set(id, { at: created_at, list: { id, name: value('title') || value('name') || value('d') || 'Untitled list', people } });
  }
  return [...newest.values()].sort((a, b) => b.at - a.at).map(({ list }) => list).filter(({ people }) => people.length > 0);
}
