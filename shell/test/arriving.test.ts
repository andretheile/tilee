// Arriving (shell/src/gallery/arriving.ts): the table from the two answers of First steps' step 1 to tag
// words, which entries may be suggested at all, and their order. What it suggests of a server's own
// library is in e2e/api/boards/arriving.test.ts.

import { describe, expect, it } from 'vitest';
import { ANSWERS, FIRST, SHOWN, suggest, suggestable, TICKED, TOPICS, WHO, type Answers } from '../src/gallery/arriving.ts';
import type { LibraryEntry } from '../src/server/index.ts';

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
  it('a starter and nothing else, with nothing more to say yes to', () => {
    expect(suggestable(entry('a', []), false)).toBe(true);
    // An idea of a followed gallery, another person's or the person's own: never.
    expect(suggestable(entry('idea', [], { starter: false, gallery: GALLERY }), false)).toBe(false);
    expect(suggestable(entry('own idea', [], { starter: false, mine: true, gallery: GALLERY }), false)).toBe(false);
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
  it('more topics met first, then the wanted word of question 1, then the most taken and the title; ideas left out', () => {
    const list = [
      entry('b-one', ['money']),
      entry('both', ['money', 'tasks']),
      entry('a-one', ['money']),
      entry('family', ['money', 'family']),
      entry('taken', ['money'], { taken: 5 }),
      entry('idea', ['money', 'family'], { starter: false, mine: true, gallery: GALLERY }),
      entry('other idea', ['money', 'family', 'tasks'], { starter: false, gallery: GALLERY }),
    ];
    expect(ids(suggest(list, ask('family', 'money', 'everyday'), en))).toEqual(['both', 'family', 'taken', 'a-one']);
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

  it('on a gallery without starters suggests nothing', () => {
    const idea = (id: string, tags: string[]) => entry(id, tags, { starter: false, gallery: GALLERY });
    const list = [idea('rent', ['money', 'flatshare']), idea('plants', ['household']), idea('offer', ['money'])];
    list[2]!.gallery = undefined;
    expect(suggest(list, ask('flatshare', 'money', 'everyday'), en)).toEqual([]);
  });
});

describe('the notebook', () => {
  const tiles = [entry('a', ['chores']), entry('b', ['chores']), entry('c', ['chores']), entry('d', ['chores']), entry(FIRST, ['notes'])];

  it('stands first whatever was answered, and once', () => {
    expect(ids(suggest(tiles, ask('family', 'everyday'), en))).toEqual([FIRST, 'a', 'b', 'c']);
    for (const who of WHO) for (const topic of TOPICS) expect(ids(suggest(tiles, ask(who, topic), en)).filter((id, n) => id === FIRST || n === 0)).toEqual([FIRST]);
  });

  it('is not suggested where it is on the board already', () => {
    const placed = entry(FIRST, ['notes'], { onBoard: [{ widget: 'notebook' } as NonNullable<LibraryEntry['onBoard']>[number]] });
    expect(ids(suggest([...tiles.slice(0, 2), placed], ask('family', 'everyday'), en))).toEqual(['a', 'b']);
  });
});
