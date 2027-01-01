// Proposing a tile for everyone through the hub's App at the gallery's host, in a browser: a hub
// whose App talks to the stand-in of GitHub's API (e2e/api/support/github-stand-in.ts, started here, never
// GitHub), the fake runner, and two people: one who offered a tile and proposes it, and the
// administrator "chief". Proposing, the card waiting, the administrator's list, the opened proposal
// with its preview and files, sending, both seeing the link, merging and both seeing it; declining
// with a sentence, in German; taking back, at a phone's width. A new version as one step: after the
// gallery took the idea (the administrator's bell entry opening the proposal), and while a proposal
// waits (in German, at a phone's width); taking back on the card where the dialog cannot open; a send
// that failed told in the notices. All of it from the last stage of
// "Copies for others" in the tile's Share dialog, which the person's own card opens; a hub without the
// App has no such stage (gallery-ideas.spec.ts). With SHOTS_DIR set, screenshots of the person's card in
// each state, the list and an opened proposal, light and dark, go there.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, Locator, Page } from '@playwright/test';
import { GALLERY_PROPOSAL_CONSENT_VERSION } from '../../shell/src/gallery/rules.ts';
import { GitHubStandIn, STAND_IN_APP_ID, testAppKeys } from '../api/support/github-stand-in.ts';
import { de } from '../../shell/src/i18n/de.ts';
import { GALLERY_PROPOSAL_CONSENT_TEXT } from '../support/hub-says.ts';
import type { AgentState, Trigger } from '../support/fake-runner.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { noticeOf, openNotices, openSetting } from '../support/menu.ts';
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

