// A gallery's tile that runs a project of packages, in a browser: its card names the package, the
// version and the hosts, marked with the gallery; the take shows the gallery's project (its packages,
// hosts and what the gallery says it is for) before the yes, sets it up first and then puts the tile on
// the board, where its set-up card waits; in German and at a phone's width. And a person proposing a
// tile that runs a project of their workspace: what the project is for, in English and German, pre-filled
// with the workspace's sentence or the gallery's purpose, and not asked when only the tile goes; the
// folder of the project beside the tile's, file by file, the consent naming the package and the hosts;
// the administrator sees both folders and sends them, with the purpose as typed. The
// gallery's idea is put into the hub's own record of its build's copy (as loadBuild would), so that the
// product's copy stays as it is; the hub's App talks to the stand-in of GitHub's API, never GitHub.
// With SHOTS_DIR set, screenshots of the card, the take's yes, the purpose's fields and the proposal's
// files, light and dark.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, Locator, Page } from '@playwright/test';
import { GalleryStore } from '../../hub/src/galleries.ts';
import { checkGalleryFolder, indexEntryOf } from '../../hub/src/gallery-idea.ts';
import { projectEntryOf } from '../../hub/src/gallery-project.ts';
import { GALLERY_PROJECT_CONSENT_TEXT } from '../../hub/src/shared/types.ts';
import { GitHubStandIn, STAND_IN_APP_ID, testAppKeys } from '../../hub/test/github-stand-in.ts';
import { de } from '../../shell/src/i18n/de.ts';
import type { FakeRunner } from '../support/fake-runner.ts';
import { FakeRunner as Runner } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { openSetting } from '../support/menu.ts';
import { createAccount, expect, pinned, signIn, test as base, type World } from '../support/server.ts';

const catalog: Record<string, string> = de;
const inGerman = (key: string, values: Record<string, string> = {}): string => (catalog[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '');
const SHOTS = process.env.SHOTS_DIR ?? '';

const test = base.extend<object, { host: GitHubStandIn; server: ServerHub }>({
  host: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const keys = testAppKeys();
      const standIn = await GitHubStandIn.start(keys.publicKey);
      (standIn as GitHubStandIn & { privatePem?: string }).privatePem = keys.privatePem;
      await use(standIn);
      await standIn.close();
    },
    { scope: 'worker' },
  ],
  server: [
    async ({ host }, use) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-gallery-projects-'));
      const keyFile = path.join(dir, 'gallery-app-key.pem');
      fs.writeFileSync(keyFile, (host as GitHubStandIn & { privatePem: string }).privatePem, { mode: 0o600 });
      const { hub, stop } = await startServerHub({ APP_NAME: 'Tilee', ADMINS: 'chief', GALLERY_APP_ID: STAND_IN_APP_ID, GALLERY_APP_KEY_FILE: keyFile, GALLERY_API_URL: host.url });
      await createAccount(hub, 'chief', 'Chief Admin');
      await use(hub);
      await stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});

// --- the gallery's tile and its project, made up -----------------------------------------------------

