// What the bench takes for the tiles of a board: tiles on their own and in folders.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pinnedNames } from '../lib/run.mjs';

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