/** A person with a workspace who offered their tile `echo` to the library, as "Note"; its entry's id. */
async function offeredBy(world: World, prefix: string, lang: 'en' | 'de', options: Parameters<World['user']>[1] = {}): Promise<{ page: Page; handle: string; entry: string; runner: FakeRunner; call: (method: string, url: string, data?: unknown) => Promise<{ status: number; body: any }> }> {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  const origin = user.runner.hubUrl;
  const call = async (method: string, url: string, data?: unknown) => {
    const res = await user.page.request.fetch(`${origin}${url}`, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
    return { status: res.status(), body: JSON.parse((await res.text()) || 'null') };
  };
  expect((await call('PUT', '/api/me', { language: lang })).status).toBe(200);
  expect(await user.runner.prepareOffer('echo', FILES('Note'))).toBe(200);
  const shown = await call('GET', '/api/library/prepared/echo');
  const made = await call('POST', '/api/library', { widget: 'echo', consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);
  return { page: user.page, handle: user.handle, entry: made.body.id, runner: user.runner, call };
}

const card = (page: Page, id: string) => page.locator(`article.gallery-card[data-entry="${id}"]`);

/** The last stage of "Copies for others" in the tile's Share dialog, opened from the person's own card. */
async function everyoneStage(page: Page, entry: string, german = false): Promise<Locator> {
  await page.goto('/gallery');
  await card(page, entry).getByRole('button', { name: german ? inGerman('Copies for others') : 'Copies for others' }).click();
  const dialog = page.locator('dialog.share-dialog');
  await expect(dialog.locator('.copy-stage[data-stage="server"]')).toHaveAttribute('data-state', 'done');
  return dialog.locator('.copy-stage[data-stage="everyone"]');
}

/** From the person's own card to "Propose it for everyone", as the person does it: the card filled in, one tick, one button. */
async function propose(page: Page, entry: string, german = false, name = 'keep-a-note'): Promise<void> {
  const say = (text: string, values: Record<string, string> = {}) => (german ? inGerman(text, values) : text.replace(/\{(\w+)\}/g, (_, n: string) => values[n] ?? ''));
  const stage = await everyoneStage(page, entry, german);
  await expect(stage.getByText(say('Consent text, version {version}. It is kept with the proposal.', { version: GALLERY_PROPOSAL_CONSENT_VERSION }))).toBeVisible();
  await expect(stage.getByTestId('contribute-english-hint')).toHaveText(say('The title and description are in English: everyone who looks at the gallery reads this card. They start as your tile’s own, which may be in another language.'));
  // Filled in: the entry's name, the tile's title and text.
  await expect(stage.getByLabel(say('Name of the idea'))).toHaveValue('echo');
  await expect(stage.getByLabel(say('Title'), { exact: true })).toHaveValue('Note');
  await expect(stage.getByLabel(say('Description'), { exact: true })).toHaveValue('A note to keep');
  await stage.getByLabel(say('Name of the idea')).fill(name);
  const button = stage.getByRole('button', { name: say('Propose it for everyone') });
  await expect(button).toBeDisabled();
  await stage.getByTestId('everyone-consent').locator('input').check();
  await button.click();
  await expect(stage.getByTestId('proposal')).toHaveAttribute('data-state', 'waiting');
  await expect(stage).toHaveAttribute('data-state', 'waits');
  await page.locator('dialog.share-dialog .dialog-head').getByRole('button', { name: say('Close'), exact: true }).click();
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
  // The credit is the person's name, and the consent the hub's text of its version, apart from the server's.
  const stage = await everyoneStage(page, person.entry);
  await expect(stage.getByTestId('everyone-consent')).toContainText(GALLERY_PROPOSAL_CONSENT_TEXT);
  await expect(stage.getByLabel('Credit me as (optional)')).toHaveValue('Petra Person');
  await page.keyboard.press('Escape');
  await propose(page, person.entry);
  const mine = card(page, person.entry);
  await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'waiting');
  await expect(mine.getByTestId('proposal')).toContainText('Proposed for everyone: it waits for this server’s administrator.');
  // The card keeps its one door; taking back is in the dialog.
  await expect(mine.getByRole('button', { name: 'Copies for others' })).toBeVisible();
  await expect(mine.getByRole('button', { name: 'Take it back' })).toHaveCount(0);
  await shot(mine, 'card-waiting');
  expect(host.writes()).toEqual([]);

  const admin = await chief(browser, server);
  try {
    const dialog = await openProposals(admin.page);
    const row = dialog.locator('.proposal-row').filter({ hasText: person.handle });
    await expect(row).toContainText('Note');
    await expect(row).toContainText(`by ${person.handle}`);
    // The administrator is the one it waits for.
    await expect(row).toContainText('Proposed for everyone: it waits for you to send it or decline it.');
    await shot(dialog, 'admin-list');
    await row.getByRole('button', { name: 'Open' }).click();
    const opened = dialog.getByTestId('proposal-opened');
    await expect(opened.getByTestId('proposal-state')).toHaveText('Proposed for everyone: it waits for you to send it or decline it.');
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
  await propose(person.page, person.entry, true, 'note-declined');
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
  // Proposed again from the dialog: the stage is open again, with what the administrator wrote.
  const stage = await everyoneStage(person.page, person.entry, true);
  await expect(stage).toHaveAttribute('data-state', 'open');
  await expect(stage.getByTestId('proposal')).toContainText(inGerman('The administrator wrote: “{reason}”', { reason: 'Die Leseliste kann das schon.' }));
  await expect(stage.getByRole('button', { name: inGerman('Propose it for everyone') })).toBeVisible();
});

test('taken back while it waits, at a phone’s width', async ({ world, server }) => {
  const person = await offeredBy(world, 'gq-back-', 'en', { viewport: { width: 390, height: 844 }, touch: true });
  await propose(person.page, person.entry, false, 'note-taken-back');
  const mine = card(person.page, person.entry);
  await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'waiting');
  await shot(mine, 'card-waiting-phone');
  const width = await person.page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  // Taken back in the tile's Share dialog, which stacks its stages on a phone.
  const stage = await everyoneStage(person.page, person.entry);
  await stage.getByRole('button', { name: 'Take it back' }).click();
  await expect(stage).toHaveAttribute('data-state', 'open');
  await expect(stage.getByRole('button', { name: 'Propose it for everyone' })).toBeVisible();
  expect(await person.page.evaluate(() => document.querySelector('dialog.share-dialog')!.scrollWidth <= window.innerWidth)).toBe(true);
  await person.page.keyboard.press('Escape');
  await expect(mine.getByTestId('proposal')).toHaveCount(0);
  expect(server.admin('galleries').split('\n')[0]).toMatch(/^Proposing tiles to andretheile\/tilee-gallery through the gallery's GitHub App 4242/);
});

test('the card’s other states, for the screenshots: closed at the gallery, and refused by the gallery’s check', async ({ world, server }) => {
  test.skip(!SHOTS, 'screenshots only');
  const person = await offeredBy(world, 'gq-states-', 'en');
  await propose(person.page, person.entry, false, 'note-closed');
  const mine = card(person.page, person.entry);
  const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'));
  try {
    db.prepare("UPDATE gallery_proposals SET state = 'closed', pull = 41, sent_at = made_at WHERE entry_id = ?").run(person.entry);
    await person.page.reload();
    await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'closed');
    await shot(mine, 'card-closed');
    db.prepare("UPDATE gallery_proposals SET state = 'refused', pull = NULL, problems = ? WHERE entry_id = ?").run(JSON.stringify([{ file: 'index.html', line: 3, reason: 'page', message: 'The page loads https://cdn.jsdelivr.net/npm/chart.js without an exact version.' }]), person.entry);
    await person.page.reload();
    await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'refused');
    await shot(mine, 'card-refused');
  } finally {
    db.close();
  }
});

