// The rules of a page of notes, which bin/board has written out for the assistant, as it can import nothing.
// The server and a workspace read pages by crates/rules/src/notes: docs/test-vectors/notes.json holds that and
// the command to the same cases. What a tile says of a thing, the person's page reads too (shell/src/rules/note-tiles.ts).

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as inPage from '../../shell/src/rules/note-tiles.ts';
import type { NoteFact, NoteLink, PageKind } from '../../shell/src/rules/note-types.ts';
import { ofTemplate } from './support/repository.ts';

/** A page as it was read: its head, the lines of the head that are none of it, and everything below it in its order. */
interface NotePage {
  isPage: boolean;
  id: string | null;
  title: string | null;
  kind: PageKind;
  more: string[];
  parts: ({ fact: NoteFact } | { text: string })[];
}

interface Mark {
  id: string;
  why: string;
  of: ({ fact: string; sha: string } | { page: string; sha: string | null })[];
  says: string;
  kept: boolean;
}

interface Marks {
  marks: Mark[];
  noOffer: boolean;
}

interface Rules extends Pick<typeof inPage, 'tileIn' | 'thingIn' | 'stampOf'> {
  tileAddressText(address: inPage.TileAddress): string;
  NOTE_LIMITS: Record<'fileBytes' | 'fact' | 'marks', number>;
  newNoteId(of: 'p' | 'f'): string;
  isSource(value: string): boolean;
  fromOthers(source: string | null): boolean;
  noteLine(text: string, max: number): string;
  parsePage(file: string): NotePage;
  factsOf(page: NotePage): NoteFact[];
  aboutOf(page: NotePage): string;
  titleOf(page: NotePage, name: string): string;
  pageText(page: NotePage): string;
  repaired(page: NotePage, name: string): NotePage;
  withFact(page: NotePage, fact: Omit<NoteFact, 'raw' | 'id'>): { page: NotePage; id: string };
  withChange(page: NotePage, at: number, change: Partial<NoteFact>): NotePage;
  withoutFact(page: NotePage, at: number): NotePage;
  pageFinder<T extends { name: string; id: string | null; facts: readonly NoteFact[] }>(pages: readonly T[]): (to: string) => T | null;
  parseMarks(file: string): Marks;
  marksText(marks: Marks): string;
  sameMark(a: Pick<Mark, 'why' | 'of'>, b: Pick<Mark, 'why' | 'of'>): boolean;
}

/** What stands in bin/board between its two marks. */
const rules = (() => {
  const [, block] = /\n\/\/ --- the rules of a page ---\n([\s\S]*?)\n\/\/ --- end of the rules of a page ---\n/.exec(ofTemplate('bin/board'))!;
  const names: (keyof Rules)[] = [
    'NOTE_LIMITS', 'newNoteId', 'isSource', 'fromOthers', 'noteLine', 'parsePage', 'factsOf', 'aboutOf', 'titleOf', 'pageText', 'repaired', 'withFact', 'withChange', 'withoutFact', 'pageFinder',
    'parseMarks', 'marksText', 'sameMark', 'tileIn', 'tileAddressText', 'thingIn', 'stampOf',
  ];
  const isObj = (value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value);
  return new Function('noteCrypto', 'isObj', `${block}\nreturn { ${names.join(', ')} };`)({ randomBytes, createHash }, isObj) as Rules;
})();

interface PageCase {
  file: string;
  page: boolean;
  id: string | null;
  title: string;
  kind: string;
  about: string;
  facts: Omit<NoteFact, 'raw'>[];
  corrected: string;
}

const CASES = JSON.parse(readFileSync(new URL('../../docs/test-vectors/notes.json', import.meta.url), 'utf8')) as { sources: [string, boolean, inPage.TileAddress | null][]; pages: PageCase[] };

