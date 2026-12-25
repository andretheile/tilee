// The library: the preview of a tile that is somebody else's. It is a document of the tiles' own address, for
// one person who is signed in, only while it shows what they were told, and with nothing of theirs in it but
// their colours.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { Library, tally, TALLY_PAGE } from '../support/library.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let library: Library;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
  library = new Library(world);
});
afterEach(closeWorlds);

/** The preview as a frame of the page asks for it. */
const load = (address: string, headers: Record<string, string> = {}) => world.widget(address, { headers: { 'sec-fetch-dest': 'iframe', ...headers } });
const status = async (address: string) => (await load(address)).status;
/** The address of an entry's preview for this person. */
const previewOf = async (as: string, id: string) => (await library.entry(as, id)).preview!;

describe('a preview', () => {
  it('is the tile with its script, under the rules of every tile, in the viewer’s own colours and with nothing else of theirs', async () => {
    await publish(world, 'bob', { 'board.json': '{"version":1}', 'theme.json': '{"version":1,"mode":"dark","accent":"#ff0066"}', 'widgets/own/widget.json': '{"title":"Own"}', 'widgets/own/index.html': '<p>' });
    const { id } = await library.offer('alice');
    const preview = await previewOf('bob', id);
    expect(preview).toMatch(new RegExp(`^${world.widgetOrigin}/l/[A-Za-z0-9_-]+/$`));

    const shown = await load(preview);
    const own = await load((await world.api('GET', '/api/board', { as: 'bob' })).body.widgets.own.url);
    expect([shown.status, own.status]).toEqual([200, 200]);
    for (const rule of ['content-security-policy', 'permissions-policy']) expect(shown.headers.get(rule), rule).toBe(own.headers.get(rule));
    expect([shown.headers.get('cache-control'), shown.headers.get('referrer-policy')]).toEqual(['no-store', 'no-referrer']);
    const html = await shown.text();
    expect(html).toContain('<p id="v">–</p>');
    expect(html).toContain('<script data-board-sdk>');
    expect(html).toContain('"name":"tally"');
    // The colours are as his own tile has them, and others than somebody's who chose none.
    const accents = (text: string) => text.match(/"accent":"#[0-9a-f]{6}"/gi);
    expect(accents(html)).toEqual(accents(await own.text()));
    expect(accents(html)).not.toEqual(accents(await (await load(await previewOf('alice', id))).text()));
    expect(html).not.toMatch(/\bbob\b|br_|bw_|board_session/);
    // It is never a page of its own.
    expect((await load(preview, { 'sec-fetch-dest': 'document' })).status).toBe(403);
  });

  it('is there while its viewer is signed in and the entry is as it was', async () => {
    const { id } = await library.offer('alice');
    const first = await previewOf('bob', id);
    expect(await status(first)).toBe(200);
    await library.offer('alice', 'tally', tally({ 'index.html': TALLY_PAGE.replace('–', '0') }));
    const second = await previewOf('bob', id);
    expect([await status(first), await status(second)]).toEqual([404, 200]);
    await library.withdraw('alice', id);
    expect(await status(second)).toBe(404);

    const starter = (await library.entries('bob')).find((entry) => entry.id === 'st_weather')!.preview!;
    expect(await status(starter)).toBe(200);
    expect((await world.api('DELETE', '/api/session', { as: 'bob' })).status).toBe(200);
    expect(await status(starter)).toBe(403);
  });

  it('of a prepared copy is there for its owner, until the workspace has another copy or none', async () => {
    await library.upload('alice', 'tally');
    const { preview } = await library.prepared('alice');
    expect(await status(preview)).toBe(200);
    await library.upload('alice', 'tally', tally({ 'index.html': TALLY_PAGE.replace('–', '0') }));
    expect(await status(preview)).toBe(404);
    const next = (await library.prepared('alice')).preview;
    expect(await status(next)).toBe(200);
    await library.drop('alice', 'tally');
    expect(await status(next)).toBe(404);
  });

  it('is at no address that was changed, made for something else or made up, and its own opens nothing else', async () => {
    const { id } = await library.offer('alice');
    const sealed = new URL(await previewOf('bob', id)).pathname.split('/')[2]!;
    const changed = `${sealed.slice(0, 20)}${sealed[20] === 'A' ? 'B' : 'A'}${sealed.slice(21)}`;
    await publish(world, 'alice');
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const shared = new URL((await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets[0].url).pathname.split('/')[2]!;
    expect(await status(`/s/${shared}/`)).toBe(200);
    for (const address of [`/l/${changed}/`, `/l/${shared}/`, '/l/not-sealed/', `/s/${sealed}/`]) expect(await status(address), address).toBe(403);
  });
});
