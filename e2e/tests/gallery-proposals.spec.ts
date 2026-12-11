// Proposing a tile for everyone through the hub's App at the gallery's host, in a browser: a hub
// whose App talks to the stand-in of GitHub's API (hub/test/github-stand-in.ts, started here, never
// GitHub), the fake runner, and two people: one who offered a tile and proposes it, and the
// administrator "chief". Proposing, the card waiting, the administrator's list, the opened proposal
// with its preview and files, sending, both seeing the link, merging and both seeing it; declining
// with a sentence, in German; taking back, at a phone's width. A hub without the App gives the
// download as gallery-ideas.spec.ts shows. With SHOTS_DIR set, screenshots of the person's card in
// each state, the list and an opened proposal, light and dark, go there.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, Locator, Page } from '@playwright/test';
import { GALLERY_PROPOSAL_CONSENT_TEXT, GALLERY_PROPOSAL_CONSENT_VERSION } from '../../hub/src/shared/types.ts';
import { GitHubStandIn, STAND_IN_APP_ID, testAppKeys } from '../../hub/test/github-stand-in.ts';
import { de } from '../../shell/src/i18n/de.ts';
import type { AgentState } from '../support/fake-runner.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { openSetting } from '../support/menu.ts';
import { createAccount, expect, signIn, test as base, type World } from '../support/server.ts';

