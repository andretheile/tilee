// A project of packages from PyPI on the page: what the runner asked waits under Settings, Projects,
// with what the hub read from the lock itself (the main package and its version, its page on PyPI,
// every package, what an update changes); the yes sends the lock and its sha256 to the runner, and
// the record changes when the runner says it is done.

import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test, type World } from '../support/server.ts';
import { noticeOf, openNotices, openSetting } from '../support/menu.ts';

const H = (c: string) => c.repeat(64);
const LOCK1 = `garmin-sync==1.0.0 --hash=sha256:${H('a')} --hash=sha256:${H('b')}\nrequests==2.32.0 --hash=sha256:${H('c')}\nurllib3==2.2.0 --hash=sha256:${H('d')}\n`;
const LOCK2 = `garmin-sync==1.1.0 --hash=sha256:${H('e')}\nrequests==2.32.0 --hash=sha256:${H('c')}\nfitparse==1.2.0 --hash=sha256:${H('f')}\n`;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

async function ready(world: World, prefix: string) {
  const user = await world.user(prefix, { name: 'Ada Example' });
  await user.runner.connect();
  await user.runner.reportSecrets();
  return user;
}

async function openProjects(page: Page) {
  await openSetting(page, 'Secrets');
  const dialog = page.locator('dialog.settings-dialog');
  await openSetting(dialog.page(), 'Projects');
  await expect(dialog.getByText('Repositories and packages your workspace runs, at the commits and locks you agreed to, and what waits for your answer.')).toBeVisible();
  return dialog;
}

async function ask(runner: { hubUrl: string; token: string }, body: unknown): Promise<string> {
  const res = await fetch(`${runner.hubUrl}/api/workspace/projects/requests`, { method: 'POST', headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = (await res.json()) as { id: string };
  expect(res.status).toBe(201);
  return answer.id;
}

async function done(runner: { hubUrl: string; token: string }, id: string, ok: boolean) {
  const res = await fetch(`${runner.hubUrl}/api/workspace/projects/requests/${id}/done`, { method: 'POST', headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ok }) });
  expect(res.status).toBe(200);
}

test('packages from PyPI: the card shows what the hub read from the lock; the yes carries the lock; an update shows which packages change', async ({ world }) => {
  test.setTimeout(60_000);
  const { page, runner } = await ready(world, 'pkg');
  await page.goto('/');
  // The runner's purpose is the builder's words; the card says so, and shows it as text.
  const addId = await ask(runner, { kind: 'add', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, hosts: ['connect.garmin.com'], purpose: 'Syncs the watch <b>now</b>' });
  // A person reads the project by its package, in the notice and on the card, never by its name in the workspace.
  const waits = noticeOf(await openNotices(page), 'project-request');
  await expect(waits.locator('.notice-title')).toHaveText('A project waits for your yes: garmin-sync');
  await page.keyboard.press('Escape');
  const dialog = await openProjects(page);
  const card = dialog.locator('.project-update-card').first();
  await expect(card).toContainText('Add the project garmin-sync');
  await expect(card).toContainText('Package: garmin-sync 1.0.0');
  await expect(card.getByRole('link', { name: 'its page on PyPI' })).toHaveAttribute('href', 'https://pypi.org/project/garmin-sync/1.0.0/');
  await expect(card).toContainText('It and 2 other packages come from PyPI as ready-made packages, each checked against its hash before it is installed');
  await expect(card).toContainText('this code will be able to read and change your tiles’ tables');
  await expect(card).toContainText('It may reach, over https only: connect.garmin.com');
  await expect(card).toContainText('What the builder says it is for: Syncs the watch <b>now</b>');
  await expect(card).not.toContainText('Repository:');
  await card.getByText('Every package the lock names (in all: 3)').click();
  await expect(card).toContainText('urllib3 2.2.0');
  await expect(card).not.toContainText('--hash');
  await card.getByRole('button', { name: 'Add it' }).click();
  const trigger = await runner.waitForTrigger('project-apply' as never);
  expect(trigger).toMatchObject({ id: addId, source: 'packages', kind: 'add', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), fromLockSha256: null, hosts: ['connect.garmin.com'] });
  await done(runner, addId, true);
  const item = dialog.locator('.project-item');
  await expect(item.locator('.project-item-head strong')).toHaveText('garmin-sync');
  await expect(item).toContainText('Package: garmin-sync 1.0.0');
  await expect(item).toContainText('Packages from PyPI, each checked against its hash: 3 in all');

  await ask(runner, { kind: 'update', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK2, fromLock: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' });
  const update = dialog.locator('.project-update-card').filter({ hasText: 'Change the project garmin-sync' });
  await expect(update).toContainText('Package: garmin-sync 1.1.0');
  await expect(update).toContainText('What changes in what will be installed');
  await expect(update).toContainText('garmin-sync from 1.0.0 to 1.1.0');
  await expect(update).toContainText('fitparse 1.2.0, new');
  await expect(update).toContainText('urllib3 2.2.0, no longer');
  await expect(update).toContainText('Until your yes the packages in use stay; if the new ones cannot be installed, those stay in use.');
  await expect(update).not.toContainText('this code will be able to read');
  await update.getByRole('button', { name: 'Decline' }).click();
  await expect(update).toContainText('Declined.');
  expect(runner.received.filter((t) => (t.type as string) === 'project-apply').map((t) => t.id)).toEqual([addId]);
});
