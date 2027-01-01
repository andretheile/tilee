// What a tile and its board say to each other, by the script interface every tile has (docs/publishing.md,
// "The `board` object"): its data and who changed it, its people and their marks, questions, lines for Now, its language
// and its theme.

import { expect, test } from '@playwright/test';
import { DEFAULT_THEME, themeBase, themeTokenSet } from '../../shell/src/shared/theme.ts';
import { init, TileFrame } from '../support/tile-frame.ts';

const BOB = { id: 'bob', name: 'Bob Brother' };

test('a tile has its name and theme before its board answers, and its data after', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const tile = await TileFrame.open(page, undefined, { theme: themeTokenSet({ ...DEFAULT_THEME, mode: 'auto' }) });
  expect(await tile.is('[board.name, typeof board.data, board.theme.mode, document.documentElement.style.colorScheme]')).toEqual(['todo', 'undefined', 'dark', 'dark']);
  const set = await tile.is<string[]>('[...document.documentElement.style].filter((name) => name.startsWith("--board-"))');
  expect(set.sort()).toEqual(
    ['accent', 'accent-fg', 'bg', 'border', 'danger', 'fg', 'font', 'gap', 'glow', 'muted', 'radius', 'shadow', 'success', 'surface', 'warning'].map((name) => `--board-${name}`),
  );
  await tile.is('(window.seen = [], board.onData((data) => { seen.push(data); }), null)');
  await tile.tell(init({ data: { a: 1 }, updatedAt: 't1' }));
  expect(await tile.is('seen')).toEqual([{ a: 1 }]);
});

