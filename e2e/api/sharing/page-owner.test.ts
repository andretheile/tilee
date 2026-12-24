// The page of a handle, from the side of its owner: looking at it as somebody else would, its arrangement,
// its settings, and the list of pages that a server may show.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { createPageWorld, filesOfAlice, SAID, tilesOf, wholeOf, type PageWorld } from '../support/page-world.ts';
import type { PageResponse } from '../support/types.ts';
import { closeWorlds, type World } from '../support/world.ts';

let pages: PageWorld;
let world: World;
beforeEach(async () => {
  pages = await createPageWorld();
  world = pages.world;
});
afterEach(closeWorlds);

const at = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });

describe('"view as"', () => {
  /** What somebody gets, without the addresses of the documents, which each visitor has of their own. */
  const seen = ({ viewer: _, widgets, ...page }: PageResponse) => ({ ...page, widgets: Object.fromEntries(Object.entries(widgets).map(([name, { url: _url, ...tile }]) => [name, tile])) });

  it('shows what the visitor gets who is looked as, no more and no less', async () => {
    // Dave is on Family and nowhere else, as "view as" takes somebody on it to be.
    await world.addUser('dave');
    await pages.tryAdd('alice', pages.family, 'dave');
    const friends = await pages.list('alice', 'Friends');
    await pages.share('alice', { lists: [friends] }, 'secret');
    for (const [as, visitor] of [['public', undefined], [`list:${pages.family}`, 'dave'], ['signed-in', 'carol']] as const) {
      const looked = await pages.at('alice', 'alice', `?as=${as}`);
      expect(looked.body.viewer, as).toMatchObject({ kind: 'owner', as });
      expect(seen(looked.body), as).toEqual(seen((await pages.at('alice', visitor)).body));
      for (const name of Object.keys(SAID)) expect((await pages.tile(name, 'alice', `?as=${as}`)).status, `${name} as ${as}`).toBe((await pages.tile(name, visitor)).status);
    }
    expect(tilesOf(await pages.at('alice', 'alice', `?as=list:${friends}`))).toEqual(['clock', 'secret', 'todo']);
    // Without a word the owner looks as anybody, and is told the ways there are.
    expect((await pages.at('alice', 'alice')).body.viewer).toEqual({
      kind: 'owner',
      as: 'public',
      views: [
        { id: 'public', label: 'Anyone' },
        { id: 'signed-in', label: 'Anyone signed in here' },
        { id: `list:${pages.family}`, label: 'Family' },
        { id: `list:${friends}`, label: 'Friends' },
      ],
    });
  });

  it('means nothing to anybody else, and names lists of the owner only', async () => {
    expect(tilesOf(await pages.at('alice', 'carol', `?as=list:${pages.family}`))).toEqual(['clock', 'todo']);
    expect((await pages.tile('notes', 'carol', `?as=list:${pages.family}`)).status).toBe(404);
    const unknown = wholeOf(await pages.at('nobody'));
    const bobs = await pages.list('bob', 'Mine');
    for (const as of [`list:${bobs}`, 'everything']) expect(wholeOf(await pages.at('alice', 'alice', `?as=${as}`)), as).toEqual(unknown);
  });
});

describe('the arrangement', () => {
  it('is that of the board or one of its own, without what the visitor does not see and moved up', async () => {
    const layout = async (as: string) => (await pages.at('alice', as)).body.layout;
    expect(await layout('bob')).toEqual([at('notes', 4, 0), at('todo', 0, 0), at('clock', 4, 3)]);
    await publish(world, 'alice', filesOfAlice({ page: { pinned: [at('clock', 0, 0, 12, 2), at('secret', 0, 2, 6, 2), at('todo', 6, 4, 6, 3)] } }));
    // It says where a tile stands and never who sees it: the secret stays one, and what it leaves out comes below.
    expect(await layout('carol')).toEqual([at('clock', 0, 0, 12, 2), at('todo', 6, 2, 6, 3)]);
    expect(await layout('bob')).toEqual([at('clock', 0, 0, 12, 2), at('todo', 6, 2, 6, 3), at('notes', 0, 2)]);
  });

  it('is changed on the page, by the workspace that has the board', async () => {
    const runner = await world.runner('alice');
    const arrange = (page: unknown, init: { as?: string; token?: string } = { as: 'alice' }) => world.api('PUT', '/api/layout', { ...init, body: { page } });
    const asked = () => runner.events.splice(0).map(({ event, data }) => [event, (data as { type: string }).type, (data as { page: unknown }).page]);
    const page = { pinned: [at('todo', 0, 0, 6, 3)] };
    expect((await arrange(page)).status).toBe(202);
    expect(asked()).toEqual([['trigger', 'board-edit', page]]);
    expect((await arrange(null)).status).toBe(202);
    expect(asked()).toEqual([['trigger', 'board-edit', null]]);
    for (const pinned of [[at('@bob/shared', 0, 0)], [at('ghost', 0, 0)], [at('todo', 0, 0), at('clock', 2, 0)]]) expect((await arrange({ pinned })).status, JSON.stringify(pinned)).toBe(400);
    expect((await arrange(page, { token: 'alice' })).status).toBe(403);
    expect(asked()).toEqual([]);
  });
});

it('the settings are the person’s own, and checked', async () => {
  expect((await world.api('GET', '/api/me/page', { as: 'alice' })).body).toEqual({ enabled: true, about: 'Things I share', indexing: false, background: false, listed: false, url: `${world.origin}/alice`, unavailable: null, explore: false });
  for (const wrong of [{ about: 'x'.repeat(161) }, { about: 'two\nlines' }, { owner: 'bob' }]) expect((await pages.set('alice', wrong)).status, JSON.stringify(wrong)).toBe(400);
  expect((await world.api('PUT', '/api/me/page', { token: 'alice', body: { enabled: false } })).status).toBe(403);
  expect((await world.api('GET', '/api/me/page')).status).toBe(401);
});

it('the pages of a server are listed only where its operator wants it, and only those that say so', async () => {
  const listed = () => world.api('GET', '/api/explore');
  expect((await listed()).status).toBe(404);
  await world.restart(undefined, { EXPLORE: 'on' });
  expect((await listed()).body).toEqual({ pages: [] });
  await pages.set('alice', { listed: true });
  await pages.set('bob', { listed: true, enabled: false });
  expect((await listed()).body).toEqual({ pages: [{ handle: 'alice', name: 'Alice Example', about: 'Things I share', kind: 'person' }] });
});