/** The person's Share dialog at "Copies for others", from their own card. */
async function copiesFromCard(page: Page, entry: string, german = false): Promise<Locator> {
  await page.goto('/gallery');
  await card(page, entry).getByRole('button', { name: german ? inGerman('Copies for others') : 'Copies for others' }).click();
  return page.locator('dialog.share-dialog');
}

test('a new version after the gallery took the idea: what changed in words, both consents again, one button; the card and the next version by themselves; the administrator’s bell entry opens the proposal', async ({ world, server, browser }) => {
  const person = await offeredBy(world, 'gq-update-', 'en', { name: 'Andre Example' });
  const { page, runner } = person;
  await propose(page, person.entry, false, 'note-update');

  // The administrator's entry in the bell opens that proposal; sent and merged there.
  const admin = await chief(browser, server);
  try {
    await admin.page.goto('/');
    const panel = await openNotices(admin.page);
    const entry = noticeOf(panel, 'admin-proposal').filter({ hasText: `@${person.handle}` });
    await entry.getByRole('button', { name: 'Open Proposals' }).click();
    const opened = admin.page.locator('dialog.settings-dialog').getByTestId('proposal-opened');
    await expect(opened).toContainText('Note');
    await opened.getByRole('button', { name: 'Send to the gallery' }).click();
    await expect(opened.getByTestId('proposal-state')).toHaveAttribute('data-state', 'sent');
    await opened.getByRole('button', { name: 'Merge' }).click();
    await expect(opened.getByTestId('proposal-state')).toHaveAttribute('data-state', 'merged');
  } finally {
    await admin.close();
  }

  // The tile changes on the board: the dialog says so, and one button asks the builder for a new copy.
  const head = runner.head!.files;
  await runner.commit('Echo changed', { ...head, 'widgets/echo/index.html': `${head['widgets/echo/index.html']}<!-- changed -->` });
  const dialog = await copiesFromCard(page, person.entry);
  const outdated = dialog.getByTestId('copy-outdated');
  await expect(outdated).toContainText('Your tile changed since you offered version 1.');
  const asked = runner.waitForTrigger('agent-run', (t) => (t.prompt ?? '').includes('widgets/echo/'));
  await outdated.getByRole('button', { name: 'Make a new copy' }).click();
  const run = (await asked) as Trigger & { run: string };
  const files = FILES('Note');
  expect(await runner.prepareOffer('echo', { ...files, 'index.html': files['index.html'].replace('>empty<', '>nothing yet<') })).toBe(200);
  await runner.runEvents(run.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);

  // One view: what changed since version 1, both consents, one button.
  const update = dialog.getByTestId('copy-update');
  await expect(update.locator('.copy-stage[data-stage="copy"]')).toContainText('A new copy, version 2');
  await expect(outdated).toHaveCount(0);
  await expect(update.getByTestId('copy-changes').locator('li')).toHaveText(['Its page changes.', 'Its scripts, the keys it asks for and the addresses it contacts stay as they are.']);
  await expect(update.locator('.copy-stage[data-stage="server"]')).toContainText('Version 2 in this server’s gallery');
  await expect(update.locator('.copy-stage[data-stage="everyone"]')).toContainText('Version 2 in the gallery for everyone');
  await expect(update.getByTestId('last-card')).toContainText('With last time’s card: “Note”, credited to Andre Example.');
  await expect(update.getByRole('textbox')).toHaveCount(0);
  const button = update.getByRole('button', { name: 'Offer version 2 and propose it' });
  await expect(button).toBeDisabled();
  await update.getByTestId('server-consent').getByRole('checkbox').check();
  await expect(button).toBeDisabled();
  await update.getByTestId('everyone-consent').getByRole('checkbox').check();
  await button.click();
  await expect(dialog.locator('.copy-stage[data-stage="server"]')).toContainText('Version 2. People here can take it.');
  await expect(dialog.locator('.copy-stage[data-stage="everyone"]').getByTestId('proposal')).toHaveAttribute('data-state', 'waiting');
  // Last time's name and card, the idea's next version, of the entry's new version: nothing typed.
  const proposal = (await person.call('GET', `/api/library/${person.entry}?lang=en`)).body.proposal;
  expect(proposal).toMatchObject({ name: 'note-update', version: 2, entryVersion: 2, state: 'waiting' });
});

