// Folders in the runner: a page's layout with folders, and the widgets a board names.

import { describe, expect, it } from 'vitest';
import { formatJson, mergePinned, parseEdit, pinnedNames, type PinnedEntry } from '../src/board-edit.ts';

const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });
const layout = (pinned: unknown[]) => parseEdit({ layout: { pinned } });

describe('a layout with folders', () => {
  it('reads a folder with its key, name, cover, place and tiles, a shared widget among them', () => {
    const folder = { folder: 'running', groupTitle: ' Running ', cover: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0, 6), tile('@bob/shoes', 6, 0, 6)] };
    expect(layout([folder, tile('notes', 4, 0)])).toEqual({ kind: 'layout', pinned: [{ ...folder, groupTitle: 'Running' }, tile('notes', 4, 0)] });
    // A folder's key may be the name of one of its own tiles.
    expect(layout([{ folder: 'pace', cover: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }])).toMatchObject({ kind: 'layout' });
  });

  it('refuses what the hub does not lay out, each with a sentence that begins so', () => {
    const ok = (more: Record<string, unknown> = {}) => ({ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)], ...more });
    const cases: [unknown[], string][] = [
      [[{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0)] }], 'pinned[0] (fitness): a tile has no "subTiles" or "folder"'],
      [[ok({ subTiles: [{ ...tile('pace', 0, 0), folder: 'g' }] })], 'pinned[0].subTiles[0] (pace): a tile has no "subTiles" or "folder"'],
      [[ok({ subTiles: [{ folder: 'g', x: 0, y: 0, w: 4, h: 3, subTiles: [] }] })], 'pinned[0].subTiles[0] needs a widget name or @owner/name'],
      [[ok(), tile('pace', 4, 0)], 'pinned[1]: "pace" is pinned twice'],
      [[ok(), ok({ folder: 'g', x: 4 })], 'pinned[1].subTiles[0]: "pace" is pinned twice'],
      [[ok({ subTiles: [tile('pace', 0, 0, 6), tile('shoes', 5, 0, 6)] })], 'pinned[0].subTiles[1]: "shoes" overlaps "pace"'],
      [[ok({ folder: 'Run Club' })], 'pinned[0]: "folder" must be a folder\'s key, the pattern of a widget\'s name'],
      [[ok({ widget: 'fitness' })], 'pinned[0] (f): an entry is a tile or a folder, never both'],
      [[ok(), ok({ x: 4, subTiles: [tile('shoes', 0, 0)] })], 'pinned[1]: the folder "f" is there twice'],
      [[tile('notes', 0, 0), ok()], 'pinned[1]: the folder "f" overlaps "notes"'],
      [[ok({ subTiles: [] })], 'pinned[0] (f): a folder holds its tiles in "subTiles", at least one'],
      [[ok({ groupTitle: 'x'.repeat(61) })], 'pinned[0] (f): groupTitle must be 1 to 60 characters'],
      [[ok({ cover: 'shoes' })], 'pinned[0] (f): cover must name one of the folder\'s tiles'],
      [[ok({ folder: 'notes' }), tile('notes', 4, 0)], 'the folder "notes" has the name of a tile outside it'],
    ];
    for (const [pinned, error] of cases) {
      const said = (layout(pinned) as { error?: string }).error ?? '';
      expect(said.slice(0, error.length), said).toBe(error);
    }
  });

  it("the page's own arrangement holds tiles only", () => {
    expect(parseEdit({ page: { pinned: [{ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }] } })).toEqual({ error: 'page.pinned[0] needs a widget name or @owner/name' });
    expect(parseEdit({ page: { pinned: [{ ...tile('fitness', 0, 0), subTiles: [] }] } })).toMatchObject({ error: expect.stringContaining('a tile has no "subTiles" or "folder"') });
  });

  it("mergePinned drops a folder's tile whose widget is gone, and pinnedNames names the tiles of folders, not their keys", () => {
    const page: PinnedEntry[] = [{ folder: 'running', groupTitle: 'Running', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0, 6), tile('deleted', 6, 0, 6), tile('@bob/shared', 0, 3, 6)] }, tile('notes', 4, 0)];
    const merged = mergePinned([], page, () => false, (w) => w !== 'deleted');
    expect(merged.dropped).toEqual(['deleted']);
    expect(merged.pinned).toEqual([{ folder: 'running', groupTitle: 'Running', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0, 6), tile('@bob/shared', 0, 3, 6)] }, tile('notes', 4, 0)]);
    const json = formatJson({ version: 1, title: 'My board', pinned: merged.pinned });
    expect([...pinnedNames(json)].sort()).toEqual(['@bob/shared', 'notes', 'pace']);
  });
});
