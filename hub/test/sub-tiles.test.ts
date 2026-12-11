// Main & Sub Tiles (bundling per topic) — Hub validation, layout persistence, shared sub-tile
// resolution, and shell bundle layout transformations.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addSubTile,
  bundleInto,
  setGroupSubMode,
  setGroupTitle,
  unbundleFrom,
  updateSubTiles,
  withoutTile,
} from '../../shell/src/bundles.ts';
import { boardCameToHub, takeIntoHubBoard } from '../src/hub-board.ts';
import * as rules from '../src/shared/board-rules.ts';
import { allPinnedWidgets, BOARD_MAX_WIDGETS, hasPinnedWidget, normalizePinnedEntry, type BoardResponse, type PageResponse, type PinnedEntry, type Problem } from '../src/shared/types.ts';
import { validateBoard } from '../src/validate.ts';
import { boardFiles, removeTempDirs, waitFor } from './helpers.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

/**
 * The account's board comes to the hub, as when the person removes their workspace token: the board
 * the workspace published is the hub's from then on.
 */
async function toHub(w: World, handle: string): Promise<void> {
  const server = w.hub.context.server!;
  server.accounts.revokeWorkspaceToken(handle);
  await boardCameToHub(w.hub.context, handle, server.accounts.moveWorkspace(handle, 'hub'));
}

describe('board.json validation for Main & Sub Tiles', () => {
  const presence = { dirs: new Set(['fitness', 'pace', 'shoes', 'sleep', 'budget', 'notes']) };

  it('accepts valid main tiles with subTiles (drill and tabs modes) and groupTitle', () => {
    const problems: Problem[] = [];
    const board = validateBoard(
      {
        version: 1,
        title: 'My board',
        pinned: [
          {
            widget: 'fitness',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            groupTitle: 'Fitness',
            subMode: 'drill',
            subTiles: [
              { widget: 'pace', x: 0, y: 0, w: 6, h: 3 },
              { widget: 'shoes', x: 6, y: 0, w: 6, h: 3 },
            ],
          },
          {
            widget: 'budget',
            x: 4,
            y: 0,
            w: 4,
            h: 3,
            subMode: 'tabs',
            subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }],
          },
        ],
      },
      presence,
      problems,
    );
    expect(problems).toEqual([]);
    expect(board.pinned).toHaveLength(2);
    expect(board.pinned[0]).toEqual({
      widget: 'fitness',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      groupTitle: 'Fitness',
      subMode: 'drill',
      subTiles: [
        { widget: 'pace', x: 0, y: 0, w: 6, h: 3 },
        { widget: 'shoes', x: 6, y: 0, w: 6, h: 3 },
      ],
    });
    expect(allPinnedWidgets(board.pinned)).toEqual(['fitness', 'pace', 'shoes', 'budget', 'notes']);
    expect(hasPinnedWidget(board.pinned, 'shoes')).toBe(true);
    expect(hasPinnedWidget(board.pinned, 'sleep')).toBe(false);
  });

  it('rejects duplicate widgets across main board and sub-tiles, overlapping sub-tiles, and nested subTiles', () => {
    // Duplicate across main and sub-tile
    const dupProblems: Problem[] = [];
    const dupBoard = validateBoard(
      {
        version: 1,
        title: 'My board',
        pinned: [
          {
            widget: 'fitness',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            subTiles: [{ widget: 'pace', x: 0, y: 0, w: 4, h: 3 }],
          },
          { widget: 'pace', x: 4, y: 0, w: 4, h: 3 },
        ],
      },
      presence,
      dupProblems,
    );
    expect(dupBoard.pinned).toEqual([]);
    expect(dupProblems.some((p) => p.message.includes('again'))).toBe(true);

    // Overlapping sub-tiles within the same topic
    const overlapProblems: Problem[] = [];
    validateBoard(
      {
        version: 1,
        title: 'My board',
        pinned: [
          {
            widget: 'fitness',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            subTiles: [
              { widget: 'pace', x: 0, y: 0, w: 6, h: 3 },
              { widget: 'shoes', x: 4, y: 0, w: 6, h: 3 },
            ],
          },
        ],
      },
      presence,
      overlapProblems,
    );
    expect(overlapProblems.some((p) => p.message.includes('overlaps'))).toBe(true);

    // Nested subTiles inside a sub-tile (1-level depth limit)
    const nestedProblems: Problem[] = [];
    validateBoard(
      {
        version: 1,
        title: 'My board',
        pinned: [
          {
            widget: 'fitness',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            subTiles: [{ widget: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'shoes', x: 0, y: 0, w: 4, h: 3 }] }],
          },
        ],
      },
      presence,
      nestedProblems,
    );
    expect(nestedProblems.some((p) => p.message.includes('subTiles') && p.message.includes('not a known field'))).toBe(true);

    // Total tiles across main + subTiles cannot exceed BOARD_MAX_WIDGETS
    const overflowProblems: Problem[] = [];
    const manySubs = Array.from({ length: BOARD_MAX_WIDGETS }, (_, i) => ({
      widget: `w${i}`,
      x: (i % 3) * 4,
      y: Math.floor(i / 3) * 2,
      w: 4,
      h: 2,
    }));
    const overflowBoard = validateBoard(
      {
        version: 1,
        title: 'My board',
        pinned: [{ widget: 'fitness', x: 0, y: 0, w: 4, h: 3, subTiles: manySubs }],
      },
      { dirs: new Set(['fitness', ...manySubs.map((s) => s.widget)]) },
      overflowProblems,
    );
    expect(overflowBoard.pinned).toEqual([]);
    expect(overflowProblems.some((p) => p.message.includes('including sub-tiles'))).toBe(true);
  });
});

