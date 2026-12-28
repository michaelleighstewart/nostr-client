import { SimplePool } from 'nostr-tools';
import { expect, test, vi } from 'vitest';

const answers = vi.hoisted(() => ({ byRelay: [] as (() => Promise<{ events: object[]; answered: boolean }>)[] }));
vi.mock('./relayPool', async original => {
  let asked = 0;
  return { ...await original<typeof import('./relayPool')>(), queryRelay: () => answers.byRelay[asked++ % 4]() };
});

import { loadNotesPage } from './personNotes';

const note = (id: string, created_at: number, content = 'Hi') => ({ id, created_at, content, kind: 1, tags: [], pubkey: 'p', sig: '' });
const page = (prefix: string, newest: number) => Array.from({ length: 15 }, (_, i) => note(`${prefix}${i}`, newest - i));
const never = () => new Promise<never>(() => { /* hangs */ });

test('shows notes without waiting for a relay that never answers', async () => {
  answers.byRelay = [async () => ({ events: [note('a', 5), note('b', 4)], answered: true }), async () => ({ events: [note('a', 5)], answered: true }), never, never];
  const shown: string[] = [];
  expect(await loadNotesPage({} as SimplePool, 'p', null, new Set(), { onNotes: notes => shown.push(...notes.map(({ id }) => id)), onMore: () => { throw new Error('no more'); } })).toBe(true);
  expect(shown).toEqual(['a', 'b']);
});

test('says where each relay with more to give left off', async () => {
  const empty = async () => ({ events: [], answered: true });
  answers.byRelay = [async () => ({ events: page('a', 100), answered: true }), async () => ({ events: page('b', 50), answered: true }), empty, empty];
  const more: number[] = [];
  await loadNotesPage({} as SimplePool, 'p', null, new Set(), { onNotes: () => {}, onMore: before => more.push(before) });
  expect(more).toEqual([86, 36]);
});

test('knows when no relay answered', async () => {
  const down = async () => ({ events: [], answered: false });
  answers.byRelay = [down, down, down, down];
  expect(await loadNotesPage({} as SimplePool, 'p', null, new Set(), { onNotes: () => {}, onMore: () => {} })).toBe(false);
});
