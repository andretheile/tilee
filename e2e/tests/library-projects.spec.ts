// A tile that runs a project of packages, through the gallery: its owner offers it and sees the
// project that goes with it, as their record has it; another account takes it, sees the project's
// packages, hosts and the purpose its offerer wrote before the yes, waits while the packages are
// installed, and then has the tile on the board.

import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { FakeRunner } from '../support/fake-runner.ts';
import { expect, pinned, test, type World } from '../support/server.ts';

const H = (c: string) => c.repeat(64);
const LOCK = `garmin-sync==1.0.0 --hash=sha256:${H('a')} --hash=sha256:${H('b')}\nrequests==2.32.0 --hash=sha256:${H('c')}\nurllib3==2.2.0 --hash=sha256:${H('d')}\n`;
const LOCK_SHA = createHash('sha256').update(LOCK, 'utf8').digest('hex');
const PURPOSE = 'Syncs the watch <b>now</b>';
const FILES = {
  'index.html': '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">empty</p><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.km !== undefined ? d.km + " km" : "empty"; });</script></body></html>\n',
  'widget.json': JSON.stringify({ version: 1, title: 'Echo', description: 'The week’s runs', size: { w: 3, h: 2 }, project: 'garmin_sync', refresh: { command: './refresh.py', every: '1h' }, jobs: { sync: { command: './job.py sync', title: 'Sync the watch' } } }),
  'example.json': '{ "km": 42 }',
  'refresh.py': '#!/usr/bin/env python3\nimport garmin_sync\nprint(garmin_sync.week())\n',
  'job.py': '#!/usr/bin/env python3\nimport garmin_sync\ngarmin_sync.sync()\n',
};