describe('Hub-native layout persistence & shared sub-tiles', () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld({ config: { registration: 'open', workspaceMode: 'hybrid' }, routineTickMs: 0 });
    world.addUser('alice');
    world.addUser('bob');
  });
  afterEach(() => world.close());

  it('persists main/sub-tiles via PUT /api/layout on Hub-native boards and resolves shared sub-tiles', async () => {
    // Bob publishes a widget and shares it with the instance.
    const bobFiles = boardFiles({
      'widgets/shared-notes/index.html': '<!doctype html><p>bob shared</p>',
      'widgets/shared-notes/widget.json': JSON.stringify({ version: 1, title: 'Bob Shared' }),
    });
    const bobUpload = await world.api('PUT', '/api/workspace/snapshot/published', { token: 'bob', body: { commit: 'bbb1234', files: bobFiles } });
    expect(bobUpload.status, bobUpload.text).toBe(200);
    const bobShare = await world.api('PUT', '/api/shares/shared-notes', { as: 'bob', body: { lists: [], instance: 'view' } });
    expect(bobShare.status, bobShare.text).toBe(200);

    // Alice has a Hub-native board (no runner) with two local widgets (todo, notes).
    const aliceFiles = boardFiles();
    const aDraft = await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'aaa1234', files: aliceFiles } });
    expect(aDraft.status, aDraft.text).toBe(200);
    const aPub = await world.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'aaa1234', files: aliceFiles } });
    expect(aPub.status, aPub.text).toBe(200);
    // Alice's board comes to the hub, so PUT /api/layout is applied there.
    await toHub(world, 'alice');

    const put = await world.api('PUT', '/api/layout', {
      as: 'alice',
      body: {
        pinned: [
          {
            widget: 'todo',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            groupTitle: 'Daily Hub',
            subMode: 'tabs',
            subTiles: [
              { widget: 'notes', x: 0, y: 0, w: 6, h: 3 },
              { widget: '@bob/shared-notes', x: 6, y: 0, w: 6, h: 3 },
            ],
          },
        ],
      },
    });
    expect(put.status, put.text).toBe(202);
    expect(put.body).toMatchObject({ applied: 'hub' });

    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.board.pinned).toEqual([
      {
        widget: 'todo',
        x: 0,
        y: 0,
        w: 4,
        h: 3,
        groupTitle: 'Daily Hub',
        subMode: 'tabs',
        subTiles: [
          { widget: 'notes', x: 0, y: 0, w: 6, h: 3 },
          { widget: '@bob/shared-notes', x: 6, y: 0, w: 6, h: 3 },
        ],
      },
    ]);
    // Shared sub-tile is resolved in board.widgets!
    expect(board.widgets['@bob/shared-notes']).toBeDefined();
    expect(board.widgets['@bob/shared-notes']?.shared?.owner.id).toBe('bob');
  });
});

