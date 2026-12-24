// The real runner against the real hub, end to end. Opt-in,
// because it needs the runner built: `pnpm build && pnpm runner:build`, then
//
//   E2E_REAL_RUNNER=1 pnpm exec playwright test -c e2e/playwright.config.ts real-runner
//
// The runner runs as a plain process, without Docker (BOARD_UNSEPARATED_FOR_TESTS: only tests start
// a runner so), with the runner's fake agent CLIs
// (runner/test/fixtures/fake-cli) first on its PATH: never a real `claude`, `codex`, `agent` or
// `agy`. The browser drives a device-code sign-in, a pasted-code sign-in and a chat message; and the
// sign-in's time limit as the two really exchange it: "Stay signed in", Extend, Pause and Resume,
// a restart of the runner, "Sign out now", and an end that passed while the hub was out of reach.
// A widget's history from git, the restore of one widget, and a removed widget brought back.
// The download of one's tiles, made from the workspace's newest commit.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { readZip } from '../../hub/test/read-zip.ts';
import { ROOT, type ServerHub } from '../support/hub.ts';
import { apiCall, createAccount, expect, signIn, test, uniqueHandle } from '../support/server.ts';
import { boardHistory, openSetting, tileMenuEntry, workspaceOffline } from '../support/menu.ts';

const RUNNER = path.join(ROOT, 'runner', 'dist', 'main.js');
const FAKE_CLI = path.join(ROOT, 'runner', 'test', 'fixtures', 'fake-cli');
/** The code the fake `claude` expects after its sign-in; a made-up value. */
const FAKE_CODE = 'fake-code#fake-state';

test.skip(!process.env.E2E_REAL_RUNNER, 'set E2E_REAL_RUNNER=1 to run the real runner against the hub');

let runner: ChildProcess | null = null;
let runnerLog = '';
let temp = '';
/** Runner processes of the time-limit test, which starts and stops several in turn. */
const runners = new Set<ChildProcess>();

/** Ends a runner process the way the container would: SIGTERM, then SIGKILL after 5 seconds. */
async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(timer);
}

test.afterEach(async () => {
  if (runner) await stopProcess(runner);
  runner = null;
  for (const child of runners) await stopProcess(child);
  runners.clear();
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
});

async function openAgents(page: Page) {
  await openSetting(page, 'Your AI');
  return page.getByRole('dialog', { name: 'Your AI' });
}

