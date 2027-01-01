// The list of all tiles behind the board's name: what it holds, in which order, and what a search finds in it.

import { describe, expect, it } from 'vitest';
import { foundTiles, listedTiles } from '../src/board/find.ts';
import type { PinnedEntry } from '../src/shared/index.ts';

const at = { x: 0, y: 0, w: 3, h: 2 };
const titles: Record<string, string> = { todo: 'To-do', zoo: 'Zoo visits', pay: 'Gehälter', gas: 'Gas & Strom', plan: 'Meal plan', '@ben/todo': 'To-do' };
const pinned: PinnedEntry[] = [
  { widget: 'zoo', ...at },
  { widget: 'todo', ...at },
  { folder: 'home', groupTitle: 'Household', subTiles: [{ widget: 'gas', ...at }, { widget: 'plan', ...at }], ...at },
  { widget: 'pay', ...at },
  { widget: '@ben/todo', ...at },
];
const listed = listedTiles(pinned, (tile) => titles[tile] ?? tile, (tile) => (tile.startsWith('@ben/') ? 'Ben Example' : null), 'de');
const names = (query: string) => foundTiles(listed, query).map(({ name }) => name);

describe('all tiles of the board in a list', () => {
  it('has the tiles, the folders and the tiles in folders, by their titles', () => {
    expect(listed.map(({ title, isFolder, folder, owner }) => [title, isFolder ? 'folder' : (folder?.name ?? owner)])).toEqual([
      ['Gas & Strom', 'Household'],
      ['Gehälter', null],
      ['Household', 'folder'],
      ['Meal plan', 'Household'],
      ['To-do', null],
      ['To-do', 'Ben Example'],
      ['Zoo visits', null],
    ]);
  });

  it('finds without marks and hyphens, and all of it for an empty search', () => {
    expect(names('gehalter')).toEqual(['pay']);
    expect(names('todo')).toEqual(['todo', '@ben/todo']);
    expect(names('  ')).toHaveLength(7);
  });

  it('has first what begins with the typed words, then a word that does, then the rest', () => {
    expect(names('pl')).toEqual(['plan', '@ben/todo']);
    expect(names('h')).toEqual(['home', 'pay', 'gas', 'plan']);
    expect(names('v')[0]).toBe('zoo');
  });

  it('finds a tile by its folder or by whose it is, with every word', () => {
    expect(names('household meal')).toEqual(['plan']);
    expect(names('ben')).toEqual(['@ben/todo']);
    expect(names('ben meal')).toEqual([]);
  });
});
