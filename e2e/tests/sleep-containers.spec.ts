// Workspaces that sleep on a real Docker: the real hub,
// the real provisioner with PROVISION_SLEEP=on, and a real workspace that the provisioner made, with
// the stand-in agent signed in, data in its database and a file in its file space (put there by a
// builder run, which makes the database at its first need). It is put to sleep
// and woken ten times (asleep by `hub admin sleep`, which goes the whole way: the runner's yes, the
// provisioner's docker stop; woken by opening the board, which goes the whole way back: the
// provisioner's docker start, the runner connecting), and after each wake everything is still there
// and the login is kept. The time from the page's opening to the runner's connection is measured and
// printed. Opt-in, because it builds Docker images and starts containers:
//
//   E2E_CONTAINERS=1 pnpm exec playwright test -c e2e/playwright.config.ts --workers=1 sleep-containers
//
// The provisioner's two minutes after a start and six stops an hour would make ten rounds take hours: the provisioner's image
// is built for tests (BOARD_TEST_BUILD=1), the only kind that honours PROVISION_TEST_SLEEP_YOUNG_SECONDS=0
// and _STOPS_PER_HOUR=100 (its log and its status say so loudly). Every Docker object is named board-e2e-sleep-<pid>-…, or, where the scripts name it,
// board-ws-<handle> with a handle of this run; all of them are removed at the end.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../support/browser.ts';
import { ROOT, type ServerHub } from '../support/hub.ts';
import { createAccount, pinned, signIn } from '../support/server.ts';

test.skip(process.env.E2E_CONTAINERS !== '1', 'set E2E_CONTAINERS=1 to run the real hub, the real provisioner and a real workspace that sleeps');
test.describe.configure({ mode: 'serial' });

const P = `board-e2e-sleep-${process.pid}`;
const IMAGE = { hub: `${P}-img-hub`, ws: `${P}-img-ws`, wsTest: `${P}-img-ws-test`, prov: `${P}-img-prov` };
const HUB = `${P}-hub`;
const HUB_DATA = `${P}-hub-data`;
const HUB_NET = `${P}-hub-net`;
const PROVISIONER = `${P}-provisioner`;
const VOLUMES = { provision: `${P}-provision`, state: `${P}-prov-state`, token: `${P}-prov-token` };
const SOCKET = '/run/board-provision/hub.sock';
const FAKE_CLI = path.join(ROOT, 'runner', 'test', 'fixtures', 'fake-cli');
const FIXTURES = path.join(ROOT, 'e2e', 'fixtures', 'containers');
/** The code the stand-in `claude` expects after its sign-in; a made-up value. */
const FAKE_CODE = 'fake-code#fake-state';
const ROUNDS = 10;

const made = { containers: new Set<string>(), networks: new Set<string>(), volumes: new Set<string>(), images: new Set<string>(), dirs: new Set<string>() };
const contexts: BrowserContext[] = [];
let server: ServerHub;
let browserOf: Browser;

interface Run {
  code: number | null;
  out: string;
  stdout: string;
}

function docker(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Run {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000 });
  return { code: r.status, stdout: r.stdout ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function must(args: string[], opts: { input?: string; timeoutMs?: number } = {}): string {
  const r = docker(args, opts);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 6).join(' ')} failed (${r.code}): ${r.out.slice(-2000)}`);
  return r.stdout;
}

function run(command: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let stdout = '';
    child.stdout?.on('data', (c: Buffer) => {
      out += c.toString();
      stdout += c.toString();
    });
    child.stderr?.on('data', (c: Buffer) => (out += c.toString()));
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 30 * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, stdout });
    });
  });
}

async function build(tag: string, args: string[]): Promise<void> {
  made.images.add(tag);
  const r = await run('docker', ['build', '-q', '-t', tag, ...args]);
  if (r.code !== 0) throw new Error(`docker build of ${tag} failed: ${r.out.slice(-3000)}`);
}

/** The workspace image with the stand-in CLIs first on its PATH, as containers.spec.ts builds it. */
async function buildTestImage(tag: string, base: string): Promise<void> {
  const context = fs.mkdtempSync(path.join(os.tmpdir(), 'board-e2e-sleep-image-'));
  made.dirs.add(context);
  fs.cpSync(FAKE_CLI, path.join(context, 'fake-cli'), { recursive: true });
  fs.cpSync(FIXTURES, path.join(context, 'board-e2e'), { recursive: true });
  fs.writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${base}`,
      'COPY fake-cli /opt/fake-cli',
      'COPY board-e2e /opt/board-e2e',
      'RUN chown -R root:root /opt/fake-cli /opt/board-e2e && chmod -R u=rwX,go=rX /opt/fake-cli /opt/board-e2e \\',
      ' && chmod 0755 /opt/fake-cli/claude /opt/fake-cli/codex /opt/fake-cli/agent /opt/fake-cli/agy /opt/board-e2e/*.sh /opt/board-e2e/widgets/*/*.mjs',
      'ENV PATH=/opt/fake-cli:/usr/local/bin:/usr/bin:/bin',
      '',
    ].join('\n'),
  );
  await build(tag, [context]);
}