test('the real runner: a device-code sign-in, a pasted-code sign-in and a chat message', async ({ browser, server }) => {
  test.setTimeout(120_000);
  expect(fs.existsSync(RUNNER), 'build the runner first: pnpm runner:build').toBe(true);
  const handle = uniqueHandle('real');
  await createAccount(server, handle, 'Real Runner');
  const token = server.admin('workspace-token', handle);

  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-real-runner-'));
  const home = path.join(temp, 'home');
  const workspace = path.join(temp, 'workspace');
  fs.mkdirSync(home);
  fs.mkdirSync(workspace);
  runner = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', RUNNER], {
    cwd: temp,
    env: {
      PATH: `${FAKE_CLI}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`,
      HOME: home,
      BOARD_HUB_URL: server.url,
      BOARD_TOKEN: token,
      WORKSPACE_DIR: workspace,
      GIT_CONFIG_NOSYSTEM: '1',
      // A runner outside the workspace image starts only for tests.
      BOARD_UNSEPARATED_FOR_TESTS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  runner.stdout?.on('data', (chunk: Buffer) => (runnerLog += chunk.toString()));
  runner.stderr?.on('data', (chunk: Buffer) => (runnerLog += chunk.toString()));

  const context = await browser.newContext({ baseURL: server.url });
  await signIn(context, server, handle);
  const page = await context.newPage();
  try {
    await page.goto('/');
    // The runner connects, uploads the template board and reports its agents.
    await workspaceOffline(page, false, 30_000);
    const agents = await openAgents(page);
    const claude = agents.locator('[data-agent="claude"]');
    const codex = agents.locator('[data-agent="codex"]');
    await expect(claude).toContainText('Not signed in', { timeout: 30_000 });
    await expect(codex).toContainText('Not signed in');

    // A device-code sign-in: the user enters the code on the vendor's site; here the fake CLI
    // learns that from a file in its home folder.
    await codex.getByRole('button', { name: 'Connect' }).click();
    const codexDialog = page.getByRole('dialog', { name: 'Sign in to Codex' });
    // First how long it stays signed in: the default, always.
    await codexDialog.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(codexDialog.getByTestId('signin-host')).toHaveText('auth.openai.com', { timeout: 30_000 });
    await expect(codexDialog.getByLabel('Code to enter')).toHaveText('FAKE-12345');
    await expect(codexDialog.getByRole('link', { name: 'Open auth.openai.com' })).toHaveAttribute('rel', /noopener/);
    fs.writeFileSync(path.join(home, '.fake-agents', 'approved'), '');
    await expect(codexDialog.getByText('Signed in to Codex', { exact: true })).toBeVisible({ timeout: 30_000 });
    await codexDialog.getByRole('button', { name: 'Done' }).click();
    await expect(codex).toContainText('Signed in', { timeout: 30_000 });

    // A pasted-code sign-in: the page encrypts the code, the runner decrypts it and types it.
    await claude.getByRole('button', { name: 'Connect' }).click();
    const claudeDialog = page.getByRole('dialog', { name: 'Sign in to Claude Code' });
    await claudeDialog.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(claudeDialog.getByTestId('signin-host')).toHaveText('claude.com', { timeout: 30_000 });
    const field = claudeDialog.getByLabel('Code from claude.com');
    await expect(field).toBeEnabled({ timeout: 30_000 });
    await field.fill('not-the-right-code');
    await claudeDialog.getByRole('button', { name: 'Continue' }).click();
    // The fake CLI refuses a wrong code and exits; the sign-in ends and can be started again.
    await expect(claudeDialog.getByText('The sign-in did not finish', { exact: true })).toBeVisible({ timeout: 30_000 });
    await claudeDialog.getByRole('button', { name: 'Try again' }).click();
    await claudeDialog.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(field).toBeEnabled({ timeout: 30_000 });
    await field.fill(FAKE_CODE);
    await claudeDialog.getByRole('button', { name: 'Continue' }).click();
    await expect(claudeDialog.getByText('Signed in to Claude Code', { exact: true })).toBeVisible({ timeout: 30_000 });
    await claudeDialog.getByRole('button', { name: 'Done' }).click();
    await expect(claude).toContainText('Signed in', { timeout: 30_000 });
    // Nothing of the account reaches the page: the fake CLI prints an email address in its status.
    expect(await (await page.request.get('/api/agents')).text()).not.toContain('@example.invalid');
    await claude.getByRole('radio', { name: 'Chat' }).check();
    await agents.getByRole('button', { name: 'Done' }).click();

    // A chat message to the builder: the fake agent edits a file, the answer streams in, and the
    // runner commits.
    await page.getByRole('button', { name: 'Chat' }).click();
    const panel = page.getByRole('complementary', { name: 'Chat' });
    await panel.getByRole('tab', { name: 'Builder' }).click();
    const input = page.getByLabel('Message to the builder');
    await input.fill('Add a note [fake:edit widgets/notes/index.html] [fake:slow]');
    await input.press('Enter');
    await expect(panel.locator('.chat-live')).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText(
      'Done: Add a note [fake:edit widgets/notes/index.html] [fake:slow].',
      { timeout: 60_000 },
    );
    await expect(panel.locator('.chat-live')).toHaveCount(0);
    await expect
      .poll(async () => ((await (await page.request.get('/api/history')).json()) as { commits: { message: string }[] }).commits[0]?.message, {
        timeout: 30_000,
      })
      .toMatch(/^Add a note/);
  } finally {
    await test.info().attach('runner.log', { body: runnerLog, contentType: 'text/plain' });
    if (process.env.E2E_RUNNER_LOG) fs.writeFileSync(process.env.E2E_RUNNER_LOG, runnerLog);
    await context.close();
  }
  // The made-up code never shows in either log.
  expect(runnerLog).not.toContain(FAKE_CODE);
  expect(server.output()).not.toContain(FAKE_CODE);
});

// --- a widget's own history, with git -------------------------------------------------

test('the real runner: a widget\'s history from git, the restore of one widget, and a removed widget brought back', async ({ browser, server }) => {
  test.setTimeout(120_000);
  expect(fs.existsSync(RUNNER), 'build the runner first: pnpm runner:build').toBe(true);
  const handle = uniqueHandle('hist');
  await createAccount(server, handle, 'Real Runner');
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-real-history-'));
  const ws: Workspace = { home: path.join(temp, 'home'), dir: path.join(temp, 'workspace'), token: server.admin('workspace-token', handle), log: '' };
  fs.mkdirSync(ws.home);
  fs.mkdirSync(ws.dir);
  startRunner(ws, server.url);
  // What an agent's commands do in the workspace: plain git, with an identity of their own.
  const agentGit = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', ...args], {
      cwd: ws.dir,
      env: { PATH: process.env.PATH ?? '', HOME: ws.home, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    }).trim();
  const versions = async (page: Page, name: string) => {
    const res = await page.request.get(`/api/widgets/${name}/history`);
    return res.ok() ? ((await res.json()) as { commits: { sha: string; message: string }[] }).commits : [];
  };

  const context = await browser.newContext({ baseURL: server.url });
  await signIn(context, server, handle);
  const page = await context.newPage();
  try {
    await page.goto('/');
    await workspaceOffline(page, false, 30_000);
    // The board starts empty; an agent adds the template's two reference tiles.
    await addExamples(ws, agentGit);
    await expect.poll(async () => (await versions(page, 'todo')).length, { timeout: 30_000 }).toBe(1);
    const initial = agentGit('rev-parse', 'HEAD');

    // An agent changes the to-do widget and commits; then the runner reports its second version.
    const todo = path.join(ws.dir, 'widgets/todo/index.html');
    fs.writeFileSync(todo, '<!doctype html><p>Changed by the agent</p>');
    agentGit('commit', '-qam', 'Change the to-do list');
    await expect.poll(async () => (await versions(page, 'todo')).map((c) => c.message), { timeout: 30_000 }).toEqual(['Change the to-do list', ADDED]);

    // From the tile's menu: the older version, restored after asking.
    await (await tileMenuEntry(page.locator(`[data-zone="pinned"][data-widget="todo"]`), 'History')).click();
    const dialog = page.getByRole('dialog', { name: 'History of “Todo”' });
    await expect(dialog.locator('.commit-message')).toHaveText(['Change the to-do list', ADDED]);
    const oldest = dialog.locator(`[data-sha="${initial}"]`);
    await oldest.hover();
    await oldest.getByRole('button', { name: /^Restore the version from/ }).click();
    await oldest.getByRole('button', { name: 'Restore this version' }).click();
    await expect(dialog.locator('[data-current] .commit-message')).toHaveText(/^Back to the version of /, { timeout: 30_000 });
    // One commit, in which only that folder changed, back to the first version.
    expect(agentGit('log', '-1', '--format=%s')).toMatch(/^Restore Todo from /);
    expect(agentGit('diff', '--name-only', 'HEAD~1', 'HEAD')).toBe('widgets/todo/index.html');
    expect(agentGit('diff', initial, 'HEAD', '--', 'widgets/todo')).toBe('');
    expect(agentGit('status', '--porcelain')).toBe('');
    await dialog.getByRole('button', { name: 'Done' }).click();

    // An agent removes the weather widget, its tile and folder; the board's history brings it back.
    const board = JSON.parse(fs.readFileSync(path.join(ws.dir, 'board.json'), 'utf8')) as { pinned: { widget: string }[] };
    fs.writeFileSync(path.join(ws.dir, 'board.json'), JSON.stringify({ ...board, pinned: board.pinned.filter((t) => t.widget !== 'weather') }, null, 2));
    agentGit('rm', '-rq', 'widgets/weather');
    agentGit('commit', '-qam', 'Remove the weather');
    const removal = agentGit('rev-parse', 'HEAD');
    await expect(page.locator('[data-zone="pinned"][data-widget="weather"]')).toHaveCount(0, { timeout: 30_000 });
    const panel = await boardHistory(page);
    await expect(panel.locator(`[data-sha="${removal}"] [data-testid="commit-widgets"]`)).toHaveText('Changed: Weather', { timeout: 30_000 });
    await panel.getByRole('button', { name: 'Bring back “Weather”' }).click();
    await expect(panel.getByText('“Weather” is back on your board.')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-zone="pinned"][data-widget="weather"]')).toBeVisible({ timeout: 30_000 });
    expect(agentGit('diff', `${removal}~1`, 'HEAD', '--', 'widgets/weather')).toBe('');
    expect(fs.statSync(path.join(ws.dir, 'widgets/weather/refresh.mjs')).mode & 0o111).not.toBe(0);
    const placed = (JSON.parse(fs.readFileSync(path.join(ws.dir, 'board.json'), 'utf8')) as { pinned: { widget: string }[] }).pinned.find((t) => t.widget === 'weather');
    expect(placed).toEqual({ widget: 'weather', x: 3, y: 0, w: 4, h: 3 });
  } finally {
    await test.info().attach('runner.log', { body: ws.log, contentType: 'text/plain' });
    if (process.env.E2E_RUNNER_LOG) fs.writeFileSync(process.env.E2E_RUNNER_LOG, ws.log);
    await context.close();
  }
});

