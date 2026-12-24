// The document of somebody else's tile: as its owner published it, in the look of who sees it and with
// nothing that tells who that is, at an address that works for one person and one tile.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { boardFiles, boardOf, publish, shownTo } from '../support/board.ts';
import { ENCODED } from '../support/pictures.ts';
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

/** The addresses of tiles of Alice's as they are given out: on her own board, to somebody who sees it, by a link and on her page. */
async function givenOut(): Promise<{ own: string; shared: string; link: string; page: string }> {
  await sharing.share('alice', { lists: [list], page: true });
  await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true, background: true } });
  const token = await sharing.link('alice', 'notes');
  return {
    own: (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.widgets.todo!.url,
    shared: await addressFor('bob'),
    link: (await world.api<PublicResponse>('GET', `/api/public/${token}`)).body.url,
    page: (await world.api('GET', '/api/pages/alice')).body.widgets.todo.url,
  };
}

it('is no page of its own, whoever it is given to: only a frame of the board gets it, and it is always in its sandbox', async () => {
  const asks = (address: string, kind?: string) => world.widget(address, { headers: kind ? { 'sec-fetch-dest': kind } : {} });
  const addresses = Object.entries(await givenOut());
  for (const [way, address] of addresses) {
    const opened = await asks(address, 'document');
    expect([way, opened.status, (await opened.text()).includes('<p>')]).toEqual([way, 403, false]);
    for (const kind of ['iframe', undefined]) {
      const framed = await asks(address, kind);
      expect([way, kind, framed.status]).toEqual([way, kind, 200]);
      expect(framed.headers.get('content-security-policy'), way).toMatch(/; sandbox allow-scripts allow-forms$/);
    }
  }
  // Nor an address that would only lead on.
  const own = new URL(addresses[0]![1]);
  expect((await asks(`${own.origin}/w/${idFor('alice')}/todo/`, 'document')).status).toBe(403);
  // A picture is none of these.
  expect((await world.api('PUT', '/api/assets/background', { as: 'alice', headers: { 'content-type': 'image/png' }, raw: new Uint8Array(ENCODED.png) })).status).toBe(200);
  const picture = (await world.api('GET', '/api/assets', { as: 'alice' })).body.background.url as string;
  expect([(await asks(picture, 'image')).status, (await asks(picture, 'document')).status]).toEqual([200, 403]);
});

it('has an address of one length, so that a tile cannot tell from it who looks', async () => {
  const names = ['abe', 'alexandra', 'x'.repeat(30)];
  await world.addUsers(...names);
  for (const name of names) await sharing.tryAdd('alice', list, name);
  const { shared, link, page } = await givenOut();
  const on = async (as?: string) => (await world.api('GET', '/api/pages/alice', { as })).body.widgets.todo.url as string;
  const all = [shared, link, page, await on('bob')];
  for (const name of names) all.push(await addressFor(name), await on(name));
  const lengths = all.map((address) => new URL(address).pathname.split('/')[2]!.length);
  expect(new Set(lengths).size, String(lengths)).toBe(1);
});
