// Page accounts end to end: created in the page, switched into, its board
// built by a fake runner with a workspace token of its own, its page opened signed out, and back.

import { boardFiles, expect, test, uniqueHandle } from '../support/server.ts';
import { openSetting, readHint } from '../support/menu.ts';

test('a page account is created, switched into, gets a board from its workspace, and has a page', async ({ world, server }) => {
  const alice = await world.user('alice', { name: 'Alice Example' });
  await alice.page.goto('/');
  await openSetting(alice.page, 'Page accounts');
  const dialog = alice.page.getByRole('dialog', { name: 'Page accounts' });
  await expect(dialog.getByRole('heading', { name: 'New page account' })).toBeVisible();
  await expect(dialog.locator('.page-account')).toHaveCount(0);
  const handle = uniqueHandle('garden');
  await dialog.getByLabel('Username of the new page account').fill(handle);
  await dialog.getByLabel('Name of the new page account', { exact: true }).fill('Community Garden');
  await dialog.getByRole('button', { name: 'Create page account' }).click();
  const card = dialog.locator(`.page-account[data-account="${handle}"]`);
  await expect(card.locator('.page-account-name')).toHaveText('Community Garden');
  await expect(card.locator('.chip')).toContainText('Alice Example (you)');

  // Its workspace, made like any other: a token from the admin CLI, a runner that commits a board.
  const runner = world.runner(handle);
  await runner.commit('Garden board', { ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Garden board', pinned: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }] }) });
  await runner.connect();
  await runner.putData('echo', { text: 'tomatoes are ripe' });

  // Switching in loads the page again, as the page account.
  await card.getByRole('button', { name: 'Switch to Community Garden' }).click();
  await expect(alice.page.locator('.board-title')).toHaveText('Garden board');
  const banner = alice.page.locator('.acting-banner');
  await expect(banner).toContainText(`You are working on Community Garden @${handle}, a page account, as Alice Example.`);
  await expect(alice.page.getByRole('button', { name: /Account: Community Garden, a page account/ })).toBeVisible();
  // Every request acts for it: its page, and what is on it, set from this session.
  const headers = { origin: server.url, 'content-type': 'application/json' };
  expect((await alice.page.request.put('/api/me/page', { headers, data: { enabled: true, about: 'Shared beds behind the school' } })).status()).toBe(200);
  expect((await alice.page.request.put('/api/shares/echo', { headers, data: { lists: [], instance: false, page: true } })).status()).toBe(200);

  // Its page, signed out.
  const stranger = await world.anonymous();
  await stranger.goto(`/${handle}`);
  await expect(stranger.locator('.page-name')).toContainText('Community Garden');
  await expect(stranger.locator('.page-kind')).toHaveText('Page');
  await expect(stranger.locator('.page-about-line')).toHaveText('Shared beds behind the school');
  await expect(stranger.frameLocator('.tile-page[data-widget="echo"] iframe').locator('#value')).toHaveText('tomatoes are ripe');
  // The page account cannot be signed in to.
  expect((await stranger.request.post('/api/session', { data: { login: handle, password: 'correct horse battery staple' } })).status()).toBe(401);

  // Back to her own board.
  await banner.getByRole('button', { name: 'Back to your own board' }).click();
  await expect(alice.page.locator('.board-title')).toHaveText('Snapshot board 1');
  await expect(alice.page.locator('.acting-banner')).toHaveCount(0);

  // Another user cannot switch into it.
  const bob = await world.user('bob');
  const res = await bob.page.request.post('/api/session/act-as', { headers, data: { handle } });
  expect(res.status()).toBe(404);
});

test('removing a manager ends the sources that manager made for the page account, and the card says so', async ({ world, server }) => {
  const alice = await world.user('alice', { name: 'Alice Example' });
  const bob = await world.user('bob', { name: 'Bob Example' });
  const headers = { origin: server.url, 'content-type': 'application/json' };
  const handle = uniqueHandle('fieldnotes');
  expect((await alice.page.request.post('/api/page-accounts', { headers, data: { handle, name: 'Field Notes' } })).status()).toBe(201);
  expect((await alice.page.request.put(`/api/page-accounts/${handle}/managers/${bob.handle}`, { headers })).status()).toBe(200);
  // Bob, acting for the page account, makes a source for it; Alice makes one too.
  await bob.page.goto('/');
  expect((await bob.page.request.post('/api/session/act-as', { headers, data: { handle } })).status()).toBe(200);
  const bobs = await bob.page.request.post('/api/sources', { headers, data: { name: 'bobs-pipeline', widgets: ['budget'], sites: [], place: true, ends: null } });
  expect(bobs.status()).toBe(201);
  const token = ((await bobs.json()) as { token: string }).token;
  await alice.page.goto('/');
  expect((await alice.page.request.post('/api/session/act-as', { headers, data: { handle } })).status()).toBe(200);
  expect((await alice.page.request.post('/api/sources', { headers, data: { name: 'alices-pipeline', widgets: ['other'], sites: [], place: true, ends: null } })).status()).toBe(201);
  expect((await alice.page.request.delete('/api/session/act-as', { headers })).status()).toBe(200);

  // Alice removes Bob in the page: the card says which sources ended with it.
  await alice.page.goto('/');
  await openSetting(alice.page, 'Page accounts');
  const card = alice.page.getByRole('dialog', { name: 'Page accounts' }).locator(`.page-account[data-account="${handle}"]`);
  await card.getByRole('button', { name: 'Remove Bob Example from managing Field Notes' }).click();
  await expect(card.getByTestId('manager-removed')).toHaveText('Bob Example had created sources for this account. They were ended: bobs-pipeline.');
  await expect(card.locator('.chip')).toHaveCount(1);

  // Bob's token works no more; Alice's source is still there.
  const sent = await alice.page.request.put('/api/publish/widgets/budget', { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, data: '{}' });
  expect(sent.status()).toBe(401);
  expect((await alice.page.request.post('/api/session/act-as', { headers, data: { handle } })).status()).toBe(200);
  const left = (await (await alice.page.request.get('/api/sources')).json()) as { sources: { name: string }[] };
  expect(left.sources.map((s) => s.name)).toEqual(['alices-pipeline']);
});

test('its owner is marked; only the owner removes others or deletes it, another manager is told so and can leave', async ({ world, server }) => {
  const alice = await world.user('alice', { name: 'Alice Example' });
  const bob = await world.user('bob', { name: 'Bob Example' });
  const headers = { origin: server.url, 'content-type': 'application/json' };
  const handle = uniqueHandle('fieldclub');
  expect((await alice.page.request.post('/api/page-accounts', { headers, data: { handle, name: 'Field Club' } })).status()).toBe(201);
  expect((await alice.page.request.put(`/api/page-accounts/${handle}/managers/${bob.handle}`, { headers })).status()).toBe(200);
  const open = async (who: typeof alice, name: string) => {
    await who.page.goto('/');
    await openSetting(who.page, 'Page accounts');
    return who.page.getByRole('dialog', { name: 'Page accounts' });
  };

  // Alice made it: she is its owner, removes Bob or leaves, and is told nothing more.
  const hers = (await open(alice, 'Alice Example')).locator(`.page-account[data-account="${handle}"]`);
  await expect(hers.locator('.chip').first()).toContainText('Alice Example (you)');
  await expect(hers.locator('.chip').first().locator('.chip-owner')).toHaveText('Owner');
  await expect(hers.locator('.chip-owner')).toHaveCount(1);
  await expect(hers.getByRole('button', { name: 'Remove Bob Example from managing Field Club' })).toBeVisible();
  await expect(hers.getByRole('button', { name: 'Remove Alice Example from managing Field Club' })).toBeVisible();
  await expect(hers.locator('.hint-mark')).toHaveCount(0);
  // With Bob there, nobody deletes it.
  await expect(hers.getByRole('button', { name: 'Delete Field Club' })).toHaveCount(0);

  // Bob sees who owns it, the one sentence, and only his own button: he leaves.
  const dialog = await open(bob, 'Bob Example');
  const his = dialog.locator(`.page-account[data-account="${handle}"]`);
  await expect(his.locator('.chip').first()).toContainText('Alice Example');
  await expect(his.locator('.chip').first().locator('.chip-owner')).toHaveText('Owner');
  expect(await readHint(his, 'Managed by')).toBe('Only the owner can remove managers or delete this page account.');
  await expect(his.getByRole('button', { name: 'Remove Alice Example from managing Field Club' })).toHaveCount(0);
  await expect(his.getByRole('button', { name: 'Delete Field Club' })).toHaveCount(0);
  // The hub refuses him as the page does.
  const refused = await bob.page.request.delete(`/api/page-accounts/${handle}/managers/${alice.handle}`, { headers });
  expect([refused.status(), ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([403, 'not_owner']);
  await his.getByRole('button', { name: 'Remove Bob Example from managing Field Club' }).click();
  await expect(dialog.locator('.page-account')).toHaveCount(0);

  // Alone with it, Alice may delete it.
  const again = (await open(alice, 'Alice Example')).locator(`.page-account[data-account="${handle}"]`);
  await expect(again.locator('.chip')).toHaveCount(1);
  await expect(again.getByRole('button', { name: 'Delete Field Club' })).toBeVisible();
});