// --- the time limit between the real runner and the real hub -------------------------

/** A port nobody listens on: a hub that cannot be reached. */
function deadPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

test('the real runner gives the files of its newest commit for the download of one’s tiles', async ({ browser, server }) => {
  test.setTimeout(120_000);
  expect(fs.existsSync(RUNNER), 'build the runner first: pnpm runner:build').toBe(true);
  const handle = uniqueHandle('exp');
  await createAccount(server, handle, 'Real Runner');
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-real-export-'));
  const ws: Workspace = { home: path.join(temp, 'home'), dir: path.join(temp, 'workspace'), token: server.admin('workspace-token', handle), log: '' };
  fs.mkdirSync(ws.home);
  fs.mkdirSync(ws.dir);
  startRunner(ws, server.url);
  const agentGit = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', ...args], {
      cwd: ws.dir,
      env: { PATH: process.env.PATH ?? '', HOME: ws.home, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    }).trim();
  const context = await browser.newContext({ baseURL: server.url });
  await signIn(context, server, handle);
  const page = await context.newPage();
  try {
    await page.goto('/');
    await workspaceOffline(page, false, 30_000);
    await addExamples(ws, agentGit);
    // An agent adds a helper beside the weather's script, and a file with a name that starts with a dot.
    fs.writeFileSync(path.join(ws.dir, 'widgets/weather/helper.mjs'), 'export const helper = 1;\n');
    fs.writeFileSync(path.join(ws.dir, 'widgets/weather/.env'), 'NOT=exported\n');
    agentGit('add', '-A');
    agentGit('commit', '-qm', 'Add a helper');
    // A change that is not committed is not in it.
    fs.writeFileSync(path.join(ws.dir, 'widgets/weather/draft.txt'), 'not committed\n');

    // A workspace that was never there is not told of as offline: the runner may still be connecting.
    const download = () => page.request.post('/api/me/export', { headers: { origin: server.url }, data: {} });
    let res = await download();
    await expect.poll(async () => (res.ok() ? 200 : (res = await download()).status()), { timeout: 30_000 }).toBe(200);
    expect(res.headers()['x-export-from']).toBe('workspace');
    const top = /filename="([^"]+)\.zip"/.exec(res.headers()['content-disposition'] ?? '')![1]!;
    const entries = readZip(new Uint8Array(await res.body()));
    const inZip = new Map(entries.map((e) => [e.path.slice(top.length + 1), e]));
    // File by file, what git holds at HEAD in the board's files and the tiles' folders, but names with a dot.
    const tracked = agentGit('ls-tree', '-r', '--name-only', 'HEAD')
      .split('\n')
      .filter((p) => (p === 'board.json' || p === 'theme.json' || /^widgets\/[^/]+\/.+/.test(p)) && !p.split('/').some((part) => part.startsWith('.')));
    expect([...inZip.keys()].filter((p) => p !== 'README.txt' && !p.startsWith('data/')).sort()).toEqual(tracked.sort());
    const atHead = (rel: string) => execFileSync('git', ['show', `HEAD:${rel}`], { cwd: ws.dir, env: { PATH: process.env.PATH ?? '', HOME: ws.home, GIT_CONFIG_NOSYSTEM: '1' } });
    for (const p of tracked) expect(Buffer.from(inZip.get(p)!.bytes).equals(atHead(p)), p).toBe(true);
    expect(inZip.get('widgets/weather/refresh.mjs')!.mode).toBe(0o100755);
    expect(inZip.has('widgets/weather/draft.txt')).toBe(false);
    expect(inZip.has('widgets/weather/.env')).toBe(false);
  } finally {
    await context.close();
  }
});