const H = (c: string) => c.repeat(64);
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const LOCK = `example-sync==1.2.0 --hash=sha256:${H('a')} --hash=sha256:${H('b')}\nrequests==2.32.3 --hash=sha256:${H('c')}\n`;
const HOSTS = ['api.example.org', '*.cdn.example.org'];
const PAGE_HTML = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:8px 12px;font:13px/1.4 var(--board-font);color:var(--board-fg);background:var(--board-surface)}</style></head><body><p id="v">–</p><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.runs !== undefined ? d.runs + " runs this week" : "–"; });</script></body></html>\n';
const MANIFEST = {
  version: 1,
  title: 'Runs',
  description: 'Your runs from the service',
  size: { w: 4, h: 4 },
  dataVersion: 1,
  project: 'example_sync',
  refresh: { command: './refresh.py', every: '1h' },
  jobs: { import: { command: './job.py import', title: 'Import your runs' } },
  setup: [{ id: 'import', title: 'Import your runs', does: 'job:import' }],
};
const TILE: Record<string, string> = {
  'idea.json': `${JSON.stringify({ version: 1, size: { w: 4, h: 4 }, tags: ['runs', 'sync'], licence: 'Apache-2.0', en: { title: 'Runs', description: 'Your runs from the service, imported each hour.' }, de: { title: 'Läufe', description: 'Deine Läufe vom Dienst, jede Stunde geholt.' } }, null, 2)}\n`,
  'index.html': PAGE_HTML,
  'widget.json': `${JSON.stringify(MANIFEST, null, 2)}\n`,
  'example.json': '{ "runs": 3 }\n',
  'refresh.py': '#!/usr/bin/env python3\nimport example_sync\nprint(example_sync.week())\n',
  'job.py': '#!/usr/bin/env python3\nimport sys, example_sync\nexample_sync.run(sys.argv[1:])\n',
};
const PURPOSE = { en: 'Fetches your runs from the service.', de: 'Holt deine Läufe vom Dienst.' };
const PROJECT: Record<string, string> = {
  'project.json': `${JSON.stringify({ version: 1, package: 'example-sync', hosts: HOSTS, purpose: PURPOSE }, null, 2)}\n`,
  'lock.txt': LOCK,
};
const IDEA = 'gi_product_runs';

/** The tile and its project in the hub's record of its build's copy of the product's gallery, judged as loadBuild judges them. */
function putIntoGallery(server: ServerHub): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-gallery-folder-'));
  try {
    for (const [kind, name, files] of [['tiles', 'runs', TILE], ['projects', 'example_sync', PROJECT]] as const) {
      fs.mkdirSync(path.join(dir, kind, name), { recursive: true });
      for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, kind, name, file), text);
    }
    const checked = checkGalleryFolder(dir, { product: true });
    expect(checked.faults).toEqual([]);
    const bytes = (files: Record<string, string>) => Object.entries(files).map(([p, text]) => ({ path: p, bytes: new TextEncoder().encode(text) }));
    const projectEntry = projectEntryOf('example_sync', bytes(PROJECT));
    const ideaEntry = indexEntryOf('runs', bytes(TILE));
    if (!('entry' in projectEntry) || !('entry' in ideaEntry)) throw new Error('the made-up gallery has no index entries');
    const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const store = new GalleryStore(db, [{ id: 'product', url: null, host: null }]);
      store.keepProject('product', 'build', projectEntry.entry, checked.projects[0]!.verdict!);
      store.keep('product', 'build', ideaEntry.entry, checked.ideas[0]!.verdict!);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function call(page: Page, origin: string, method: string, url: string, data?: unknown): Promise<{ status: number; body: any }> {
  const res = await page.request.fetch(`${origin}${url}`, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
  return { status: res.status(), body: JSON.parse((await res.text()) || 'null') };
}

async function runnerCall(runner: FakeRunner, method: string, url: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${runner.hubUrl}${url}`, { method, headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: JSON.parse((await res.text()) || 'null') };
}

async function person(world: World, prefix: string, lang: 'en' | 'de', options: Parameters<World['user']>[1] = {}) {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  // A workspace with separate users, as a take of a project wants.
  await user.runner.reportSecrets(true);
  const origin = user.runner.hubUrl;
  expect((await call(user.page, origin, 'PUT', '/api/me', { language: lang })).status).toBe(200);
  return { ...user, origin };
}

const card = (page: Page, id: string) => page.locator(`article.gallery-card[data-entry="${id}"]`);

async function shot(target: Page | Locator, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const page = 'emulateMedia' in target ? target : target.page();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(150);
    await target.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`), animations: 'disabled' });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test.describe.configure({ mode: 'serial' });

