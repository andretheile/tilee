// What First steps suggest of the server's own library, as GET /api/library lists it: the design's two
// worked results. How it is chosen is in shell/test/arriving.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { suggest, type Answers } from '../../../shell/src/gallery/arriving.ts';
import type { LibraryEntry } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

const ask = (who: Answers['who'], ...topics: Answers['topics'][number][]): Answers => ({ who, topics });
const en = { workspaceReady: false, lang: 'en' as const };

describe('the design’s worked results, on the hub’s own library', () => {
  async function library(): Promise<LibraryEntry[]> {
    world = await createWorld();
    await world.addUser('alice');
    return (await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library?lang=en', { as: 'alice' })).body.entries;
  }
  const titles = (list: LibraryEntry[]) => list.map((e) => e.title);

  it('the notebook first; just me, money: Budget, Contracts and Meter readings; a flatshare, everyday: Chores, Shared to-dos and Shopping list', async () => {
    const entries = await library();
    expect(titles(suggest(entries, ask('me', 'money'), en))).toEqual(['Notebook', 'Budget', 'Contracts', 'Meter readings']);
    expect(titles(suggest(entries, ask('flatshare', 'everyday'), en))).toEqual(['Notebook', 'Chores', 'Shared to-dos', 'Shopping list']);
  });

  it('Weather, with its script, only on a board whose workspace is ready', async () => {
    const entries = await library();
    expect(titles(suggest(entries, ask('me', 'everyday'), en))).not.toContain('Weather');
    expect(titles(suggest(entries, ask('me', 'everyday'), { workspaceReady: true, lang: 'en' }))).toEqual(['Notebook', 'Shopping list', 'To-do', 'Weather']);
  });
});