/** The commit in which an agent puts the template's reference tiles on the board. */
const ADDED = 'Add the to-do list and the weather';

/**
 * What a builder does with the template's reference tiles (examples/todo and examples/weather):
 * copies them as widgets of the board, pins them and commits. The template's board starts empty.
 */
async function addExamples(ws: Workspace, agentGit: (...args: string[]) => string): Promise<void> {
  // The runner may report the workspace before it has made its first commit.
  await expect.poll(() => fs.existsSync(path.join(ws.dir, 'examples', 'todo', 'widget.json')) && fs.existsSync(path.join(ws.dir, 'board.json')), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => { try { return agentGit('log', '-1', '--format=%s'); } catch { return ''; } }, { timeout: 30_000 }).not.toBe('');
  for (const name of ['todo', 'weather']) fs.cpSync(path.join(ws.dir, 'examples', name), path.join(ws.dir, 'widgets', name), { recursive: true });
  const board = JSON.parse(fs.readFileSync(path.join(ws.dir, 'board.json'), 'utf8')) as Record<string, unknown>;
  const pinned = [{ widget: 'todo', x: 0, y: 0, w: 3, h: 3 }, { widget: 'weather', x: 3, y: 0, w: 4, h: 3 }];
  fs.writeFileSync(path.join(ws.dir, 'board.json'), `${JSON.stringify({ ...board, pinned }, null, 2)}\n`);
  agentGit('add', '-A');
  agentGit('commit', '-qm', ADDED);
}

