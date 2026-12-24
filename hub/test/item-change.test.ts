// One small change to a tile, as its author describes it (rules/item-change.ts), and as the hub makes it
// for a person (item-write.ts): refusals first, since a tile of somebody else may be the one that says
// what is written.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canBeSeen, itemChangeOf, itemPlace, itemState, makeItemChange, takeBackItemChange, type ItemChange } from '@tilee/rules/item-change';
import { changeItem, takeBackItem, type ItemWriter } from '../src/item-write.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const change = (value: unknown, words: Parameters<typeof itemChangeOf>[1] = ['$today', '$name']): ItemChange => {
  const checked = itemChangeOf(value, words);
  if ('error' in checked) throw new Error(checked.error);
  return checked.change;
};
const TICK = change({ list: 'milestones', id: 'a1', set: { done: true } });
const TURN = change({ list: 'chores', id: 'c1', add: { done: { period: '2026-12-21', by: 'alex', at: '$today' } }, once: 'period' });

describe('the form of a change', () => {
  it('refuses everything but one item of one list and a few plain values', () => {
    const set = { done: true };
    const many = Object.fromEntries('abcdef'.split('').map((key) => [key, 1]));
    for (const value of [
      null, 'x', [], {},
      { list: 'items', set },
      { id: 'a', set },
      { list: 'items', id: 'a' },
      { list: 'items', id: 'a', set, add: { done: { a: 1 } } },
      { list: 'items', id: 'a', set, tile: '@alice/todo' },
      { list: 'items', id: 'a', set, widget: 'todo' },
      { list: 'a.b', id: 'a', set },
      { list: '../x', id: 'a', set },
      { list: 'x'.repeat(41), id: 'a', set },
      { list: ['items'], id: 'a', set },
      { list: 'items', id: '', set },
      { list: 'items', id: { a: 1 }, set },
      { list: 'items', id: 'x'.repeat(101), set },
      { list: 'items', id: Number.NaN, set },
      { list: 'items', id: 'a', set: {} },
      { list: 'items', id: 'a', set: many },
      { list: 'items', id: 'a', set: [true] },
      { list: 'items', id: 'a', set: { done: { deep: true } } },
      { list: 'items', id: 'a', set: { done: [1] } },
      { list: 'items', id: 'a', set: { done: Number.POSITIVE_INFINITY } },
      { list: 'items', id: 'a', set: { text: 'x'.repeat(201) } },
      { list: 'items', id: 'a', set: { text: 'one\ntwo' } },
      { list: 'items', id: 'a', set: { text: 'a\u202eb' } },
      { list: 'items', id: 'a', set: { id: 'b' } },
      { list: 'items', id: 'a', set, once: 'done' },
      { list: 'items', id: 'a', add: {} },
      { list: 'items', id: 'a', add: { done: { a: 1 }, more: { a: 1 } } },
      { list: 'items', id: 'a', add: { id: { a: 1 } } },
      { list: 'items', id: 'a', add: { done: [1] } },
      { list: 'items', id: 'a', add: { done: { a: 1 } }, once: 'b' },
      { list: 'items', id: 'a', add: { done: { a: '$today' } }, once: 'a' },
      { list: 'items', id: 'a', set: { who: '$person' } },
      { list: 'items', id: 'a', set: { who: '$secret' } },
    ]) {
      expect(itemChangeOf(value, ['$today', '$name']), JSON.stringify(value)).toHaveProperty('error');
    }
  });

  it('refuses names that objects have by themselves, wherever a name stands', () => {
    for (const name of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', '__defineGetter__', 'valueOf']) {
      const values = JSON.parse(`{ ${JSON.stringify(name)}: true }`) as unknown;
      const entry = JSON.parse(`{ ${JSON.stringify(name)}: { "a": 1 } }`) as unknown;
      for (const value of [{ list: name, id: 'a', set: { done: true } }, { list: 'items', id: 'a', set: values }, { list: 'items', id: 'a', add: entry }, { list: 'items', id: 'a', add: { done: values } }]) {
        expect(itemChangeOf(value), `${name} ${JSON.stringify(value)}`).toHaveProperty('error');
      }
    }
    expect(({} as Record<string, unknown>).done).toBeUndefined();
  });

  it('takes a value named "error" like any other', () => {
    const set = { list: 'devices', id: 'a', set: { error: 'none' } };
    const add = { list: 'devices', id: 'a', add: { log: { error: 'none' } } };
    expect([itemChangeOf(set), itemChangeOf(add)]).toEqual([{ change: set }, { change: add }]);
  });

  it('takes a number as an id, words of any script as names, and only the words allowed', () => {
    expect(change({ list: 'aufgaben', id: 7, set: { erledigt: true, fällig: null, preis: 2.5, wort: '$5' } })).toEqual({ list: 'aufgaben', id: '7', set: { erledigt: true, fällig: null, preis: 2.5, wort: '$5' } });
    expect(itemChangeOf({ list: 'a', id: 'b', set: { on: '$today' } }, [])).toHaveProperty('error');
    expect(canBeSeen(TURN)).toBe(true);
    expect(canBeSeen(change({ list: 'days', id: 'thu', set: { who: '$name' } }))).toBe(false);
  });
});