test('a gallery’s tile with a project: the card names its package and hosts; the take shows the gallery’s project, sets it up first, then the tile with its set-up card', async ({ world, server }) => {
  test.setTimeout(90_000);
  putIntoGallery(server);
  const taker = await person(world, 'gp-take-', 'en', { name: 'Tara Taker' });
  const page = taker.page;
  await page.goto('/gallery');
  const runs = card(page, IDEA);
  await expect(runs).toBeVisible({ timeout: 15_000 });
  await expect(runs.locator('.gallery-by')).toHaveText('From the Tilee gallery');
  await expect(runs.getByTestId('gallery-project')).toHaveText('Sets up example-sync 1.2.0 from PyPI, as the gallery has it, reaching api.example.org and *.cdn.example.org');
  await shot(runs, 'card');

  await runs.getByRole('button', { name: 'Add to my board' }).click();
  const dialog = page.locator('dialog.take-dialog');
  const part = dialog.getByTestId('take-project');
  await expect(part.getByRole('heading')).toHaveText('Its project: example_sync');
  await expect(part).toContainText('Package: example-sync 1.2.0');
  await expect(part).toContainText('It may reach, over https only: api.example.org');
  await expect(dialog.getByTestId('take-project-gallery')).toHaveText('The project comes from the gallery shared with everyone, as its maintainers merged it; nobody on this server checked its packages.');
  await expect(dialog.getByTestId('take-project-purpose')).toHaveText(`What the gallery says it is for: ${PURPOSE.en}`);
  await expect(dialog.getByTestId('script-sentence')).toContainText('This tile brings a script by someone outside this server.');
  expect(taker.runner.received.filter((t) => t.type === 'library-take' || (t.type as string) === 'project-apply')).toEqual([]);
  await shot(dialog, 'take-yes');

  // The yes: the gallery's project first, then the tile.
  const taking = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/library/${IDEA}/take`);
  await dialog.getByRole('button', { name: 'Add to my board' }).click();
  const yes = (await taking).postDataJSON() as { project: string };
  // The yes is the digest of the project as shown (lock, hosts, package, purpose, version), not the lock's sha256 alone.
  expect(yes).toMatchObject({ project: expect.stringMatching(/^[0-9a-f]{64}$/), script: 'seen' });
  expect(yes.project).not.toBe(sha(LOCK));
  const apply = (await taker.runner.waitForTrigger('project-apply' as never)) as unknown as Record<string, unknown>;
  expect(apply).toMatchObject({ kind: 'add', source: 'packages', name: 'example_sync', lock: LOCK, lockSha256: sha(LOCK), hosts: HOSTS, purpose: PURPOSE.en });
  await expect(page.getByTestId('take-installing')).toBeVisible();
  taker.runner.packages.set('example_sync', sha(LOCK));
  expect((await runnerCall(taker.runner, 'POST', `/api/workspace/projects/requests/${apply.id as string}/done`, { ok: true })).status).toBe(200);
  expect((await runnerCall(taker.runner, 'PUT', '/api/workspace/projects/state', { projects: [{ name: 'example_sync', state: 'ready', commit: null, lock: sha(LOCK), env: 'python', message: null }] })).status).toBe(200);
  const take = await taker.runner.waitForTrigger('library-take');
  expect(take).toMatchObject({ entry: IDEA, project: { name: 'example_sync', lockSha256: sha(LOCK) } });
  expect(JSON.parse(take.files!.find((f) => f.path === 'widget.json')!.content).from).toEqual({ entry: IDEA, version: 1, by: 'Tilee', project: 1, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  await expect.poll(() => taker.runner.answered.find((a) => a.id === take.id)?.ok).toBe(true);
  await page.goto('/');
  const tile = page.locator(pinned('runs'));
  await expect(tile).toBeVisible();
  await expect(tile.getByTestId('tile-setup')).toBeVisible();
  await expect(tile.getByTestId('tile-setup')).toContainText('Import your runs');
  await shot(tile, 'set-up-card');
  const projects = await call(page, taker.origin, 'GET', '/api/projects');
  expect(projects.body.projects).toEqual([expect.objectContaining({ name: 'example_sync', offeredBy: 'Tilee' })]);
});

test('in German, at a phone’s width: the card and the take’s yes', async ({ world, server }) => {
  putIntoGallery(server);
  const taker = await person(world, 'gp-take-de-', 'de', { viewport: { width: 390, height: 844 }, touch: true });
  const page = taker.page;
  await page.goto('/gallery');
  const runs = card(page, IDEA);
  await expect(runs).toBeVisible({ timeout: 15_000 });
  await expect(runs.locator('.gallery-card-title')).toHaveText('Läufe');
  await expect(runs.getByTestId('gallery-project')).toHaveText(inGerman('Sets up {package} {version} from PyPI, as the gallery has it, reaching {hosts}', { package: 'example-sync', version: '1.2.0', hosts: 'api.example.org und *.cdn.example.org' }));
  await shot(runs, 'card-de-phone');
  await runs.getByRole('button', { name: inGerman('Add to my board') }).click();
  const dialog = page.locator('dialog.take-dialog');
  await expect(dialog.getByTestId('take-project-purpose')).toHaveText(inGerman('What the gallery says it is for: {purpose}', { purpose: PURPOSE.de }));
  await expect(dialog.getByTestId('take-project-gallery')).toHaveText(inGerman('The project comes from the gallery shared with everyone, as its maintainers merged it; nobody on this server checked its packages.'));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(dialog, 'take-yes-de-phone');
});

// --- proposing a tile with a project of one's workspace ----------------------------------------------

const OWN_LOCK = `run-sync==2.0.1 --hash=sha256:${H('d')}\nrequests==2.32.3 --hash=sha256:${H('c')}\n`;
const OWN_PURPOSE = 'Imports my runs';
const ownFiles = (project: string) => ({
  'index.html': PAGE_HTML,
  'widget.json': JSON.stringify({ version: 1, title: 'Weekly runs', description: 'The week’s runs', size: { w: 3, h: 2 }, project, refresh: { command: './refresh.py', every: '1h' }, jobs: { import: { command: './job.py import', title: 'Import everything' } } }),
  'example.json': '{ "runs": 4 }',
  'refresh.py': `#!/usr/bin/env python3\nimport ${project}\nprint(${project}.week())\n`,
  'job.py': `#!/usr/bin/env python3\nimport ${project}\n${project}.run()\n`,
});