interface Workspace {
  home: string;
  dir: string;
  token: string;
  log: string;
}

/** Starts the real runner for `ws` against `hubUrl`; its output is added to the workspace's log. */
function startRunner(ws: Workspace, hubUrl: string): ChildProcess {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', RUNNER], {
    cwd: temp,
    env: {
      PATH: `${FAKE_CLI}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`,
      HOME: ws.home,
      BOARD_HUB_URL: hubUrl,
      BOARD_TOKEN: ws.token,
      WORKSPACE_DIR: ws.dir,
      GIT_CONFIG_NOSYSTEM: '1',
      BOARD_UNSEPARATED_FOR_TESTS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  ws.log += `\n--- runner started against ${hubUrl}\n`;
  child.stdout?.on('data', (chunk: Buffer) => (ws.log += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (ws.log += chunk.toString()));
  runners.add(child);
  return child;
}

type RecordEntry = { staySignedIn?: unknown; signedInUntil?: string | null; paused?: boolean; pausedUntil?: string | null; unknown?: unknown };

/** The runner's own record, `<home>/.board/agent-access.json`. */
const recordFile = (ws: Workspace) => path.join(ws.home, '.board', 'agent-access.json');
function record(ws: Workspace): { agents: Record<string, RecordEntry> } | null {
  try {
    return JSON.parse(fs.readFileSync(recordFile(ws), 'utf8')) as { agents: Record<string, RecordEntry> };
  } catch {
    return null;
  }
}
const claudeRecord = (ws: Workspace) => record(ws)?.agents.claude ?? null;

/** The stand-in CLIs' own files: every sign-out call, every run started, and the login itself. */
const fakeDir = (ws: Workspace) => path.join(ws.home, '.fake-agents');
const signOuts = (ws: Workspace) => (fs.existsSync(path.join(fakeDir(ws), 'logouts.log')) ? fs.readFileSync(path.join(fakeDir(ws), 'logouts.log'), 'utf8').split('\n').filter((l) => l === 'claude').length : 0);
const runsStarted = (ws: Workspace) => (fs.existsSync(fakeDir(ws)) ? fs.readdirSync(fakeDir(ws)).filter((f) => /^argv-.*\.json$/.test(f)).length : 0);
const claudeLoggedIn = (ws: Workspace) => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(fakeDir(ws), 'claude.json'), 'utf8')) as { signedIn?: boolean }).signedIn === true;
  } catch {
    return false;
  }
};