describe('making a change and taking it back', () => {
  const data = { title: 'Lisbon', milestones: [{ id: 'a1', text: 'Insurance', done: false, note: { by: 'x' } }, { id: 2, text: 'Pack' }] };

  it('writes only its values into its item, and leaves what it was given as it was', () => {
    const before = structuredClone(data);
    const out = makeItemChange(data, TICK);
    expect(out).toEqual({
      data: { title: 'Lisbon', milestones: [{ id: 'a1', text: 'Insurance', done: true, note: { by: 'x' } }, { id: 2, text: 'Pack' }] },
      made: { list: 'milestones', id: 'a1', set: { done: { is: true, was: false } } },
    });
    expect(data).toEqual(before);
    if (typeof out === 'string') return;
    expect(itemState(out.data, TICK)).toBe('made');
    expect(makeItemChange(out.data, TICK)).toBe('made');
    expect(takeBackItemChange(out.data, out.made)).toEqual({ data: before });
  });

  it('finds an item whose id is a number, and takes away again what was not there before', () => {
    const out = makeItemChange(data, change({ list: 'milestones', id: '2', set: { done: true } }));
    if (typeof out === 'string') throw new Error(out);
    expect((out.data as typeof data).milestones[1]).toEqual({ id: 2, text: 'Pack', done: true });
    expect(takeBackItemChange(out.data, out.made)).toEqual({ data });
  });

  it('takes back its own values alone: what others changed since stays, and what they changed there refuses it', () => {
    const out = makeItemChange(data, TICK);
    if (typeof out === 'string') throw new Error(out);
    const since = structuredClone(out.data) as any;
    since.milestones[0].text = 'Travel insurance';
    since.milestones.push({ id: 'new', text: 'Maps' });
    const back = takeBackItemChange(since, out.made) as any;
    expect(back.data.milestones).toEqual([{ id: 'a1', text: 'Travel insurance', done: false, note: { by: 'x' } }, { id: 2, text: 'Pack' }, { id: 'new', text: 'Maps' }]);
    since.milestones[0].done = 'later';
    expect(takeBackItemChange(since, out.made)).toBe('gone');
  });

  it('adds an entry once, whoever it names, with the day filled in', () => {
    const chores = { chores: [{ id: 'c1', name: 'Bathroom' }] };
    const out = makeItemChange(chores, TURN, { $today: '2026-12-23' });
    if (typeof out === 'string') throw new Error(out);
    expect(out.data).toEqual({ chores: [{ id: 'c1', name: 'Bathroom', done: [{ period: '2026-12-21', by: 'alex', at: '2026-12-23' }] }] });
    expect(itemState({ chores: [{ id: 'c1', done: [{ period: '2026-12-21', by: 'sam', at: '2026-12-21' }] }] }, TURN)).toBe('made');
    expect(itemState({ chores: [{ id: 'c1', done: [{ period: '2026-12-14', by: 'alex', at: '2026-12-21' }] }] }, TURN)).toBe('open');
    expect(takeBackItemChange(out.data, out.made)).toEqual({ data: chores });
    const more = { chores: [{ id: 'c1', done: [...(out.data as any).chores[0].done, { period: '2026-12-28', by: 'sam', at: '2026-12-28' }] }] };
    expect(takeBackItemChange(more, out.made)).toEqual({ data: { chores: [{ id: 'c1', done: [{ period: '2026-12-28', by: 'sam', at: '2026-12-28' }] }] } });
    expect(() => makeItemChange(chores, TURN)).toThrow();
  });

  it('is gone where the item is not, is there twice, or holds something of another form', () => {
    for (const one of [null, [], 'x', {}, { milestones: 'x' }, { milestones: [] }, { milestones: [{ id: 'b' }] }, { milestones: [{ id: 'a1' }, { id: 'a1' }] }, { milestones: [{ id: 'a1', done: [{ at: 1 }] }] }, { milestones: [null, ['a1']] }]) {
      expect(itemState(one, TICK), JSON.stringify(one)).toBe('gone');
      expect(makeItemChange(one, TICK)).toBe('gone');
      expect(itemPlace(one, TICK)).toBeNull();
    }
    expect(itemState({ chores: [{ id: 'c1', done: true }] }, TURN)).toBe('gone');
    // A key that only the prototype has is no key of the contents.
    expect(itemState(Object.create({ milestones: [{ id: 'a1' }] }), TICK)).toBe('gone');
  });

  it('says what stands where it would write', () => {
    const who = change({ list: 'days', id: 'thu', set: { who: '$name', note: 'by car' } });
    expect(itemPlace({ days: [{ id: 'thu', who: '' }] }, who)).toEqual({ who: '' });
    expect(itemPlace({ chores: [{ id: 'c1' }] }, TURN)).toEqual({});
  });
});

