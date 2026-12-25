// Workspaces that sleep, the page's side, end to end: a hub
// with PROVISIONER_SOCKET and the stand-in provisioner (e2e/api/support/stand-in-provisioner.ts), whose
// inventory says that it starts and stops the account's workspace, and the fake runner with the token
// of the create that made it. A workspace is put to sleep the hub's own way, with no page of its
// account open: `hub admin sleep`, which the running hub picks up within 15 seconds; it asks the
// runner (the trigger `sleep`, which the fake runner says yes to) and writes a `stop`, which the
// stand-in carries out while the fake runner goes away as a stopped container's runner does. A page
// of the account then wakes it: a `start`, which the stand-in carries out when the test says, and the
// runner connects again.
//
// What the page shows meanwhile: the board at once, and "Waking your workspace…" in the bar, until
// the runner is there; a message and a job's start sent while it wakes say that they wait, and are
// carried out after the wake; a wake that failed is a problem in the notices, in one sentence with
// "Try again", which works with the keyboard, and a message that waited for it stays in the input with
// why; every other control whose request waits for the wake (a restore, a secret, a connection, a
// sign-in, a refresh) says so with the same word, and is carried out after it; and the account's
// switch for sleeping, in the Agents view
// (the workspace's entry, not Look), kept across a reload. In English and German, and at phone width.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, BrowserContextOptions, Locator, Page } from '@playwright/test';
import { test } from '../support/browser.ts';
import { StandInProvisioner, type StandInJob } from '../api/support/stand-in-provisioner.ts';
import { memoryManifest } from '../../rules/tile-kinds.ts';
import { FakeRunner, type AgentState, type FakeRunnerOptions, type Files } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { boardFiles, createAccount, expect, pinned, signIn } from '../support/server.ts';
import { G } from '../support/german.ts';
import { notedPage } from '../support/known-pages.ts';
import { boardHistory, noticeOf, openNotices, openSetting, tileMenuEntry } from '../support/menu.ts';
import { sideways } from '../support/page.ts';

const MEMORY = 1610612736;