/** What the hub tells the page, and what it tells the runner, about Claude Code. */
async function hubAccess(page: Page) {
  const body = (await (await page.request.get('/api/agents')).json()) as { agents: { claude?: { signedIn: boolean | null; access: { staySignedIn: unknown; signedInUntil: string | null; paused: boolean } } } };
  return body.agents.claude;
}
async function runnerView(server: ServerHub, ws: Workspace) {
  const res = await fetch(`${server.url}/api/workspace/agent-access`, { headers: { authorization: `Bearer ${ws.token}` } });
  return ((await res.json()) as { agents: Record<string, RecordEntry> }).agents.claude;
}

/** A chat message sent as the page sends it: its status and error code. */
async function postMessage(page: Page, server: ServerHub, text: string): Promise<{ status: number; code: string | null }> {
  const res = await page.request.fetch('/api/chat/messages', { method: 'POST', headers: { origin: server.url }, data: { text } });
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
  return { status: res.status(), code: body.error?.code ?? null };
}

/** Claude Code's guided sign-in with "4 hours", the stand-in CLI taking the made-up code. */
async function signInFor4Hours(page: Page, expectPreselected: boolean) {
  const agents = await openAgents(page);
  await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Claude Code' });
  const four = dialog.getByRole('radio', { name: '4 hours', exact: true });
  if (expectPreselected) await expect(four).toBeChecked();
  else await four.check();
  await dialog.getByRole('button', { name: 'Start sign-in' }).click();
  const field = dialog.getByLabel('Code from claude.com');
  await expect(field).toBeEnabled({ timeout: 30_000 });
  await field.fill(FAKE_CODE);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('Signed in to Claude Code', { exact: true })).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  return agents;
}