/** A person with a ready project of packages in their workspace and a tile offered that runs it; the entry's id. */
async function offering(world: World, prefix: string, lang: 'en' | 'de', project: { name: string; package: string; lock: string; hosts: string[]; purpose: string }) {
  const owner = await person(world, prefix, lang, { name: 'Petra Person' });
  const asked = await runnerCall(owner.runner, 'POST', '/api/workspace/projects/requests', { kind: 'add', source: 'packages', ...project });
  expect(asked.status).toBe(201);
  expect((await call(owner.page, owner.origin, 'POST', `/api/projects/requests/${asked.body.id}/approve`)).status).toBe(202);
  await owner.runner.waitForTrigger('project-apply' as never);
  expect((await runnerCall(owner.runner, 'POST', `/api/workspace/projects/requests/${asked.body.id}/done`, { ok: true })).status).toBe(200);
  expect((await runnerCall(owner.runner, 'PUT', '/api/workspace/projects/state', { projects: [{ name: project.name, state: 'ready', commit: null, lock: sha(project.lock), env: 'python', message: null }] })).status).toBe(200);
  expect(await owner.runner.prepareOffer('weekly', ownFiles(project.name))).toBe(200);
  const shown = await call(owner.page, owner.origin, 'GET', '/api/library/prepared/weekly');
  const made = await call(owner.page, owner.origin, 'POST', '/api/library', { widget: 'weekly', consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);
  return { owner, entry: made.body.id as string };
}

async function chief(browser: Browser, server: ServerHub): Promise<{ page: Page; close: () => Promise<void> }> {
  const runner = new Runner(server.url, server.admin('workspace-token', 'chief'));
  await runner.connect();
  const context = await browser.newContext({ baseURL: server.url });
  await signIn(context, server, 'chief');
  const page = await context.newPage();
  return {
    page,
    close: async () => {
      await context.close();
      await runner.disconnect();
    },
  };
}

const TYPED_PURPOSE = { en: 'Imports the runs of the week from the service.', de: 'Holt die Läufe der Woche vom Dienst.' };

test('a person proposes a tile with a project the gallery lacks: what it is for, both folders file by file, the consent names the package and hosts; the administrator sees both and sends the purpose as typed', async ({ world, server, browser, host }) => {
  test.setTimeout(90_000);
  const { owner, entry } = await offering(world, 'gp-propose-', 'en', { name: 'run_sync', package: 'run-sync', lock: OWN_LOCK, hosts: ['api.example.org'], purpose: OWN_PURPOSE });

  const page = owner.page;
  await page.goto('/gallery');
  await card(page, entry).getByRole('button', { name: 'Share with everyone' }).click();
  const dialog = page.locator('dialog.contribute-dialog');
  const consent = GALLERY_PROJECT_CONSENT_TEXT.replace(/\{(\w+)\}/g, (_, k: string) => ({ name: 'run_sync', package: 'run-sync', version: '2.0.1', n: '2', hosts: 'api.example.org' })[k]!);
  await expect(dialog.getByTestId('consent-project')).toHaveText(consent);
  await dialog.getByLabel('Name of the idea').fill('weekly-runs');
  // What the project is for: the workspace's sentence in the English field, the German empty.
  const purpose = dialog.getByTestId('contribute-purpose');
  await expect(purpose.locator('legend')).toHaveText('What the project run_sync is for, in English');
  const en = dialog.getByRole('group', { name: 'What the project run_sync is for, in English' }).getByRole('textbox');
  const german = dialog.getByRole('group', { name: 'What the project run_sync is for, in German (optional, wanted)' }).getByRole('textbox');
  await expect(en).toHaveValue(OWN_PURPOSE);
  await expect(german).toHaveValue('');
  await expect(purpose).toContainText('In English: everyone who takes this tile reads it before they say yes to the project.');
  await dialog.locator('.offer-consent input[type="checkbox"]').check();
  // Without English it cannot be made.
  await en.fill('');
  await expect(dialog.getByRole('button', { name: 'Make the idea’s folder' })).toBeDisabled();
  await en.fill(TYPED_PURPOSE.en);
  await german.fill(TYPED_PURPOSE.de);
  await purpose.scrollIntoViewIfNeeded();
  await shot(dialog, 'contribute-purpose');
  await shot(dialog.locator('.offer-consent'), 'contribute-consent');
  const making = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/library/${entry}/contribution`);
  await dialog.getByRole('button', { name: 'Make the idea’s folder' }).click();
  expect((await making).postDataJSON().purpose).toEqual(TYPED_PURPOSE);
  await expect(dialog.getByText('The folder weekly-runs/ is ready. Look at every file, then propose it.')).toBeVisible();
  const projectPart = dialog.getByTestId('contribute-project');
  await expect(projectPart.getByRole('heading')).toHaveText('Every file of projects/run_sync/');
  await expect(projectPart).toContainText('The gallery does not have the project run_sync yet. It goes with the tile, made from your workspace’s project as it is now: version 1.');
  await expect(projectPart.locator('details.code-file summary code')).toHaveText(['projects/run_sync/project.json', 'projects/run_sync/lock.txt']);
  await shot(dialog, 'proposal-files');
  await projectPart.scrollIntoViewIfNeeded();
  await shot(projectPart, 'proposal-project-folder');
  const proposing = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/library/${entry}/proposal`);
  await dialog.getByRole('button', { name: 'Propose it' }).click();
  expect((await proposing).postDataJSON().purpose).toEqual(TYPED_PURPOSE);
  await expect(dialog.getByTestId('proposed')).toBeVisible();
  await dialog.locator('.dialog-foot').getByRole('button', { name: 'Close' }).click();

  const admin = await chief(browser, server);
  try {
    await admin.page.goto('/');
    await openSetting(admin.page, 'Proposed for everyone');
    const settings = admin.page.locator('dialog.settings-dialog');
    const row = settings.locator('.proposal-row').filter({ hasText: owner.handle });
    await row.getByRole('button', { name: 'Open' }).click();
    const opened = settings.getByTestId('proposal-opened');
    await expect(opened.getByTestId('proposal-project')).toHaveText('It runs the project run_sync, which the gallery does not have: projects/run_sync/ goes with it, version 1.');
    await expect(opened.getByTestId('proposal-project-files').locator('details.code-file summary code')).toHaveText(['projects/run_sync/project.json', 'projects/run_sync/lock.txt']);
    await expect(opened.locator('details.code-file summary code')).toHaveText(['idea.json', 'index.html', 'widget.json', 'example.json', 'job.py', 'refresh.py', 'projects/run_sync/project.json', 'projects/run_sync/lock.txt']);
    await shot(settings, 'admin-proposal-files');
    await opened.getByTestId('proposal-project-files').scrollIntoViewIfNeeded();
    await shot(opened.getByTestId('proposal-project-files'), 'admin-proposal-project-folder');
    // Sent: the gallery's host has project.json with the purpose as typed, both languages.
    await opened.getByRole('button', { name: 'Send to the gallery' }).click();
    await expect(opened.getByTestId('proposal-link')).toBeVisible();
    const pull = host.pulls.at(-1)!;
    expect(JSON.parse(host.files(pull.head)['projects/run_sync/project.json']!)).toEqual({ version: 1, package: 'run-sync', hosts: ['api.example.org'], purpose: TYPED_PURPOSE });
  } finally {
    await admin.close();
  }
});