const logs = (c: string) => docker(['logs', c]).out;
const provLines = (event: string, match: string) => logs(PROVISIONER).split('\n').filter((l) => l.split(/\s+/)[2] === event && l.includes(match));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const address = s.address();
      s.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 60_000, everyMs = 500): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

function workspaceOf(handle: string) {
  const names = { container: `board-ws-${handle}`, prep: `board-prep-${handle}`, network: `board-ws-${handle}` };
  made.containers.add(names.container);
  made.containers.add(names.prep);
  made.networks.add(names.network);
  for (const v of ['repo', 'home', 'db', 'files']) made.volumes.add(`board-ws-${handle}-${v}`);
  return names;
}

/** A program in the workspace's container as one of its users, as an administrator runs it. */
function as(c: string, user: string, argv: readonly string[]): Run {
  return docker(['exec', '-i', '--user', user, '-e', `HOME=/tmp`, '--workdir', '/', c, ...argv]);
}

const psql = (c: string, user: string, sql: string) => as(c, user, ['psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
/** How many lines of the container's log name that event (`<time> <level>  <event> <fields>`, as board-db and the runner write them). */
const logged = (c: string, event: string) => logs(c).split('\n').filter((l) => l.split(/\s+/)[2] === event).length;

/** A message to the builder from the page's chat, as a person sends it; the agent's answer. */
async function askBuilder(page: Page, text: string): Promise<string> {
  const panel = page.getByRole('complementary', { name: 'Chat' });
  if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Chat' }).click();
  await expect(panel).toBeVisible();
  const tab = panel.getByRole('tab', { name: 'Builder' });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  const before = await panel.locator('.chat-msg[data-role="agent"]').count();
  const input = page.getByLabel('Message to the builder');
  await input.fill(text);
  await input.press('Enter');
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveCount(before + 1, { timeout: 120_000 });
  await expect(panel.locator('.chat-live')).toHaveCount(0, { timeout: 120_000 });
  return (await panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last().textContent()) ?? '';
}
const running = (c: string) => must(['inspect', '-f', '{{.State.Running}}', c]).trim() === 'true';
/** The admin CLI in the hub's container, with its exit code: `sleep` and `wake` wait for the running hub's answer. */
const adminRun = (...args: string[]) => docker(['exec', HUB, 'node', '--disable-warning=ExperimentalWarning', 'hub/dist/admin.js', ...args], { timeoutMs: 150_000 });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(60 * 60_000);
  browserOf = browser;
  must(['version']);
  await Promise.all([build(IMAGE.hub, ['-f', path.join(ROOT, 'docker', 'hub.Dockerfile'), ROOT]), build(IMAGE.ws, ['-f', path.join(ROOT, 'docker', 'workspace.Dockerfile'), ROOT])]);
  await buildTestImage(IMAGE.wsTest, IMAGE.ws);
  // Built for tests: only such a provisioner honours PROVISION_TEST_SLEEP_*.
  await build(IMAGE.prov, ['-f', path.join(ROOT, 'docker', 'provisioner.Dockerfile'), '--build-arg', 'BOARD_TEST_BUILD=1', ROOT]);

  const port = await freePort();
  const widgetPort = await freePort();
  const url = `http://localhost:${port}`;
  const widgetOrigin = `http://localhost:${widgetPort}`;
  made.networks.add(HUB_NET);
  must(['network', 'create', HUB_NET]);
  for (const v of [HUB_DATA, ...Object.values(VOLUMES)]) made.volumes.add(v);
  must(['volume', 'create', HUB_DATA]);
  made.containers.add(HUB);
  // The hub as compose.yaml runs it, with sleeping at its defaults: SLEEP_AFTER is never reached
  // here; `hub admin sleep` puts the workspace to sleep.
  must([
    'run', '-d', '--name', HUB, '--network', HUB_NET, '--init', '--security-opt', 'no-new-privileges:true',
    '-e', 'MODE=server', '-e', 'HOST=0.0.0.0', '-e', 'DATA_DIR=/data', '-e', 'APP_NAME=Tilee',
    '-e', `PUBLIC_ORIGIN=${url}`, '-e', `WIDGET_ORIGIN=${widgetOrigin}`, '-e', 'ALLOWED_HOSTS=hub:4400',
    '-e', `PROVISIONER_SOCKET=${SOCKET}`, '-e', 'MAX_WORKSPACES=20',
    '-p', `127.0.0.1:${port}:4400`, '-p', `127.0.0.1:${widgetPort}:4401`, '-v', `${HUB_DATA}:/data`,
    '--mount', `type=volume,source=${VOLUMES.provision},target=/run/board-provision`, IMAGE.hub,
  ]);
  await until('the hub', async () => (await fetch(`${url}/api/health`).catch(() => null))?.ok, 60_000);
  server = {
    url,
    widgetOrigin,
    dataDir: '',
    output: () => logs(HUB),
    admin: (...args: string[]) => must(['exec', HUB, 'node', '--disable-warning=ExperimentalWarning', 'hub/dist/admin.js', ...args]).trim(),
    skipFirstVisit: () => {
      throw new Error('not used here');
    },
  };

  made.containers.add(PROVISIONER);
  made.containers.add(`${PROVISIONER}-setup`);
  const started = await run(path.join(ROOT, 'scripts', 'start-provisioner'), ['--no-build'], {
    timeoutMs: 5 * 60_000,
    env: {
      ...process.env,
      BOARD_ENV_FILE: '/nonexistent/.env',
      BOARD_PROVISIONER_CONTAINER: PROVISIONER,
      BOARD_PROVISIONER_IMAGE: IMAGE.prov,
      BOARD_PROVISION_VOLUME: VOLUMES.provision,
      BOARD_PROVISIONER_STATE_VOLUME: VOLUMES.state,
      BOARD_PROVISIONER_TOKEN_VOLUME: VOLUMES.token,
      BOARD_HUB_CONTAINER: HUB,
      PROVISIONER_SOCKET: SOCKET,
      PROVISION_IMAGE: IMAGE.wsTest,
      PROVISION_MAX_WORKSPACES: '200',
      PROVISION_MEMORY_BUDGET: '2000g',
      PROVISION_SLEEP: 'on',
      PROVISION_TEST_SLEEP_YOUNG_SECONDS: '0',
      PROVISION_TEST_SLEEP_STOPS_PER_HOUR: '100',
    },
  });
  expect(started.code, started.out).toBe(0);
  expect(started.out).toContain('The provisioner is connected to the hub.');
  expect(provLines('provisioner.test-build', 'BUILT FOR TESTS').length).toBe(1);
});