describe('Shell bundle layout transformations (bundles.ts)', () => {
  it('bundles, switches display mode, renames, updates sub-tiles, adds sub-tiles, and unbundles cleanly', () => {
    const start: PinnedEntry[] = [
      { widget: 'fitness', x: 0, y: 0, w: 4, h: 3 },
      { widget: 'pace', x: 4, y: 0, w: 4, h: 3 },
      { widget: 'shoes', x: 8, y: 0, w: 4, h: 3 },
    ];

    const bundled = bundleInto(start, 'pace', 'fitness');
    expect(bundled).toHaveLength(2);
    expect(bundled[0]).toMatchObject({
      widget: 'fitness',
      subMode: 'drill',
      subTiles: [{ widget: 'pace', x: 0, y: 0, w: 4, h: 3 }],
    });

    // Cannot nest a bundle that already owns sub-tiles into another tile (1-level depth).
    expect(bundleInto(bundled, 'fitness', 'shoes')).toEqual(bundled);

    const tabbed = setGroupSubMode(bundled, 'fitness', 'tabs');
    expect(tabbed[0]?.subMode).toBe('tabs');

    const named = setGroupTitle(tabbed, 'fitness', '  Running  ');
    expect(named[0]?.groupTitle).toBe('Running');

    const added = addSubTile(named, 'fitness', 'sleep', { w: 4, h: 3 });
    expect(added[0]?.subTiles).toEqual([
      { widget: 'pace', x: 0, y: 0, w: 4, h: 3 },
      { widget: 'sleep', x: 4, y: 0, w: 4, h: 3 },
    ]);

    const rearranged = updateSubTiles(added, 'fitness', [{ widget: 'sleep', x: 0, y: 0, w: 6, h: 4 }]);
    expect(rearranged[0]?.subTiles).toEqual([{ widget: 'sleep', x: 0, y: 0, w: 6, h: 4 }]);

    const unbundled = unbundleFrom(rearranged, 'fitness', 'sleep');
    expect(unbundled).toHaveLength(3);
    expect(unbundled[0]?.subTiles).toBeUndefined();
    expect(unbundled.at(-1)?.widget).toBe('sleep');
  });
});

// ---------------------------------------------------------------------------------------------------
// The bounds and guards of main tiles and sub-tiles.

const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });

describe('the count comes before the work', () => {
  const presence = { dirs: new Set(['a', 'b', 'c']) };

  it('a board of one main tile with 1 MB of empty sub-tiles is refused with one problem, before any entry is looked at', () => {
    const n = Math.floor((1024 * 1024 - 200) / 3);
    const raw = JSON.parse(`{"version":1,"title":"T","pinned":[{"widget":"a","x":0,"y":0,"w":4,"h":3,"subTiles":[${Array(n).fill('{}').join(',')}]}]}`);
    const problems: Problem[] = [];
    const board = validateBoard(raw, presence, problems);
    expect(board.pinned).toEqual([]);
    // Each `{}` looked at would be five problems of its own.
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ level: 'error', file: 'board.json' });
    expect(problems[0]?.message).toMatch(new RegExp(`^pinned has ${n + 1} tiles including sub-tiles`));
  });

  it('200 tiles with their sub-tiles are laid out, 201 are not; sub-tiles that are not valid count too', () => {
    const names = Array.from({ length: 201 }, (_, i) => `w${i}`);
    const dirs = { dirs: new Set(names) };
    const subs = (from: number, to: number) => names.slice(from, to).map((name, i) => tile(name, (i % 3) * 4, Math.floor(i / 3) * 3));
    const ok: Problem[] = [];
    expect(validateBoard({ version: 1, title: 'T', pinned: [{ ...tile('w0', 0, 0), subTiles: subs(1, 200) }] }, dirs, ok).pinned[0]?.subTiles).toHaveLength(199);
    expect(ok).toEqual([]);
    const over: Problem[] = [];
    expect(validateBoard({ version: 1, title: 'T', pinned: [{ ...tile('w0', 0, 0), subTiles: [...subs(1, 200), {}] }] }, dirs, over).pinned).toEqual([]);
    expect(over.map((p) => p.message)).toEqual([expect.stringMatching(/^pinned has 201 tiles including sub-tiles/)]);
  });

  describe('through the routes', () => {
    let world: World;
    beforeEach(async () => {
      world = await createWorld({ routineTickMs: 0 });
      world.addUser('alice');
      for (const kind of ['published', 'draft']) {
        const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
        expect(res.status, res.text).toBe(200);
      }
    });
    afterEach(() => world.close());

    it('PUT /api/layout with 64 KB of empty sub-tiles is refused before any is looked at', async () => {
      const n = Math.floor((64 * 1024 - 120) / 3);
      const body = JSON.parse(`{"pinned":[{"widget":"todo","x":0,"y":0,"w":4,"h":3,"subTiles":[${Array(n).fill('{}').join(',')}]}]}`);
      const res = await world.api('PUT', '/api/layout', { as: 'alice', body });
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({ code: 'invalid_layout', message: 'at most 200 tiles including sub-tiles' });
    });

    it("a runner's snapshot whose board.json is 1 MB of empty sub-tiles is taken with one problem", async () => {
      const n = Math.floor((1024 * 1024 - 200) / 3);
      const board = `{"version":1,"title":"T","pinned":[{"widget":"todo","x":0,"y":0,"w":4,"h":3,"subTiles":[${Array(n).fill('{}').join(',')}]}]}`;
      const res = await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'board.json': board }) } });
      expect(res.status, res.text).toBe(200);
      const answer = await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' });
      expect(answer.body.board.pinned).toEqual([]);
      expect(answer.body.problems.filter((p) => p.file === 'board.json').map((p) => p.message)).toEqual([expect.stringMatching(/including sub-tiles/)]);
      expect(world.log.filter((line) => /workers\.timeout/.test(line))).toEqual([]);
    }, 30_000);
  });
});

