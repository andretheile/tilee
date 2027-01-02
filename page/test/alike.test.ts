// What need not be drawn again: a value that holds the same as the one before.

import { describe, expect, it } from 'vitest';
import { store, madeOf } from '../src/parts/store.ts';
import { alike } from '../src/rules/alike.ts';

describe('alike', () => {
  it('looks one level deep, in lists and in plain objects', () => {
    const inner = { a: 1 };
    expect(alike([], [])).toBe(true);
    expect(alike([inner, 'x'], [inner, 'x'])).toBe(true);
    expect(alike({ inner, none: undefined }, { inner, none: undefined })).toBe(true);
    expect(alike(Number.NaN, Number.NaN)).toBe(true);
  });

  it('tells apart whatever could be shown in another way', () => {
    expect(alike([{ a: 1 }], [{ a: 1 }])).toBe(false);
    expect(alike(['x', 'y'], ['y', 'x'])).toBe(false);
    expect(alike(['x'], ['x', 'y'])).toBe(false);
    expect(alike({ a: undefined }, { b: undefined })).toBe(false);
    expect(alike({}, [])).toBe(false);
    expect(alike(null, {})).toBe(false);
    // What is inside one of these cannot be seen, so two of them are never the same.
    expect(alike(new Set(['x']), new Set(['x']))).toBe(false);
    expect(alike(new Map(), new Map())).toBe(false);
  });
});

describe('a value that is made of others', () => {
  it('stays the same object while it would hold the same', () => {
    const [mode, count] = [store('hub'), store(1)];
    const facts = madeOf([mode, count], (where, times) => ({ onHub: where === 'hub', many: times > 5 }));
    const first = facts.get();
    count.set(2);
    expect(facts.get()).toBe(first);
    count.set(6);
    expect(facts.get()).toEqual({ onHub: true, many: true });
    mode.set('own');
    expect(facts.get()).toEqual({ onHub: false, many: true });
  });
});