/** Waits until the runner's record and the hub agree on Claude Code's end, and answers it. */
async function agreedEnd(page: Page, ws: Workspace, other: string | null = null): Promise<string> {
  let end = '';
  await expect
    .poll(
      async () => {
        const hub = (await hubAccess(page))?.access.signedInUntil ?? null;
        const own = claudeRecord(ws);
        end = hub ?? '';
        return hub !== null && hub !== other && own?.staySignedIn === 4 && own.signedInUntil === hub;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return end;
}

test('the real runner and the hub keep the time limit together: stay signed in, extend, pause, restart, sign out, and an end that passed offline', async ({ browser, server }) => {
  test.setTimeout(240_000);
  expect(fs.existsSync(RUNNER), 'build the runner first: pnpm runner:build').toBe(true);
  const handle = uniqueHandle('lim');
  await createAccount(server, handle, 'Real Runner');
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-real-limit-'));
  const ws: Workspace = { home: path.join(temp, 'home'), dir: path.join(temp, 'workspace'), token: server.admin('workspace-token', handle), log: '' };
  fs.mkdirSync(ws.home);
  fs.mkdirSync(ws.dir);
  let child = startRunner(ws, server.url);

  const context = await browser.newContext({ baseURL: server.url });
  await signIn(context, server, handle);
  const page = await context.newPage();
  const online = () => workspaceOffline(page, false, 30_000);
  try {
    await page.goto('/');
    await online();

    // 1. "4 hours" in the sign-in dialog. The time starts when the sign-in ends, and the runner's own
    //    record (mode 600, in its home folder) holds the choice and the very end the hub has.
    let agents = await signInFor4Hours(page, false);
    const row = agents.locator('[data-agent="claude"]');
    await expect(row).toHaveAttribute('data-availability', 'ready', { timeout: 30_000 });
    await expect(row.getByTestId('agent-access')).toHaveText(/^(3 h 5\d min|4 h) left: your workspace signs Claude Code out/);
    const first = await agreedEnd(page, ws);
    expect(Math.abs(Date.parse(first) - (Date.now() + 4 * 3_600_000))).toBeLessThan(120_000);
    expect(fs.statSync(recordFile(ws)).mode & 0o777).toBe(0o600);
    expect(await runnerView(server, ws)).toMatchObject({ staySignedIn: 4, signedInUntil: first });
    await row.getByRole('radio', { name: 'Chat' }).check();

    // 2. "Extend": a new end, in the page and in the runner's record, the same again.
    await expect.poll(() => Date.now() > Date.parse(first) - 4 * 3_600_000).toBe(true);
    await row.getByRole('button', { name: 'Extend' }).click();
    const extended = await agreedEnd(page, ws, first);
    expect(Date.parse(extended)).toBeGreaterThan(Date.parse(first));
    await agents.getByRole('button', { name: 'Done' }).click();

    // 3. A run is going when the pause comes: the runner stops it, and it ends as `unavailable`, a
    //    calm notice with Resume. Then nothing starts: the hub refuses, and the stand-in CLI is not
    //    started again.
    await page.getByRole('button', { name: 'Chat' }).click();
    const panel = page.getByRole('complementary', { name: 'Chat' });
    const input = page.getByLabel('Message to the assistant');
    await input.fill('Look at my day [fake:hang]');
    await input.press('Enter');
    await expect(panel.locator('.chat-live .chat-bubble')).toHaveText(/Working on it/, { timeout: 30_000 });
    agents = await openAgents(page);
    await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Pause' }).click();
    await agents.getByRole('group', { name: 'Pause Claude Code' }).getByRole('button', { name: 'Until I resume' }).click();
    await expect(agents.locator('[data-agent="claude"]')).toHaveAttribute('data-availability', 'paused');
    await agents.getByRole('button', { name: 'Done' }).click();
    const stopped = panel.locator('.chat-notice[data-notice="unavailable"]').last();
    await expect(stopped).toHaveText(/Stopped because Claude Code was paused\./, { timeout: 30_000 });
    await expect(panel.locator('.chat-live')).toHaveCount(0);
    await expect.poll(() => claudeRecord(ws)?.paused).toBe(true);
    const banner = panel.getByTestId('chat-paused');
    await expect(banner).toHaveAttribute('data-tone', 'calm');
    await expect(input).toBeDisabled();
    const started = runsStarted(ws);
    expect(await postMessage(page, server, 'Are you there? [fake:say yes]')).toEqual({ status: 409, code: 'agent_unavailable' });
    expect(runsStarted(ws)).toBe(started);
    // "Resume": the next message runs.
    await banner.getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => claudeRecord(ws)?.paused).toBe(false);
    await input.fill('Anything new? [fake:say Nothing new]');
    await input.press('Enter');
    await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toHaveText('Nothing new', { timeout: 30_000 });
    expect(runsStarted(ws)).toBe(started + 1);

    // 4. Paused while the runner is away, then the runner starts again with the hub up: its record
    //    did not hear of the pause, so only GET /api/workspace/agent-access can tell it.
    await stopProcess(child);
    await workspaceOffline(page, true, 30_000);
    expect(await apiCall(page, server, 'POST', '/api/agents/claude/pause', { hours: null })).toBe(200);
    expect(claudeRecord(ws)?.paused).toBe(false);
    child = startRunner(ws, server.url);
    await online();
    await expect.poll(() => claudeRecord(ws)?.paused, { timeout: 30_000 }).toBe(true);
    expect(claudeRecord(ws)?.signedInUntil).toBe(extended);
    await expect(banner).toBeVisible();
    await banner.getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => claudeRecord(ws)?.paused).toBe(false);
    await input.fill('And now? [fake:say Back again]');
    await input.press('Enter');
    await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toHaveText('Back again', { timeout: 30_000 });
    await panel.getByRole('button', { name: 'Close the chat' }).click();

    // 5. "Sign out now": the stand-in CLI's sign-out runs, the page says so, the runner keeps the
    //    choice with no end, and a message is refused as not signed in.
    const signOutsBefore = signOuts(ws);
    agents = await openAgents(page);
    await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Sign out now' }).click();
    await expect.poll(() => signOuts(ws), { timeout: 30_000 }).toBe(signOutsBefore + 1);
    await expect(agents.locator('[data-agent="claude"]')).toHaveAttribute('data-signed-in', 'false', { timeout: 30_000 });
    await expect(agents.locator('[data-agent="claude"] .agent-state')).toHaveText('Not signed in');
    await expect.poll(() => claudeRecord(ws), { timeout: 30_000 }).toMatchObject({ staySignedIn: 4, signedInUntil: null });
    expect(await runnerView(server, ws)).toMatchObject({ staySignedIn: 4, signedInUntil: null });
    expect(await postMessage(page, server, 'Hello? [fake:say hi]')).toEqual({ status: 409, code: 'not_signed_in' });
    await agents.getByRole('button', { name: 'Done' }).click();

    // 6. The end cannot be waited for: sign in again (the last choice is preselected), stop the
    //    runner, move the end in its record to a minute ago, and start it with no hub to reach. It
    //    signs Claude Code out by itself. Then, against the hub, the page and the hub's view agree.
    await signInFor4Hours(page, true);
    const third = await agreedEnd(page, ws, extended);
    await page.getByRole('dialog', { name: 'Your AI' }).getByRole('button', { name: 'Done' }).click();
    expect(claudeLoggedIn(ws)).toBe(true);
    await stopProcess(child);
    const stored = record(ws)!;
    stored.agents.claude = { ...stored.agents.claude, signedInUntil: new Date(Date.now() - 60_000).toISOString() };
    fs.writeFileSync(recordFile(ws), JSON.stringify(stored, null, 2), { mode: 0o600 });
    const signOutsOffline = signOuts(ws);
    child = startRunner(ws, `http://127.0.0.1:${await deadPort()}`);
    await expect.poll(() => signOuts(ws), { timeout: 30_000 }).toBe(signOutsOffline + 1);
    await expect.poll(() => claudeLoggedIn(ws), { timeout: 30_000 }).toBe(false);
    // It never reached the hub: the hub still counts the end it set.
    expect((await hubAccess(page))?.access.signedInUntil).toBe(third);
    await stopProcess(child);
    child = startRunner(ws, server.url);
    await online();
    agents = await openAgents(page);
    await expect(agents.locator('[data-agent="claude"]')).toHaveAttribute('data-signed-in', 'false', { timeout: 30_000 });
    await expect.poll(() => runnerView(server, ws), { timeout: 30_000 }).toMatchObject({ staySignedIn: 4, signedInUntil: null });
    await expect.poll(() => claudeRecord(ws), { timeout: 30_000 }).toMatchObject({ staySignedIn: 4, signedInUntil: null });
    // The hub's own end has not passed (the runner's clock was moved, not the hub's): to the hub this
    // is a sign-out before the time, so the answer is not_signed_in, and the page says "Not signed in".
    await expect(agents.locator('[data-agent="claude"] .agent-state')).toHaveText('Not signed in');
    expect(await postMessage(page, server, 'Still there? [fake:say yes]')).toEqual({ status: 409, code: 'not_signed_in' });
    expect(signOuts(ws)).toBe(signOutsOffline + 1);
  } finally {
    await test.info().attach('runner.log', { body: ws.log, contentType: 'text/plain' });
    if (process.env.E2E_RUNNER_LOG) fs.writeFileSync(process.env.E2E_RUNNER_LOG, ws.log);
    await context.close();
  }
  expect(ws.log).not.toContain(FAKE_CODE);
});