const catalog: Record<string, string> = de;
const inGerman = (key: string, values: Record<string, string> = {}): string => (catalog[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '');

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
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
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-gallery-app-'));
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

const FILES = (title: string) => ({
  'index.html': '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;color:var(--board-fg);background:var(--board-surface)}</style></head><body><p id="v">empty</p><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.text ? d.text : "empty"; });</script></body></html>\n',
  'widget.json': JSON.stringify({ version: 1, title, description: 'A note to keep', size: { w: 3, h: 2 } }),
  'example.json': '{ "text": "an example" }',
});

/** A person with a workspace who offered the widget `note` to the library; its entry's id. */
async function offeredBy(world: World, prefix: string, lang: 'en' | 'de', options: Parameters<World['user']>[1] = {}): Promise<{ page: Page; handle: string; entry: string }> {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  const origin = user.runner.hubUrl;
  const call = async (method: string, url: string, data?: unknown) => {
    const res = await user.page.request.fetch(`${origin}${url}`, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
    return { status: res.status(), body: JSON.parse((await res.text()) || 'null') };
  };
  expect((await call('PUT', '/api/me', { language: lang })).status).toBe(200);
  expect(await user.runner.prepareOffer('note', FILES('Note'))).toBe(200);
  const shown = await call('GET', '/api/library/prepared/note');
  const made = await call('POST', '/api/library', { widget: 'note', consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);
  return { page: user.page, handle: user.handle, entry: made.body.id };
}

const card = (page: Page, id: string) => page.locator(`article.gallery-card[data-entry="${id}"]`);

/** "Share with everyone" up to "Propose it", as the person does it. */
async function propose(page: Page, entry: string, german = false): Promise<void> {
  const say = (text: string, values: Record<string, string> = {}) => (german ? inGerman(text, values) : text.replace(/\{(\w+)\}/g, (_, n: string) => values[n] ?? ''));
  await page.goto('/gallery');
  await card(page, entry).getByRole('button', { name: say('Share with everyone') }).click();
  const dialog = page.locator('dialog.contribute-dialog');
  await expect(dialog.getByText(say('Consent text, version {version}. It is kept with the idea’s folder here.', { version: GALLERY_PROPOSAL_CONSENT_VERSION }))).toBeVisible();
  await expect(dialog.locator('fieldset.contribute-texts').first().getByTestId('contribute-english-hint')).toHaveText(say('In English: everyone who looks at the gallery reads this card. It starts with your tile’s own title and description, which may be in another language.'));
  await dialog.getByLabel(say('Name of the idea')).fill('keep-a-note');
  await dialog.locator('.offer-consent input[type="checkbox"]').check();
  await dialog.getByRole('button', { name: say('Make the idea’s folder') }).click();
  await expect(dialog.getByText(say('The folder {name}/ is ready. Look at every file, then propose it.', { name: 'keep-a-note' }))).toBeVisible();
  await expect(dialog.locator('details.code-file summary code')).toHaveText(['idea.json', 'index.html', 'widget.json', 'example.json']);
  await dialog.getByRole('button', { name: say('Propose it') }).click();
  await expect(dialog.getByTestId('proposed')).toBeVisible();
  await dialog.locator('.dialog-foot').getByRole('button', { name: say('Close') }).click();
}

/** The administrator's page, signed in. */
async function chief(browser: Browser, server: ServerHub, options: Parameters<Browser['newContext']>[0] = {}): Promise<{ page: Page; close: () => Promise<void> }> {
  const runner = new FakeRunner(server.url, server.admin('workspace-token', 'chief'));
  await runner.connect();
  const context = await browser.newContext({ baseURL: server.url, ...options });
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

async function openProposals(page: Page, label = 'Proposed for everyone'): Promise<Locator> {
  await page.goto('/');
  await openSetting(page, label);
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByTestId('proposals')).toBeVisible();
  return dialog;
}

async function shot(target: Page | Locator, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const page = 'emulateMedia' in target ? target : target.page();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(150);
    await target.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('proposed, seen by the administrator, opened, sent, merged: both see where it stands; the pull request names the handle and nothing typed', async ({ world, server, host, browser }) => {
  const person = await offeredBy(world, 'gq-send-', 'en', { name: 'Petra Person' });
  const page = person.page;
  await page.goto('/gallery');
  const consentText = page.locator('dialog.contribute-dialog .offer-consent');
  await card(page, person.entry).getByRole('button', { name: 'Share with everyone' }).click();
  await expect(consentText).toContainText(GALLERY_PROPOSAL_CONSENT_TEXT);
  await page.keyboard.press('Escape');
  await propose(page, person.entry);
  const mine = card(page, person.entry);
  await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'waiting');
  await expect(mine.getByTestId('proposal')).toContainText('Proposed for everyone: it waits for this server’s administrator.');
  await expect(mine.getByRole('button', { name: 'Share with everyone' })).toHaveCount(0);
  await shot(mine, 'card-waiting');
  expect(host.writes()).toEqual([]);

  const admin = await chief(browser, server);
  try {
    const dialog = await openProposals(admin.page);
    const row = dialog.locator('.proposal-row').filter({ hasText: person.handle });
    await expect(row).toContainText('Note');
    await expect(row).toContainText(`by ${person.handle}`);
    await expect(row).toContainText('Proposed for everyone: it waits for this server’s administrator.');
    await shot(dialog, 'admin-list');
    await row.getByRole('button', { name: 'Open' }).click();
    const opened = dialog.getByTestId('proposal-opened');
    await expect(opened.locator('details.code-file summary code')).toHaveText(['idea.json', 'index.html', 'widget.json', 'example.json']);
    await expect(opened.frameLocator('iframe').getByText('an example')).toBeVisible({ timeout: 15_000 });
    await shot(dialog, 'admin-opened');
    await opened.getByRole('button', { name: 'Send to the gallery' }).click();
    await expect(opened.getByTestId('proposal-state')).toHaveAttribute('data-state', 'sent');
    const link = opened.getByTestId('proposal-link');
    await expect(link).toHaveAttribute('href', /^https:\/\/github\.com\/andretheile\/tilee-gallery\/pull\/\d+$/);
    const number = Number((await link.getAttribute('href'))!.split('/').pop());
    const pull = host.pulls.find((p) => p.number === number)!;
    expect(pull.body).toContain(`Proposed by \`${person.handle}\``);
    expect(`${pull.title}\n${pull.body}`).not.toMatch(/@|Petra/);
    await shot(dialog, 'admin-opened-sent');

    // The person sees the link, without loading the page again.
    await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'sent');
    await expect(mine.getByRole('link', { name: 'Open the proposal at the gallery' })).toHaveAttribute('href', `https://github.com/andretheile/tilee-gallery/pull/${number}`);
    await expect(mine.getByRole('button', { name: 'Take it back' })).toHaveCount(0);
    await shot(mine, 'card-sent');

    await opened.getByRole('button', { name: 'Merge' }).click();
    await expect(opened.getByTestId('proposal-state')).toHaveAttribute('data-state', 'merged');
    await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'merged');
    await expect(mine.getByTestId('proposal')).toContainText('In the gallery for everyone.');
    await shot(mine, 'card-merged');
    expect(host.files('main')['tiles/keep-a-note/idea.json']).toBeDefined();
  } finally {
    await admin.close();
  }
});

test('declined with a sentence, in German: the person reads it and may propose again', async ({ world, server, browser }) => {
  const person = await offeredBy(world, 'gq-decline-', 'de', { name: 'Doris Person' });
  await propose(person.page, person.entry, true);
  const mine = card(person.page, person.entry);
  await expect(mine.getByTestId('proposal')).toContainText(inGerman('Proposed for everyone: it waits for this server’s administrator.'));

  const admin = await chief(browser, server);
  try {
    const dialog = await openProposals(admin.page);
    const row = dialog.locator('.proposal-row').filter({ hasText: person.handle });
    await row.getByRole('button', { name: 'Open' }).click();
    const opened = dialog.getByTestId('proposal-opened');
    await opened.getByRole('button', { name: 'Decline' }).click();
    await opened.getByLabel('A sentence for the person (optional)').fill('Die Leseliste kann das schon.');
    await opened.locator('form.proposal-decline').getByRole('button', { name: 'Decline' }).click();
    await expect(opened.getByTestId('proposal-state')).toHaveAttribute('data-state', 'declined');
  } finally {
    await admin.close();
  }
  await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'declined');
  await expect(mine.getByTestId('proposal')).toContainText(inGerman('Not taken: this server’s administrator did not send it.'));
  await expect(mine.getByTestId('proposal')).toContainText(inGerman('The administrator wrote: “{reason}”', { reason: 'Die Leseliste kann das schon.' }));
  await shot(mine, 'card-declined-de');
  await expect(mine.getByRole('button', { name: inGerman('Share with everyone') })).toBeVisible();
});

