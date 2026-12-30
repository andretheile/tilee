// What the bench takes for the tiles of a board: tiles on their own and in folders.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanUp, pinnedNames, takeOver } from '../lib/run.mjs';

describe('pinnedNames', () => {
  it('names the tiles on their own, the tiles of each folder and each folder', () => {
    const pinned = [
      { widget: 'todo', x: 0, y: 0, w: 4, h: 3 },
      { folder: 'family', groupTitle: 'Family', x: 4, y: 0, w: 3, h: 3, subTiles: [{ widget: 'shopping', x: 0, y: 0, w: 3, h: 3 }, { widget: '@theo/chores', x: 3, y: 0, w: 3, h: 3 }] },
      { folder: 'training', cover: 'training', x: 7, y: 0, w: 4, h: 3, subTiles: [{ widget: 'training', x: 0, y: 0, w: 6, h: 3 }] },
    ];
    assert.deepEqual([...pinnedNames(pinned)].sort(), ['@theo/chores', 'folder:family', 'folder:training', 'shopping', 'todo', 'training']);
  });

  it('is empty for a board without tiles', () => {
    assert.deepEqual([...pinnedNames([])], []);
    assert.deepEqual([...pinnedNames(undefined)], []);
  });
});

describe('cleanUp', () => {
  it('empties the tiles that a run added before it takes them off the board, and no other', async () => {
    const did = [];
    const board = { pinned: [], widgets: { 'st-todo': { revision: 'a' }, books: { revision: 'b' } } };
    const hub = {
      get: async () => board,
      call: async (method, path, body) => did.push(`${method} ${path} ${body}`),
      paced: (does) => does(),
      triggered: async (method, path) => did.push(`${method} ${path}`),
      settledHead: async () => {},
      untilBoard: async () => {},
    };
    const baseline = { sha: 'c0ffee1', shape: JSON.stringify({ widgets: ['st-todo@a'] }), names: { todo: 'st-todo' } };
    const cleaned = await cleanUp(hub, {}, baseline, [], [], () => {});
    assert.deepEqual(cleaned, { tiles: ['books'], routines: [] });
    assert.deepEqual(did, ['PUT /api/data/books null', 'POST /api/history/restore']);
  });
});

describe('takeOver', () => {
  it('says yes to what waits since the run, and to nothing older or answered', async () => {
    const did = [];
    const proposed = [{ id: 3, state: 'open' }, { id: 4, state: 'open' }, { id: 5, state: 'no' }];
    const hub = { get: async (path) => (path === '/api/proposed' ? { proposed } : null), call: async (method, path) => did.push(`${method} ${path}`) };
    assert.equal(await takeOver(hub, [3]), 1);
    assert.deepEqual(did, ['POST /api/proposed/4/take']);
  });
});