test('a new version while its proposal waits, in German at a phone’s width: one button offers it and takes the waiting proposal’s place', async ({ world, server }) => {
  const person = await offeredBy(world, 'gq-replace-', 'de', { viewport: { width: 390, height: 844 }, touch: true });
  const { page, runner } = person;
  await propose(page, person.entry, true, 'note-replace');
  expect(await runner.prepareOffer('echo', { ...FILES('Note'), 'example.json': '{ "text": "another example" }' })).toBe(200);
  const dialog = await copiesFromCard(page, person.entry, true);
  const update = dialog.getByTestId('copy-update');
  await expect(update.locator('.copy-stage[data-stage="copy"]')).toContainText(inGerman('A new copy, version {version}', { version: '2' }));
  await expect(update.getByTestId('copy-changes')).toContainText(inGerman('Its made-up example data changes.'));
  await expect(update).toContainText(inGerman('It takes the place of your proposal that has not ended yet.'));
  expect(await page.evaluate(() => document.querySelector('dialog.share-dialog')!.scrollWidth <= window.innerWidth)).toBe(true);
  await update.getByTestId('server-consent').getByRole('checkbox').check();
  await update.getByTestId('everyone-consent').getByRole('checkbox').check();
  await update.getByRole('button', { name: inGerman('Offer version {version} and propose it', { version: '2' }) }).click();
  await expect(dialog.locator('.copy-stage[data-stage="everyone"]').getByTestId('proposal')).toHaveAttribute('data-state', 'waiting');
  // One proposal of the entry, of its new version, the idea still at version 1 (the gallery took none).
  const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    expect(db.prepare('SELECT entry_version, idea_version, name FROM gallery_proposals WHERE entry_id = ?').all(person.entry).map((r) => ({ ...r }))).toEqual([{ entry_version: 2, idea_version: 1, name: 'note-replace' }]);
  } finally {
    db.close();
  }
});

test('taken back on the card itself where the Share dialog cannot open: the tile is no longer on the board, or the builder is off', async ({ world, server, browser }) => {
  // Not on the board any more.
  const gone = await offeredBy(world, 'gq-gone-', 'en');
  await propose(gone.page, gone.entry, false, 'note-gone');
  const head = gone.runner.head!.files;
  await gone.runner.commit('Echo removed', Object.fromEntries(Object.entries(head).filter(([p]) => !p.startsWith('widgets/echo/'))));
  await gone.page.goto('/gallery');
  let mine = card(gone.page, gone.entry);
  await expect(mine.getByRole('button', { name: 'Copies for others' })).toHaveCount(0);
  await mine.getByTestId('proposal').getByRole('button', { name: 'Take it back' }).click();
  await expect(mine.getByTestId('proposal')).toHaveCount(0);

  // Without the builder.
  const off = await offeredBy(world, 'gq-off-', 'en');
  await propose(off.page, off.entry, false, 'note-off');
  const admin = await chief(browser, server);
  try {
    const res = await admin.page.request.fetch(`${server.url}/api/admin/accounts/${off.handle}/builder`, { method: 'PUT', headers: { origin: server.url }, data: { on: false } });
    expect(res.status()).toBe(200);
  } finally {
    await admin.close();
  }
  await off.page.goto('/gallery');
  mine = card(off.page, off.entry);
  await expect(mine.getByRole('button', { name: 'Copies for others' })).toHaveCount(0);
  await mine.getByTestId('proposal').getByRole('button', { name: 'Take it back' }).click();
  await expect(mine.getByTestId('proposal')).toHaveCount(0);
});