test('taken back while it waits, at a phone’s width', async ({ world, server }) => {
  const person = await offeredBy(world, 'gq-back-', 'en', { viewport: { width: 390, height: 844 }, touch: true });
  await propose(person.page, person.entry);
  const mine = card(person.page, person.entry);
  await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'waiting');
  await shot(mine, 'card-waiting-phone');
  const width = await person.page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  await mine.getByRole('button', { name: 'Take it back' }).click();
  await expect(mine.getByTestId('proposal')).toHaveCount(0);
  await expect(mine.getByRole('button', { name: 'Share with everyone' })).toBeVisible();
  expect(server.admin('galleries').split('\n')[0]).toMatch(/^Proposing tiles to andretheile\/tilee-gallery through the gallery's GitHub App 4242/);
});

test('the card’s other states, for the screenshots: closed at the gallery, and refused by the gallery’s check', async ({ world, server }) => {
  test.skip(!SHOTS, 'screenshots only');
  const person = await offeredBy(world, 'gq-states-', 'en');
  await propose(person.page, person.entry);
  const mine = card(person.page, person.entry);
  const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'));
  try {
    db.prepare("UPDATE gallery_proposals SET state = 'closed', pull = 41, sent_at = made_at WHERE entry_id = ?").run(person.entry);
    await person.page.reload();
    await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'closed');
    await shot(mine, 'card-closed');
    db.prepare("UPDATE gallery_proposals SET state = 'refused', pull = NULL, problems = ? WHERE entry_id = ?").run(JSON.stringify([{ file: 'index.html', line: 3, reason: 'unpinned_script', message: 'a script from a CDN names no exact version' }]), person.entry);
    await person.page.reload();
    await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'refused');
    await shot(mine, 'card-refused');
  } finally {
    db.close();
  }
});
