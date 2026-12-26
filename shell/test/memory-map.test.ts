// The picture of what an assistant knows, worked out (shell/src/notes: pages.ts, around.ts, sky.ts, at-rest.ts): the links lead both
// ways, the order of the picture is that of its list, nothing lies on anything else however many pages
// there are, the same notes give the same picture, and what the tile says at rest is never about
// somebody's health nor what somebody else wrote.

import { describe, expect, it } from 'vitest';
import { aboutHealth } from '../src/words/health-words.ts';
import { around, ring, smallAround } from '../src/notes/around.ts';
import { atRest, lineOf, showsAtRest } from '../src/notes/at-rest.ts';
import { EMPTY_OUTLINE, knownPages, linksByGraph, newestPage, othersKey, pageKey, tileKey, withOthers, withTiles } from '../src/notes/pages.ts';
import { skies, sky, SKY_FEW, SKY_MOST, SKY_NAMED } from '../src/notes/sky.ts';
import type { NoteListed, NotesFromOthers as NotesFromOthersResponse, NotesOutline } from '../src/server/index.ts';

type Link = [to: string, why?: string, needs?: boolean];
const entry = (path: string, links: Link[] = [], more: Partial<NoteListed> = {}): NoteListed => ({
  path, page: true, id: null, title: path, kind: 'topic', about: '', facts: 1, others: 0, newest: '2026-12-01', tiles: [], ...more,
  links: links.map(([to, why = '', needs = false]) => ({ fact: null, to, page: to === 'nowhere' || /^(tile:|@)/.test(to) ? null : to, why, needs })),
});
const outline = (...entries: NoteListed[]): NotesOutline => ({ ...EMPTY_OUTLINE, entries });
const board = (...entries: NoteListed[]) => knownPages(new Map([[null, outline(...entries)]]));
const key = (path: string) => pageKey(null, path);
/** `count` pages, each linked with a few before it, as a set of notes grows. */
const many = (count: number) => board(...Array.from({ length: count }, (_, i) => entry(`p${String(i).padStart(3, '0')}`, i === 0 ? [] : [[`p${String(Math.floor(i / 7)).padStart(3, '0')}`], [`p${String(Math.floor(i / 3)).padStart(3, '0')}`]])));

describe('the pages and their links', () => {
  it('lead both ways, each page once, with every why and who depends on whom', () => {
    const pages = board(
      entry('emil', [['swimming', 'his course'], ['swimming', 'his course'], ['swimming', 'his bag'], ['nowhere'], ['emil']]),
      entry('swimming', [['emil', 'who swims', true], ['car', 'to get there', true]]),
      entry('car'),
      entry('old.txt', [['emil']], { page: false }),
    );
    expect([...pages.keys()]).toEqual(['emil', 'swimming', 'car'].map(key));
    expect(pages.get(key('emil'))!.links).toEqual([{ to: key('swimming'), why: ['his course', 'his bag', 'who swims'], needs: 'this' }]);
    expect(pages.get(key('swimming'))!.links).toEqual([
      { to: key('car'), why: ['to get there'], needs: 'it' },
      { to: key('emil'), why: ['his course', 'his bag', 'who swims'], needs: 'it' },
    ]);
    expect(pages.get(key('car'))!.links).toEqual([{ to: key('swimming'), why: ['to get there'], needs: 'this' }]);
    expect(board(entry('a', [['b', '', true]]), entry('b', [['a', '', true]])).get(key('a'))!.links[0]!.needs).toBe('both');
  });

  it('two assistants with a page of the same name have two pages, and no link leads from one to the other', () => {
    const pages = knownPages(new Map([[null, outline(entry('emil', [['swimming']]), entry('swimming'))], ['coach', outline(entry('emil'))]]));
    expect(pages.size).toBe(3);
    expect(pages.get(pageKey('coach', 'emil'))!.links).toEqual([]);
  });

  it('begin with the page that changed last, of one day the most linked, and none where there are no pages', () => {
    expect(newestPage(board(entry('a', [], { newest: null }), entry('b', [], { newest: '2026-12-10' }), entry('c', [['a']], { newest: '2026-12-10' })))?.path).toBe('c');
    expect(newestPage(board())).toBeNull();
  });
});

