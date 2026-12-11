// Runner board-edit support for Main & Sub Tiles (groupTitle, subMode, 1-level subTiles).

import { describe, expect, it } from 'vitest';
import { formatJson, mergePinned, parseEdit, pinnedNames, type Tile } from '../src/board-edit.ts';

describe('runner board-edit main & sub-tiles support', () => {
  it('parses valid layout edits with groupTitle, subMode (drill/tabs), and subTiles', () => {
    const parsed = parseEdit({
      layout: {
        pinned: [
          {
            widget: 'fitness',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            groupTitle: 'Fitness',
            subMode: 'tabs',
            subTiles: [
              { widget: 'pace', x: 0, y: 0, w: 6, h: 3 },
              { widget: '@bob/shoes', x: 6, y: 0, w: 6, h: 3 },
            ],
          },
        ],
      },
    });
    expect(parsed).toEqual({
      kind: 'layout',
      pinned: [
        {
          widget: 'fitness',
          x: 0,
          y: 0,
          w: 4,
          h: 3,
          groupTitle: 'Fitness',
          subMode: 'tabs',
          subTiles: [
            { widget: 'pace', x: 0, y: 0, w: 6, h: 3 },
            { widget: '@bob/shoes', x: 6, y: 0, w: 6, h: 3 },
          ],
        },
      ],
    });
  });

  it('rejects nested subTiles, cross-grid duplicates, overlapping subTiles, and subTiles in page.pinned', () => {
    expect(
      parseEdit({
        layout: {
          pinned: [
            {
              widget: 'fitness',
              x: 0,
              y: 0,
              w: 4,
              h: 3,
              subTiles: [{ widget: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [] }],
            },
          ],
        },
      }),
    ).toMatchObject({ error: expect.stringContaining('nested subTiles') });

    expect(
      parseEdit({
        layout: {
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
      }),
    ).toMatchObject({ error: expect.stringContaining('pinned twice') });

    expect(
      parseEdit({
        layout: {
          pinned: [
            {
              widget: 'fitness',
              x: 0,
              y: 0,
              w: 4,
              h: 3,
              subTiles: [
                { widget: 'pace', x: 0, y: 0, w: 6, h: 3 },
                { widget: 'shoes', x: 5, y: 0, w: 6, h: 3 },
              ],
            },
          ],
        },
      }),
    ).toMatchObject({ error: expect.stringContaining('overlaps') });

    expect(
      parseEdit({
        page: {
          pinned: [
            {
              widget: 'fitness',
              x: 0,
              y: 0,
              w: 4,
              h: 3,
              subTiles: [{ widget: 'pace', x: 0, y: 0, w: 4, h: 3 }],
            },
          ],
        },
      }),
    ).toMatchObject({ error: expect.stringContaining('not allowed') });
  });

  it('preserves subTiles in mergePinned, drops deleted local sub-tiles, and tracks all widget names in pinnedNames', () => {
    const incoming: Tile[] = [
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
          { widget: 'deleted-sub', x: 6, y: 0, w: 6, h: 3 },
          { widget: '@bob/shared', x: 0, y: 3, w: 6, h: 3 },
        ],
      },
    ];
    const existing = new Set(['fitness', 'pace']);
    const merged = mergePinned([], incoming, () => false, (w) => existing.has(w));
    expect(merged.dropped).toEqual(['deleted-sub']);
    expect(merged.pinned).toEqual([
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
          { widget: '@bob/shared', x: 0, y: 3, w: 6, h: 3 },
        ],
      },
    ]);

    const json = formatJson({ version: 1, title: 'My board', pinned: merged.pinned });
    expect([...pinnedNames(json)].sort()).toEqual(['@bob/shared', 'fitness', 'pace']);
  });
});
