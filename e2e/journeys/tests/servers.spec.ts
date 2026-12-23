// Two Tilees on servers of their own, as anybody runs one, and what their people do together. Every rule
// between servers is in crates/servers and hub/test/other-servers*.test.ts, and every corner of the page
// in e2e/tests/other-servers*.spec.ts.

import { expect, test } from '../support/journey.ts';

const SHARING = { env: { SERVERS: 'on' } };
/** What a server could not say because the other one was away or did not listen, it says again: after ten seconds, then after a minute. */
const COMES = { timeout: 90_000 };

test('two servers find each other by name and trust each other’s certificate, and only while both are connected', async ({ journey }) => {
  const [north, south] = await Promise.all([journey.anotherTilee('north'), journey.anotherTilee('south')]);
  expect(await north.reaches(south)).toBe(true);
  expect(await south.reaches(north)).toBe(true);

  await south.unplug();
  expect(await north.reaches(south)).toBe(false);
  await south.plugIn();
  await expect.poll(() => north.reaches(south), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => south.reaches(north), { timeout: 60_000 }).toBe(true);
});

test('a list for somebody on another server: taken, seen live and while a server is away, and gone when it ends', async ({ journey }) => {
  const [north, south] = await Promise.all([journey.anotherTilee('north', SHARING), journey.anotherTilee('south', SHARING)]);
  const [mira, theo] = await Promise.all([journey.arrives('Mira', { at: north }), journey.arrives('Theo', { at: south })]);
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.closeChat();
  await mira.offer('todo', 'Todo', theo);
  await theo.takeOffered('todo', 'Todo', mira);
  await expect(theo.inside('todo', mira).getByText('No tasks yet')).toBeVisible();

  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();
  const milk = theo.inside('todo', mira).getByRole('checkbox', { name: 'Milk' });
  await expect(milk).toBeDisabled();

  // Mira's server is away, and Theo still has what was on the list.
  await north.unplug();
  await theo.page.reload();
  await expect(milk).toBeVisible();
  await north.plugIn();
  await expect.poll(() => south.reaches(north), COMES).toBe(true);

  // Theo's is, while Mira stops sharing: it hears of that when it is back.
  await south.unplug();
  await mira.live();
  const window = await mira.sharing('todo', 'Todo');
  await window.getByRole('button', { name: `Stop sharing with Theo (@${theo.address})` }).click();
  await expect(window.locator('.share-person-row')).toHaveCount(0);
  await south.plugIn();
  await theo.live();
  await expect(theo.tile('todo', mira)).toHaveAttribute('data-state', 'not-shared', COMES);
  await expect(theo.tile('todo', mira)).toContainText('Mira stopped sharing “Todo”');
  await expect(theo.tile('todo', mira).locator('iframe')).toHaveCount(0);
});

test('somebody else at a server’s old name gets nothing before an operator has asked them', async ({ journey }) => {
  const [north, before] = await Promise.all([journey.anotherTilee('north', SHARING), journey.anotherTilee('south', SHARING)]);
  const [mira, theo] = await Promise.all([journey.arrives('Mira', { at: north }), journey.arrives('Theo', { at: before })]);
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.closeChat();
  await mira.offer('todo', 'Todo', theo);
  await theo.takeOffered('todo', 'Todo', mira);

  // Theo's server is gone, and its name is another's, who runs a Tilee there.
  await before.close();
  const south = await journey.anotherTilee('south', SHARING);
  const eve = await journey.arrives('Eve', { at: south });
  const window = await mira.shareWith(eve.address, 'todo', 'Todo');
  await expect(window.getByRole('alert')).toHaveText('That server shows another key than before. The administrator of this server has to look at it first.');
  await window.getByRole('button', { name: 'Done' }).click();
  // Nor does anything of theirs come through.
  await eve.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await eve.closeChat();
  await eve.offer('todo', 'Todo', mira);
  await expect((await eve.sharing('todo', 'Todo')).locator('.share-person-row')).toContainText('Their server has yet to hear of it');
  await mira.page.goto(`${north.url}/shared`);
  await expect(mira.page.getByRole('heading', { name: 'Shared with me' })).toBeVisible();
  await expect(mira.page.getByRole('region', { name: 'Offered from other servers' })).toHaveCount(0);

  // The operator sees it, asks, and takes the new key over.
  expect(await north.admin('servers')).toMatch(new RegExp(`^${south.host} +IN DOUBT`));
  await north.admin('servers', 'trust', south.host);
  await expect(mira.page.getByRole('region', { name: 'Offered from other servers' })).toContainText(eve.name, COMES);
  await mira.page.goto(north.url);
  await mira.offer('todo', 'Todo', eve);
  await eve.page.goto(south.url);
  await eve.takeOffered('todo', 'Todo', mira);

  // Later they shut that server out after all, and everything shared with it ends.
  await north.admin('servers', 'block', south.host);
  await expect(eve.tile('todo', mira)).toHaveAttribute('data-state', 'not-shared', COMES);
});

test('a changed Tilee works for its own people and shares with nobody else’s', async ({ journey }) => {
  const [north, south] = await Promise.all([journey.anotherTilee('north', SHARING), journey.anotherTilee('south', SHARING)]);
  await south.runChanged();
  const [mira, theo, noah] = await Promise.all([journey.arrives('Mira', { at: north }), journey.arrives('Theo', { at: south }), journey.arrives('Noah', { at: south })]);
  await Promise.all([mira, theo].map(async (person) => {
    await person.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
    await person.closeChat();
  }));
  await theo.share('todo', 'Todo', noah, 'Can look');
  await noah.takeShared('todo', 'Todo', theo);

  const here = await theo.shareWith(mira.address, 'todo', 'Todo');
  await expect(here.getByRole('alert')).toHaveText('This server runs a changed Tilee, and those cannot share with others.');
  const there = await mira.shareWith(theo.address, 'todo', 'Todo');
  await expect(there.getByRole('alert')).toHaveText('That server says it runs a changed Tilee, and those cannot share with others.');
});