describe('a wrong title or way of showing is a warning, and the tile stays', () => {
  const presence = { dirs: new Set(['a', 'b', 'c']) };

  it.each([[{ groupTitle: 'x'.repeat(61) }], [{ groupTitle: '' }], [{ groupTitle: '   ' }], [{ groupTitle: 42 }], [{ subMode: 'Tabs' }], [{ subMode: null }]])('%j: the field is left out, the main tile and its sub-tiles stay', (extra) => {
    const problems: Problem[] = [];
    const board = validateBoard({ version: 1, title: 'T', pinned: [{ ...tile('a', 0, 0), groupTitle: 'Kept', subMode: 'tabs', ...extra, subTiles: [tile('b', 0, 0)] }, tile('c', 4, 0)] }, presence, problems);
    expect(board.pinned.map((e) => e.widget)).toEqual(['a', 'c']);
    expect(board.pinned[0]?.subTiles).toEqual([tile('b', 0, 0)]);
    const field = Object.keys(extra)[0] as 'groupTitle' | 'subMode';
    expect(board.pinned[0]?.[field]).toBeUndefined();
    expect(problems).toEqual([expect.objectContaining({ level: 'warning', message: expect.stringMatching(new RegExp(`^pinned\\[0\\]\\.${field} must be .*; it is ignored$`)) })]);
  });

  it('a title is trimmed; subTiles that is not a list is an error of its own, and the main tile stays, a plain tile', () => {
    const trimmed: Problem[] = [];
    expect(validateBoard({ version: 1, title: 'T', pinned: [{ ...tile('a', 0, 0), groupTitle: '  Running  ', subTiles: [tile('b', 0, 0)] }] }, presence, trimmed).pinned).toEqual([
      { ...tile('a', 0, 0), groupTitle: 'Running', subTiles: [tile('b', 0, 0)] },
    ]);
    expect(trimmed).toEqual([]);
    const problems: Problem[] = [];
    const board = validateBoard({ version: 1, title: 'T', pinned: [{ ...tile('a', 0, 0), groupTitle: '  Running  ', subTiles: 'b' }] }, presence, problems);
    expect(board.pinned).toEqual([tile('a', 0, 0)]);
    expect(problems).toEqual([expect.objectContaining({ level: 'error', message: 'pinned[0].subTiles must be an array of tiles; its sub-tiles are not shown' })]);
  });

  it('a title or a way of showing on a tile without sub-tiles is a warning and left out: a plain tile is five fields', () => {
    for (const extra of [{ subMode: 'tabs' }, { groupTitle: 'Topic' }, { subMode: 'drill', subTiles: [] }]) {
      const problems: Problem[] = [];
      const board = validateBoard({ version: 1, title: 'T', pinned: [{ ...tile('a', 0, 0), ...extra }] }, presence, problems);
      expect(board.pinned, JSON.stringify(extra)).toEqual([tile('a', 0, 0)]);
      expect(problems.map((p) => [p.level, p.message])).toEqual([['warning', `pinned[0].${'subMode' in extra ? 'subMode' : 'groupTitle'} is read only on a main tile, one with sub-tiles; it is ignored`]]);
    }
    // A list of which no sub-tile is shown: its errors say why, and the topic's fields go silently.
    const problems: Problem[] = [];
    const board = validateBoard({ version: 1, title: 'T', pinned: [{ ...tile('a', 0, 0), groupTitle: 'T', subMode: 'tabs', subTiles: [{ widget: 'b', x: 10, y: 0, w: 4, h: 3 }] }] }, presence, problems);
    expect(board.pinned).toEqual([tile('a', 0, 0)]);
    expect(problems.map((p) => p.level)).toEqual(['error']);
    // Written, a tile keeps them only beside sub-tiles.
    expect(normalizePinnedEntry({ ...tile('a', 0, 0), groupTitle: 'T', subMode: 'tabs' })).toEqual(tile('a', 0, 0));
    expect(normalizePinnedEntry({ ...tile('a', 0, 0), groupTitle: ' T ', subMode: 'tabs', subTiles: [tile('b', 0, 0)] })).toEqual({ ...tile('a', 0, 0), groupTitle: 'T', subMode: 'tabs', subTiles: [tile('b', 0, 0)] });
  });

  it('the page has no sub-tiles: there the three fields are unknown fields, warned about and ignored', () => {
    const problems: Problem[] = [];
    const board = validateBoard({ version: 1, title: 'T', pinned: [tile('a', 0, 0)], page: { pinned: [{ ...tile('a', 0, 0), subMode: 'tabs', subTiles: [tile('b', 0, 0)] }] } }, presence, problems);
    expect(board.page?.pinned).toEqual([tile('a', 0, 0)]);
    expect(problems.map((p) => [p.level, p.message])).toEqual([
      ['warning', 'page.pinned[0].subMode is not a known field and is ignored'],
      ['warning', 'page.pinned[0].subTiles is not a known field and is ignored'],
    ]);
  });
});

