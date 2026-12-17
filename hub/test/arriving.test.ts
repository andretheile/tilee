// Arriving (shell/src/arriving.ts): the table from the two answers of First steps' step 1 to tag
// words, which entries may be suggested at all, their order, and the design's two worked results
// on the hub's own library, as GET /api/library lists it.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ANSWERS, SHOWN, suggest, suggestable, TICKED, TOPICS, WHO, type Answers } from '../../shell/src/arriving.ts';
import { needsTakeStep } from '../../shell/src/gallery.ts';
import type { LibraryEntry } from '../src/shared/types.ts';
import { removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});
afterAll(removeTempDirs);

/** An entry as the library lists it: by default a starter without a script, its tags as given. */
function entry(id: string, tags: string[], more: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id,
    version: 1,
    title: id,
    description: '',
    tags,
    by: { name: 'Tilee' },
    hasScript: false,
    contacts: [],
    wantsSecrets: [],
    taken: 0,
    mine: false,
    starter: true,
    widget: id,
    ...more,
  } as LibraryEntry;
}

const GALLERY: LibraryEntry['gallery'] = { id: 'g', host: null };
const ask = (who: Answers['who'], ...topics: Answers['topics'][number][]): Answers => ({ who, topics });
const ids = (list: LibraryEntry[]) => list.map((e) => e.id);
const en = { workspaceReady: false, lang: 'en' as const };

describe('the table', () => {
  it('has a row for every answer, in lower case, and no tag word under two topics', () => {
    expect(Object.keys(ANSWERS.who).sort()).toEqual([...WHO].sort());
    expect(Object.keys(ANSWERS.topics).sort()).toEqual([...TOPICS].sort());
    const words = TOPICS.flatMap((topic) => ANSWERS.topics[topic]);
    expect(words.length).toBeGreaterThan(0);
    expect(new Set(words).size).toBe(words.length);
    for (const word of [...words, ...WHO.flatMap((w) => [...ANSWERS.who[w].wanted, ...ANSWERS.who[w].unwanted])]) expect(word).toBe(word.toLowerCase());
    expect(SHOWN).toBe(4);
    expect(TICKED).toBe(3);
  });
});

describe('which entries may be suggested', () => {
  it('only what the gallery’s own take adds without its step (needsTakeStep): a starter, nothing more to say yes to', () => {
    expect(suggestable(entry('a', []), false)).toBe(true);
    // Another person's idea of a followed gallery: its take first says who wrote its page.
    expect(needsTakeStep(entry('idea', [], { starter: false, gallery: GALLERY }))).toBe(true);
    expect(suggestable(entry('idea', [], { starter: false, gallery: GALLERY }), false)).toBe(false);
    // The person's own idea in a gallery is taken without the step, so the rule lets it through.
    expect(suggestable(entry('own idea', [], { starter: false, mine: true, gallery: GALLERY }), false)).toBe(true);
    // A person's offer here: never.
    expect(suggestable(entry('offer', [], { starter: false }), false)).toBe(false);
    expect(suggestable(entry('secret', [], { wantsSecrets: ['KEY'] }), true)).toBe(false);
    expect(suggestable(entry('project', [], { project: {} as LibraryEntry['project'] }), true)).toBe(false);
    expect(suggestable(entry('playbook', [], { playbook: {} as LibraryEntry['playbook'] }), true)).toBe(false);
    expect(suggestable(entry('placed', [], { onBoard: [{ widget: 'placed' } as NonNullable<LibraryEntry['onBoard']>[number]] }), false)).toBe(false);
  });

  it('a script only in a starter, and only once the workspace is ready', () => {
    expect(suggestable(entry('script', [], { hasScript: true }), false)).toBe(false);
    expect(suggestable(entry('script', [], { hasScript: true }), true)).toBe(true);
    expect(suggestable(entry('idea', [], { hasScript: true, starter: false, gallery: GALLERY }), true)).toBe(false);
  });
});

describe('the order', () => {
  it('more topics met first, then the wanted word of question 1, then starters, the most taken and the title', () => {
    const list = [
      entry('b-one', ['money']),
      entry('both', ['money', 'tasks']),
      entry('a-one', ['money']),
      entry('family', ['money', 'family']),
      entry('taken', ['money'], { taken: 5 }),
      entry('idea', ['money', 'family'], { starter: false, mine: true, gallery: GALLERY }),
      entry('other idea', ['money', 'family', 'tasks'], { starter: false, gallery: GALLERY }),
    ];
    expect(ids(suggest(list, ask('family', 'money', 'everyday'), en))).toEqual(['both', 'family', 'idea', 'taken']);
    expect(ids(suggest(list.slice(0, 3), ask(null, 'money'), en))).toEqual(['a-one', 'b-one', 'both']);
  });

  it('“Just me” leaves out what is made for a flatshare or for people', () => {
    const list = [entry('mine', ['tasks']), entry('flat', ['tasks', 'flatshare']), entry('people', ['tasks', 'people'])];
    expect(ids(suggest(list, ask('me', 'everyday'), en))).toEqual(['mine']);
    expect(ids(suggest(list, ask('flatshare', 'everyday'), en))).toEqual(['flat', 'mine', 'people']);
  });

  it('no topic chosen counts as all four', () => {
    const list = [entry('m', ['money']), entry('h', ['habits']), entry('none', ['other'])];
    expect(ids(suggest(list, ask(null), en))).toEqual(['h', 'm']);
  });
});

describe('without a match', () => {
  it('suggests nothing when no tag meets a chosen topic', () => {
    expect(suggest([entry('w', ['weather']), entry('v', ['vocabulary'])], ask('me', 'money'), en)).toEqual([]);
    expect(suggest([], ask('family', 'everyday'), en)).toEqual([]);
  });

  it('on a gallery without starters suggests nothing: each idea’s take has its step', () => {
    const idea = (id: string, tags: string[]) => entry(id, tags, { starter: false, gallery: GALLERY });
    const list = [idea('rent', ['money', 'flatshare']), idea('plants', ['household']), idea('offer', ['money'])];
    list[2]!.gallery = undefined;
    expect(suggest(list, ask('flatshare', 'money', 'everyday'), en)).toEqual([]);
  });
});

describe('the design’s worked results, on the hub’s own library', () => {
  async function library(): Promise<LibraryEntry[]> {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    return (await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library?lang=en', { as: 'alice' })).body.entries;
  }
  const titles = (list: LibraryEntry[]) => list.map((e) => e.title);

  it('just me, money: Budget, Contracts, Meter readings and Warranties; a flatshare, everyday: Chores, Shared to-dos, Shopping list and To-do', async () => {
    const entries = await library();
    expect(titles(suggest(entries, ask('me', 'money'), en))).toEqual(['Budget', 'Contracts', 'Meter readings', 'Warranties']);
    expect(titles(suggest(entries, ask('flatshare', 'everyday'), en))).toEqual(['Chores', 'Shared to-dos', 'Shopping list', 'To-do']);
  });

  it('Weather, with its script, only on a board whose workspace is ready', async () => {
    const entries = await library();
    expect(titles(suggest(entries, ask('me', 'everyday'), en))).not.toContain('Weather');
    expect(titles(suggest(entries, ask('me', 'everyday'), { workspaceReady: true, lang: 'en' }))).toEqual(['Shopping list', 'To-do', 'Weather']);
  });
});
