// A project that exists as a repository on the page: what the runner asked,
// with what it fetched and checked, waits under Settings, Projects for the person's yes (the page
// tells the truth); the yes sends the request's own row to the runner,
// and the record changes when the runner says it is done.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test, type World } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

const SHOTS = process.env.SHOTS_DIR;

/** With SHOTS_DIR set, a screenshot to look at (light and dark): the cards in the page's look. */
async function shot(page: Page, name: string, target: Locator) {
  if (!SHOTS) return;
  await target.screenshot({ path: path.join(SHOTS, `${name}-light.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await target.screenshot({ path: path.join(SHOTS, `${name}-dark.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'light' });
}

const C1 = 'a'.repeat(40);
const C2 = 'b'.repeat(40);
const URL = 'https://githost.test/alice/coach.git';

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

async function done(runner: { hubUrl: string; token: string }, id: string, ok: boolean, message?: string) {
  const res = await fetch(`${runner.hubUrl}/api/workspace/projects/requests/${id}/done`, { method: 'POST', headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ok, ...(message ? { message } : {}) }) });
  expect(res.status).toBe(200);
}

test('an add waits for the yes with what the runner fetched; an update shows the real count, the subjects, the lock change and the hosts', async ({ world }) => {
  test.setTimeout(60_000);
  const { page, runner } = await ready(world, 'prj');
  await page.goto('/');
  const addId = await ask(runner, {
    kind: 'add', name: 'coach', url: URL, commit: C1, how: 'tag v1.0', hosts: ['connect.garmin.com'], fetchSecret: null, purpose: 'My running coach',
    committedAt: '2026-11-30T10:00:00+01:00', licence: { file: 'LICENSE', line: 'MIT License' }, bytes: 12000, fileCount: 12, locks: ['requirements.txt'], hashed: false,
  });
  const dialog = await openProjects(page);
  const card = dialog.locator('.project-update-card').first();
  await expect(card).toContainText('Add the project coach');
  await expect(card).toContainText(`Repository: ${URL}`);
  await expect(card).toContainText(`At commit ${C1} (tag v1.0)`);
  await expect(card).toContainText('Licence, as the repository states it: MIT License (LICENSE)');
  await expect(card).toContainText('It may reach, over https only: connect.garmin.com');
  // What the code will reach in the workspace, before the yes.
  await expect(card).toContainText('this code will be able to read and change your tiles’ tables');
  await expect(card).toContainText('Its lock file names exact versions without hashes');
  await shot(page, 'project-add-card', dialog);
  await card.getByRole('button', { name: 'Add it' }).click();
  const trigger = await runner.waitForTrigger('project-apply' as never);
  expect(trigger).toMatchObject({ id: addId, kind: 'add', name: 'coach', url: URL, commit: C1, hosts: ['connect.garmin.com'], fetchSecret: null });
  await done(runner, addId, true);
  await expect(dialog.locator('.project-item')).toContainText(`At commit ${C1}`);

  const updateId = await ask(runner, {
    kind: 'update', name: 'coach', url: URL, fromCommit: C1, commit: C2, how: 'tag v2.0', hosts: ['connect.garmin.com', 'api.garmin.com'], purpose: 'My running coach',
    history: 'continues', commits: 5, subjects: [{ commit: C2, subject: 'Read the new watch files' }], subjectsMore: 4,
    changed: [{ path: 'requirements.txt', added: 1, removed: 1 }], changedMore: 0, lockFiles: ['requirements.txt'], lockDiff: '-fitparse==1.1.0\n+fitparse==1.2.0\n', lockDiffBytes: 40, lockDiffCut: false,
  });
  const update = dialog.locator('.project-update-card').filter({ hasText: 'Change the project coach' });
  await expect(update).toContainText(`From commit ${C1}`);
  await expect(update).toContainText(`to commit ${C2}`);
  await expect(update).toContainText('5 commits between them');
  await expect(update).toContainText('+fitparse==1.2.0');
  await expect(update).toContainText('New hosts: api.garmin.com');
  await update.getByText('5 commits between them').click();
  await expect(update).toContainText('Read the new watch files');
  await shot(page, 'project-update-card', dialog);
  await expect(update).toContainText('and 4 more');
  await update.getByRole('button', { name: 'Decline' }).click();
  // It moves among the answered, and nothing went to the runner for it.
  await expect(update).toContainText('Declined.');
  await expect(update.getByRole('button', { name: 'Decline' })).toHaveCount(0);
  expect(runner.received.filter((t) => (t.type as string) === 'project-apply').map((t) => t.id)).toEqual([addId]);
  void updateId;
});