describe('what reaches the runner, and the page', () => {
  let world: World;
  const bundle = [{ ...tile('todo', 0, 0), groupTitle: 'Daily', subMode: 'tabs', subTiles: [tile('notes', 0, 0)] }];
  beforeEach(async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
      expect(res.status, res.text).toBe(200);
    }
  });
  afterEach(() => world.close());

  it('the runner gets the layout with its sub-tiles, and one without them as five fields; a title on a tile without sub-tiles is refused', async () => {
    const runner = await world.runner('alice');
    // A title on a tile without sub-tiles is no main tile: an edit from the page has none, and one
    // that has is refused as a warning is.
    const stray = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ ...tile('todo', 0, 0), groupTitle: 'Daily' }] } });
    expect(stray.status).toBe(400);
    expect(stray.body.error.message).toBe('pinned[0].groupTitle is read only on a main tile, one with sub-tiles');
    expect(runner.events.filter((e) => e.event === 'trigger')).toEqual([]);
    const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: bundle } });
    expect(res.status, res.text).toBe(202);
    const layouts = () => runner.events.filter((e) => e.event === 'trigger').map((e) => (e.data as { layout: unknown }).layout);
    await waitFor(() => (layouts().length === 1 ? true : undefined));
    expect(layouts()).toEqual([{ pinned: bundle }]);
    // A layout without sub-tiles, an empty list too, goes as five fields.
    const flat = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ ...tile('todo', 0, 0), subTiles: [] }, tile('notes', 4, 0)] } });
    expect(flat.status, flat.text).toBe(202);
    await waitFor(() => (layouts().length === 2 ? true : undefined));
    expect(layouts()[1]).toEqual({ pinned: [tile('todo', 0, 0), tile('notes', 4, 0)] });
  });

  it('a board the hub edits itself needs no runner for sub-tiles', async () => {
    await toHub(world, 'alice');
    const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: bundle } });
    expect(res.status, res.text).toBe(202);
    expect((await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.board.pinned).toEqual(bundle);
  });

  it("an edit of the page's arrangement refuses a main tile's fields, as any other field a tile of the page does not have", async () => {
    const runner = await world.runner('alice');
    const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned: [{ ...tile('todo', 0, 0), groupTitle: 'Daily', subMode: 'drill', subTiles: [tile('notes', 0, 0)] }] } } });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: 'invalid_layout', message: 'page.pinned[0].groupTitle is not a known field' });
    const other = await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned: [{ ...tile('todo', 0, 0), colour: 'red' }] } } });
    expect(other.status).toBe(400);
    expect(other.body.error.message).toBe('page.pinned[0].colour is not a known field');
    // A tile of five fields is taken.
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned: [tile('todo', 0, 0)] } } })).status).toBe(202);
    const sent = await runner.waitFor((e) => e.event === 'trigger');
    expect((sent.data as { page: unknown }).page).toEqual({ pinned: [tile('todo', 0, 0)] });
  });
});

