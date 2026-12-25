// How people name each other beyond their own server: the full address, `mira@north.example`.

import { expect, test } from '../support/journey.ts';

test('a person’s full address signs them in and lets somebody share with them', async ({ tilee, journey }) => {
  const [mira, theo] = await Promise.all([journey.arrives('Mira'), journey.arrives('Theo')]);
  const address = await theo.address();
  expect(address).toBe(`${theo.handle}@${tilee.host}`);

  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.closeChat();
  await mira.share('todo', 'Todo', theo, 'Can look', address);

  // As one types it on a phone, with a capital letter.
  const phone = await journey.alsoOn(theo, { as: `T${address.slice(1)}` });
  await phone.takeShared('todo', 'Todo', mira);
  await expect(theo.tile('todo', mira)).toBeVisible();
});

test('two servers have a person of the same name each, and neither is taken for the other', async ({ journey }) => {
  const [north, south] = await Promise.all([journey.anotherTilee('north'), journey.anotherTilee('south')]);
  const mira = await journey.arrives('Mira', { at: north });
  const [here, there] = await Promise.all([journey.arrives('Theo', { at: north, handle: 'theo' }), journey.arrives('Theo', { at: south, handle: 'theo' })]);
  expect([await here.address(), await there.address()]).toEqual([`theo@${north.host}`, `theo@${south.host}`]);
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.closeChat();

  const window = await mira.sharing('todo', 'Todo');
  const field = window.getByRole('textbox', { name: 'Name or handle' });
  await field.fill(await there.address());
  await field.press('Enter');
  await expect(window.getByRole('alert')).toHaveText('That address is on another server. Here you can only name people who have an account on this one.');
  await expect(window.locator('.share-person-row')).toHaveCount(0);
  await window.getByRole('button', { name: 'Close', exact: true }).click();

  await mira.share('todo', 'Todo', here, 'Can look', await here.address());
  await here.takeShared('todo', 'Todo', mira);

  // The address of one server opens nothing on the other.
  const stranger = await journey.stranger();
  await stranger.page.goto(south.url);
  await stranger.page.getByLabel(/^(E-mail address or handle|Handle)$/).fill(await here.address());
  await stranger.page.getByLabel('Password', { exact: true }).fill('correct horse battery staple');
  await stranger.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(stranger.page.getByRole('alert')).toBeVisible();
  await expect(stranger.page.locator('.account-button')).toHaveCount(0);
});