const AGENT: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const PLAIN_HTML = (text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>${text}</p></body></html>`;

/**
 * The test board: a widget that declares a job, one with a refresh script
 * (weather, of boardFiles) and one with a connect script.
 */
function files(title = 'Sleepy board'): Files {
  return {
    ...boardFiles(1),
    'board.json': JSON.stringify({
      version: 1,
      title,
      pinned: [
        { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
        { widget: 'sync', x: 4, y: 0, w: 4, h: 2 },
        { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
        { widget: 'strava', x: 0, y: 2, w: 4, h: 2 },
      ],
    }),
    'widgets/sync/index.html': PLAIN_HTML('Runs'),
    'widgets/sync/widget.json': JSON.stringify({ version: 1, title: 'Sync', size: { w: 4, h: 2 }, jobs: { month: { command: './sync.mjs', title: 'Sync the last month', limit: '30m' } } }),
    'widgets/strava/index.html': PLAIN_HTML('Strava'),
    'widgets/strava/widget.json': JSON.stringify({ version: 1, title: 'Strava', size: { w: 4, h: 2 }, connect: { command: './connect.mjs', title: 'Connect Strava', secrets: ['STRAVA_REFRESH_TOKEN'] } }),
  };
}

interface Env {
  hub: ServerHub;
  stand: StandInProvisioner;
  stop(): Promise<void>;
}

let env: Env;

test.beforeAll(async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-sleep-'));
  const socket = path.join(folder, 'hub.sock');
  const { hub, stop } = await startServerHub({ PROVISIONER_SOCKET: socket });
  const stand = new StandInProvisioner(socket, hub.admin('provisioner-token'));
  expect(await stand.connect()).toBe(200);
  env = {
    hub,
    stand,
    stop: async () => {
      await stand.disconnect();
      await stop();
      fs.rmSync(folder, { recursive: true, force: true });
    },
  };
});

test.afterAll(async () => {
  await env?.stop();
});

const contexts: BrowserContext[] = [];
const runners: FakeRunner[] = [];

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) {
    await testInfo.attach('hub output', { body: env.hub.output(), contentType: 'text/plain' });
    await testInfo.attach('provisioner jobs', { body: JSON.stringify(env.stand.jobs.map((j) => ({ id: j.id, type: j.type, handle: j.handle })), null, 2), contentType: 'application/json' });
    await testInfo.attach('fake runners', { body: JSON.stringify(runners.map((r) => ({ received: r.received.map((t) => t.type), answered: r.answered })), null, 2), contentType: 'application/json' });
  }
  for (const runner of runners.splice(0)) await runner.disconnect();
  for (const context of contexts.splice(0)) await context.close();
});

/** What the provisioner's inventory says of each workspace: whether its container runs, and whether it may sleep. */
const workspaces = new Map<string, { running: boolean; sleep: boolean }>();

async function inventory(): Promise<void> {
  const list = [...workspaces].map(([handle, w]) => ({ handle, running: w.running, managed: true, memory: MEMORY, deleteAt: null, sleep: w.sleep }));
  const running = list.filter((w) => w.running).length;
  const res = await env.stand.inventory({ machine: 'main', workspaces: list, capacity: { maxWorkspaces: 8, workspaces: list.length, memoryBudget: '12g', memoryCommitted: running * MEMORY } });
  expect(res.status, res.text).toBe(200);
}

interface Person {
  handle: string;
  runner: FakeRunner;
  context: BrowserContext;
  /** A request with the person's session, as the shell makes it; answers the status. */
  api(method: string, path: string, data?: unknown): Promise<number>;
}

let count = 0;

/**
 * An account whose workspace the provisioner made (a create, carried out by the stand-in) and may put
 * to sleep, its runner connected with the create's token, Claude Code signed in and answering the
 * chat, its page in English. A browser context signed in as it, with no page open yet.
 */
async function person(browser: Browser, prefix: string, options: FakeRunnerOptions = {}, contextOptions: BrowserContextOptions = {}): Promise<Person> {
  count += 1;
  const handle = `${prefix}${count}`;
  const from = env.stand.jobs.length;
  await createAccount(env.hub, handle, 'Ada Example');
  const create = await env.stand.waitForJob((j) => j.type === 'create' && j.handle === handle, 4000, from);
  await env.stand.steps(create.id);
  expect((await env.stand.done(create.id, true, null, `made board-ws-${handle} on main`)).status).toBe(200);
  // Made with an image that runs with separate users, as jobs need.
  env.hub.admin('separate-users', handle, 'on');
  const runner = new FakeRunner(env.hub.url, create.token!, options);
  runners.push(runner);
  await runner.connect();
  await runner.commit('Initial board', files());
  await runner.reportAgents({ claude: AGENT });
  await runner.reportSecrets(true);
  workspaces.set(handle, { running: true, sleep: true });
  await inventory();
  const context = await browser.newContext({ baseURL: env.hub.url, ...contextOptions });
  contexts.push(context);
  await signIn(context, env.hub, handle);
  const api = async (method: string, path: string, data?: unknown) =>
    (await context.request.fetch(path, { method, headers: { origin: env.hub.url }, ...(data === undefined ? {} : { data }) })).status();
  expect(await api('PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
  expect(await api('PUT', '/api/me', { language: 'en' })).toBe(200);
  return { handle, runner, context, api };
}

/** The state `hub admin workspaces` lists for the account. */
function listed(handle: string): string {
  return env.hub.admin('workspaces').split('\n').find((line) => line.startsWith(`${handle} `)) ?? '';
}

/**
 * `hub admin sleep`, while no page of the account is open: the running hub looks within 15
 * seconds, the runner says yes to `sleep`, the stand-in carries out the stop while the runner goes away.
 */
async function putToSleep(person: Person): Promise<void> {
  const from = env.stand.jobs.length;
  const asked = env.hub.adminLater!('sleep', person.handle);
  const stop = await env.stand.waitForJob((j) => j.type === 'stop' && j.handle === person.handle, 25_000, from);
  expect(person.runner.received.filter((t) => t.type === 'sleep')).toHaveLength(1);
  expect((await env.stand.step(stop.id, 'accepted')).status).toBe(200);
  await person.runner.fallAsleep();
  expect((await env.stand.done(stop.id, true, null, 'stopped')).status).toBe(200);
  const run = await asked;
  expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(0);
  expect(run.stdout).toBe('asleep');
  workspaces.get(person.handle)!.running = false;
  expect(listed(person.handle)).toMatch(/^\S+\s+asleep\s/);
}

/** The `start` the hub writes for the account's workspace, from the `from`th job on. */
function nextStart(handle: string, from: number): Promise<StandInJob> {
  return env.stand.waitForJob((j) => j.type === 'start' && j.handle === handle, 10_000, from);
}

/** The stand-in carries out the start, and the runner connects again, as a started container's does. */
async function finishWake(person: Person, start: StandInJob): Promise<void> {
  expect((await env.stand.step(start.id, 'accepted')).status).toBe(200);
  expect((await env.stand.done(start.id, true, null, 'started')).status).toBe(200);
  await person.runner.wake();
  workspaces.get(person.handle)!.running = true;
}

/** Presses Tab until `target` has the focus: it is reachable with the keyboard. */
async function tabTo(page: Page, target: Locator, most = 80): Promise<void> {
  for (let i = 0; i < most; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`not reached with ${most} presses of Tab`);
}

/** The setting `item`, opened as a person does; `account`: what the button above it is called. A page loaded at a settings address opens the window by itself, and openSetting waits for that one. */
async function openMenu(page: Page, account: string, item: string): Promise<void> {
  await openSetting(page, item);
  await expect(page.locator('.account > button')).toHaveAccessibleName(account);
}

test('the board of a sleeping workspace opens at once and says that it is waking, in English and German, until its runner is there', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await person(browser, 'wake');
  await putToSleep(ada);

  const from = env.stand.jobs.length;
  const page = await ada.context.newPage();
  await page.goto('/');
  // The tiles come from what the hub holds, at once; the workspace wakes meanwhile.
  await expect(page.locator(pinned('echo'))).toBeVisible();
  await expect(page.locator(pinned('sync'))).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sleepy board' })).toBeVisible();
  const waking = page.locator('.ws-offline[data-sleep="waking"]');
  await expect(waking).toHaveText('Waking your workspace…');
  await expect(waking).toHaveAttribute('title', 'Your workspace was asleep and is waking now. The board works meanwhile; what needs your workspace waits for it.');
  await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');
  const start = await nextStart(ada.handle, from);
  expect(listed(ada.handle)).toMatch(/^\S+\s+waking\s.*woke for page/);

  // In German, the same place and manner; a page opened again does not wake it twice.
  expect(await ada.api('PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.reload();
  await expect(page.locator(pinned('echo'))).toBeVisible();
  await expect(waking).toHaveText('Dein Arbeitsbereich wird geweckt …');
  await expect(waking).toHaveAttribute('title', 'Dein Arbeitsbereich hat geschlafen und wird gerade geweckt. Das Board funktioniert inzwischen weiter; was ihn braucht, wartet auf ihn.');
  expect(env.stand.jobs.slice(from).filter((j) => j.type === 'start')).toHaveLength(1);

  // The provisioner starts it and its runner connects: the words go.
  await finishWake(ada, start);
  await expect(page.locator('.ws-offline')).toHaveCount(0);
  expect(listed(ada.handle)).toMatch(/^\S+\s+awake\s.*woke for page/);
});

test('the tile of what the assistant knows says that the workspace is starting, and asks it once it is there', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await person(browser, 'memory', { notes: { 'memory/board/emil.md': notedPage('emil00', 'Emil', 'person', 'Your son.', [{ text: 'Likes the slide by the lake.', ago: 1 }]) } });
  const board = files();
  await ada.runner.commit('Memory', {
    ...board,
    'board.json': JSON.stringify({ version: 1, title: 'Sleepy board', pinned: [{ widget: 'memory', x: 0, y: 0, w: 4, h: 4 }] }),
    'widgets/memory/widget.json': memoryManifest(),
  });
  await putToSleep(ada);

  const from = env.stand.jobs.length;
  const page = await ada.context.newPage();
  await page.goto('/');
  const rest = page.getByTestId('memory-rest');
  await expect(rest).toHaveText('Your workspace is starting.');
  const start = await nextStart(ada.handle, from);
  // At rest it only waits; opened, its request does.
  const asked = () => ada.runner.received.filter((trigger) => trigger.type.startsWith('notes-'));
  expect(asked()).toHaveLength(0);
  await rest.click();
  await expect(page.locator('.memory-empty')).toContainText('Waiting for your workspace…');
  await finishWake(ada, start);
  await expect(page.getByTestId('memory-picture').getByRole('button', { name: 'Emil, Person' })).toBeVisible();
  await page.goto('/');
  await expect(rest.locator('.memory-line')).toHaveText('Likes the slide by the lake.');
});

test('a message and a job started while the workspace wakes say beside themselves that they wait, and are carried out once its runner is there', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await person(browser, 'held', {
    async onRun(run, r) {
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Your list has three things on it.', error: null, commit: null }]);
    },
  });
  await putToSleep(ada);

  const from = env.stand.jobs.length;
  const page = await ada.context.newPage();
  await page.goto('/');
  await expect(page.locator('.ws-offline[data-sleep="waking"]')).toBeVisible();
  const start = await nextStart(ada.handle, from);

  // The message stays in the input's place, shown as sent and waiting.
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const input = page.getByLabel('Message to the assistant');
  await expect(input).toBeEnabled();
  await expect(panel.getByText('Your workspace is offline. Messages can be sent once it is running again.')).toHaveCount(0);
  await input.fill('What is on my list?');
  await input.press('Enter');
  const waiting = panel.getByTestId('chat-waiting-wake');
  await expect(waiting).toHaveText('Waiting for your workspace… Your message goes as soon as it is awake.');
  await expect(input).toHaveValue('What is on my list?');
  await expect(panel.locator('.chat-composer')).toHaveAttribute('data-waiting', '');
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveCount(0);

  // The job's button: started, and waiting.
  const tile = page.locator(pinned('sync'));
  await (await tileMenuEntry(tile, 'Jobs')).click();
  const list = page.getByRole('dialog', { name: 'Jobs of Sync' });
  const month = list.locator('[data-job="month"]').getByRole('button');
  await expect(month).toHaveText('Start');
  await month.click();
  await expect(month).toHaveText('Waiting for your workspace…');
  await expect(month).toHaveAttribute('data-waiting', '');
  await expect(month).toBeDisabled();
  await expect(list.getByTestId('job-waiting-wake')).toHaveText('Started: it runs as soon as your workspace is awake.');
  // Both are held by the hub: nothing has reached the workspace yet.
  expect(ada.runner.received.filter((t) => t.type === 'agent-run' || t.type === 'job-start')).toEqual([]);

  await finishWake(ada, start);
  expect(await ada.runner.waitForTrigger('agent-run')).toMatchObject({ mode: 'assistant', origin: 'chat', prompt: 'What is on my list?' });
  expect(await ada.runner.waitForTrigger('job-start')).toMatchObject({ widget: 'sync', job: 'month' });
  // In the conversation as always, with its answer; the input is free again.
  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble')).toHaveText('What is on my list?');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Your list has three things on it.');
  await expect(input).toHaveValue('');
  await expect(waiting).toHaveCount(0);
  await expect(panel.locator('.chat-composer')).not.toHaveAttribute('data-waiting', '');
  // The job runs, on its tile.
  await expect(list).toHaveCount(0);
  await expect(tile.getByTestId('tile-job')).toHaveAttribute('data-state', 'running');
  await expect(page.locator('.ws-offline')).toHaveCount(0);
  expect(ada.runner.received.filter((t) => t.type === 'agent-run')).toHaveLength(1);
  expect(ada.runner.received.filter((t) => t.type === 'job-start')).toHaveLength(1);
});

test('a wake that fails is a problem in the notices, in one sentence with "Try again", at phone width and in German, and trying again with the keyboard wakes it', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await person(browser, 'fail', {}, { viewport: { width: 390, height: 844 } });
  expect(await ada.api('PUT', '/api/me', { language: 'de' })).toBe(200);
  await putToSleep(ada);

  let from = env.stand.jobs.length;
  const page = await ada.context.newPage();
  await page.goto('/');
  await expect(page.locator(pinned('echo'))).toBeVisible();
  const waking = page.locator('.ws-offline[data-sleep="waking"]');
  // At phone width the words stay beside the spinner, and nothing scrolls sideways.
  await expect(waking).toHaveText('Dein Arbeitsbereich wird geweckt …');
  await expect(waking).toBeInViewport();
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // A message sent meanwhile waits for the wake.
  const first = await nextStart(ada.handle, from);
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const input = page.getByLabel('Nachricht an den Assistenten');
  await input.fill('Was steht heute an?');
  await input.press('Enter');
  await expect(panel.getByTestId('chat-waiting-wake')).toHaveText('Warte auf deinen Arbeitsbereich … Deine Nachricht geht los, sobald er wach ist.');
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // The provisioner cannot start it: the server's memory is full, and no other workspace can sleep.
  // The message did not go: its text stays in the input, with why.
  expect((await env.stand.step(first.id, 'accepted')).status).toBe(200);
  expect((await env.stand.done(first.id, false, 'memory_budget', 'the running workspaces fill the memory budget')).status).toBe(200);
  await expect(panel.locator('.chat-error')).toHaveText('Dein Arbeitsbereich konnte nicht geweckt werden, deshalb wurde deine Nachricht nicht gesendet. Versuch es gleich nochmal.');
  await expect(input).toHaveValue('Was steht heute an?');
  await expect(panel.getByTestId('chat-waiting-wake')).toHaveCount(0);
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveCount(0);
  expect(ada.runner.received.filter((t) => t.type === 'agent-run')).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // The bell shows a problem; the notices say it in one sentence, with "Try again".
  await expect(waking).toHaveCount(0);
  await expect(page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  const notice = noticeOf(await openNotices(page), 'wake-failed');
  await expect(notice.locator('.notice-title')).toHaveText(G('Your workspace could not be woken'));
  await expect(notice.locator('.notice-sentence')).toHaveText(G('The server is full at the moment.'));
  // The provisioner's words never reach the page.
  expect(await page.content()).not.toContain('memory budget');
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  const again = notice.getByRole('button', { name: G('Try again') });
  await expect(again).toBeInViewport();

  // "Try again" with the keyboard: a new start.
  from = env.stand.jobs.length;
  await tabTo(page, again);
  await page.keyboard.press('Enter');
  const second = await nextStart(ada.handle, from);
  await expect(notice).toHaveCount(0, { timeout: 10_000 });
  await expect(waking).toHaveText('Dein Arbeitsbereich wird geweckt …');

  // This one the provisioner could not start at all.
  expect((await env.stand.step(second.id, 'accepted')).status).toBe(200);
  expect((await env.stand.done(second.id, false, 'start_failed', 'docker start answered 1')).status).toBe(200);
  await expect(notice.locator('.notice-title')).toHaveText(G('Your workspace could not be woken'), { timeout: 10_000 });
  await expect(notice.locator('.notice-sentence')).toHaveCount(0);
  expect(await page.content()).not.toContain('docker start');
  expect(listed(ada.handle)).toMatch(/last wake failed \(start\)/);

  // Again, with the space bar: this time it starts, and the runner connects.
  from = env.stand.jobs.length;
  await tabTo(page, again);
  await page.keyboard.press(' ');
  const third = await nextStart(ada.handle, from);
  await expect(waking).toBeVisible();
  await finishWake(ada, third);
  await expect(notice).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('.ws-offline')).toHaveCount(0);
  expect(listed(ada.handle)).toMatch(/^\S+\s+awake\s/);
  expect(listed(ada.handle)).not.toMatch(/last wake failed/);
});

test('the account switches sleeping off in the Agents view, the workspace\'s entry, with the keyboard, and the choice is kept across a reload; Look holds no such switch', async ({ browser }) => {
  const ada = await person(browser, 'opt');
  // A workspace the provisioner does not start and stop: nothing about sleeping anywhere.
  workspaces.get(ada.handle)!.sleep = false;
  await inventory();
  const page = await ada.context.newPage();
  await page.goto('/');
  const settings = page.locator('dialog.settings-dialog');
  await openMenu(page, 'Account: Ada Example', 'Your AI');
  await expect(settings.getByTestId('sleep-choice')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  // It may sleep: the Agents view says what that means, with the account's switch, on by default; Look does not.
  workspaces.get(ada.handle)!.sleep = true;
  await inventory();
  await page.reload();
  await openMenu(page, 'Account: Ada Example', 'Look');
  await expect(settings.getByTestId('drawing-choice')).toBeVisible();
  await expect(settings.getByTestId('sleep-choice')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await openMenu(page, 'Account: Ada Example', 'Your AI');
  const choice = settings.getByTestId('sleep-choice');
  const toggle = choice.getByRole('checkbox', { name: 'Let your workspace sleep' });
  await expect(toggle).toBeChecked();
  await expect(choice.locator('.field-hint')).toHaveText(
    'Your workspace sleeps while nobody uses it, and wakes when you open your board or something is due, such as a routine. Waking takes a few seconds.',
  );
  await expect(toggle).toHaveAccessibleDescription(/^Your workspace sleeps while nobody uses it/);

  // Switched off with the keyboard.
  await tabTo(page, toggle);
  await page.keyboard.press(' ');
  await expect(toggle).not.toBeChecked();
  await expect(choice.locator('.field-hint')).toHaveText(
    'Your workspace stays awake all the time. Switched on, it sleeps while nobody uses it, and wakes when you open your board or something is due.',
  );
  await expect.poll(() => listed(ada.handle)).toMatch(/sleeping switched off by its account/);

  // Kept across a reload.
  await page.reload();
  await openMenu(page, 'Account: Ada Example', 'Your AI');
  const inAgents = page.getByRole('dialog', { name: 'Your AI' }).getByTestId('sleep-choice');
  await expect(inAgents.getByRole('checkbox', { name: 'Let your workspace sleep' })).not.toBeChecked();
  await expect(inAgents.locator('.field-hint')).toHaveText(/^Your workspace stays awake all the time\./);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  // In German, the same, still off.
  expect(await ada.api('PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.reload();
  await openMenu(page, 'Konto: Ada Example', 'Deine KI');
  const german = settings.getByTestId('sleep-choice');
  await expect(german.getByRole('heading', { name: 'Schlafen' })).toBeVisible();
  const schalter = german.getByRole('checkbox', { name: 'Arbeitsbereich schlafen lassen' });
  await expect(schalter).not.toBeChecked();
  await expect(german.locator('.field-hint')).toHaveText(
    'Dein Arbeitsbereich bleibt die ganze Zeit wach. Eingeschaltet schläft er, solange ihn niemand nutzt, und wacht auf, wenn du dein Board öffnest oder etwas ansteht.',
  );
  // On again.
  await schalter.check();
  await expect(schalter).toBeChecked();
  await expect.poll(() => listed(ada.handle)).not.toMatch(/sleeping switched off/);
  await settings.getByRole('button', { name: 'Schließen', exact: true }).click();
  await page.reload();
  await openMenu(page, 'Konto: Ada Example', 'Deine KI');
  await expect(page.getByRole('dialog', { name: 'Deine KI' }).getByRole('checkbox', { name: 'Arbeitsbereich schlafen lassen' })).toBeChecked();
});

test('a restore, a secret and a connection started while the workspace wakes say beside themselves that they wait, the connection with the keyboard, and are carried out once its runner is there', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await person(browser, 'conn', {
    async onConnect(connect, r) {
      await r.connectStep(connect.id, { step: 'done', ok: true, message: 'Connected.' });
    },
  });
  const first = ada.runner.head!;
  await ada.runner.commit('Rename the board', files('Sleepy board, renamed'));
  await putToSleep(ada);

  const from = env.stand.jobs.length;
  const page = await ada.context.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sleepy board, renamed' })).toBeVisible();
  await expect(page.locator('.ws-offline[data-sleep="waking"]')).toBeVisible();
  const start = await nextStart(ada.handle, from);

  // The board's restore: its button says that it waits.
  const history = await boardHistory(page);
  const older = history.locator(`[data-sha="${first.sha}"]`);
  await older.getByRole('button', { name: 'Restore' }).click();
  const restoring = older.locator('.commit-confirm-actions .button-primary');
  await expect(restoring).toHaveText('Restore this version');
  await restoring.click();
  await expect(restoring).toHaveText('Waiting for your workspace…');
  await expect(restoring).toHaveAttribute('data-waiting', '');

  // A secret: the settings say that the workspace wakes, and the value waits for the runner that will
  // take it, since it is encrypted for that runner's key.
  await openMenu(page, 'Account: Ada Example', 'Secrets');
  const settings = page.locator('dialog.settings-dialog');
  await expect(settings.getByTestId('secrets-notice')).toHaveText(
    'Your workspace is waking. The list shows what it last reported; what you set or delete now waits for it a moment.',
  );
  await settings.getByRole('button', { name: 'Add a secret' }).click();
  await settings.getByLabel('Name', { exact: true }).fill('STRAVA_CLIENT_ID');
  await settings.getByLabel('Value', { exact: true }).fill('TEST-ONLY-woken-value');
  const add = settings.locator('.secret-add-actions .button-primary');
  await add.click();
  await expect(add).toHaveText('Waiting for your workspace…');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(settings).toHaveCount(0);

  // The connection, with the keyboard: its dialog says that it waits.
  // Tab to the tile's three dots, Enter, then Tab to "More…", Enter, and Tab to its Connect entry.
  await tabTo(page, page.locator(pinned('strava')).getByRole('button', { name: 'More for Strava' }));
  await page.keyboard.press('Enter');
  for (const name of ['More…', 'Connect Strava']) {
    const entry = page.getByRole('menuitem', { name });
    for (let i = 0; i < 12 && !(await entry.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    await expect(entry).toBeFocused();
    await page.keyboard.press('Enter');
  }
  const dialog = page.getByRole('dialog', { name: 'Connect Strava' });
  await expect(dialog.locator('.signin-waiting')).toHaveText('Waiting for your workspace…');
  // Nothing reached the workspace yet.
  expect(ada.runner.received.filter((t) => ['restore', 'connect-start', 'secret-set'].includes(t.type))).toEqual([]);

  await finishWake(ada, start);
  expect(await ada.runner.waitForTrigger('restore')).toMatchObject({ sha: first.sha });
  expect(await ada.runner.waitForTrigger('connect-start')).toMatchObject({ widget: 'strava' });
  await ada.runner.waitForTrigger('secret-set');
  // The value reached the woken runner, encrypted for its new key.
  await expect.poll(() => ada.runner.secrets.get('STRAVA_CLIENT_ID')?.value).toBe('TEST-ONLY-woken-value');
  await expect(dialog.getByText('“Strava” is connected')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  // The board is the version restored.
  await expect(page.getByRole('heading', { name: 'Sleepy board', exact: true })).toBeVisible();
  await expect(page.locator('.ws-offline')).toHaveCount(0);
});

test('a sign-in and a refresh started while the workspace wakes say in German that they wait, and start once its runner is there', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await person(browser, 'login', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'WAKE-1234' });
    },
  });
  await ada.runner.reportAgents({ claude: AGENT, codex: { ...AGENT, version: '0.172.0', signedIn: false, method: null } });
  expect(await ada.api('PUT', '/api/me', { language: 'de' })).toBe(200);
  await putToSleep(ada);

  const from = env.stand.jobs.length;
  const page = await ada.context.newPage();
  await page.goto('/');
  await expect(page.locator('.ws-offline[data-sleep="waking"]')).toBeVisible();
  const start = await nextStart(ada.handle, from);

  // The tile's refresh: its words say that it waits.
  const weather = page.locator(pinned('weather'));
  await (await tileMenuEntry(weather, 'Aktualisierungsskript jetzt ausführen')).click();
  await expect(weather.locator('.tile-refresh-label')).toHaveText('Warte auf deinen Arbeitsbereich …');
  await expect(weather.locator('.tile-refresh')).toHaveAttribute('data-waiting', '');

  // The sign-in: the Agents view says that the workspace wakes, and the sign-in's dialog that it waits.
  await openMenu(page, 'Konto: Ada Example', 'Deine KI');
  const agents = page.getByRole('dialog', { name: 'Deine KI' });
  await expect(agents.getByText('Dein Arbeitsbereich wird geweckt. Was du hier startest, wartet einen Moment auf ihn.')).toBeVisible();
  await agents.locator('[data-agent="codex"]').getByRole('button', { name: 'Verbinden' }).click();
  const signin = page.getByRole('dialog', { name: 'Bei Codex anmelden' });
  await signin.getByRole('button', { name: 'Anmeldung starten' }).click();
  await expect(signin.locator('.signin-waiting')).toHaveText('Warte auf deinen Arbeitsbereich …');
  expect(ada.runner.received.filter((t) => t.type === 'login-start' || t.type === 'refresh')).toEqual([]);

  await finishWake(ada, start);
  expect(await ada.runner.waitForTrigger('login-start')).toMatchObject({ agent: 'codex' });
  expect(await ada.runner.waitForTrigger('refresh')).toMatchObject({ widget: 'weather' });
  await expect(signin.getByLabel('Code zum Eingeben')).toHaveText('WAKE-1234');
  await expect(weather.locator('.tile-refresh')).not.toHaveAttribute('data-waiting', '');
  await expect(page.locator('.ws-offline')).toHaveCount(0);
});

test('a sleeping workspace that the provisioner no longer starts is a problem in the notices after the wake\'s 60 seconds, with "Try again"', async ({ browser }) => {
  test.setTimeout(150_000);
  const ada = await person(browser, 'gone');
  await putToSleep(ada);
  // The administrator said forbid-sleep: the provisioner no longer starts it.
  workspaces.get(ada.handle)!.sleep = false;
  await inventory();

  const from = env.stand.jobs.length;
  const page = await ada.context.newPage();
  await page.goto('/');
  await expect(page.locator(pinned('echo'))).toBeVisible();
  const waking = page.locator('.ws-offline[data-sleep="waking"]');
  await expect(waking).toHaveText('Waking your workspace…');
  // Not "Waking…" without end: after the wake's 60 seconds, a problem in the notices with "Try again".
  await expect(page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem', { timeout: 80_000 });
  await expect(waking).toHaveCount(0);
  const notice = noticeOf(await openNotices(page), 'wake-failed');
  await expect(notice.locator('.notice-title')).toHaveText('Your workspace could not be woken');
  expect(env.stand.jobs.slice(from).filter((j) => j.type === 'start')).toEqual([]);
  expect(listed(ada.handle)).toMatch(/last wake failed \(start\)/);

  // Allowed again: "Try again" wakes it.
  workspaces.get(ada.handle)!.sleep = true;
  await inventory();
  await notice.getByRole('button', { name: 'Try again' }).click();
  const start = await nextStart(ada.handle, from);
  await expect(notice).toHaveCount(0, { timeout: 10_000 });
  await expect(waking).toBeVisible();
  await finishWake(ada, start);
  await expect(page.locator('.ws-offline')).toHaveCount(0);
});

test('sharing a widget that asks the database says, in English and German, that people who see it can roughly tell when the workspace was last awake, and for a query with parameters that they can tell when it is awake; a widget without a query, or a workspace that does not sleep, says nothing of it', async ({ browser }) => {
  const ada = await person(browser, 'tells');
  const board = files();
  const layout = JSON.parse(board['board.json']!) as { pinned: unknown[] };
  await ada.runner.commit('A widget that asks the database', {
    ...board,
    'board.json': JSON.stringify({ ...layout, pinned: [...layout.pinned, { widget: 'numbers', x: 4, y: 2, w: 4, h: 2 }, { widget: 'lookup', x: 8, y: 2, w: 4, h: 2 }] }),
    'widgets/numbers/index.html': PLAIN_HTML('Numbers'),
    'widgets/numbers/widget.json': JSON.stringify({ version: 1, title: 'Numbers', size: { w: 4, h: 2 }, queries: { last: { sql: 'select 1 as n', params: [] } } }),
    // A query that takes a parameter: a viewer can ask what nobody asked before, which nothing stored hides.
    'widgets/lookup/index.html': PLAIN_HTML('Lookup'),
    'widgets/lookup/widget.json': JSON.stringify({ version: 1, title: 'Lookup', size: { w: 4, h: 2 }, queries: { day: { sql: 'select $1::date as day', params: ['date'] } } }),
  });
  const page = await ada.context.newPage();
  await page.goto('/');
  const share = async (widget: string, title: string, entry = 'Share') => {
    await (await tileMenuEntry(page.locator(pinned(widget)), entry)).click();
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    return dialog;
  };
  let dialog = await share('numbers', 'Share “Numbers”');
  await expect(dialog.getByTestId('share-awake-hint')).toHaveText('This tile asks your workspace’s database, so people who see it can roughly tell when your workspace was last awake.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  dialog = await share('lookup', 'Share “Lookup”');
  await expect(dialog.getByTestId('share-awake-hint')).toHaveText('This tile asks your workspace’s database with values that people who see it can choose, so they can tell when your workspace is awake.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  dialog = await share('echo', 'Share “Echo”');
  await expect(dialog.getByRole('heading', { name: 'Anyone with the link' })).toBeVisible();
  await expect(dialog.getByTestId('share-awake-hint')).toHaveCount(0);
  await page.keyboard.press('Escape');

  expect(await ada.api('PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.reload();
  dialog = await share('numbers', '„Numbers“ teilen', 'Teilen');
  await expect(dialog.getByTestId('share-awake-hint')).toHaveText('Diese Kachel fragt die Datenbank deines Arbeitsbereichs ab, darum können alle, die sie sehen, ungefähr erkennen, wann dein Arbeitsbereich zuletzt wach war.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  dialog = await share('lookup', '„Lookup“ teilen', 'Teilen');
  await expect(dialog.getByTestId('share-awake-hint')).toHaveText('Diese Kachel fragt die Datenbank deines Arbeitsbereichs mit Werten ab, die alle wählen können, die sie sehen, darum können sie erkennen, wann dein Arbeitsbereich wach ist.');
  await page.keyboard.press('Escape');

  // A workspace the provisioner does not start and stop: its answers say nothing of it, and the dialog neither.
  workspaces.get(ada.handle)!.sleep = false;
  await inventory();
  await page.reload();
  dialog = await share('numbers', '„Numbers“ teilen', 'Teilen');
  await expect(dialog.getByRole('heading', { name: 'Alle mit dem Link' })).toBeVisible();
  await expect(dialog.getByTestId('share-awake-hint')).toHaveCount(0);
});
