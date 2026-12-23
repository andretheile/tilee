// What a change of a tile's contents is said to be (rules/data-changes.ts): facts about lists of things
// with ids, and "something else" for all the rest.

import { describe, expect, it } from 'vitest';
import { CHANGE_LISTS_MAX, CHANGE_NAME_MAX, dataChanges } from '@tilee/rules/data-changes';

const items = (...list: Record<string, unknown>[]) => ({ items: list });
const milk = { id: 'a', text: 'Milk', done: false };
const flour = { id: 'b', text: 'Flour', done: false };

describe('what changed in a list', () => {
  it('names what was added and removed', () => {
    expect(dataChanges(items(flour), items(milk))).toEqual({
      lists: [{ list: 'items', added: { count: 1, names: ['Milk'] }, removed: { count: 1, names: ['Flour'] } }],
      other: false,
    });
  });

  it('tells ticked, unticked and changed apart', () => {
    const before = items(milk, { ...flour, done: true }, { id: 3, title: 'Eggs' }, { id: 'd', text: 'Tea', packed: false });
    const after = items({ ...milk, done: true }, flour, { id: 3, title: 'Six eggs' }, { id: 'd', text: 'Green tea', packed: true });
    expect(dataChanges(before, after)).toEqual({
      lists: [
        {
          list: 'items',
          ticked: { count: 2, names: ['Milk', 'Green tea'] },
          unticked: { count: 1, names: ['Flour'] },
          changed: { count: 2, names: ['Six eggs', 'Green tea'] },
        },
      ],
      other: false,
    });
  });

  it('takes a change inside a thing as a change of it: a chore done this week is no tick', () => {
    const chore = { id: 'c', name: 'Bathroom', done: [] as unknown[] };
    expect(dataChanges({ chores: [chore] }, { chores: [{ ...chore, done: [{ period: '2026-12-21', by: 'alex' }] }] })).toEqual({
      lists: [{ list: 'chores', changed: { count: 1, names: ['Bathroom'] } }],
      other: false,
    });
  });

  it('finds lists in objects below the top, a list that is the whole contents, and one that was not there', () => {
    expect(dataChanges({ week: { mon: [milk] } }, { week: { mon: [milk, flour] } })?.lists).toEqual([{ list: 'mon', added: { count: 1, names: ['Flour'] } }]);
    expect(dataChanges([milk], [])).toEqual({ lists: [{ list: '', removed: { count: 1, names: ['Milk'] } }], other: false });
    expect(dataChanges({}, items(milk))).toEqual({ lists: [{ list: 'items', added: { count: 1, names: ['Milk'] } }], other: false });
  });

  it('counts all and names five', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: i, label: `Thing ${i}` }));
    expect(dataChanges({ many: [] }, { many })?.lists[0]?.added).toEqual({ count: 12, names: ['Thing 0', 'Thing 1', 'Thing 2', 'Thing 3', 'Thing 4'] });
  });

  it('counts a thing without a name', () => {
    expect(dataChanges(items(), items({ id: 1, amount: 5 }, { id: 2, text: ' \n ' }))?.lists[0]?.added).toEqual({ count: 2, names: [] });
  });
});

describe('what is something else', () => {
  it.each([
    ['a plain value', { title: 'A' }, { title: 'B' }],
    ['a list of texts', { tags: ['a'] }, { tags: ['b'] }],
    ['things without ids', { rows: [{ v: 1 }] }, { rows: [{ v: 2 }] }],
    ['two things with one id', items(milk, milk), items(milk)],
    ['only the order', items(milk, flour), items(flour, milk)],
    ['contents of another kind', items(milk), 'text'],
    ['an empty list that was not there', {}, items()],
  ])('%s', (_what, before, after) => {
    expect(dataChanges(before, after)).toEqual({ lists: [], other: true });
  });

  it('is said beside what the lists say', () => {
    expect(dataChanges({ ...items(milk), sort: 'name' }, { ...items(), sort: 'aisle' })).toMatchObject({ lists: [{ removed: { count: 1 } }], other: true });
  });

  it('is what further lists are, so that a summary stays small', () => {
    const lists = (n: number) => Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`l${i}`, n ? [{ id: 1, text: 'x' }] : []]));
    const changes = dataChanges(lists(0), lists(1))!;
    expect(changes.lists).toHaveLength(CHANGE_LISTS_MAX);
    expect(changes.other).toBe(true);
  });
});

describe('told in full, for a yes before it happens', () => {
  const full = (before: unknown, after: unknown) => dataChanges(before, after, { full: true });

  it('a thing that is ticked and changed in anything else counts as both', () => {
    const [before, after] = [items({ ...milk, amount: 1 }), items({ ...milk, amount: 900, done: true })];
    expect(dataChanges(before, after)?.lists).toEqual([{ list: 'items', ticked: { count: 1, names: ['Milk'] } }]);
    expect(full(before, after)).toEqual({ lists: [{ list: 'items', ticked: { count: 1, names: ['Milk'] }, changed: { count: 1, names: ['Milk'] } }], other: false });
    expect(full(items(milk), items({ ...milk, done: true }))?.lists).toEqual([{ list: 'items', ticked: { count: 1, names: ['Milk'] } }]);
  });

  it('what a tile without contents gets is added to it', () => {
    expect(full(null, items(milk))).toEqual({ lists: [{ list: 'items', added: { count: 1, names: ['Milk'] } }], other: false });
    expect(full(null, { ...items(milk), title: 'A' })).toEqual({ lists: [{ list: 'items', added: { count: 1, names: ['Milk'] } }], other: true });
    for (const nothingToSay of [{}, [], 'text', 7]) expect(full(null, nothingToSay)).toEqual({ lists: [], other: true });
  });
});

describe('nothing changed', () => {
  it('is null, also when only the order of keys differs', () => {
    expect(dataChanges(items(milk), items({ done: false, text: 'Milk', id: 'a' }))).toBeNull();
    expect(dataChanges(null, null)).toBeNull();
  });
});

describe('names are a stranger’s text', () => {
  const named = (text: string) => dataChanges(items(), items({ id: 1, text }))?.lists[0]?.added?.names[0];

  it('are one line without control or direction characters', () => {
    expect(named('Milk\r\n\u0000and\u202e eggs\u2028\u2066')).toBe('Milk and eggs');
    expect(named('half \ud83d')).toBe('half');
  });

  it('are cut by characters, never in the middle of one', () => {
    const cut = named('🥛'.repeat(60))!;
    expect([...cut]).toHaveLength(CHANGE_NAME_MAX);
    expect(cut).toBe(`${'🥛'.repeat(CHANGE_NAME_MAX - 1)}…`);
    expect(named('x'.repeat(1_000_000))).toHaveLength(CHANGE_NAME_MAX);
  });

  it('a key named __proto__ is a key like any other', () => {
    const hostile = JSON.parse('{"items":[{"id":1,"text":"a","__proto__":{"done":true}}],"__proto__":[{"id":1,"text":"b"}]}') as unknown;
    expect(dataChanges(items({ id: 1, text: 'a' }), hostile)).toEqual({
      lists: [
        { list: 'items', changed: { count: 1, names: ['a'] } },
        { list: '__proto__', added: { count: 1, names: ['b'] } },
      ],
      other: false,
    });
  });
});