describe('a page', () => {
  it('is read as the server reads it, and written as the server writes it', () => {
    for (const { file, corrected, ...read } of CASES.pages) {
      const page = rules.parsePage(file);
      const facts = rules.factsOf(page).map(({ raw: _, ...fact }) => fact);
      expect({ page: page.isPage, id: page.id, title: rules.titleOf(page, 'people/old_notes'), kind: page.kind, about: rules.aboutOf(page), facts }, file).toEqual(read);
      const now = page.parts.reduce((now, part, at) => ('fact' in part && part.fact.id !== null ? rules.withChange(now, at, { text: 'Other words', source: 'corrected', run: null, other: false }) : now), page);
      expect(rules.pageText(now), file).toBe(corrected);
    }
  });

  it('that is put right has an id once for each fact, and every word it had', () => {
    for (const { file } of CASES.pages) {
      const page = rules.parsePage(file);
      const text = rules.pageText(rules.repaired(page, 'emil'));
      const right = rules.parsePage(text);
      const [before, facts] = [rules.factsOf(page), rules.factsOf(right)];
      const ids = facts.map(({ id }) => id);
      expect(ids, text).not.toContain(null);
      expect(new Set(ids).size, text).toBe(ids.length);
      const told = ({ date, links, text }: NoteFact) => ({ date, links, words: rules.noteLine(text, rules.NOTE_LIMITS.fact) });
      expect(facts.map(told)).toEqual(before.map(told));
      // Then nothing is left to put right.
      expect(rules.pageText(rules.repaired(right, 'emil'))).toBe(text);
    }
  });

  it('takes a new note, other words and one note less, and leaves the others as they were', () => {
    const links: NoteLink[] = [{ to: 'x', why: '', needs: true }];
    for (const { file } of CASES.pages) {
      const page = rules.parsePage(rules.pageText(rules.repaired(rules.parsePage(file), 'emil')));
      const facts = rules.factsOf(page);
      const { page: longer, id } = rules.withFact(page, { date: '2026-12-22', text: 'New', links, source: null, run: null, other: true });
      expect(rules.factsOf(rules.parsePage(rules.pageText(longer))).map(({ raw: _, ...fact }) => fact)).toEqual([...facts.map(({ raw: _, ...fact }) => fact), { id, date: '2026-12-22', text: 'New', links, source: null, run: null, other: true }]);
      for (const [at, part] of page.parts.entries()) {
        if (!('fact' in part)) continue;
        const others = facts.filter((fact) => fact.id !== part.fact.id);
        const read = (now: NotePage) => rules.factsOf(rules.parsePage(rules.pageText(now)));
        expect(read(rules.withoutFact(page, at))).toEqual(others);
        const changed = read(rules.withChange(page, at, { text: 'Other words', source: 'corrected' }));
        expect(changed.filter((fact) => fact.id !== part.fact.id)).toEqual(others);
        expect(changed.find((fact) => fact.id === part.fact.id)).toMatchObject({ text: 'Other words', source: 'corrected', date: part.fact.date });
        // What the person confirmed holds for these words, through a change of the links too, and for no others.
        const confirmed = rules.parsePage(rules.pageText(rules.withChange(page, at, { other: true, confirmed: true })));
        const isConfirmed = (change: Partial<NoteFact>) => read(rules.withChange(confirmed, at, change)).find((fact) => fact.id === part.fact.id)!.confirmed;
        expect([isConfirmed({ links: [] }), isConfirmed({ text: 'Yet other words' })]).toEqual([true, undefined]);
      }
    }
  });
});