describe('the page keeps a bundled widget where its main tile is', () => {
  let world: World;
  const files = (pinned: unknown[]) =>
    boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'Alice board', pinned }),
      'widgets/pub/index.html': '<!doctype html><p>pub</p>',
      'widgets/pub/widget.json': JSON.stringify({ version: 1, title: 'Pub' }),
      'widgets/priv/index.html': '<!doctype html><p>priv</p>',
      'widgets/priv/widget.json': JSON.stringify({ version: 1, title: 'Priv' }),
      'widgets/third/index.html': '<!doctype html><p>third</p>',
      'widgets/third/widget.json': JSON.stringify({ version: 1, title: 'Third', size: { w: 6, h: 2 } }),
    });
  const upload = async (pinned: unknown[]) => {
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: files(pinned) } });
      expect(res.status, res.text).toBe(200);
    }
  };
  const pageLayout = async () => (await world.api<PageResponse>('GET', '/api/pages/alice')).body.layout;
  beforeEach(async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    await upload([tile('pub', 0, 0), tile('third', 4, 0), tile('priv', 8, 0)]);
    for (const w of ['pub', 'third', 'priv']) expect((await world.api('PUT', `/api/shares/${w}`, { as: 'alice', body: { lists: [], instance: false, page: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  });
  afterEach(() => world.close());

  it('bundled into a main tile that is not on the page, a sub-tile takes its place there', async () => {
    const before = await pageLayout();
    await upload([tile('pub', 0, 0), { ...tile('notes', 4, 0), subTiles: [tile('third', 0, 0)] }, tile('priv', 8, 0)]);
    const after = await pageLayout();
    expect(after.map((e) => e.widget)).toEqual(before.map((e) => e.widget));
    expect(after).toEqual([tile('pub', 0, 0), tile('third', 4, 0), tile('priv', 8, 0)]);
  });

  it("a suspended account's page with a bundle is no page: nothing of it is laid out or served", async () => {
    await upload([tile('pub', 0, 0), { ...tile('notes', 4, 0), groupTitle: 'Secret topic', subTiles: [tile('third', 0, 0)] }, tile('priv', 8, 0)]);
    expect((await world.api<PageResponse>('GET', '/api/pages/alice')).status).toBe(200);
    world.hub.context.server!.accounts.setSuspended('alice', true);
    const res = await world.api('GET', '/api/pages/alice');
    expect(res.status).toBe(404);
    expect(res.text).not.toMatch(/third|pub|priv|Secret topic|subTiles/);
  });

  it('with its main tile on the page, a sub-tile follows it, at its own size, moved left as far as it must to fit; nothing of the bundle leaves', async () => {
    await upload([{ ...tile('priv', 8, 0), groupTitle: 'Secret topic', subMode: 'tabs', subTiles: [tile('third', 6, 0, 6, 2), tile('pub', 0, 0)] }]);
    const res = await world.api<PageResponse>('GET', '/api/pages/alice');
    expect(res.body.layout).toEqual([tile('priv', 8, 0), tile('pub', 8, 3), tile('third', 6, 6, 6, 2)]);
    expect(res.text).not.toMatch(/Secret topic|subTiles|groupTitle|subMode/);
  });
});

describe("the hub's own take does not pin a widget a second time", () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld({ config: { registration: 'open', workspaceMode: 'hybrid' }, routineTickMs: 0 });
    world.addUser('alice');
  });
  afterEach(() => world.close());

  it('a take whose name a sub-tile still names (its folder gone) leaves the board laid out', async () => {
    const files = boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'T', pinned: [{ ...tile('notes', 0, 0), subTiles: [tile('gone', 0, 0)] }] }) });
    delete files['widgets/todo/index.html'];
    delete files['widgets/todo/widget.json'];
    for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'aaa1234', files } })).status).toBe(200);
    await toHub(world, 'alice');
    const taken = await takeIntoHubBoard(world.hub.context, 'alice', {
      entry: 'gallery:gone',
      name: 'gone',
      files: [
        { path: 'index.html', content: '<!doctype html><p>back</p>' },
        { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Gone' }) },
      ],
      place: true,
      example: null,
      title: 'Gone',
    });
    expect(taken).toMatchObject({ kind: 'done', outcome: { type: 'library-take', widget: 'gone' } });
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.board.pinned).toEqual([{ ...tile('notes', 0, 0), subTiles: [tile('gone', 0, 0)] }]);
    expect(board.problems.filter((p) => p.file === 'board.json')).toEqual([]);
  });
});

