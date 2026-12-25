// A server without pages (PAGES, off unless its operator switches it on): none is there, and nothing can be
// put on one. What was put on them while there were pages counts for nothing, and is kept.

import { afterEach, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { createPageWorld, filesOfAlice, tilesOf, wholeOf } from '../support/page-world.ts';
import { boardWith, Sharing } from '../support/shares.ts';
import { closeWorlds, createWorld, idFor } from '../support/world.ts';

afterEach(closeWorlds);

const code = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const OFF = [409, 'pages_off'];

it('a server has none unless its operator says so', async () => {
  const world = await createWorld({ env: { PAGES: undefined, EXPLORE: 'on' } });
  const sharing = new Sharing(world);
  await world.addUsers('alice', 'carol');
  await publish(world, 'alice');
  const get = (path: string, as?: string) => world.api('GET', path, { as });
  expect((await get('/api/board', 'alice')).body.pages).toBe(false);
  expect(code(await get('/api/me/page', 'alice'))).toEqual(OFF);
  expect(code(await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } }))).toEqual(OFF);
  expect(code(await sharing.tryShare('alice', { page: true }))).toEqual(OFF);
  expect(code(await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned: [] } } }))).toEqual(OFF);
  const unknown = wholeOf(await get('/api/pages/nobody', 'alice'));
  for (const path of ['/api/pages/alice', '/api/pages/alice?as=public']) expect(wholeOf(await get(path, 'alice')), path).toEqual(unknown);
  expect((await get('/api/explore')).status).toBe(404);
  // Everything else is there: other ways to share, accounts for a thing, what is embedded.
  expect(await sharing.share('alice', { everyone: 'view', page: false }, 'notes')).toMatchObject({ instance: 'view', page: false });
  expect((await sharing.shownTo('carol')).map(({ ref }) => ref)).toEqual(['@alice/notes']);
  expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
  expect((await world.api('PUT', '/api/me/embed-hosts', { as: 'alice', body: { hosts: ['example.org'] } })).status).toBe(200);
});

it('a setting that is neither on nor off is refused', async () => {
  await expect(createWorld({ env: { PAGES: 'maybe' } })).rejects.toThrow(/PAGES/);
});

it('a server that has none any more shows nothing of those it had, on no way, and shows them again when it has', async () => {
  const pages = await createPageWorld();
  const { world } = pages;
  await publish(world, 'carol', boardFiles({ 'board.json': boardWith('@alice/todo') }));
  const document = (await pages.at('alice')).body.widgets.todo!.url;
  const open = await pages.open();
  await world.restart(undefined, { PAGES: 'off' });
  await open.ended;
  for (const path of ['', '/data/todo', '/events']) {
    const [hers, nobodys] = [await world.api('GET', `/api/pages/alice${path}`), await world.api('GET', `/api/pages/nobody${path}`)];
    expect(hers.status, path).toBe(404);
    expect(wholeOf(hers), path).toEqual(wholeOf(nobodys));
  }
  expect((await world.widget(document)).status).toBe(404);
  expect((await world.api('GET', '/api/board', { as: 'carol' })).body.widgets['@alice/todo']).toBeUndefined();
  expect((await pages.read('carol', 'alice/todo')).status).toBe(404);
  expect((await pages.audiences('alice')).todo).toBeUndefined();
  expect((await world.api('GET', '/api/workspace/shares', { token: 'alice' })).body.widgets.todo).toBeUndefined();

  // What is on her page is kept, and goes with a tile that leaves the board meanwhile.
  const kept = () => world.db.prepare('SELECT widget FROM page_shares WHERE owner_id = ? ORDER BY widget').all(idFor('alice')).map(({ widget }) => widget);
  expect(kept()).toEqual(['todo']);
  world.db.prepare("INSERT INTO page_shares (owner_id, widget) VALUES (?, 'secret')").run(idFor('alice'));
  const { 'widgets/secret/index.html': _, ...files } = filesOfAlice();
  await boardOf(world, 'alice', files, 'published');
  expect(kept()).toEqual(['todo']);

  await world.restart(undefined, { PAGES: 'on' });
  expect(tilesOf(await pages.at('alice'))).toEqual(['todo']);
});