test('a send that failed because the gallery has the version already: the person is told under Problems, and proposes it again as the next version', async ({ world, server, host, browser }) => {
  const person = await offeredBy(world, 'gq-failed-', 'en');
  await propose(person.page, person.entry, false, 'note-failed');
  // The gallery took version 2 of the idea meanwhile, by another way.
  host.seed({ ...host.files('main'), 'tiles/note-failed/idea.json': '{ "version": 2 }\n' });
  const admin = await chief(browser, server);
  try {
    const dialog = await openProposals(admin.page);
    await dialog.locator('.proposal-row').filter({ hasText: person.handle }).getByRole('button', { name: 'Open' }).click();
    const opened = dialog.getByTestId('proposal-opened');
    await opened.getByRole('button', { name: 'Send to the gallery' }).click();
    await expect(opened.getByTestId('proposal-state')).toHaveAttribute('data-state', 'waiting');
  } finally {
    await admin.close();
  }
  const page = person.page;
  await page.goto('/');
  const panel = await openNotices(page);
  const failed = noticeOf(panel, 'proposal-failed');
  await expect(failed).toContainText('“Note” could not go to the gallery for everyone');
  await expect(failed).toContainText('The gallery has version 2 of it already. Propose it again as the next version.');
  await failed.getByRole('button', { name: 'Look at it' }).click();
  const stage = page.locator('dialog.share-dialog .copy-stage[data-stage="everyone"]');
  await expect(stage.getByTestId('gallery-has')).toContainText('the gallery has version 2 of it already');
  await stage.getByTestId('everyone-consent').locator('input').check();
  await stage.getByRole('button', { name: 'Propose it for everyone' }).click();
  await expect(stage.getByTestId('gallery-has')).toHaveCount(0);
  const proposal = (await person.call('GET', `/api/library/${person.entry}?lang=en`)).body.proposal;
  expect(proposal).toMatchObject({ name: 'note-failed', version: 3, state: 'waiting', galleryHas: null });
});

test('the gallery has a newer version that came another way: the person is told what theirs takes the place of; withdrawn and offered again, the tile counts on', async ({ world, host }) => {
  const person = await offeredBy(world, 'gq-ahead-', 'en', { viewport: { width: 390, height: 844 }, touch: true });
  const { page } = person;
  host.seed({ ...host.files('main'), 'tiles/note-ahead/idea.json': '{ "version": 3 }\n' });
  const stage = await everyoneStage(page, person.entry);
  const name = stage.getByLabel('Name of the idea');
  await name.fill('note-ahead');
  await stage.getByTestId('everyone-consent').locator('input').check();
  const button = stage.getByRole('button', { name: 'Propose it for everyone' });
  await button.click();
  const newer = stage.getByTestId('gallery-newer');
  await expect(newer).toContainText('The gallery has version 3 of “note-ahead” already. Yours takes its place as version 4');
  await expect(newer).toContainText('Or give it another name.');
  await expect(stage).toContainText('It becomes version 4 there.');
  expect(await page.evaluate(() => document.querySelector('dialog.share-dialog')!.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'gallery-newer');
  // Another name is another tile.
  await name.fill('note-elsewhere');
  await expect(newer).toHaveCount(0);
  await name.fill('note-ahead');
  await button.click();
  await expect(stage.getByTestId('proposal')).toContainText('Version 4. Proposed for everyone');
  await shot(page, 'proposed-as-4');

  // It goes with the tile, which is offered again.
  const server = page.locator('dialog.share-dialog .copy-stage[data-stage="server"]');
  await expect(server).toContainText('Version 1. People here can take it.');
  await server.getByRole('button', { name: 'Withdraw' }).click();
  await server.getByRole('group', { name: 'Withdraw it?' }).getByRole('button', { name: 'Withdraw' }).click();
  await server.getByTestId('server-consent').getByRole('checkbox').check();
  await server.getByRole('button', { name: 'Offer it here' }).click();
  await expect(server).toContainText('Version 2. People here can take it.');
  expect((await person.call('GET', '/api/library/prepared/echo')).body.entry).toMatchObject({ id: person.entry, version: 2 });
});
