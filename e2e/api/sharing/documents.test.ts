// The document of somebody else's tile: as its owner published it, in the look of who sees it and with
// nothing that tells who that is, at an address that works for one person and one tile.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { boardFiles, boardOf, publish, shownTo } from '../support/board.ts';
import { Sharing } from '../support/shares.ts';
import type { BoardResponse, PublicResponse } from '../support/types.ts';
import { closeWorlds, createWorld, idFor, type World } from '../support/world.ts';

const HOUR = 60 * 60_000;
let world: World;
let sharing: Sharing;
/** A world in which Alice shares `todo` with Bob and Carol by a list. */
async function shared(at?: string): Promise<{ world: World; sharing: Sharing; list: string }> {
  const world = await createWorld({ at });
  const sharing = new Sharing(world);
  await world.addUsers('alice', 'bob', 'carol');
  await publish(world, 'alice');
  const list = await sharing.list('alice', 'Family', 'bob', 'carol');
  await sharing.share('alice', { lists: [list] });
  return { world, sharing, list };
}
let list: string;
beforeEach(async () => ({ world, sharing, list } = await shared('2026-11-25T12:00:00Z')));
afterEach(closeWorlds);

const addressFor = async (as: string, of = world) => (await shownTo(of, as, '@alice/todo')).url;
const textOf = async (address: string) => (await world.widget(address)).text();
const wearing = (theme: Record<string, unknown>) => ({ 'theme.json': JSON.stringify({ version: 1, ...theme }) });

it('is the one of the published board', async () => {
  await boardOf(world, 'alice', boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>todo draft</p>' }));
  const address = await addressFor('bob');
  const res = await world.widget(address);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain('todo v1');
  expect(html).not.toContain('todo draft');
  expect(html).toContain('"name":"todo"');
  // By word: a tile's base has the role "combobox".
  expect(html).not.toMatch(/\bbob\b/);
  expect(res.headers.get('content-security-policy')).toMatch(/^default-src 'none'/);
  expect(res.headers.get('permissions-policy')).toContain('camera=()');
  expect(res.headers.get('cross-origin-resource-policy')).toBe('same-site');
  expect((await world.widget(address.slice(0, -1))).status).toBe(308);
});

it('has the light or dark, the style and the text size of who sees it, and nothing else of their look', async () => {
  const chosen = { mode: 'dark', style: 'soft', fontSize: 'large' };
  await publish(world, 'bob', wearing({ ...chosen, accent: '#ff0000', radius: 3, font: 'mono', palette: 'sage' }));
  await publish(world, 'carol', wearing(chosen));
  const bobs = await textOf(await addressFor('bob'));
  // Carol chose only those three, and gets the same document to the last letter.
  expect(bobs).toBe(await textOf(await addressFor('carol')));
  for (const his of ['#ff0000', '"radius":3,']) expect(bobs).not.toContain(his);
  for (const [other, value] of Object.entries({ mode: 'light', style: 'paper', fontSize: 'small' })) {
    await publish(world, 'carol', wearing({ ...chosen, [other]: value }));
    expect(await textOf(await addressFor('carol')), other).not.toBe(bobs);
  }
});

it('has an address that works for its person and its tile only, and for 12 hours', async () => {
  await publish(world, 'bob');
  const address = await addressFor('bob');
  const sealed = new URL(address).pathname.split('/')[2]!;
  const flip = (i: number) => sealed.slice(0, i) + (sealed[i] === 'A' ? 'B' : 'A') + sealed.slice(i + 1);
  const his = (await world.api<BoardResponse>('GET', '/api/board?view=published', { as: 'bob' })).body.widgets.todo!.url;
  const link = (await world.api<PublicResponse>('GET', `/api/public/${await sharing.link('alice')}`)).body.url;
  const elsewhere = await shared('2026-11-25T12:00:00Z');
  for (const candidate of [
    `/s/${flip(5)}/`,
    `/s/${flip(40)}/`,
    `/s/${sealed.slice(0, -2)}/`,
    `/s/${sealed}AA/`,
    '/s/x/',
    // Another kind of address, either way round.
    `/p/${sealed}/`,
    `/v/${sealed}/`,
    new URL(link).pathname.replace('/p/', '/s/'),
    `/w/${idFor('alice')}/todo/?v=published&t=${sealed}`,
    // His address for his own tile of that name.
    `/w/${idFor('alice')}/todo/?v=published&t=${new URL(his).searchParams.get('t')}`,
    // One of another server, for the same people and the same tile.
    new URL(await addressFor('bob', elsewhere.world)).pathname,
  ]) {
    const res = await world.widget(candidate);
    expect(res.status, candidate).toBe(403);
    expect(await res.text(), candidate).not.toContain('todo v1');
  }
  await world.pass(12 * HOUR - 1000);
  expect((await world.widget(address)).status).toBe(200);
  await world.pass(2000);
  expect((await world.widget(address)).status).toBe(403);
});

it('is asked for its person every time: each address ends with the right of its own', async () => {
  const [bobs, carols] = [await addressFor('bob'), await addressFor('carol')];
  await sharing.tryTakeOff('alice', list, 'carol');
  expect((await world.widget(carols)).status).toBe(404);
  expect((await world.widget(bobs)).status).toBe(200);
  await world.admin('suspend', 'alice');
  expect((await world.widget(bobs)).status).toBe(404);
});
