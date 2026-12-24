// What open pages are told of a shared tile: whoever may see it at that moment, each once, and nobody else.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { Sharing } from '../support/shares.ts';
import type { Received } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let sharing: Sharing;
/** What each page was told since it was last asked. */
let pages: Record<string, () => Received[]>;
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice', 'bob', 'carol');
  await publish(world, 'alice');
  pages = {};
  for (const person of ['alice', 'bob', 'carol']) pages[person] = await sharing.page(person);
});
afterEach(closeWorlds);

const told = (person: string) => pages[person]!();
const event = (name: string, data: unknown = {}) => ({ event: name, data });
const SHARED = [event('shared'), event('notices')];
const published = (files: Record<string, string>) => boardOf(world, 'alice', boardFiles(files), 'published');

describe('a tile shared with a list', () => {
  it('is told to who is on it: that it is shared, what is in it, its new document and its new title', async () => {
    const list = await sharing.list('alice', 'Family');
    expect(told('alice')).toEqual([event('shares')]);
    await sharing.tryAdd('alice', list, 'bob');
    // Being put on a list is a notice too.
    expect(told('bob')).toEqual([event('shares'), ...SHARED]);
    told('alice');

    await sharing.share('alice', { lists: [list] });
    expect(told('alice')).toEqual([event('shares')]);
    expect(told('bob')).toEqual(SHARED);

    const milk = { data: { items: ['milk'] }, by: null };
    const { updatedAt } = await sharing.put('alice', milk.data, 'todo', 'token');
    expect(told('bob')).toEqual([event('shared-data', { ref: '@alice/todo', ...milk, updatedAt })]);
    expect(told('alice')).toContainEqual(event('data', { name: 'todo', ...milk, updatedAt }));
    await sharing.put('alice', { secret: true }, 'notes', 'token');
    expect(told('bob')).toEqual([]);

    // A new document is told once it is published, and with a new title the whole list is another.
    const v2 = { 'widgets/todo/index.html': '<p>todo v2</p>' };
    await boardOf(world, 'alice', boardFiles(v2));
    expect(told('bob')).toEqual([]);
    await published(v2);
    expect(told('bob')).toEqual([event('shared-widget', { ref: '@alice/todo', revision: (await sharing.shownTo('bob'))[0]!.revision })]);
    await published({ ...v2, 'widgets/todo/widget.json': '{"title":"Shopping"}' });
    expect(told('bob')).toEqual(SHARED);
    expect(told('carol')).toEqual([]);
  });
});

describe('a tile shared with everyone', () => {
  it('is told to everybody who has their board open, until it is not', async () => {
    await sharing.share('alice', { everyone: 'view' }, 'notes');
    for (const person of ['bob', 'carol']) expect(told(person), person).toEqual(SHARED);
    await sharing.put('alice', { n: 1 }, 'notes');
    expect(told('carol')).toEqual([event('shared-data', expect.objectContaining({ ref: '@alice/notes', data: { n: 1 } }))]);
    await sharing.share('alice', {}, 'notes');
    expect(told('carol')).toEqual(SHARED);
    await sharing.put('alice', { n: 2 }, 'notes');
    expect(told('carol')).toEqual([]);
  });

  it('is told once to who may see it in several ways, and never as a shared one to its owner', async () => {
    const list = await sharing.list('alice', 'Family', 'bob');
    await sharing.share('alice', { lists: [list], everyone: 'view' });
    await sharing.give('alice', 'bob');
    for (const person of Object.keys(pages)) told(person);
    await published({ 'widgets/todo/index.html': '<p>todo v2</p>' });
    for (const person of ['bob', 'carol']) expect(told(person).map((one) => one.event), person).toEqual(['shared-widget']);
    expect(told('alice').map((one) => one.event)).not.toContain('shared-widget');
    // The look of her board is nothing that others see.
    await published({ 'widgets/todo/index.html': '<p>todo v2</p>', 'theme.json': '{"version":1,"mode":"light"}' });
    for (const person of ['bob', 'carol']) expect(told(person), person).toEqual([]);
  });
});