async function api(page: Page, origin: string, method: string, path: string, data?: unknown): Promise<{ status: number; body: any }> {
  const res = await page.request.fetch(`${origin}${path}`, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
  const text = await res.text();
  return { status: res.status(), body: text ? JSON.parse(text) : null };
}

async function runnerCall(runner: FakeRunner, method: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${runner.hubUrl}${path}`, { method, headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function person(world: World, prefix: string, name: string) {
  const user = await world.user(prefix, { name });
  await user.runner.connect();
  // A workspace with separate users, as a take of a project wants.
  await user.runner.reportSecrets(true);
  return { ...user, origin: user.runner.hubUrl };
}

test('a tile with a project of packages: offered with the record\'s project, taken after the taker saw it, installed first, then on the board', async ({ world }) => {
  test.setTimeout(90_000);
  // The owner's workspace has garmin_sync, a project of packages they said yes to, ready.
  const owner = await person(world, 'pkgtake-owner-', 'Ottilie Owner');
  await owner.page.goto('/');
  const asked = await runnerCall(owner.runner, 'POST', '/api/workspace/projects/requests', { kind: 'add', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK, hosts: ['connect.garmin.com'], purpose: PURPOSE });
  expect(asked.status).toBe(201);
  expect((await api(owner.page, owner.origin, 'POST', `/api/projects/requests/${asked.body.id}/approve`)).status).toBe(202);
  await owner.runner.waitForTrigger('project-apply' as never);
  expect((await runnerCall(owner.runner, 'POST', `/api/workspace/projects/requests/${asked.body.id}/done`, { ok: true })).status).toBe(200);
  expect((await runnerCall(owner.runner, 'PUT', '/api/workspace/projects/state', { projects: [{ name: 'garmin_sync', state: 'ready', commit: null, lock: LOCK_SHA, env: 'python', message: null }] })).status).toBe(200);

  // The offer shows the project that goes with the tile, as the record has it.
  expect(await owner.runner.prepareOffer('echo', FILES)).toBe(200);
  await owner.page.reload();
  await owner.page.locator(pinned('echo')).getByRole('button', { name: 'More for Echo' }).click();
  await owner.page.getByRole('menuitem', { name: 'Offer to the gallery' }).click();
  const offer = owner.page.locator('dialog.offer-dialog');
  const part = offer.getByTestId('offer-project');
  await expect(part).toContainText('It goes with your project garmin_sync, as your workspace has it now');
  await expect(part).toContainText('Package: garmin-sync 1.0.0');
  await expect(part).toContainText('It may reach, over https only: connect.garmin.com');
  await expect(part).toContainText(`What it is for, as others will read it: ${PURPOSE}`);
  await expect(offer.locator('details.code-file summary code')).toHaveText(['index.html', 'widget.json', 'example.json', 'job.py', 'refresh.py']);
  await expect(offer.locator('.offer-problems')).toHaveCount(0);
  await offer.getByRole('checkbox').check();
  await offer.getByRole('button', { name: 'Offer to the gallery' }).click();
  await expect(offer.getByRole('status')).toContainText('“Echo” is in the gallery now.');
  await offer.getByRole('button', { name: 'Done' }).click();
  const entries = await api(owner.page, owner.origin, 'GET', '/api/library');
  const entry = (entries.body.entries as Array<{ id: string; title: string; project?: { lockSha256: string } }>).find((e) => e.title === 'Echo')!;
  expect(entry.project?.lockSha256).toBe(LOCK_SHA);

  // Another account sees the project before the yes; nothing is sent until then.
  const taker = await person(world, 'pkgtake-taker-', 'Tara Taker');
  const page = taker.page;
  await page.goto('/gallery');
  await page.locator(`article.gallery-card[data-entry="${entry.id}"]`).getByRole('button', { name: 'Add to my board' }).click();
  const dialog = page.locator('dialog.take-dialog');
  const project = dialog.getByTestId('take-project');
  await expect(project.getByRole('heading')).toHaveText('Its project: garmin_sync');
  await expect(project).toContainText('Taking it sets this project up in your workspace first, and the tile follows.');
  await expect(project).toContainText('Package: garmin-sync 1.0.0');
  await expect(project).toContainText('It and 2 other packages come from PyPI as ready-made packages');
  await expect(project).toContainText('It may reach, over https only: connect.garmin.com');
  await expect(dialog.getByTestId('take-project-purpose')).toHaveText(`What Ottilie Owner says it is for: ${PURPOSE}`);
  await expect(dialog.locator('b')).toHaveCount(0);
  // The project's part comes before the scripts'.
  const order = await dialog.evaluate((d) => {
    const p = d.querySelector('[data-testid="take-project"]');
    const s = d.querySelector('[data-testid="script-notes"]');
    return p && s ? p.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING : 0;
  });
  expect(order).not.toBe(0);
  expect(taker.runner.received.filter((t) => t.type === 'library-take' || (t.type as string) === 'project-apply')).toEqual([]);

  // The yes: the project first, carried by the runner, while the page says the packages are being installed.
  const taking = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/library/${entry.id}/take`);
  await dialog.getByRole('button', { name: 'Add to my board' }).click();
  const yes = (await taking).postDataJSON() as { project: string };
  // The yes is the digest of the project as shown, not the lock's sha256 alone.
  expect(yes.project).toMatch(/^[0-9a-f]{64}$/);
  expect(yes.project).not.toBe(LOCK_SHA);
  const apply = (await taker.runner.waitForTrigger('project-apply' as never)) as unknown as Record<string, unknown>;
  expect(apply).toMatchObject({ kind: 'add', source: 'packages', name: 'garmin_sync', lock: LOCK, lockSha256: LOCK_SHA, hosts: ['connect.garmin.com'] });
  await expect(page.getByTestId('take-installing')).toHaveText('Installing the packages of its project in your workspace. This can take some minutes; the tile follows.');
  expect(taker.runner.received.filter((t) => t.type === 'library-take')).toEqual([]);
  taker.runner.packages.set('garmin_sync', LOCK_SHA);
  expect((await runnerCall(taker.runner, 'POST', `/api/workspace/projects/requests/${apply.id as string}/done`, { ok: true })).status).toBe(200);

  // Then the tile: sent with the project it goes with, written, on the board.
  const take = await taker.runner.waitForTrigger('library-take');
  expect(take).toMatchObject({ entry: entry.id, project: { name: 'garmin_sync', lockSha256: LOCK_SHA } });
  await expect.poll(() => taker.runner.answered.find((a) => a.id === take.id)?.ok).toBe(true);
  const written = Object.keys(taker.runner.head!.files).filter((p) => /^widgets\/echo(-2)?\/job\.py$/.test(p));
  expect(written).toHaveLength(1);
  const widget = written[0]!.split('/')[1]!;
  await expect(page.getByTestId('take-installing')).toHaveCount(0);
  await page.goto('/');
  await expect(page.locator(pinned(widget))).toBeVisible();
  const projects = await api(page, taker.origin, 'GET', '/api/projects');
  expect(projects.body.projects).toEqual([expect.objectContaining({ name: 'garmin_sync', offeredBy: 'Ottilie Owner' })]);
});
