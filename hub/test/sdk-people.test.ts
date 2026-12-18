// A tile that knows its people, in the widget SDK: `board.people`, `board.me`, `board.marks`, `onPeople`,
// `onMarks`, `setMark`, `clearMark` and `clearMarks`. A widget that does not use them is told nothing
// new and sends nothing new; one that does hears only what its shell sends, from its parent window
// with the shell's origin.

import { describe, expect, it } from 'vitest';
import { sdkScriptTag } from '../src/sdk.ts';
import { DEFAULT_THEME, themeTokenSet } from '../src/shared/theme.ts';

const SHELL = 'http://localhost:4400';

interface Mark {
  by: { id: string; name: string };
  value: unknown;
  at: string;
}
interface Board {
  people: readonly { id: string; name: string; owner?: true }[] | null;
  me: { id: string; name: string } | null;
  marks: Record<string, readonly Mark[]> | null;
  theme: unknown;
  onPeople(fn: (people: unknown) => void): () => void;
  onMarks(fn: (marks: unknown, key: string | null) => void): () => void;
  setMark(key: unknown, value?: unknown): Promise<readonly Mark[]>;
  clearMark(key: string | string[]): Promise<unknown>;
  clearMarks(key: string | string[]): Promise<unknown>;
}

/** The SDK in a fake page: what it posts, and a way to send it messages as the shell or as someone else. */
function page() {
  const posted: Record<string, unknown>[] = [];
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  const win: Record<string, unknown> = {
    parent,
    location: { hash: '' },
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  const doc = {
    readyState: 'complete',
    documentElement: { getAttribute: () => null, setAttribute: () => {}, style: { setProperty: () => {}, removeProperty: () => {}, colorScheme: '' } },
    addEventListener: () => {},
    createElement: () => ({ setAttribute: () => {}, textContent: '' }),
    head: { firstChild: null, insertBefore: () => {} },
  };
  const tag = sdkScriptTag({ name: 'chores', shellOrigin: SHELL, theme: themeTokenSet(DEFAULT_THEME) });
  new Function('window', 'document', 'setTimeout', 'TextEncoder', tag.replace(/^<script data-board-sdk>/, '').replace(/<\/script>$/, ''))(win, doc, () => 0, TextEncoder);
  const board = win.board as Board;
  const send = (data: unknown, from: { source?: unknown; origin?: string } = {}) => {
    for (const fn of listeners.message ?? []) fn({ source: from.source ?? parent, origin: from.origin ?? SHELL, data });
  };
  const init = (extra: Record<string, unknown> = {}) => send({ type: 'board:init', name: 'chores', data: null, updatedAt: null, by: null, byMe: false, theme: board.theme, readOnly: false, ...extra });
  return { board, posted, send, init };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const PEOPLE = {
  people: [
    { id: 'alice', name: 'Alice Owner', owner: true },
    { id: 'bob', name: 'Bob Brother' },
  ],
  me: 'bob',
  marks: { dishes: [{ by: { id: 'alice', name: 'Alice Owner' }, value: true, at: '2026-12-03T10:00:00.000Z' }] },
};

describe('a widget that does not use its people or marks', () => {
  it('is told nothing new and sends nothing new', async () => {
    const { board, posted, init } = page();
    const heard: unknown[] = [];
    board.onPeople((people) => heard.push(people));
    init();
    expect(board.people).toBeNull();
    expect(board.me).toBeNull();
    expect(board.marks).toBeNull();
    expect(heard).toEqual([null]);
    expect(posted).toEqual([{ type: 'board:ready' }]);
    // Asking for a mark where the tile knows no people sends nothing to the shell.
    await expect(board.setMark('dishes')).rejects.toMatchObject({ code: 'no_people' });
    await flush();
    expect(posted).toEqual([{ type: 'board:ready' }]);
  });
});

describe('a widget that knows its people', () => {
  it('has the people who said yes, who of them looks, and the marks, frozen', () => {
    const { board, init } = page();
    const people: unknown[] = [];
    const marks: unknown[] = [];
    board.onPeople((p) => people.push(p));
    board.onMarks((m, key) => marks.push([m, key]));
    init({ people: PEOPLE });
    expect(board.people).toEqual(PEOPLE.people);
    expect(board.me).toEqual({ id: 'bob', name: 'Bob Brother' });
    expect(board.marks).toEqual(PEOPLE.marks);
    expect(Object.isFrozen(board.people)).toBe(true);
    expect(Object.isFrozen(board.marks)).toBe(true);
    expect(Object.isFrozen(board.marks?.dishes?.[0])).toBe(true);
    expect(people).toEqual([PEOPLE.people]);
    expect(marks).toEqual([[PEOPLE.marks, null]]);
  });

  it('hears changes only from its parent window with the shell’s origin', () => {
    const { board, send, init } = page();
    init({ people: PEOPLE });
    const stranger = { postMessage: () => {} };
    const forged = { type: 'board:people', people: { people: [{ id: 'mallory', name: 'Mallory' }], me: 'mallory', marks: {} } };
    send(forged, { source: stranger });
    send(forged, { origin: 'null' });
    send({ type: 'board:marks', key: 'dishes', marks: [] }, { origin: 'https://evil.example' });
    expect(board.me?.id).toBe('bob');
    expect(board.marks?.dishes).toHaveLength(1);
    send({ type: 'board:marks', key: 'bins', marks: [{ by: { id: 'bob', name: 'Bob Brother' }, value: 'me', at: '2026-12-03T10:01:00.000Z' }] });
    expect(Object.keys(board.marks ?? {}).sort()).toEqual(['bins', 'dishes']);
    // A mark without its person is no mark.
    send({ type: 'board:marks', key: 'bins', marks: [{ value: 'forged', at: 'x' }] });
    expect(board.marks?.bins).toBeUndefined();
    // The tile stops knowing its people: all of it goes.
    send({ type: 'board:people', people: null });
    expect([board.people, board.me, board.marks]).toEqual([null, null, null]);
  });

  it('asks the shell for its own mark and takes the answer; refuses what cannot be one before asking', async () => {
    const { board, posted, send, init } = page();
    init({ people: PEOPLE });
    const set = board.setMark('bins', { coming: true });
    await flush();
    const asked = posted.at(-1)!;
    expect(asked).toEqual({ type: 'board:mark', id: expect.any(Number), key: 'bins', value: { coming: true } });
    const marks = [{ by: { id: 'bob', name: 'Bob Brother' }, value: { coming: true }, at: '2026-12-03T10:02:00.000Z' }];
    send({ type: 'board:mark-result', id: asked.id, ok: true, marks });
    expect(await set).toEqual(marks);
    expect(board.marks?.bins).toEqual(marks);

    const clear = board.clearMark('bins');
    await flush();
    expect(posted.at(-1)).toEqual({ type: 'board:mark', id: expect.any(Number), key: 'bins', clear: 'mine' });
    send({ type: 'board:mark-result', id: posted.at(-1)!.id, ok: false, error: 'no press', code: 'no_press' });
    await expect(clear).rejects.toMatchObject({ code: 'no_press' });

    void board.clearMarks('bins').catch(() => {});
    await flush();
    expect(posted.at(-1)).toEqual({ type: 'board:mark', id: expect.any(Number), key: 'bins', clear: 'all' });
    // A value is true when none is given.
    void board.setMark('dishes').catch(() => {});
    await flush();
    expect(posted.at(-1)).toMatchObject({ key: 'dishes', value: true });

    const before = posted.length;
    await expect(board.setMark('')).rejects.toMatchObject({ code: 'invalid_key' });
    await expect(board.setMark('k'.repeat(121))).rejects.toMatchObject({ code: 'invalid_key' });
    await expect(board.setMark('a\nb')).rejects.toMatchObject({ code: 'invalid_key' });
    await expect(board.setMark(7)).rejects.toMatchObject({ code: 'invalid_key' });
    await expect(board.setMark('big', 'x'.repeat(1023))).rejects.toMatchObject({ code: 'mark_too_large' });
    await flush();
    expect(posted.length).toBe(before);
  });
});

describe('a tile hears only what changed', () => {
  it('calls onPeople and onMarks again only when the people, who looks, or the marks differ', () => {
    const { board, send, init } = page();
    const people: unknown[] = [];
    const marks: unknown[] = [];
    board.onPeople((p) => people.push(p));
    board.onMarks((m, key) => marks.push(key));
    init({ people: PEOPLE });
    expect(people).toHaveLength(1);
    expect(marks).toHaveLength(1);
    // The very same people again (someone else said no): nothing.
    send({ type: 'board:people', people: PEOPLE });
    send({ type: 'board:marks', key: 'dishes', marks: PEOPLE.marks.dishes });
    expect(people).toHaveLength(1);
    expect(marks).toHaveLength(1);
    // Someone said yes: heard.
    send({ type: 'board:people', people: { ...PEOPLE, people: [...PEOPLE.people, { id: 'pp_carol', name: 'Carol' }] } });
    expect(people).toHaveLength(2);
    expect(marks).toHaveLength(1);
  });

  it('clears several keys as one change, and takes each one\'s marks', async () => {
    const { board, posted, send, init } = page();
    init({ people: PEOPLE });
    const cleared = board.clearMarks(['dishes', 'bins']);
    await flush();
    const asked = posted.at(-1)!;
    expect(asked).toEqual({ type: 'board:mark', id: expect.any(Number), key: 'dishes', keys: ['dishes', 'bins'], clear: 'all' });
    send({ type: 'board:mark-result', id: asked.id, ok: true, marks: [], keys: { dishes: [], bins: [] } });
    expect(await cleared).toEqual({ dishes: [], bins: [] });
    expect(board.marks).toEqual({});
    await expect(board.clearMarks([])).rejects.toMatchObject({ code: 'invalid_key' });
    await expect(board.setMark(['dishes'] as unknown as string)).rejects.toMatchObject({ code: 'invalid_key' });
  });
});
