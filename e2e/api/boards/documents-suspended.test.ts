// A suspended account's widget documents answer as if they did not exist, also to a browser that
// holds their version (no 304) and in an encoding whose body is kept (no kept body): the right is
// checked before the version or a body is looked at, at every kind of address: the owner's own
// (/w/), a shared one (/s/), a public link's (/p/) and a page's (/v/).

import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { boardFiles, shownTo } from '../support/board.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
const PAGE = `<!doctype html><p>${'Something worth compressing on a tile. '.repeat(60)}</p>`;

beforeEach(async () => {
  world = await createWorld();
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  for (const view of ['published', 'draft']) {
    const put = await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': PAGE }) } });
    expect(put.status).toBe(200);
  }
});
afterEach(() => world.close());

/** One address of each kind for alice's tile. */
async function addresses(): Promise<Record<string, string>> {
  const board = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
  const publicToken = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
  const onPage = (await world.api('GET', '/api/pages/alice')).body;
  const publicDoc = (await world.api('GET', `/api/public/${publicToken}`)).body.url as string;
  return {
    owner: board.widgets.todo.url,
    shared: (await shownTo(world, 'bob', '@alice/todo')).url,
    publicLink: publicDoc,
    page: onPage.widgets.todo.url,
  };
}

describe('a suspended account\'s widget documents', () => {
  it('answer 404 at every kind of address, to a browser that holds their version and in an encoding whose body is kept', async () => {
    const urls = await addresses();
    const held: Record<string, string> = {};
    for (const [kind, url] of Object.entries(urls)) {
      const first = await world.widget(url, { headers: { 'accept-encoding': 'br' } });
      expect(first.status, kind).toBe(200);
      expect(first.headers.get('content-encoding'), kind).toBe('br');
      held[kind] = first.headers.get('etag')!;
      expect((await world.widget(url, { headers: { 'accept-encoding': 'br', 'if-none-match': held[kind]! } })).status, kind).toBe(304);
    }
    await world.admin('suspend', 'alice');
    for (const [kind, url] of Object.entries(urls)) {
      const revalidated = await world.widget(url, { headers: { 'accept-encoding': 'br', 'if-none-match': held[kind]! } });
      expect(revalidated.status, `${kind}, revalidated`).toBe(404);
      expect(revalidated.headers.get('cache-control'), kind).toBe('no-store');
      const again = await world.widget(url, { headers: { 'accept-encoding': 'br' } });
      expect(again.status, `${kind}, asked again`).toBe(404);
      expect(again.headers.get('content-encoding'), kind).toBeNull();
      expect(await again.text(), kind).not.toContain('Something worth compressing');
    }
    // Lifted, everything is back as it was.
    await world.admin('unsuspend', 'alice');
    for (const [kind, url] of Object.entries(urls)) {
      expect((await world.widget(url, { headers: { 'accept-encoding': 'br', 'if-none-match': held[kind]! } })).status, `${kind}, lifted`).toBe(304);
    }
  });
});
