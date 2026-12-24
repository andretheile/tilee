// What may be said in Today, held to the cases the hub in Rust is held to (docs/test-vectors/today.json).

import fs from 'node:fs';
import { expect, it } from 'vitest';
import { nowLinesOf, nowNoteOf } from '../src/shared/index.ts';

type Case = { said: unknown; kept?: unknown; refused?: string };
const cases = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/today.json', import.meta.url), 'utf8')) as { now: string; lines: Case[]; notes: Case[] };
const now = Date.parse(cases.now);

it.each(cases.lines)('takes or refuses these lines of a tile: $said', ({ said, kept, refused }) => {
  expect(nowLinesOf(said, now)).toEqual(refused === undefined ? { lines: kept } : { error: refused });
});

it('refuses a line that ends later than 30 days from now, and gives a clock that runs ahead what it is given', () => {
  const said = [{ text: 'Pay the rent', until: '2027-01-23T12:00:00.001Z' }];
  expect(nowLinesOf(said, now)).toEqual({ error: 'line 1: until may be at most 30 days ahead; the tile says the line again when it is shown later' });
  expect(nowLinesOf(said, now, 1)).toEqual({ lines: said });
});

it.each(cases.notes)("takes or refuses this note of the assistant's: $said", ({ said, kept, refused }) => {
  expect(nowNoteOf(said, now)).toEqual(refused === undefined ? kept : { error: refused });
});