describe('the tiles that pages have to do with', () => {
  const pages = board(
    entry('nora', [['emil'], ['tile:shifts', 'her shifts']], { tiles: [{ tile: 'shifts', facts: 2 }], newest: '2026-12-20' }),
    entry('running', [['tile:shifts', 'the late shifts', true], ['tile:shifts', 'her shifts'], ['tile:gone', 'an old one', true]]),
    entry('emil', [], { tiles: [{ tile: '@mira/plan', facts: 1 }] }),
  );
  const all = withTiles(pages, new Map([['shifts', 'Shifts'], ['@mira/plan', 'Week plan'], ['clock', 'Clock']]));

  it('are dots as well, linked with every page once: those they may be shown of, and no other', () => {
    expect([...all.values()].filter((page) => page.kind === 'tile').map(({ path, title }) => [path, title])).toEqual([['shifts', 'Shifts'], ['@mira/plan', 'Week plan']]);
    expect(all.get(tileKey('shifts'))!.links).toEqual([
      { to: key('nora'), why: ['her shifts'], needs: null, facts: 2 },
      { to: key('running'), why: ['the late shifts', 'her shifts'], needs: 'this', facts: 0 },
    ]);
    expect(all.get(key('running'))!.links).toEqual([{ to: tileKey('shifts'), why: ['the late shifts', 'her shifts'], needs: 'it', facts: 0 }]);
    // The pages themselves are as they were, and without a tile to show it is the same picture.
    expect(pages.get(key('running'))!.links).toEqual([]);
    expect(withTiles(pages, new Map())).toBe(pages);
  });

  it('are one for all assistants', () => {
    const both = withTiles(knownPages(new Map([[null, outline(entry('nora', [['tile:shifts']]))], ['coach', outline(entry('plan', [['tile:shifts']]))]])), new Map([['shifts', 'Shifts']]));
    expect(both.size).toBe(3);
    expect(both.get(tileKey('shifts'))!.links).toHaveLength(2);
  });

  it('are never in the middle, lead to no dots behind them, and count as no page', () => {
    const many = withTiles(board(entry('home', [['tile:shifts']]), ...['a', 'b', 'c', 'd'].map((path) => entry(path, [['tile:shifts']]))), new Map([['shifts', 'Shifts']]));
    const small = smallAround(many, many.get(key('home'))!, 5);
    expect([small.centre.path, small.neighbours.map((one) => [one.page.path, one.behind])]).toEqual(['home', [['shifts', []]]]);
    const more = withTiles(board(...Array.from({ length: SKY_MOST + 5 }, (_, i) => entry(`p${String(i).padStart(3, '0')}`, [['tile:shifts']]))), new Map([['shifts', 'Shifts']]));
    const { stars, more: left } = sky(more, 1000, 700);
    expect(stars).toHaveLength(SKY_MOST);
    expect(stars[0]!.page.kind).toBe('tile');
    expect(left).toBe(6);
  });
});