describe('where a note is from', () => {
  it('is a source of the server\'s, or none', () => {
    for (const [source, is, tile] of CASES.sources) {
      expect(rules.isSource(source), source).toBe(is);
      expect(rules.tileIn(source), source).toEqual(tile);
      if (tile) expect(rules.tileAddressText(tile)).toBe(source);
    }
    expect(['you', 'corrected', 'file:/a', 'tile:kita', null].map(rules.fromOthers)).toEqual(Array(5).fill(false));
    expect(['mail', 'calendar', 'web', 'service:x', '@nora/p-12345678', 'tile:@nora/kita'].map(rules.fromOthers)).toEqual(Array(6).fill(true));
  });

  it('is the same thing in a tile as at the page, with the same stamp', () => {
    const things = [
      { id: 'w51', text: 'Late on Friday', at: { from: '14:00', to: null }, who: ['Nora', 'Mia'], done: false, n: 1.5 },
      { n: 1.5, done: false, who: ['Nora', 'Mia'], at: { to: null, from: '14:00' }, text: 'Late on Friday', id: 'w51' },
      { id: 'w51', text: 'Late on Friday', at: { from: '15:00', to: null }, who: ['Nora', 'Mia'], done: false, n: 1.5 },
      { id: 7, text: 'Grüße, 日本 \u{1f600}' },
    ];
    const [late, , , seven] = things;
    const contents: [data: unknown, id: string, unknown][] = [
      [{ weeks: [late] }, 'w51', late], [[seven], '7', seven], [{ a: { b: { weeks: [seven] } } }, '7', seven], [{ a: { b: { c: { weeks: [seven] } } } }, '7', 'gone'],
      [{ one: [late], two: [things[2]] }, 'w51', 'several'], [{ weeks: things }, 'w52', 'gone'], [{ week: late }, 'w51', 'gone'],
      [null, 'w51', 'gone'], ['w51', 'w51', 'gone'], [[null, 'w51', ['w51'], { id: null }, { id: { id: 'w51' } }], 'w51', 'gone'],
    ];
    const stamps = things.map(inPage.stampOf);
    // The order of its keys says nothing; anything in it that is another one does.
    expect([stamps[1] === stamps[0], new Set(stamps).size]).toEqual([true, 3]);
    // Contents nested as deep as they may be stored end at some depth.
    const deep = JSON.parse(`${'[{"a":'.repeat(5000)}1${'}]'.repeat(5000)}`) as unknown;
    for (const { thingIn, stampOf } of [rules, inPage]) {
      for (const [data, id, found] of contents) expect(thingIn(data, id), JSON.stringify(data)).toEqual(found);
      expect(things.map(stampOf)).toEqual(stamps);
      expect(thingIn({ deep }, 'x')).toBe('gone');
      expect(stampOf({ id: 'x', deep })).toMatch(/^[0-9a-f]{8}$/);
    }
  });
});

describe('the suggestions about a set', () => {
  const sha = 'a'.repeat(64);
  const clash: Mark = { id: 'c-aaaa0001', why: 'clash', of: [{ fact: 'f-aaaa', sha }, { fact: 'f-bbbb', sha }], says: 'Two days', kept: false };
  const over: Mark = { id: 'c-aaaa0002', why: 'over', of: [{ page: 'half', sha }], says: 'In April', kept: true };
  const same: Mark = { id: 'c-aaaa0003', why: 'same', of: [{ page: 'lindau', sha: null }, { page: 'at-the-lake', sha: null }], says: '', kept: false };

  it('are read back as they were written, without what is none', () => {
    const marks = [clash, over, same];
    const bad = [null, 1, { ...clash, id: '../x' }, { ...clash, id: 'c-bbbb', why: 'delete' }, { ...clash, id: 'c-cccc', of: [clash.of[0]] }, { ...over, id: 'c-dddd', of: [{ page: 'half', sha: 'no' }] }, { ...clash, says: 'twice' }];
    expect(rules.parseMarks(JSON.stringify({ marks: [...marks, ...bad] }))).toEqual({ marks, noOffer: false });
    expect(rules.parseMarks(rules.marksText({ marks, noOffer: true }))).toEqual({ marks, noOffer: true });
    for (const file of ['', '{', '[]', '7', 'null', '{"marks":{},"noOffer":"yes"}']) expect(rules.parseMarks(file)).toEqual({ marks: [], noOffer: false });
    expect(rules.sameMark(clash, { why: 'clash', of: [...clash.of].reverse() })).toBe(true);
    expect(rules.sameMark(clash, { why: 'clash', of: [clash.of[0]!, { fact: 'f-bbbb', sha: 'b'.repeat(64) }] })).toBe(false);
    expect(rules.sameMark(clash, over)).toBe(false);
  });

  it('are as many as fit: those go first that the person did not follow, the oldest before the others', () => {
    const many = Array.from({ length: rules.NOTE_LIMITS.marks + 5 }, (_, i) => ({ ...clash, id: `c-many${String(i).padStart(4, '0')}`, says: String(i), kept: i % 100 === 1 }));
    const left = (JSON.parse(rules.marksText({ marks: many, noOffer: false })) as Marks).marks.map(({ says }) => says);
    expect(left).toEqual(many.map(({ says }) => says).filter((says) => !['0', '1', '101', '201', '301'].includes(says)));
  });
});

