// What kind of tile a widget.json makes (rules/tile-kinds.ts), by the cases that the hub in Rust is held to as
// well (docs/test-vectors/tile-kinds.json).

import fs from 'node:fs';
import { expect, it } from 'vitest';
import { hasOwnPage, refreshes, tileKind, tileReach, type TileKind, type TileReach } from '@tilee/rules/tile-kinds';

interface Case {
  manifest: { kind?: unknown };
  kind: TileKind;
  ownPage: boolean;
  refreshes: boolean;
  reach: TileReach;
}

const { manifests } = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/tile-kinds.json', import.meta.url), 'utf8')) as { manifests: Case[] };

it.each(manifests)('$manifest makes a $kind', ({ manifest, ...is }) => {
  expect({ kind: tileKind(manifest), ownPage: hasOwnPage(manifest), refreshes: refreshes(manifest), reach: tileReach(manifest) }).toEqual(is);
});

it('nothing that says a kind makes a widget', () => {
  expect([tileKind(null), tileKind(undefined)]).toEqual(['widget', 'widget']);
});