describe('the hub makes it for a person', () => {
  let world: World;
  const tile = { owner: idFor('alice'), widget: 'todo' };
  const by = (person: string, more: Partial<ItemWriter> = {}): ItemWriter => ({ person, writer: { kind: 'person', run: null }, ...more });
  const tick = change({ list: 'items', id: 'milk', set: { done: true } });
  const items = (...ids: string[]) => ({ items: ids.map((id) => ({ id, text: id, done: false })) });
  const now = async () => JSON.parse((await world.hub.context.store.get(idFor('alice'), 'todo'))!.json) as { items: { id: string; done: boolean }[] };
  const share = async (access: 'view' | 'edit' | null) => {
    const res = await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: access ?? false } });
    expect(res.status, res.text).toBe(200);
  };

  beforeEach(async () => {
    world = await createWorld();
    for (const handle of ['alice', 'bob']) {
      world.addUser(handle);
      for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
    expect((await world.api('PUT', '/api/data/todo', { as: 'alice', body: items('milk', 'bread') })).status).toBe(200);
  });
  afterEach(() => world.close());
  afterAll(removeTempDirs);

  it('writes nothing for whoever may not: not shared, only to look at, a right that ended, signed out, suspended', async () => {
    const ctx = world.hub.context;
    const reason = async (who: ItemWriter) => {
      const out = await changeItem(ctx, who, tile, tick);
      return out.ok ? 'written' : out.reason;
    };
    expect(await reason(by(idFor('bob')))).toBe('not_shared');
    await share('view');
    expect(await reason(by(idFor('bob')))).toBe('read_only');
    // Whoever may not is told nothing of the contents either.
    expect(await changeItem(ctx, by(idFor('bob')), tile, { ...tick, id: 'nothing' })).toEqual({ ok: false, reason: 'read_only' });
    await share('edit');
    expect(await reason(by(idFor('bob'), { signedIn: () => false }))).toBe('ended');
    // The right ends between the first look at it and the write.
    let asked = 0;
    expect(await reason(by(idFor('bob'), { signedIn: () => (asked += 1) < 2 }))).toBe('ended');
    expect(asked).toBe(2);
    expect(await reason(by(idFor('nobody')))).toBe('ended');
    ctx.server!.accounts.setSuspended(idFor('bob'), true);
    expect(await reason(by(idFor('bob')))).toBe('ended');
    expect(await now()).toEqual(items('milk', 'bread'));
  });

  it('writes as the person, so that it is told, named and kept as any change of theirs', async () => {
    await share('edit');
    const out = await changeItem(world.hub.context, by(idFor('bob')), tile, tick);
    if (!out.ok) throw new Error(out.reason);
    expect((await now()).items[0]).toEqual({ id: 'milk', text: 'milk', done: true });
    const earlier = (await world.api('GET', '/api/widgets/todo/contents', { as: 'alice' })).body;
    expect(earlier.updatedAt).toBe(out.updatedAt);
    expect(earlier.earlier[0].change).toMatchObject({ writer: { kind: 'person', own: false }, changes: { lists: [{ list: 'items', ticked: { count: 1, names: ['milk'] } }] } });
    expect(await changeItem(world.hub.context, by(idFor('alice')), tile, tick)).toEqual({ ok: false, reason: 'made' });
    expect(await takeBackItem(world.hub.context, by(idFor('bob')), tile, out.made)).toMatchObject({ ok: true });
    expect(await now()).toEqual(items('milk', 'bread'));
    expect(await takeBackItem(world.hub.context, by(idFor('bob')), tile, out.made)).toEqual({ ok: false, reason: 'gone' });
  });

  it('two changes at the same moment both stand', async () => {
    await share('edit');
    const [a, b] = await Promise.all([
      changeItem(world.hub.context, by(idFor('alice')), tile, tick),
      changeItem(world.hub.context, by(idFor('bob')), tile, { ...tick, id: 'bread' }),
    ]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect((await now()).items.map((item) => item.done)).toEqual([true, true]);
  });

  it('is made again in what somebody else wrote in between, and gives up when that never ends', async () => {
    const { store } = world.hub.context;
    const real = store.write.bind(store);
    let others = 1;
    const spy = vi.spyOn(store, 'write').mockImplementation(async (user, widget, json, options) => {
      if (others-- > 0) await real(user, widget, JSON.stringify({ items: [...(await now()).items, { id: `new${others}`, text: 'new', done: false }] }), { ...options, base: undefined });
      return real(user, widget, json, options);
    });
    expect(await changeItem(world.hub.context, by(idFor('alice')), tile, tick)).toMatchObject({ ok: true });
    expect((await now()).items.map((item) => [item.id, item.done])).toEqual([['milk', true], ['bread', false], ['new0', false]]);
    others = 1000;
    expect(await changeItem(world.hub.context, by(idFor('alice')), tile, { ...tick, id: 'bread' })).toEqual({ ok: false, reason: 'busy' });
    spy.mockRestore();
  });

  it('holds to what the place was when the change was agreed on', async () => {
    const who = change({ list: 'items', id: 'milk', set: { who: '$name' } });
    const expect0 = itemPlace(await now(), who)!;
    expect(await changeItem(world.hub.context, by(idFor('alice')), tile, who, { words: { $name: 'Theo' }, expect: expect0 })).toMatchObject({ ok: true });
    expect((await now()).items[0]).toMatchObject({ who: 'Theo' });
    expect(await changeItem(world.hub.context, by(idFor('alice')), tile, who, { words: { $name: 'Mira' }, expect: expect0 })).toEqual({ ok: false, reason: 'changed' });
    expect((await now()).items[0]).toMatchObject({ who: 'Theo' });
  });
});