test('larger text is a zoom, and a translucent tile leaves its surface to the board', async ({ page }) => {
  const theme = { ...themeBase('soft'), mode: 'light' as const, fontSize: 'large' as const, background: { kind: 'gradient' as const, preset: 'dusk' as const }, tileOpacity: 0.7 };
  const tile = await TileFrame.open(page, undefined, { theme: themeTokenSet(theme) });
  expect(await tile.is('["zoom", "--board-surface", "--board-glow"].map((name) => document.documentElement.style.getPropertyValue(name))')).toEqual(['1.12', 'transparent', 'none']);
  expect(await tile.is('document.documentElement.style.getPropertyValue("--board-shadow")')).toMatch(/rgb\(/);
  // The token keeps the solid colour, for tiles that compute with it.
  expect(await tile.is('board.theme')).toMatchObject({ surface: '#fdfcff', zoom: 1.12, style: 'soft', fontSize: 'large' });
});

test.describe('a file dragged over a tile', () => {
  const over = (tile: TileFrame, types: string[]) =>
    tile.is(`(() => {
      const dataTransfer = new DataTransfer();
      for (const type of ${JSON.stringify(types)}) type === 'Files' ? dataTransfer.items.add(new File(['x'], 'secret-name.txt')) : dataTransfer.setData(type, 'x');
      document.body.dispatchEvent(new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true }));
    })()`);

  test('is told to the board, and nothing of the file with it', async ({ page }) => {
    const tile = await TileFrame.open(page);
    await over(tile, ['Files']);
    expect(await tile.hears('board:file-drag')).toEqual({ type: 'board:file-drag' });
  });

  for (const [why, html, types] of [
    ['the tile handles the drag', '<body><script>addEventListener("dragover", (event) => event.preventDefault(), true)</script></body>', ['Files']],
    ['the tile has a field for files', '<body><input type="file"></body>', ['Files']],
    ['it is no file', '<body></body>', ['text/plain']],
    ['it is a picture of the page itself', '<body></body>', ['text/uri-list', 'text/html', 'Files']],
  ] as const) {
    test(`stays the tile's own where ${why}`, async ({ page }) => {
      const tile = await TileFrame.open(page, html);
      await over(tile, [...types]);
      await tile.tell();
      expect(await tile.said('board:file-drag')).toEqual([]);
    });
  }
});

test.describe('the language of a tile', () => {
  const spoken = (tile: TileFrame) => tile.is('[board.lang, board.locale, document.documentElement.lang]');

  test("is its page's, with the locale of its address, and its root says it unless it says its own", async ({ page }) => {
    const query = (locale: string) => `?v=draft&t=1.x&locale=${locale}`;
    expect(await spoken(await TileFrame.open(page, undefined, { language: 'de', query: query('de-AT') }))).toEqual(['de', 'de-AT', 'de']);
    expect(await spoken(await TileFrame.open(page, '<!doctype html><html lang="en"><body></body></html>', { language: 'de', query: query('de-AT') }))).toEqual(['de', 'de-AT', 'en']);
    const tile = await TileFrame.open(page, undefined, { language: 'en', query: query('en-gb') });
    expect(await spoken(tile)).toEqual(['en', 'en-GB', 'en']);
    // Fixed: they belong to a frozen board.
    expect(await tile.refusal('(async () => { "use strict"; Object.assign(board, { lang: "de" }); })()')).not.toBeNull();
  });

  test('is all there is of a locale that is not one, or not of the language', async ({ page }) => {
    for (const query of ['', '?locale=fr-FR', '?locale=de-AT', '?locale=en-a', '?locale=%E0', '?locale=en-GB-1-2-3']) {
      expect(await spoken(await TileFrame.open(page, undefined, { language: 'en', query })), query).toEqual(['en', 'en', 'en']);
    }
  });

  for (const [browsers, spoke] of [['de-CH', 'de'], ['fr-FR', 'en'], ['en-US', 'en']] as const) {
    test.describe('where its address names none', () => {
      test.use({ locale: browsers });
      test(`is ${spoke} in a browser that speaks ${browsers}`, async ({ page }) => {
        expect(await spoken(await TileFrame.open(page))).toEqual([spoke, spoke, spoke]);
      });
    });
  }
});

test.describe("a tile's data", () => {
  const FIRST = init({ data: { n: 1 }, updatedAt: 't1' });
  const write = (tile: TileFrame, at = 0) => tile.hears('board:set-data', at);
  /** The board stored the write, or did not. */
  const answer = async (tile: TileFrame, at: number, fields: Record<string, unknown>) => tile.tell({ type: 'board:set-data-result', id: (await write(tile, at)).id, ...fields });
  const plus = (n: number) => `board.update((data) => ({ n: data.n + ${n} }))`;
  /** Two changes, one right after the other; the test looks at both before it answers the first. */
  const begun = async (tile: TileFrame, ...changes: string[]) => {
    const all = [];
    for (const change of changes) {
      const before = (await tile.said('board:set-data')).length;
      all.push(tile.is(change));
      await write(tile, before);
    }
    return all;
  };

  test('says who changed it last before any listener runs, and never who is looking', async ({ page }) => {
    const tile = await TileFrame.open(page);
    await tile.is('(window.seen = [], board.onData(() => { seen.push([board.by, board.byMe]); }), null)');
    const data = (n: number, fields: object) => ({ type: 'board:data', data: { n }, updatedAt: `t${n}`, ...fields });
    await tile.tell(
      init({ data: { n: 1 }, updatedAt: 't1', by: BOB, byMe: true }),
      data(2, { by: null, byMe: false }),
      // "By me" without anybody is nobody, and so is somebody without a name.
      data(3, { byMe: true }),
      data(4, { by: { id: 7 }, byMe: false }),
      // The same version again reaches the tile once.
      data(4, { by: null, byMe: false }),
    );
    expect(await tile.is('seen')).toEqual([[BOB, true], [null, false], [null, false], [null, false]]);
    expect(await tile.is('Object.keys(board)')).not.toContain('viewer');
    expect(JSON.stringify(await tile.said())).not.toContain('bob');
  });

  test('is changed on top of the version it was made of, and the change is answered with what was stored', async ({ page }) => {
    const tile = await TileFrame.open(page, undefined, { answer: FIRST });
    // A careless change of the data it is given does not reach `board.data`.
    const [done] = await begun(tile, 'board.update((data) => { data.n = 99; return { n: 2 }; })');
    expect(await write(tile)).toEqual({ type: 'board:set-data', id: expect.any(Number), data: { n: 2 }, base: 't1' });
    expect(await tile.is('board.data')).toEqual({ n: 1 });
    await answer(tile, 0, { ok: true, updatedAt: 't2' });
    expect(await done).toEqual({ n: 2 });
    // What is set as it is names no version: it replaces whatever is there.
    await begun(tile, 'void board.setData({ n: 5 })');
    expect(await write(tile, 1)).not.toHaveProperty('base');
  });

  test('is changed anew when somebody else was first, five times in all', async ({ page }) => {
    const tile = await TileFrame.open(page, undefined, { answer: FIRST });
    const tried = tile.refusal('(window.given = [], board.update((data) => { given.push(data); return { n: data.n + 1 }; }))');
    for (let i = 0; i < 5; i++) {
      expect((await write(tile, i)).base).toBe(i === 0 ? 't1' : `c${i}`);
      await answer(tile, i, { ok: false, code: 'changed', error: 'changed', data: { n: 10 * (i + 1) }, updatedAt: `c${i + 1}` });
    }
    expect((await tried)?.message).toMatch(/tried 5 times/);
    expect(await tile.is('given')).toEqual([1, 10, 20, 30, 40].map((n) => ({ n })));
    expect(await tile.said('board:set-data')).toHaveLength(5);

    // One that succeeds at the second try stores what it makes of the newer data, also of none.
    const again = tile.is('board.update((data) => ({ n: (data?.n ?? 0) + 1 }))');
    await answer(tile, 5, { ok: false, code: 'changed', data: null, updatedAt: null });
    expect(await write(tile, 6)).toMatchObject({ data: { n: 1 }, base: null });
    await answer(tile, 6, { ok: true, updatedAt: 'x' });
    expect(await again).toEqual({ n: 1 });
  });

  test('takes a change made of one that is still on its way, and settles each with the write that stored it', async ({ page }) => {
    const tile = await TileFrame.open(page, undefined, { answer: FIRST });
    const add = (text: string) => `board.update((data) => ({ items: [...(data.items ?? []), "${text}"] }))`;
    const [first, second, third] = await begun(tile, add('a'), add('b'), add('c'));
    const [a, b, c] = await tile.said('board:set-data');
    expect(a).toEqual({ type: 'board:set-data', id: a!.id, data: { items: ['a'] }, base: 't1' });
    expect(b).toEqual({ type: 'board:set-data', id: b!.id, data: { items: ['a', 'b'] }, base: 't1', after: a!.id });
    expect(c).toEqual({ type: 'board:set-data', id: c!.id, data: { items: ['a', 'b', 'c'] }, base: 't1', after: b!.id });
    // The first is stored; the second gave its place to the third, which holds it.
    await answer(tile, 0, { ok: true, updatedAt: 't2' });
    expect(await first).toEqual({ items: ['a'] });
    await answer(tile, 1, { ok: false, error: 'replaced' });
    // The third meets somebody else's change: what is not stored yet is made again, in its order.
    await answer(tile, 2, { ok: false, code: 'changed', data: { items: ['a', 'x'] }, updatedAt: 't3' });
    const last = await write(tile, 3);
    expect(last).toMatchObject({ data: { items: ['a', 'x', 'b', 'c'] }, base: 't3' });
    expect(last).not.toHaveProperty('after');
    await answer(tile, 3, { ok: true, updatedAt: 't4' });
    expect(await Promise.all([second, third])).toEqual([{ items: ['a', 'x', 'b', 'c'] }, { items: ['a', 'x', 'b', 'c'] }]);
  });

  test('loses only the change that was refused, not the one before it or after it', async ({ page }) => {
    const tile = await TileFrame.open(page, undefined, { answer: FIRST });
    const [first] = await begun(tile, plus(1));
    const second = tile.refusal(plus(10));
    expect(await tile.refusal('board.update(() => { throw new Error("no"); })')).toMatchObject({ message: 'no' });
    expect([(await write(tile, 0)).data, (await write(tile, 1)).data]).toEqual([{ n: 2 }, { n: 12 }]);
    await answer(tile, 1, { ok: false, error: 'no press', code: 'no_gesture' });
    expect((await second)?.message).toContain('no press');
    const [third] = await begun(tile, plus(100));
    expect(await write(tile, 2)).toMatchObject({ data: { n: 102 }, after: (await write(tile, 0)).id });
    await answer(tile, 0, { ok: true, updatedAt: 't2' });
    await answer(tile, 2, { ok: true, updatedAt: 't3' });
    expect(await Promise.all([first, third])).toEqual([{ n: 2 }, { n: 102 }]);
  });

  test('keeps every change on an older board, which knows nothing of the order', async ({ page }) => {
    const tile = await TileFrame.open(page, undefined, { answer: FIRST });
    const [first, second] = await begun(tile, plus(1), plus(1));
    await tile.tell({ type: 'board:data', data: { n: 2 }, updatedAt: 't2', by: null, byMe: false });
    await answer(tile, 0, { ok: true, updatedAt: 't2' });
    await answer(tile, 1, { ok: false, code: 'changed', data: { n: 2 }, updatedAt: 't2' });
    await first;
    expect(await write(tile, 2)).toMatchObject({ data: { n: 3 }, base: 't2' });
    await answer(tile, 2, { ok: true, updatedAt: 't3' });
    expect(await second).toEqual({ n: 3 });
  });

  test('is given up after half a minute without an answer, but never while the board says that the write waits', async ({ page }) => {
    await page.clock.install();
    const tile = await TileFrame.open(page, undefined, { answer: FIRST });
    let refused: { message: string } | null = null;
    const done = tile.refusal('board.update(() => ({ n: 2 }))').then((refusal) => (refused = refusal));
    const { id } = await write(tile);
    await tile.tell({ type: 'board:set-data-waits', id, waiting: true });
    await page.clock.runFor(120_000);
    await tile.tell();
    expect(refused).toBeNull();
    await tile.tell({ type: 'board:set-data-waits', id, waiting: false });
    await page.clock.runFor(31_000);
    expect((await done)?.message).toBe('board.update: the board did not answer');
    // The next change is made of what is stored.
    await begun(tile, `void ${plus(5)}`);
    expect(await write(tile, 1)).toEqual({ type: 'board:set-data', id: expect.any(Number), data: { n: 6 }, base: 't1' });
  });

  test('is not written where the tile may only be read, and no try follows a refusal that is not about a change', async ({ page }) => {
    const viewer = await TileFrame.open(page, undefined, { answer: init({ readOnly: true, data: { n: 1 }, updatedAt: 't1' }) });
    await viewer.tell();
    expect((await viewer.refusal('board.update(() => ({}))'))?.message).toMatch(/read-only/);
    expect((await viewer.refusal('board.setData({})'))?.message).toMatch(/read-only/);
    expect(await viewer.said('board:set-data')).toEqual([]);

    const editor = await TileFrame.open(page);
    // Made before the first data are there: it waits for them.
    const early = editor.refusal('board.update((data) => ({ seen: data }))');
    await editor.tell();
    expect(await editor.said('board:set-data')).toEqual([]);
    await editor.tell(FIRST);
    expect(await write(editor)).toMatchObject({ data: { seen: { n: 1 } }, base: 't1' });
    await answer(editor, 0, { ok: false, error: 'This widget is read-only here.' });
    expect((await early)?.message).toContain('This widget is read-only here.');
    expect((await editor.refusal('board.update(() => undefined)'))?.message).toMatch(/not JSON-serializable/);
    expect(await editor.said('board:set-data')).toHaveLength(1);
  });
});

test.describe("a tile's questions to its people", () => {
  const QUESTION = { id: 'as_1', text: 'Who can drive?', answers: ['Yes', 'No'], need: 1, until: '2027-01-08T08:00:00.000Z', asked: 3, counts: [0, 1], named: [], change: null };
  const HEARD = '<body><script>window.heard = []; board.onData(() => { heard.push("data"); }); board.onAsks((asks) => { heard.push(asks && asks.length); });</script></body>';
  const of = (tile: TileFrame) => tile.is('[board.asks, board.canAsk]');

  test('are none where the board gives none (a page, a public link, a preview), and nothing said later opens them', async ({ page }) => {
    const tile = await TileFrame.open(page, HEARD, { answer: init() });
    await tile.tell({ type: 'board:asks', asks: { asks: [QUESTION], can: true } });
    expect(await tile.is('heard')).toEqual(['data', null]);
    expect(await of(tile)).toEqual([null, false]);
    expect(await tile.refusal('board.ask({ text: "Who can drive?" })')).toMatchObject({ code: 'not_here' });
    expect(await tile.said('board:ask')).toEqual([]);
  });

  test('are the open ones, frozen, and every change of them is told after the data', async ({ page }) => {
    const tile = await TileFrame.open(page, HEARD, { answer: init({ asks: { asks: [], can: true } }) });
    await tile.tell({ type: 'board:asks', asks: { asks: [QUESTION], can: false } });
    expect(await tile.is('heard')).toEqual(['data', 0, 1]);
    expect(await of(tile)).toEqual([[QUESTION], false]);
    expect(await tile.is('Object.isFrozen(board.asks[0])')).toBe(true);
  });

  test('are handed to the board, whose refusal the tile gets with its code', async ({ page }) => {
    const tile = await TileFrame.open(page, HEARD, { answer: init({ asks: { asks: [], can: true } }) });
    const asking = tile.refusal('board.ask({ text: "Who can drive?", until: new Date("2027-01-08T08:00:00Z"), change: { list: "rides", id: "r1", set: { who: "$name" } } })');
    const { id, request } = await tile.hears('board:ask');
    expect(request).toEqual({ text: 'Who can drive?', until: '2027-01-08T08:00:00.000Z', change: { list: 'rides', id: 'r1', set: { who: '$name' } } });
    await tile.tell({ type: 'board:ask-result', id, ok: true });
    expect(await asking).toBeNull();

    const refused = tile.refusal('board.ask({ text: "Who can drive?" })');
    await tile.tell({ type: 'board:ask-result', id: (await tile.hears('board:ask', 1)).id, ok: false, code: 'no_press', error: 'press first' });
    expect(await refused).toEqual({ code: 'no_press', message: 'board.ask: press first' });
    for (const wrong of ['undefined', '"Who can drive?"', '{ answers: ["Yes", "No"] }']) expect(await tile.refusal(`board.ask(${wrong})`), wrong).toMatchObject({ code: 'invalid_ask' });
    expect(await tile.said('board:ask')).toHaveLength(2);
  });
});

test.describe("a tile's lines for Now", () => {
  test.use({ timezoneId: 'Europe/Berlin' });

  test('wait until the board is there, and go to it with times and days as text', async ({ page }) => {
    const tile = await TileFrame.open(page);
    const done = tile.refusal(`board.setNow([
      { text: 'Maya turns 30 tomorrow', from: new Date('2026-12-15T23:00:00Z'), until: new Date('2026-12-16T23:00:00Z') },
      { text: 'Bin day', until: '2026-12-16T07:00:00Z', due: '2026-12-16' },
      { text: 'Tax', until: '2026-12-16T07:00:00Z', due: new Date(2026, 0, 5, 23, 30), done: { list: 'items', id: 7, set: { done: true } } },
    ])`);
    await tile.tell();
    expect(await tile.said('board:now')).toEqual([]);
    await tile.tell(init());
    const { id, lines } = await tile.hears('board:now');
    expect(lines).toEqual([
      { text: 'Maya turns 30 tomorrow', from: '2026-12-15T23:00:00.000Z', until: '2026-12-16T23:00:00.000Z' },
      { text: 'Bin day', until: '2026-12-16T07:00:00Z', due: '2026-12-16' },
      // The day as the person looking has it.
      { text: 'Tax', until: '2026-12-16T07:00:00Z', due: '2026-01-05', done: { list: 'items', id: 7, set: { done: true } } },
    ]);
    await tile.tell({ type: 'board:now-result', id, ok: true });
    expect(await done).toBeNull();
  });

  test("are refused with the board's reason and code, and at once when they are no list", async ({ page }) => {
    const tile = await TileFrame.open(page, undefined, { answer: init() });
    expect((await tile.refusal('board.setNow({ text: "one" })'))?.message).toMatch(/board\.setNow expects a list/);
    const refused = tile.refusal('board.setNow([{ text: "x".repeat(81), until: "2026-12-16T07:00:00Z" }])');
    const { id } = await tile.hears('board:now');
    // The answer to another call settles nothing.
    await tile.tell(
      { type: 'board:now-result', id: id + 1, ok: true },
      { type: 'board:now-result', id, ok: false, error: 'line 1: text may have at most 80 characters', code: 'invalid_lines' },
    );
    expect(await refused).toEqual({ message: 'board.setNow: line 1: text may have at most 80 characters', code: 'invalid_lines' });
  });
});

test.describe("a tile's people", () => {
  const ALICE = { id: 'alice', name: 'Alice Owner' };
  const at = '2026-12-03T10:00:00.000Z';
  const PEOPLE = { people: [{ ...ALICE, owner: true }, BOB], me: 'bob', marks: { dishes: [{ by: ALICE, value: true, at }] } };
  const HEARD =
    '<body><script>window.people = []; window.marks = []; board.onPeople((all) => { people.push(all); }); board.onMarks((all, key) => { marks.push([all, key]); });</script></body>';
  const knows = (page: Parameters<typeof TileFrame.open>[0]) => TileFrame.open(page, HEARD, { answer: init({ people: PEOPLE }) });
  const all = (tile: TileFrame) => tile.is('[board.people, board.me, board.marks]');

  test('are nobody in a tile that does not know them, which is told nothing and says nothing of them', async ({ page }) => {
    const tile = await TileFrame.open(page, HEARD, { answer: init() });
    await tile.tell();
    expect(await all(tile)).toEqual([null, null, null]);
    expect(await tile.is('people')).toEqual([null]);
    expect(await tile.refusal('board.setMark("dishes")')).toMatchObject({ code: 'no_people' });
    expect(await tile.said('board:mark')).toEqual([]);
  });

  test('are those who said yes, who of them looks, and their marks, frozen', async ({ page }) => {
    const tile = await knows(page);
    await tile.tell();
    expect(await all(tile)).toEqual([PEOPLE.people, BOB, PEOPLE.marks]);
    expect(await tile.is('[people, marks]')).toEqual([[PEOPLE.people], [[PEOPLE.marks, null]]]);
    expect(await tile.is('[board.people, board.marks, board.marks.dishes[0]].map(Object.isFrozen)')).toEqual([true, true, true]);
  });

  test('come from its board alone, whoever else speaks to the tile', async ({ page }) => {
    const tile = await knows(page);
    const forged = { type: 'board:people', people: { people: [{ id: 'mallory', name: 'Mallory' }], me: 'mallory', marks: {} } };
    // Another frame of the board's own page, and the tile's page itself.
    await page.evaluate((message) => {
      const other = document.body.appendChild(document.createElement('iframe'));
      const script = other.contentDocument!.createElement('script');
      script.textContent = `parent.frames[0].postMessage(${JSON.stringify(message)}, '*')`;
      other.contentDocument!.body.append(script);
    }, forged);
    await tile.is(`(window.postMessage(${JSON.stringify(forged)}, '*'), null)`);
    await tile.tell({ type: 'board:marks', key: 'bins', marks: [{ by: BOB, value: 'me', at }] });
    expect(await all(tile)).toEqual([PEOPLE.people, BOB, { ...PEOPLE.marks, bins: [{ by: BOB, value: 'me', at }] }]);
    // A mark without its person is none, and a tile that stops knowing its people loses all of it.
    await tile.tell({ type: 'board:marks', key: 'bins', marks: [{ value: 'forged', at }] });
    expect(await tile.is('board.marks')).toEqual(PEOPLE.marks);
    await tile.tell({ type: 'board:people', people: null });
    expect(await all(tile)).toEqual([null, null, null]);
  });

  test('are told anew only when they, who looks, or the marks differ', async ({ page }) => {
    const tile = await knows(page);
    const heard = () => tile.is('[people.length, marks.length]');
    await tile.tell({ type: 'board:people', people: PEOPLE }, { type: 'board:marks', key: 'dishes', marks: PEOPLE.marks.dishes });
    expect(await heard()).toEqual([1, 1]);
    await tile.tell({ type: 'board:people', people: { ...PEOPLE, people: [...PEOPLE.people, { id: 'pp_carol', name: 'Carol' }] } });
    expect(await heard()).toEqual([2, 1]);
  });

  test('make their own mark and take it back, and several at once', async ({ page }) => {
    const tile = await knows(page);
    const marks = [{ by: BOB, value: { coming: true }, at }];
    const set = tile.is('board.setMark("bins", { coming: true })');
    const first = await tile.hears('board:mark');
    expect(first).toEqual({ type: 'board:mark', id: expect.any(Number), key: 'bins', value: { coming: true } });
    await tile.tell({ type: 'board:mark-result', id: first.id, ok: true, marks });
    expect(await set).toEqual(marks);
    expect(await tile.is('board.marks.bins')).toEqual(marks);

    const clear = tile.refusal('board.clearMark("bins")');
    const second = await tile.hears('board:mark', 1);
    expect(second).toEqual({ type: 'board:mark', id: expect.any(Number), key: 'bins', clear: 'mine' });
    await tile.tell({ type: 'board:mark-result', id: second.id, ok: false, error: 'no press', code: 'no_press' });
    expect(await clear).toMatchObject({ code: 'no_press' });

    // A mark says yes when it says nothing else.
    await tile.is('(board.setMark("dishes").catch(() => {}), null)');
    expect(await tile.hears('board:mark', 2)).toMatchObject({ key: 'dishes', value: true });

    const cleared = tile.is('board.clearMarks(["dishes", "bins"])');
    const several = await tile.hears('board:mark', 3);
    expect(several).toEqual({ type: 'board:mark', id: expect.any(Number), key: 'dishes', keys: ['dishes', 'bins'], clear: 'all' });
    await tile.tell({ type: 'board:mark-result', id: several.id, ok: true, marks: [], keys: { dishes: [], bins: [] } });
    expect(await cleared).toEqual({ dishes: [], bins: [] });
    expect(await tile.is('board.marks')).toEqual({});
  });

  test('are not asked for what cannot be a mark', async ({ page }) => {
    const tile = await knows(page);
    for (const wrong of ['setMark("")', 'setMark("k".repeat(121))', 'setMark("a\\nb")', 'setMark(7)', 'setMark(["dishes"])', 'clearMarks([])']) {
      expect(await tile.refusal(`board.${wrong}`), wrong).toMatchObject({ code: 'invalid_key' });
    }
    expect(await tile.refusal('board.setMark("big", "x".repeat(1023))')).toMatchObject({ code: 'mark_too_large' });
    expect(await tile.said('board:mark')).toEqual([]);
  });
});