describe('a set as large as one may be', () => {
  /** Files as long as one may be, whose lines a careless pattern reads again from each of their characters. */
  const LONG: string[] = (() => {
    const full = (start: string, again: string, end = '') => start + again.repeat(Math.floor((rules.NOTE_LIMITS.fileBytes - Buffer.byteLength(start + end)) / Buffer.byteLength(again))) + end;
    return [
      ...['[[a]] ', '[[a|b]],\t', '; needs  [[a]]  ,', '[[a]]', ' ', '\t', ' \t', ', ', ',', '[[', '[[a|', '[', ']]', 'needs ', 'needs [[', '<!--', '<!-- ', '<!-- f-abcd', '<!-- f-abcd you ', '<!-- f-abcd -->', '<!-- f-abcd -->  ', '-->', '- ', '#', '\u2028', '\u0007', '\u00a0'].flatMap((again) => [
        full('- a ', again, ' b'),
        full('- a [[b]]', again, '\n  b [[c]] <!-- f-abcd -->'),
        full('', again, 'b'),
      ]),
      ...['\n', ' \n', '\t\n', '-\n', '- \n', '  a\n', '---\n', '- [[f-abcd]]\n', '- a <!-- f-abcd -->\n', '# \n'].flatMap((again) => [full('a\n', again, 'b'), full('- a\n', again, '  b'), full('---\nid: p-abcd\n---\n', again)]),
      ...[' ', '\t', '"', "'", '" ', 'a:', ': '].flatMap((again) => [full('---\ntitle:', again, '\u2028x\n---\n- a\n'), full('---\nid: "', again, 'x\n---\n- a\n')]),
      full('<!-- f-abcd', ' ', 'x'),
      full('needs', ' ', '[a'),
      full('[[', 'a', ']]'),
      full('# ', ' ', '\u2028x'),
    ];
  })();

  it('is read, and put right, in no time', () => {
    for (const file of LONG) {
      const start = performance.now();
      const page = rules.parsePage(file);
      rules.titleOf(page, 'emil');
      rules.aboutOf(page);
      rules.pageText(rules.repaired(page, 'emil'));
      rules.pageText(rules.withChange(page, page.parts.length - 1, { text: 'Other words' }));
      expect(performance.now() - start, `${JSON.stringify(file.slice(0, 60))} ... ${JSON.stringify(file.slice(-20))}`).toBeLessThan(1000);
    }
  });

  it('has the page of each link found, with as many links and notes as fit', () => {
    const pages = Array.from({ length: 30 }, (_, p) => {
      const page = rules.parsePage(Array.from({ length: 2000 }, (_, f) => `- [[f-${p}x${f}xx]] <!-- f-${29 - p}x${f}xx -->`).join('\n'));
      return { name: `p${p}`, id: page.id, facts: rules.factsOf(page) };
    });
    const start = performance.now();
    const linked = rules.pageFinder(pages);
    for (const [p, page] of pages.entries()) for (const fact of page.facts) expect(linked(fact.links[0]!.to) === pages[29 - p]).toBe(true);
    expect(performance.now() - start).toBeLessThan(3000);
    expect([linked('p3')?.name, linked('@nora/p3'), linked('nothing')]).toEqual(['p3', null, null]);
  });
});