test('in German: a tile whose project the gallery has at another lock shows the gallery’s purpose to change; one whose project the gallery has as it is asks none', async ({ world, server }) => {
  test.setTimeout(90_000);
  putIntoGallery(server);
  const otherLock = `example-sync==1.3.0 --hash=sha256:${H('e')}\n`;
  const { owner, entry } = await offering(world, 'gp-purpose-de-', 'de', { name: 'example_sync', package: 'example-sync', lock: otherLock, hosts: HOSTS, purpose: 'Mein eigener Satz' });
  const page = owner.page;
  await page.goto('/gallery');
  await card(page, entry).getByRole('button', { name: inGerman('Share with everyone') }).click();
  const dialog = page.locator('dialog.contribute-dialog');
  const en = dialog.getByRole('group', { name: inGerman('What the project {name} is for, in English', { name: 'example_sync' }) }).getByRole('textbox');
  const german = dialog.getByRole('group', { name: inGerman('What the project {name} is for, in German (optional, wanted)', { name: 'example_sync' }) }).getByRole('textbox');
  await expect(en).toHaveValue(PURPOSE.en);
  await expect(german).toHaveValue(PURPOSE.de);
  await dialog.getByTestId('contribute-purpose').scrollIntoViewIfNeeded();
  await shot(dialog, 'contribute-purpose-de');
  await shot(dialog.locator('.offer-consent'), 'contribute-consent-de');

  // The same project as the gallery has it: only the tile goes, and nothing is asked or sent of its purpose.
  const same = await offering(world, 'gp-purpose-there-', 'de', { name: 'example_sync', package: 'example-sync', lock: LOCK, hosts: HOSTS, purpose: 'Mein eigener Satz' });
  await same.owner.page.goto('/gallery');
  await card(same.owner.page, same.entry).getByRole('button', { name: inGerman('Share with everyone') }).click();
  const there = same.owner.page.locator('dialog.contribute-dialog');
  await expect(there.getByTestId('consent-project')).toBeVisible();
  await there.getByLabel(inGerman('Name of the idea')).fill('runs-again');
  await there.locator('.offer-consent input[type="checkbox"]').check();
  await expect(there.getByRole('button', { name: inGerman('Make the idea’s folder') })).toBeEnabled();
  await expect(there.getByTestId('contribute-purpose')).toHaveCount(0);
  const making = same.owner.page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/library/${same.entry}/contribution`);
  await there.getByRole('button', { name: inGerman('Make the idea’s folder') }).click();
  expect((await making).postDataJSON()).not.toHaveProperty('purpose');
  await expect(there.getByTestId('contribute-project-there')).toBeVisible();
});