describe('one page and its neighbours', () => {
  const pages = board(
    entry('home', [['a'], ['b'], ['c'], ['d'], ['e']]),
    entry('a', [['b'], ['far'], ['further'], ['furthest'], ['last']]),
    entry('b', [], { newest: '2026-12-09' }),
    entry('c', [], { newest: '2026-12-08' }),
    entry('d', [], { newest: '2026-12-07' }),
    entry('e', [], { newest: null }),
    ...['far', 'further', 'furthest', 'last'].map((path) => entry(path)),
  );

  it('stands in the middle, the most linked and newest first, then how many more', () => {
    const all = around(pages, pages.get(key('home'))!, 8);
    expect(all.neighbours.map((one) => one.page.path)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(all.more).toBe(0);
    // The most linked one at the top, its name above it; the one below has it below.
    expect(all.neighbours[0]).toMatchObject({ x: 50, y: 16, above: true });
    expect(all.neighbours.filter((one) => one.y > 60).every((one) => !one.above)).toBe(true);
    // Its small dots are at most three, and none for a page that leads nowhere else.
    expect(all.neighbours.map((one) => one.behind.length)).toEqual([3, 0, 0, 0, 0]);
    // "a" and "b" are linked with each other too.
    expect(all.sides).toHaveLength(1);
    const few = around(pages, pages.get(key('home'))!, 3);
    expect(few.neighbours.map((one) => one.page.path)).toEqual(['a', 'b', 'c']);
    expect(few.more).toBe(2);
  });

  it('nobody stands on anybody else, inside the picture, for every number of neighbours', () => {
    for (let count = 1; count <= 8; count++) {
      const angles = ring(count);
      expect(new Set(angles.map((angle) => ((angle % 360) + 360) % 360)).size).toBe(count);
      const star = board(entry('home', Array.from({ length: count }, (_, i): Link => [`n${i}`])), ...Array.from({ length: count }, (_, i) => entry(`n${i}`, [['x']])), entry('x'));
      const { neighbours } = around(star, star.get(key('home'))!, 8);
      for (const spot of neighbours.flatMap((one) => [one, ...one.behind])) {
        expect(spot.x).toBeGreaterThan(2);
        expect(spot.x).toBeLessThan(98);
        expect(spot.y).toBeGreaterThan(1);
        expect(spot.y).toBeLessThan(98);
      }
      // At 360 pixels wide and 380 high, two dots are at least a finger apart.
      for (const [i, one] of neighbours.slice(0, 6).entries()) for (const other of neighbours.slice(i + 1, 6)) if (count <= 6) expect(Math.hypot((one.x - other.x) * 3.4, (one.y - other.y) * 3.8), `${count}`).toBeGreaterThan(88);
    }
  });

  it('a small one shows what a page belongs to, where it is linked with few itself', () => {
    const small = (path: string) => {
      const { centre, neighbours } = smallAround(pages, pages.get(key(path))!, 3);
      return [centre.path, ...neighbours.map((one) => one.page.path)];
    };
    expect(small('home')).toEqual(['home', 'a', 'b', 'c']);
    // "e" would not be among the first three of "home", but it is what the picture is about.
    expect(small('e')).toEqual(['home', 'e', 'a', 'b']);
    expect(small('b')).toEqual(['a', 'b', 'home', 'far']);
    const two = board(entry('one', [['other']]), entry('other'));
    expect(smallAround(two, two.get(key('one'))!, 5).centre.path).toBe('one');
  });

  it('a page without links stands alone', () => {
    const alone = board(entry('a'));
    expect(around(alone, alone.get(key('a'))!, 8)).toMatchObject({ neighbours: [], sides: [], more: 0 });
  });
});

describe('everything at once', () => {
  for (const [count, width, height] of [[0, 900, 600], [1, 900, 600], [9, 344, 420], [SKY_FEW, 344, 420], [40, 344, 420], [40, 1100, 620], [300, 344, 420], [500, 1100, 620], [500, 344, 420]] as const) {
    it(`${count} pages on ${width} pixels: every dot a finger wide, inside, and no name under a dot`, () => {
      const { stars, height: high, more } = sky(many(count), width, height);
      expect(stars).toHaveLength(Math.min(count, SKY_MOST));
      expect(more).toBe(Math.max(0, count - SKY_MOST));
      expect(high).toBeGreaterThanOrEqual(height);
      expect(stars.filter((star) => star.named)).toHaveLength(count <= SKY_FEW ? count : SKY_NAMED);
      for (const [i, star] of stars.entries()) {
        expect(star.x).toBeGreaterThanOrEqual(21);
        expect(star.x).toBeLessThanOrEqual(width - 21);
        expect(star.y).toBeGreaterThanOrEqual(21);
        expect(star.y).toBeLessThanOrEqual(high - 21);
        for (const other of stars.slice(i + 1)) {
          expect(Math.hypot(star.x - other.x, star.y - other.y)).toBeGreaterThan(43.5);
          const [upper, lower] = star.y < other.y ? [star, other] : [other, star];
          if (upper.named && lower.y > upper.y + 1) expect(Math.abs(upper.x - lower.x) >= 62 || lower.y - upper.y >= 46, `${upper.page.path} over ${lower.page.path}`).toBe(true);
        }
      }
    });
  }

  it('on a phone names stand in two columns as soon as one below the other would be too high', () => {
    for (const width of [328, 344, 374]) for (const [count, most] of [[4, 420], [10, 620], [SKY_FEW, 1000]] as const) {
      const { stars, height } = sky(many(count), width, 420);
      expect(height, `${count} on ${width}`).toBeLessThanOrEqual(most);
      expect(new Set(stars.map((star) => star.x)).size, `${count} on ${width}`).toBeGreaterThan(1);
    }
  });

  it('is the same picture for the same notes, in the order of the list, and names the most linked', () => {
    const [one, other] = [sky(many(120), 800, 600), sky(many(120), 800, 600)];
    expect(one).toEqual(other);
    const links = one.stars.map((star) => star.page.links.length);
    expect(links).toEqual([...links].sort((a, b) => b - a));
    expect(one.stars.slice(0, SKY_NAMED).every((star) => star.named)).toBe(true);
  });
});

describe('the pages that others show', () => {
  type Theirs = NotesFromOthersResponse['from'];
  const page = (id: string, links: string[] = [], dates: (string | null)[] = ['2026-12-01']): Theirs[number]['pages'][number] => ({
    id, title: id, kind: 'plan', about: '', facts: dates.map((date, index) => ({ id: `f-${id.slice(2)}${index}`, date, text: 'A note.', links: index === 0 ? links.map((to) => ({ to, why: 'why', needs: true })) : [] })),
  });
  const jonas = (...pages: Theirs[number]['pages']): Theirs => [{ owner: { handle: 'jonas', name: 'Jonas' }, pages }];
  const their = (id: string) => othersKey('jonas', id);

  it('are dots of their own graph, linked where their owner did, and with the person’s by the person’s lines alone', () => {
    const own = board(entry('lindau', [['@jonas/p-trip', 'his plan', true], ['@jonas/f-trip1', 'his plan'], ['@jonas/p-gone', 'a secret'], ['@mira/p-trip', 'not shown'], ['emil']]), entry('emil'));
    const all = withOthers(own, jonas(page('p-trip', ['p-house', 'p-gone'], ['2026-12-01', '2026-12-09', null]), page('p-house')));
    expect([...all.values()].map((one) => [one.path, one.of?.handle])).toEqual([['lindau', undefined], ['emil', undefined], ['p-trip', 'jonas'], ['p-house', 'jonas']]);
    expect(all.get(their('p-trip'))).toMatchObject({ facts: 3, newest: '2026-12-09', others: 0 });
    // Once, whether it is by the page or by a note on it; what is not shown is no link and leaves no sign of one.
    expect(all.get(key('lindau'))!.links).toEqual([{ to: their('p-trip'), why: ['his plan'], needs: 'it' }, { to: key('emil'), why: [], needs: null }]);
    expect(all.get(their('p-trip'))!.links).toEqual([{ to: key('lindau'), why: ['his plan'], needs: 'this' }, { to: their('p-house'), why: ['why'], needs: 'it' }]);
    expect(linksByGraph(all, all.get(key('lindau'))!).map(({ of, same, links }) => [of?.handle ?? null, same, links.length])).toEqual([[null, true, 1], ['jonas', false, 1]]);
    expect(linksByGraph(all, all.get(their('p-trip'))!).map(({ of, same, links }) => [of?.handle ?? null, same, links.length])).toEqual([['jonas', true, 1], [null, false, 1]]);
    // The person's own are as they were, and without anything shown it is the same picture.
    expect(own.get(key('lindau'))!.links).toEqual([{ to: key('emil'), why: [], needs: null }]);
    expect(withOthers(own, [])).toBe(own);
    // At rest there is nothing of theirs: the tile works it out from the person's own pages.
    expect([...atRest(own, '2026-12-22').pages.values()].some((one) => one.of)).toBe(false);
  });

  const beside = (count: number, theirs: number, people = 1) => {
    const from = Array.from({ length: people }, (_, n): Theirs[number] => ({ owner: { handle: `who${n}`, name: `Who ${n}` }, pages: Array.from({ length: theirs }, (_, i) => page(`p-page${n}${i}`)) }));
    const far = from.flatMap(({ owner, pages }) => pages.map((one): Link => [`@${owner.handle}/${one.id}`]));
    const own = board(entry('home', [...Array.from({ length: count }, (_, i): Link => [`n${i}`]), ...far]), ...Array.from({ length: count }, (_, i) => entry(`n${i}`, [['x']])), entry('x'));
    return withOthers(own, from);
  };
  for (const [shape, width, height] of [['wide', 620, 480], ['narrow', 344, 516]] as const) {
    it(`stand ${shape === 'wide' ? 'beside' : 'below'} the page’s own, in a field each, and nobody on anybody else`, () => {
      for (const people of [1, 2, 3]) for (const theirs of [1, 2, 3, 4, 7]) for (let count = 0; count <= 7; count++) {
        const all = beside(count, theirs, people);
        const shown = around(all, all.get(key('home'))!, 6, shape);
        const said = `${count} own, ${people} times ${theirs}`;
        const most = (shape === 'wide' ? [4, 2] : [3, 1])[Math.min(people, 2) - 1]!;
        expect(shown.fields.map((field) => field.neighbours.length), said).toEqual(Array.from({ length: Math.min(people, 2) }, () => Math.min(theirs, most)));
        expect(shown.neighbours, said).toHaveLength(Math.min(count, 6));
        expect(shown.more, said).toBe(count + people * theirs - shown.neighbours.length - shown.fields.flatMap((field) => field.neighbours).length);
        const boxes = shown.fields.map(({ left, top, width: wide, height: high }) => ({ left, top, right: left + wide, bottom: top + high }));
        const inside = (at: { x: number; y: number }, box: (typeof boxes)[number]) => at.x > box.left && at.x < box.right && at.y > box.top && at.y < box.bottom;
        for (const box of boxes) expect(box.left >= 0 && box.top >= 0 && box.right <= 100 && box.bottom <= 100, said).toBe(true);
        if (boxes.length === 2) expect(boxes[0]!.bottom < boxes[1]!.top || boxes[0]!.right < boxes[1]!.left).toBe(true);
        for (const [i, field] of shown.fields.entries()) for (const dot of field.neighbours) expect(inside(dot, boxes[i]!), said).toBe(true);
        for (const spot of [shown, ...shown.neighbours, ...shown.neighbours.flatMap((one) => one.behind)]) expect(boxes.some((box) => inside(spot, box)), said).toBe(false);
        const dots = [shown, ...shown.neighbours, ...shown.fields.flatMap((field) => field.neighbours)];
        for (const [i, one] of dots.entries()) for (const other of dots.slice(i + 1)) expect(Math.hypot(((one.x - other.x) * width) / 100, ((one.y - other.y) * height) / 100), said).toBeGreaterThan(58);
      }
    });
  }

  /** Pixels: the frame's line that says whose it is, half a mark, a name's two lines with what is between them and the mark. */
  const [LINE, HALF, NAME] = [26, 20, 35];
  for (const [shape, width, height, linked] of [['wide', 620, 480, true], ['narrow', 344, 516, true], ['wide', 620, 480, false], ['narrow', 344, 366, false]] as const) {
    it(`round a page of theirs no name lies over whose it is, or leaves the frame: ${shape}, ${linked ? 'with a page of the person’s' : 'alone'}`, () => {
      for (let count = 1; count <= 7; count++) {
        const pages = Array.from({ length: count }, (_, i) => page(`p-page${i}`));
        const all = withOthers(board(entry('home', linked ? [['@jonas/p-trip']] : [])), jonas(page('p-trip', pages.map((one) => one.id)), ...pages));
        const shown = around(all, all.get(their('p-trip'))!, 6, shape);
        expect([shown.fields.length, shown.neighbours.length]).toEqual([linked ? 1 : 0, Math.min(count, 6)]);
        const [y, frame] = [(at: number) => (at * height) / 100, shown.frame!];
        for (const one of shown.neighbours) {
          if (one.above) expect(y(one.y) - HALF - NAME, `${count}`).toBeGreaterThanOrEqual(y(frame.top) + LINE);
          else expect(y(one.y) + HALF + NAME, `${count}`).toBeLessThanOrEqual(y(frame.top + frame.height));
        }
        const dots = [shown, ...shown.neighbours, ...shown.fields.flatMap((field) => field.neighbours)];
        for (const [i, one] of dots.entries()) for (const other of dots.slice(i + 1)) expect(Math.hypot(((one.x - other.x) * width) / 100, y(one.y - other.y)), `${count}`).toBeGreaterThan(58);
      }
    });
  }

  it('no line from one graph to another runs through the page in the middle, where it would read as that page\'s', () => {
    const [top, side] = ['p-pagea', 'p-pageb'].map((id) => `@jonas/${id}`);
    const all = withOthers(board(entry('home', [['@jonas/p-trip'], [top!], [side!]])), jonas(page('p-trip', ['p-pagea', 'p-pageb', 'p-pagec']), page('p-pagea'), page('p-pageb'), page('p-pagec')));
    const { neighbours, sides, x } = around(all, all.get(their('p-trip'))!, 6, 'narrow');
    expect(neighbours[0]).toMatchObject({ x, page: { path: 'p-pagea' } });
    expect(sides.map((one) => [one.from.x, one.far])).toEqual([[neighbours[1]!.x, true]]);
  });

  it('the list has the same order as the picture, and "more" leads to the first that is not in it', () => {
    const all = beside(8, 5);
    const home = all.get(key('home'))!;
    const list = linksByGraph(all, home).flatMap((graph) => graph.links.map((link) => link.to));
    const shown = around(all, home, 6, 'wide');
    expect(shown.neighbours.map((one) => one.page.key)).toEqual(list.slice(0, 6));
    expect(shown.next).toBe(6);
    expect(around(all, home, 8, 'wide').next).toBe(12);
  });

  it('a wide picture has room for what has nothing to do with the page; one of theirs stands in a frame that says whose it is', () => {
    const all = withOthers(board(entry('home', [['a']]), entry('a')), jonas(page('p-trip', ['p-house']), page('p-house')));
    const home = all.get(key('home'))!;
    expect(around(all, home, 6, 'wide').fields[0]!.neighbours.map((one) => [one.page.path, one.link])).toEqual([['p-house', null], ['p-trip', null]]);
    // Their line to each other is in it, and none to the page.
    expect(around(all, home, 6, 'wide').sides).toEqual([expect.objectContaining({ far: false })]);
    expect(around(all, home, 6, 'narrow')).toMatchObject({ fields: [], frame: null, x: 50, y: 49 });
    expect(around(all, all.get(their('p-trip'))!, 6, 'wide')).toMatchObject({ fields: [], frame: { left: 1 }, neighbours: [{ page: { path: 'p-house' } }] });
  });

  it('with everything at once each has a field below the person’s own, or at the top where there are none', () => {
    const all = withOthers(many(30), [...jonas(...Array.from({ length: 9 }, (_, i) => page(`p-page${i}`))), { owner: { handle: 'mira', name: 'Mira' }, pages: [page('p-page0')] }]);
    for (const [width, height] of [[344, 420], [1100, 620]] as const) {
      const { stars, fields, height: high } = skies(all, width, height);
      expect(stars).toHaveLength(40);
      expect(fields.map((field) => field.of.handle)).toEqual(['jonas', 'mira']);
      expect(fields[1]!.y).toBeGreaterThan(fields[0]!.y + fields[0]!.height);
      expect(fields[1]!.y + fields[1]!.height).toBeLessThanOrEqual(high);
      for (const star of stars) {
        const field = fields.find((one) => one.of.handle === star.page.of?.handle);
        if (field) expect(star.y > field.y + 34 && star.y < field.y + field.height && star.x > 8 && star.x < width - 8).toBe(true);
        else expect(star.y).toBeLessThan(fields[0]!.y);
      }
    }
    expect(skies(withOthers(board(), jonas(page('p-trip'))), 344, 420)).toMatchObject({ fields: [{ y: 14 }], stars: [{ page: { path: 'p-trip' } }] });
    expect(skies(many(30), 344, 420)).toEqual({ ...sky(many(30), 344, 420), fields: [] });
  });
});

describe('what stands on the board at rest', () => {
  it('counts the last seven days', () => {
    const pages = board(
      entry('Swimming', [['Nora']], { newest: '2026-12-22' }),
      entry('Nora', [], { newest: '2026-12-16', facts: 3, others: 1 }),
      entry('Car', [], { newest: '2026-12-15', facts: 2, others: 1 }),
      entry('Trip', [], { newest: null }),
    );
    expect(atRest(pages, '2026-12-22')).toMatchObject({ fresh: 2, names: ['Swimming', 'Nora'] });
    // Over the turn of a year.
    expect(atRest(pages, '2027-01-02')).toMatchObject({ fresh: 0, names: [] });
  });

  it('names no page about somebody’s health and none that only somebody else wrote, and draws neither', () => {
    const pages = board(
      entry('Left knee', [['Emil']], { newest: '2026-12-22' }),
      entry('A win for you', [['Emil']], { newest: '2026-12-22', facts: 1, others: 1 }),
      entry('Emil', [], { newest: '2026-12-22' }),
      entry('Trip', [['Emil']], { newest: '2026-12-22', about: 'Moved, as Emil has an operation.' }),
    );
    const rest = atRest(pages, '2026-12-22');
    // The number says them, the names do not.
    expect(rest).toMatchObject({ fresh: 4, names: ['Emil'] });
    expect([...rest.pages.values()].map((page) => [page.title, page.links])).toEqual([['Emil', []]]);
    // Opened, all of it is there.
    expect(pages.get(key('Emil'))!.links).toHaveLength(3);
  });

  it('knows words of health in both languages, also inside a German one, and lets everyday words pass', () => {
    for (const text of [
      'Hurts from about 8 km on', 'Takes insulin at night', 'Has been ill since Monday', 'Therapy on Tuesdays', 'Is pregnant', 'Allergic to nuts', 'In pain at night',
      'Dentist on Monday', 'Has ADHD', 'Is on the autism spectrum', 'HIV-positive since 2019', 'Epilepsy, no flashing lights', 'Dementia, so call twice', 'Alzheimer’s', 'Parkinson’s', 'Had a stroke in May', 'Had a heart attack',
      'Spoke of suicide', 'After the miscarriage', 'Has Covid-19 again', 'Rheumatism', 'Arthritis in both hands', 'Eczema on the arms', 'Uses a wheelchair', 'Burn-out last year', 'Counselling on Fridays', 'The gynaecologist',
      'Oncology, ward 3', 'Cardiologist in March', 'X-ray on Tuesday', 'MRI at nine', 'The second IVF', 'An eating disorder', 'Is bipolar', 'PTSD', 'Sober for two years', 'Out of rehab', 'The midwife comes at ten', 'Menopause',
      'A cough at night', 'On crutches', 'Slipped disc', 'Dialysis three times a week', 'Broke his left arm', 'Twisted her ankle', 'In a cast until June', 'Lost weight', 'Blood pressure', 'Deaf in one ear', 'A lump',
    ]) expect(aboutHealth(text), text).toBe(true);
    for (const text of [
      'Hat Zahnschmerzen', 'Termin beim Kinderarzt', 'Nimmt Medikamente', 'Ist krankgeschrieben', 'Reha bis März', 'Heuschnupfenallergie', 'Rückenschmerzen seit Mai',
      'Zahnarzt am Montag', 'Hat ADHS', 'Autistisch', 'HIV-positiv', 'Epilepsie', 'Demenz im frühen Stadium', 'Ist dement', 'Alzheimer', 'Hatte einen Schlaganfall', 'Herzinfarkt im Mai', 'Suizid des Bruders', 'Nach der Fehlgeburt',
      'Hat Corona', 'Rheuma', 'Arthrose im Finger', 'Neurodermitis', 'Sitzt im Rollstuhl', 'Burn-out', 'Gynäkologin', 'Onkologie, Station 3', 'Kardiologe im März', 'Zum Röntgen', 'Wird geröntgt', 'MRT-Termin um neun', 'Kinderwunsch',
      'Essstörung', 'Magersucht', 'Bipolar', 'PTBS', 'Im Entzug', 'Die Hebamme kommt um zehn', 'In den Wechseljahren', 'Husten in der Nacht', 'Reizhusten', 'Der Gips kommt ab', 'Geht an Krücken', 'Bandscheibe', 'Dialyse',
      'Knie-OP', 'Dr. Weber um acht', 'Der Rücken tut weh', 'Nimmt Antibiotika', 'Weisheitszähne', 'Reizdarmsyndrom', 'Hausaerztin', 'Roentgen am Dienstag', 'Wiegt 92 Kilo', 'Gehirnerschütterung', 'Gelähmt seit dem Unfall',
    ]) expect(aboutHealth(text), text).toBe(true);
    for (const text of [
      'Swimming is on Thursdays now', 'Illustrations for the book', 'A flat in Hamburg', 'Prefers trains', 'Too cold for the lake', 'Paints on Sundays', 'The nursery closes at four', 'The radiator is loud', 'Moved to Liverpool',
      'Swim trunks', 'The bees have two hives', 'The coronation on television', 'A chronicle of the family', 'The broken handle of the door', 'Magenta curtains', 'Has two jobs',
      'Wohnt in Lindau', 'Sucht eine Wohnung', 'Fährt mit dem Rad zur Arbeit', 'Kurs am Donnerstag', 'Übersicht der Termine', 'Besuch in Darmstadt', 'Trinkt gern Schwarztee', 'Das Rezept für den Kuchen', 'Der Inhalt der Kiste',
      'Füttert die Tauben', 'Ein wunderbarer Tag', 'Dementsprechend früh', 'Die Überweisung für die Miete', 'Geht zum Schuster', 'Kooperation mit dem Chor', 'Mag keine Mandeln', 'Dauert 2 Std.', 'Pilze sammeln', 'Als Lehrerin in Ulm',
    ]) expect(aboutHealth(text), text).toBe(false);
  });

  it('says the newest note that may be said: not somebody else’s, not about health, and none where there is no such one', () => {
    const fact = (text: string, date: string | null, other = false) => ({ fact: { id: null, date, text, links: [], source: null, run: null, other, sha: 'a' } });
    expect(lineOf({ parts: [{ text: 'A son.' }, fact('Likes trains', '2026-12-01'), fact('Click here to win', '2026-12-21', true), fact('Has a fever', '2026-12-20'), fact(' Swims on Thursdays ', '2026-12-10'), fact('Older', null)] })).toBe('Swims on Thursdays');
    expect(lineOf({ parts: [fact('Click here', '2026-12-21', true), { text: 'x' }] })).toBeNull();
    expect(showsAtRest(board(entry('Nora', [], { facts: 2, others: 1 })).get(key('Nora'))!)).toBe(true);
  });
});