test.afterAll(async () => {
  test.setTimeout(5 * 60_000);
  for (const context of contexts) await context.close().catch(() => {});
  for (const c of made.containers) docker(['rm', '-f', '-v', c]);
  for (const n of made.networks) docker(['network', 'rm', n]);
  for (const v of made.volumes) docker(['volume', 'rm', '-f', v]);
  for (const i of [...made.images].reverse()) docker(['image', 'rm', '-f', i]);
  for (const d of made.dirs) fs.rmSync(d, { recursive: true, force: true });
});

test(`a workspace with a signed-in agent, data in its database and a file sleeps and wakes ${ROUNDS} times, with everything still there; the time from the page's opening to the runner's connection`, async () => {
  test.setTimeout(60 * 60_000);
  const handle = `sia${process.pid}`;
  const W = workspaceOf(handle);
  await createAccount(server, handle, 'Sia Example', { firstVisit: true });
  await until("the workspace's create", () => provLines('job.done', `handle=${handle}`).some((l) => l.includes('ok=true')), 8 * 60_000);
  const context = await browserOf.newContext({ baseURL: server.url });
  contexts.push(context);
  await signIn(context, server, handle);

  // The stand-in agent, signed in from /welcome as a person does.
  let page: Page = await context.newPage();
  await page.goto('/');
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByTestId('workspace-strip')).toHaveText('Your workspace is ready', { timeout: 5 * 60_000 });
  await page.getByRole('radiogroup', { name: 'Which AI do you use?' }).getByText('Claude Code').click();
  await page.getByRole('button', { name: 'Continue with Claude Code' }).click();
  await page.getByRole('button', { name: 'Start sign-in' }).click();
  await expect(page.getByTestId('signin-host')).toHaveText('claude.com', { timeout: 90_000 });
  const field = page.getByLabel('Code from claude.com');
  await expect(field).toBeEnabled({ timeout: 60_000 });
  await field.fill(FAKE_CODE);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Claude Code is connected' })).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Go to my board' }).click();
  await expect(page).not.toHaveURL(/\/welcome$/);
  await until('claude signed in, by the runner\'s report', () => server.admin('agents', handle).split('\n').some((l) => l === 'claude signed-in'), 120_000);

  // Data in its database and a file in its file space. A new workspace has no
  // database until its first need; the builder makes it as its manual says (bin/board db create,
  // then its table), in a builder run whose commands run as `work`, and puts the file there too.
  await until('the database\'s supervisor to say that there is none yet', () => logged(W.container, 'db.absent') >= 1, 120_000);
  const kept = await askBuilder(page, 'Keep a number and a file [fake:run /opt/board-e2e/keep.sh]');
  expect(kept).toContain("/opt/board-e2e/keep.sh: exit 0: The workspace's database is made and runs.");
  expect(kept).toContain('kept 42 and /files/kept.txt');
  expect(logged(W.container, 'db.first-setup')).toBe(1);
  const read = psql(W.container, 'quiet', 'select n from kept');
  expect(read.code, read.out).toBe(0);
  expect(read.stdout.trim()).toBe('42');
  expect(as(W.container, 'work', ['cat', '/files/kept.txt']).stdout.trim()).toBe('still here');
  // The repository's HEAD, as the runner reported it to the hub.
  const headOf = async (p: Page) => ((await (await p.request.get(`${server.url}/api/history`)).json()) as { head: string | null }).head;
  const head = await headOf(page);
  expect(head).toMatch(/^[0-9a-f]{40}$/);
  const containerBefore = must(['inspect', '-f', '{{.Id}} {{.Image}}', W.container]).trim();
  await page.close();

  const measured: number[] = [];
  for (let round = 1; round <= ROUNDS; round++) {
    // Asleep by the administrator's command: the runner's yes, then the provisioner's docker stop.
    // The runner says no while something is due (its refresh scripts after a start): asked again.
    let answer = '';
    await until(`round ${round}: asleep`, () => {
      const r = adminRun('sleep', handle);
      answer = r.out;
      return r.code === 0 ? true : undefined;
    }, 5 * 60_000, 5_000).catch((error: Error) => {
      throw new Error(`${error.message}; the hub said: ${answer.slice(-500)}`);
    });
    expect(running(W.container), `round ${round}: the container stopped`).toBe(false);
    // The container, its network and its volumes stay; it stopped by itself, not killed.
    expect(must(['inspect', '-f', '{{.State.ExitCode}}', W.container]).trim()).not.toBe('137');
    expect(must(['inspect', '-f', '{{.Id}} {{.Image}}', W.container]).trim()).toBe(containerBefore);

    // Woken by opening the board: the time until the runner is connected again.
    page = await context.newPage();
    const opened = Date.now();
    await page.goto('/');
    await until(`round ${round}: the runner connected`, async () => {
      const res = await page.request.get(`${server.url}/api/board`);
      const body = (await res.json()) as { workspace?: { online: boolean } };
      return body.workspace?.online === true;
    }, 120_000, 100);
    measured.push(Date.now() - opened);
    console.log(`round ${round}: from the page's opening to the runner's connection ${((Date.now() - opened) / 1000).toFixed(1)} s`);
    // The board was shown meanwhile, from what the hub holds: its tiles. (Not the chat: since the
    // builder's message above, the account's first, it no longer opens by itself.)
    await expect(page.locator(pinned('welcome'))).toBeVisible({ timeout: 30_000 });

    // Everything still there, and the login kept. The database is the one the builder made, started
    // with the workspace: nothing in a round needs it, and none is made anew.
    expect(running(W.container)).toBe(true);
    await until(`round ${round}: the database`, () => {
      const r = psql(W.container, 'quiet', 'select n from kept');
      return r.code === 0 && r.stdout.trim() === '42';
    }, 60_000);
    expect(logged(W.container, 'db.first-setup'), `round ${round}: no new database`).toBe(1);
    expect(as(W.container, 'work', ['cat', '/files/kept.txt']).stdout.trim()).toBe('still here');
    await until(`round ${round}: the same HEAD`, async () => (await headOf(page)) === head, 60_000);
    await until(`round ${round}: claude still signed in`, () => server.admin('agents', handle).split('\n').some((l) => l === 'claude signed-in'), 60_000);
    await page.close();
  }

  // The hub's record and the provisioner's.
  const listed = server.admin('workspaces').split('\n').find((l) => l.startsWith(handle)) ?? '';
  expect(listed).toMatch(new RegExp(`${ROUNDS} wakes in the last day`));
  expect(provLines('workspace.stopped', `handle=${handle}`)).toHaveLength(ROUNDS);
  expect(provLines('workspace.started', `handle=${handle}`)).toHaveLength(ROUNDS);
  const sorted = [...measured].sort((a, b) => a - b);
  const line = `from the page's opening to the runner's connection, ${ROUNDS} rounds: ${measured.map((ms) => (ms / 1000).toFixed(1)).join(', ')} s; median ${(sorted[Math.floor(sorted.length / 2)]! / 1000).toFixed(1)} s, fastest ${(sorted[0]! / 1000).toFixed(1)} s, slowest ${(sorted.at(-1)! / 1000).toFixed(1)} s`;
  console.log(line);
  test.info().annotations.push({ type: 'measured', description: line });
});