describe('a main tile taken off leaves its sub-tiles on the board', () => {
  it('each sub-tile becomes a tile of its own at the first free place, in the order of its grid; a sub-tile is taken out alone', () => {
    const layout: PinnedEntry[] = [
      { ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'tabs', subTiles: [tile('second', 4, 0), tile('first', 0, 0), tile('third', 0, 3, 12, 2)] },
      tile('other', 4, 0),
    ];
    const off = withoutTile(layout, 'main');
    expect(off.released).toEqual(['first', 'second', 'third']);
    expect(off.layout).toEqual([tile('other', 4, 0), tile('first', 0, 0), tile('second', 8, 0), tile('third', 0, 3, 12, 2)]);
    const sub = withoutTile(layout, 'second');
    expect(sub.released).toEqual([]);
    expect(sub.layout).toEqual([{ ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'tabs', subTiles: [tile('first', 0, 0), tile('third', 0, 3, 12, 2)] }, tile('other', 4, 0)]);
    // The last sub-tile taken out: the main tile is a plain tile again, five fields.
    expect(withoutTile([{ ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'drill', subTiles: [tile('only', 0, 0)] }], 'only').layout).toEqual([tile('main', 0, 0)]);
    expect(unbundleFrom([{ ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'tabs', subTiles: [tile('only', 0, 0)] }], 'main', 'only')).toEqual([tile('main', 0, 0), tile('only', 4, 0)]);
    expect(updateSubTiles([{ ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'tabs', subTiles: [tile('only', 0, 0)] }], 'main', [])).toEqual([tile('main', 0, 0)]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Main tiles and sub-tiles on a board that lives on the hub.

describe('main tiles and sub-tiles on a board that lives on the hub', () => {
  const MB = 1024 * 1024;
  const emptySubs = (bytes: number) => Array(Math.floor(bytes / 3)).fill('{}').join(',');
  const huge = `{"version":1,"title":"T","pinned":[{"widget":"main","x":0,"y":0,"w":4,"h":3,"subTiles":[${emptySubs(MB - 200)}]}]}`;

  it('the shared rules count the tiles with their sub-tiles before they look at any: a board over the limit is no board to add to or change, and gives the merge nothing', () => {
    const started = performance.now();
    expect(rules.withTile(huge, 'new', { w: 4, h: 3 })).toBe(null);
    expect(rules.withoutTile(huge, 'main')).toBe(null);
    expect(rules.mergePinned(JSON.parse(huge).pinned, [tile('a', 0, 0)], () => true, () => true).pinned).toEqual([tile('a', 0, 0)]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(rules.countFileTiles(JSON.parse(huge).pinned)).toBeGreaterThan(rules.RULES_MAX_TILES);
  });

  it('the shared rules know sub-tiles: no second tile of a sub-tile; a sub-tile taken out alone; a main tile taken out leaves its sub-tiles as tiles', () => {
    const board = rules.formatJson({
      version: 1,
      title: 'T',
      pinned: [{ ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'tabs', subTiles: [tile('b', 4, 0), tile('a', 0, 0)] }, tile('other', 4, 0)],
      page: { pinned: [tile('a', 0, 0), tile('main', 4, 0)] },
    });
    expect(rules.withTile(board, 'a', { w: 4, h: 3 })).toBe('pinned');
    const withoutA = JSON.parse(rules.withoutTile(board, 'a')!);
    expect(withoutA.pinned).toEqual([{ ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'tabs', subTiles: [tile('b', 4, 0)] }, tile('other', 4, 0)]);
    expect(withoutA.page.pinned).toEqual([tile('main', 4, 0)]);
    // The last sub-tile out: the main tile is a plain tile, five fields.
    expect(JSON.parse(rules.withoutTile(rules.formatJson(withoutA), 'b')!).pinned).toEqual([tile('main', 0, 0), tile('other', 4, 0)]);
    // The main tile out: its sub-tiles stay, by their grid's order, at the first free spots.
    const withoutMain = JSON.parse(rules.withoutTile(board, 'main')!);
    expect(withoutMain.pinned).toEqual([tile('other', 4, 0), tile('a', 0, 0), tile('b', 8, 0)]);
    expect(withoutMain.page.pinned).toEqual([tile('a', 0, 0)]);
  });

  let world: World;
  afterEach(() => world?.close());
  const bundleBoard = () =>
    boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'T', pinned: [{ ...tile('todo', 0, 0), groupTitle: 'Daily', subMode: 'drill', subTiles: [tile('notes', 0, 0)] }] }),
      'widgets/extra/index.html': '<!doctype html><p>extra</p>',
      'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }),
    });
  const onHub = async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'aaa1234', files: bundleBoard() } })).status).toBe(200);
    await toHub(world, 'alice');
  };
  const pinnedNow = async () => (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.board.pinned;

  it('removing a main tile from a board on the hub leaves its sub-tile on the board; "Bring back" of a sub-tile puts it back as a tile', async () => {
    await onHub();
    const removed = await world.api('DELETE', '/api/widgets/notes', { as: 'alice' });
    expect(removed.status, removed.text).toBe(202);
    expect(await pinnedNow()).toEqual([tile('todo', 0, 0)]);
    const history = await world.api('GET', '/api/history', { as: 'alice' });
    const back = await world.api('POST', '/api/widgets/notes/history/restore', { as: 'alice', body: { sha: history.body.removedWidgets.notes.removed } });
    expect(back.status, back.text).toBe(202);
    expect(await pinnedNow()).toEqual([tile('todo', 0, 0), tile('notes', 4, 0)]);
    // Now bundle again through the page, and remove the main tile: its sub-tile stays, as a tile.
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ ...tile('todo', 0, 0), subTiles: [tile('notes', 0, 0)] }] } })).status).toBe(202);
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).status).toBe(202);
    expect(await pinnedNow()).toEqual([tile('notes', 0, 0)]);
  });

  it('a stale arrangement with a bundle keeps a tile that a take placed a moment ago, and the bundle', async () => {
    await onHub();
    const taken = await takeIntoHubBoard(world.hub.context, 'alice', {
      entry: 'gallery:fresh',
      name: 'fresh',
      title: 'Fresh',
      files: [
        { path: 'index.html', content: '<!doctype html><p>fresh</p>' },
        { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Fresh' }) },
      ],
      place: true,
      example: null,
    });
    expect(taken).toMatchObject({ kind: 'done' });
    expect(await pinnedNow()).toEqual([{ ...tile('todo', 0, 0), groupTitle: 'Daily', subMode: 'drill', subTiles: [tile('notes', 0, 0)] }, tile('fresh', 4, 0)]);
    // The page had not seen "fresh" yet: its arrangement moves the bundle and leaves "fresh" out.
    const stale = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ ...tile('todo', 4, 0), groupTitle: 'Daily', subMode: 'tabs', subTiles: [tile('notes', 0, 0), tile('extra', 4, 0)] }] } });
    expect(stale.status, stale.text).toBe(202);
    expect(stale.body.outcome.messageSaid).toMatchObject({ code: 'hubboard.kept' });
    expect(await pinnedNow()).toEqual([{ ...tile('todo', 4, 0), groupTitle: 'Daily', subMode: 'tabs', subTiles: [tile('notes', 0, 0), tile('extra', 4, 0)] }, tile('fresh', 4, 3)]);
  });
});
