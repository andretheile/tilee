// The picture of what an assistant knows, worked out (shell/src/memory-map.ts): the links lead both
// ways, the order of the picture is that of its list, nothing lies on anything else however many pages
// there are, the same notes give the same picture, and what the tile says at rest is never about
// somebody's health nor what somebody else wrote.

import { describe, expect, it } from 'vitest';
import type { NoteEntry, NotesOutline } from '../src/shared/types.ts';
import { aboutHealth } from '../../shell/src/health-words.ts';
import { around, atRest, knownPages, lineOf, newestPage, pageKey, ring, showsAtRest, sky, SKY_FEW, SKY_MOST, SKY_NAMED, smallAround, tileKey, withTiles } from '../../shell/src/memory-map.ts';

type Link = [to: string, why?: string, needs?: boolean];
const entry = (path: string, links: Link[] = [], more: Partial<NoteEntry> = {}): NoteEntry => ({
  path, page: true, id: null, title: path, kind: 'topic', about: '', facts: 1, others: 0, newest: '2026-12-01', ...more,
  links: links.map(([to, why = '', needs = false]) => ({ fact: null, to, page: to === 'nowhere' || to.startsWith('tile:') ? null : to, why, needs })),
});
const outline = (...entries: NoteEntry[]): NotesOutline => ({ entries, left: [], more: 0, sets: null });
const board = (...entries: NoteEntry[]) => knownPages(new Map([[null, outline(...entries)]]));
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

  it('is the same picture for the same notes, in the order of the list, and names the most linked', () => {
    const [one, other] = [sky(many(120), 800, 600), sky(many(120), 800, 600)];
    expect(one).toEqual(other);
    const links = one.stars.map((star) => star.page.links.length);
    expect(links).toEqual([...links].sort((a, b) => b - a));
    expect(one.stars.slice(0, SKY_NAMED).every((star) => star.named)).toBe(true);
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
