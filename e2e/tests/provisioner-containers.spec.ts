// The real hub, the real provisioner and real workspaces together,
// driven from the page. Opt-in, because it builds Docker images and starts containers:
//
//   E2E_CONTAINERS=1 pnpm exec playwright test -c e2e/playwright.config.ts --workers=1 containers
//
// What runs:
//
// - The hub: a container of the hub image (docker/hub.Dockerfile), in server mode as compose.yaml
//   runs it, with PROVISIONER_SOCKET=/run/board-provision/hub.sock and a new volume of its own at
//   /run/board-provision, which takes the owner, group and mode of the image's folder.
// - The provisioner: its image (docker/provisioner.Dockerfile), started by scripts/start-provisioner
//   as scripts/up starts it, with names of this test's own through the scripts' BOARD_… variables and
//   its token from the hub's real admin CLI (provisioner-token).
// - The workspaces: made by the provisioner with scripts/add-workspace, of the workspace image with
//   one layer on top that puts the stand-in CLIs (runner/test/fixtures/fake-cli) first on its PATH,
//   as containers.spec.ts does. No real agent CLI is signed in or asked anything.
//
// Every Docker object is named board-e2e-prov-<pid>-…, or, where the scripts name it, board-ws-<handle>
// and board-prep-<handle> with handles of this run; all of them are removed at the end, also when a
// test fails. Nothing here contacts the real server.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../support/browser.ts';
import { ROOT, type ServerHub } from '../support/hub.ts';
import { createAccount, PASSWORD, signIn } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

test.skip(process.env.E2E_CONTAINERS !== '1', 'set E2E_CONTAINERS=1 to run the real hub, the real provisioner and real workspaces together');
test.describe.configure({ mode: 'serial' });

const P = `board-e2e-prov-${process.pid}`;
const IMAGE = { hub: `${P}-img-hub`, ws: `${P}-img-ws`, wsTest: `${P}-img-ws-test`, wsKept: `${P}-img-ws-kept`, prov: `${P}-img-prov` };
const HUB = `${P}-hub`;
const HUB_DATA = `${P}-hub-data`;
const HUB_NET = `${P}-hub-net`;
const PROVISIONER = `${P}-provisioner`;
const VOLUMES = { provision: `${P}-provision`, state: `${P}-prov-state`, token: `${P}-prov-token` };
const SOCKET = '/run/board-provision/hub.sock';
const ADMIN = `adm${process.pid}`;
const FAKE_CLI = path.join(ROOT, 'runner', 'test', 'fixtures', 'fake-cli');
const FIXTURES = path.join(ROOT, 'e2e', 'fixtures', 'containers');
/** How long the test image's preparing of the volumes waits before it begins (buildTestImage). */
const PREP_HOLD_S = 8;
/** The code the stand-in `claude` expects after its sign-in; a made-up value. */
const FAKE_CODE = 'fake-code#fake-state';

const made = { containers: new Set<string>(), networks: new Set<string>(), volumes: new Set<string>(), images: new Set<string>(), dirs: new Set<string>() };
const contexts: BrowserContext[] = [];
let server: ServerHub;
let browserOf: Browser;
let admin: Page;

// ------------------------------------------------------------------------------- Docker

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

/**
 * The workspace image with the stand-in CLIs first on its PATH, as containers.spec.ts builds it; and
 * its preparing of the volumes waits PREP_HOLD_S first, so that a create is still running when the
 * tests that restart the hub or end the provisioner in the middle of one get to it, on any machine.
 */
async function buildTestImage(tag: string, base: string): Promise<void> {
  const context = fs.mkdtempSync(path.join(os.tmpdir(), 'board-e2e-prov-image-'));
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
      ' && chmod 0755 /opt/fake-cli/claude /opt/fake-cli/codex /opt/fake-cli/grok /opt/fake-cli/agy /opt/board-e2e/*.sh /opt/board-e2e/widgets/*/*.mjs',
      'ENV PATH=/opt/fake-cli:/usr/local/bin:/usr/bin:/bin',
      `RUN sed -i '1a import time; time.sleep(${PREP_HOLD_S})' /opt/board/runner/exec/board-prep && sed -n 2p /opt/board/runner/exec/board-prep | grep -q time.sleep`,
      '',
    ].join('\n'),
  );
  await build(tag, [context]);
}

/**
 * A container's log. Checks read it for what is NOT there (a job done or a copy ignored while it must
 * not be, the provisioner's token), so a `docker logs` that failed throws instead of reading as a log
 * without it.
 */
function logs(c: string): string {
  const r = docker(['logs', c]);
  if (r.code !== 0) throw new Error(`docker logs ${c} failed (${r.code}): ${r.out.slice(-1000)}`);
  return r.out;
}
/** The same for what is kept for a report (the hub's output), which must not hide the test's own failure. */
const logsToKeep = (c: string) => docker(['logs', c]).out;
/** The provisioner's log lines of one event, for one job or handle. */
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

async function until<T>(what: string, check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

/** The names the scripts give one user's workspace (scripts/lib.sh), registered for clean-up. */
function workspaceOf(handle: string) {
  const names = { container: `board-ws-${handle}`, prep: `board-prep-${handle}`, network: `board-ws-${handle}` };
  made.containers.add(names.container);
  made.containers.add(names.prep);
  made.networks.add(names.network);
  for (const v of ['repo', 'home', 'db', 'files']) made.volumes.add(`board-ws-${handle}-${v}`);
  return names;
}

// ------------------------------------------------------------------------------- the page

async function openInvitations(page: Page) {
  await page.goto('/');
  await openSetting(page, 'Invitations');
  const dialog = page.getByRole('dialog', { name: 'Invitations' });
  await expect(dialog.locator('nav.settings-nav').getByRole('link', { name: 'Invitations' })).toHaveAttribute('aria-current', 'page');
  return dialog;
}

async function makeLink(note: string): Promise<string> {
  const dialog = await openInvitations(admin);
  await dialog.getByLabel('Who is it for?').fill(note);
  await dialog.getByRole('button', { name: 'Make a link' }).click();
  return dialog.getByTestId('new-link').getByLabel("The invitation's link").inputValue();
}

async function newPage(): Promise<Page> {
  const context = await browserOf.newContext({ baseURL: server.url });
  contexts.push(context);
  return context.newPage();
}

/** A person accepts an invitation in the page and lands on /welcome. */
async function accept(page: Page, link: string, handle: string, name: string): Promise<void> {
  await page.goto(link);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('textbox', { name: /^Your handle/ }).fill(handle);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create my board' }).click();
  await expect(page).toHaveURL(/\/welcome$/);
}

async function workspaceState(page: Page): Promise<string> {
  const res = await page.request.get(`${server.url}/api/onboarding`);
  return ((await res.json()) as { workspace: { state: string } }).workspace.state;
}

/** An account made from an invitation of the admin CLI, through the API, with its first visit ahead; and a signed-in page. */
async function person(handle: string): Promise<Page> {
  await createAccount(server, handle, `Person ${handle}`, { firstVisit: true });
  const context = await browserOf.newContext({ baseURL: server.url });
  contexts.push(context);
  await signIn(context, server, handle);
  return context.newPage();
}

// ------------------------------------------------------------------------------- set-up

test.beforeAll(async ({ browser }) => {
  test.setTimeout(60 * 60_000);
  browserOf = browser;
  must(['version']);
  await Promise.all([
    build(IMAGE.hub, ['-f', path.join(ROOT, 'docker', 'hub.Dockerfile'), ROOT]),
    build(IMAGE.ws, ['-f', path.join(ROOT, 'docker', 'workspace.Dockerfile'), ROOT]),
  ]);
  await buildTestImage(IMAGE.wsTest, IMAGE.ws);
  await build(IMAGE.prov, ['-f', path.join(ROOT, 'docker', 'provisioner.Dockerfile'), ROOT]);

  // The hub as compose.yaml runs it, with the provisioner's socket in a new volume of its own.
  const port = await freePort();
  const widgetPort = await freePort();
  const url = `http://localhost:${port}`;
  const widgetOrigin = `http://localhost:${widgetPort}`;
  made.networks.add(HUB_NET);
  must(['network', 'create', HUB_NET]);
  for (const v of [HUB_DATA, ...Object.values(VOLUMES)]) made.volumes.add(v);
  must(['volume', 'create', HUB_DATA]);
  made.containers.add(HUB);
  must([
    'run', '-d', '--name', HUB, '--network', HUB_NET, '--init', '--security-opt', 'no-new-privileges:true',
    '-e', 'MODE=server', '-e', 'HOST=0.0.0.0', '-e', 'DATA_DIR=/data', '-e', 'APP_NAME=Tilee',
    '-e', `PUBLIC_ORIGIN=${url}`, '-e', `WIDGET_ORIGIN=${widgetOrigin}`, '-e', 'ALLOWED_HOSTS=hub:4400',
    '-e', `PROVISIONER_SOCKET=${SOCKET}`, '-e', `ADMINS=${ADMIN}`, '-e', 'MAX_WORKSPACES=20',
    '-p', `127.0.0.1:${port}:4400`, '-p', `127.0.0.1:${widgetPort}:4401`, '-v', `${HUB_DATA}:/data`,
    '--mount', `type=volume,source=${VOLUMES.provision},target=/run/board-provision`, IMAGE.hub,
  ]);
  await until('the hub', async () => (await fetch(`${url}/api/health`).catch(() => null))?.ok, 60_000);
  server = {
    url,
    widgetOrigin,
    dataDir: '',
    output: () => logsToKeep(HUB),
    admin: (...args: string[]) => must(['exec', HUB, 'node', '--disable-warning=ExperimentalWarning', 'hub/dist/admin.js', ...args]).trim(),
    skipFirstVisit: (handle: string) => {
      must(['exec', HUB, 'node', '-e', "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/data/hub.sqlite'); db.exec('PRAGMA busy_timeout = 5000'); db.prepare('DELETE FROM onboarding WHERE user_id = ?').run(process.argv[1]); db.close();", handle]);
    },
  };

  // The provisioner, as scripts/up starts it, with this test's own names.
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
      // Other projects' workspaces on this machine count too: room enough for them.
      PROVISION_MAX_WORKSPACES: '200',
      PROVISION_MEMORY_BUDGET: '2000g',
    },
  });
  expect(started.code, started.out).toBe(0);
  expect(started.out).toContain('The provisioner is connected to the hub.');

  // The administrator: an account of the admin CLI's invitation, whose own workspace the provisioner makes.
  workspaceOf(ADMIN);
  await createAccount(server, ADMIN, 'Chief Admin');
  await until("the administrator's workspace", () => provLines('job.done', `handle=${ADMIN}`).some((l) => l.includes('ok=true')), 5 * 60_000);
  const context = await browser.newContext({ baseURL: url });
  contexts.push(context);
  await signIn(context, server, ADMIN);
  admin = await context.newPage();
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

// ------------------------------------------------------------------------------- the tests

test('an invitation from the page makes a workspace that nobody ran a script for; the person connects the stand-in agent and reaches the board', async () => {
  test.setTimeout(20 * 60_000);
  const handle = `pia${process.pid}`;
  const W = workspaceOf(handle);
  const link = await makeLink('Pia, climbing club');
  const page = await newPage();
  await accept(page, link, handle, 'Pia Example');
  const strip = page.getByTestId('workspace-strip');
  await expect(strip).toContainText('Setting up your workspace');
  await expect(strip).toHaveText('Your workspace is ready', { timeout: 5 * 60_000 });
  expect(await workspaceState(page)).toBe('ready');
  // Made by the provisioner: its label, the limits of its settings, the script's rights.
  const c = JSON.parse(must(['inspect', W.container]))[0];
  expect(c.Config.Labels).toMatchObject({ 'board.workspace': handle, 'board.provisioned': 'main' });
  expect(c.Config.Hostname).toBe('workspace');
  expect(c.HostConfig.Memory).toBe(1536 * 1024 ** 2);
  expect([...c.HostConfig.CapAdd].map((x: string) => x.replace(/^CAP_/, '')).sort()).toEqual(['NET_ADMIN', 'SETGID', 'SETUID']);

  // The stand-in agent, connected from /welcome.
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
  await expect(page.getByRole('complementary', { name: 'Chat' })).toBeVisible({ timeout: 30_000 });

  // The administrator sees it ready, with an AI.
  const dialog = await openInvitations(admin);
  const row = dialog.getByRole('list', { name: 'Used invitations' }).locator('.inv', { hasText: 'Pia Example' });
  await expect(row.getByTestId('workspace-chip')).toHaveText('Workspace ready · AI connected', { timeout: 60_000 });
});

test('a create that fails for good is told to the person and the administrator; once its cause is repaired, "Try again" makes it', async () => {
  test.setTimeout(20 * 60_000);
  const handle = `quin${process.pid}`;
  workspaceOf(handle);
  // The workspace image's name points at nothing: the image is kept under another name meanwhile.
  made.images.add(IMAGE.wsKept);
  must(['tag', IMAGE.wsTest, IMAGE.wsKept]);
  must(['image', 'rm', IMAGE.wsTest]);
  try {
    const link = await makeLink('Quin from the choir');
    const page = await newPage();
    await accept(page, link, handle, 'Quin Example');
    const strip = page.getByTestId('workspace-strip');
    await expect(strip).toContainText("Your workspace couldn't be set up", { timeout: 3 * 60_000 });
    expect(await page.content()).not.toContain('image_missing');
    expect(provLines('job.done', `handle=${handle}`).some((l) => l.includes('code=image_missing'))).toBe(true);

    const dialog = await openInvitations(admin);
    const row = dialog.getByRole('list', { name: 'Used invitations' }).locator('.inv', { hasText: 'Quin Example' });
    const chip = row.getByTestId('workspace-chip');
    await expect(chip).toHaveText("The workspace couldn't be made");
    must(['tag', IMAGE.wsKept, IMAGE.wsTest]);
    await row.getByRole('button', { name: 'Try again' }).click();
    await expect(chip).toHaveText('Workspace ready · No AI connected yet', { timeout: 5 * 60_000 });
    await expect(strip).toHaveText('Your workspace is ready', { timeout: 60_000 });
  } finally {
    if (docker(['image', 'inspect', IMAGE.wsTest]).code !== 0) must(['tag', IMAGE.wsKept, IMAGE.wsTest]);
  }
});

test('the hub restarted while a create runs: the accepted job is not written again, and the workspace becomes ready with the token it was given', async () => {
  test.setTimeout(20 * 60_000);
  const handle = `rhub${process.pid}`;
  workspaceOf(handle);
  const page = await person(handle);
  await until('the create to prepare', () => provLines('job.step', `handle=${handle}`).some((l) => l.includes('step=prepare')), 3 * 60_000);
  const id = /id=(pj_[A-Za-z0-9_-]{22})/.exec(provLines('job.step', `handle=${handle}`)[0]!)![1]!;
  // Frozen meanwhile, its script with it, so that the job is surely accepted and not ended while the
  // hub is away.
  must(['pause', PROVISIONER]);
  try {
    expect(provLines('job.done', id)).toEqual([]);
    must(['restart', HUB], { timeoutMs: 120_000 });
    await until('the hub again', async () => (await fetch(`${server.url}/api/health`).catch(() => null))?.ok, 60_000);
  } finally {
    must(['unpause', PROVISIONER]);
  }
  await expect.poll(() => workspaceState(page), { timeout: 5 * 60_000, intervals: [1000] }).toBe('ready');
  expect(provLines('hub.disconnected', '').length + provLines('hub.connect-failed', '').length).toBeGreaterThan(0);
  // One copy of the job reached the provisioner: the hub did not write it again at the new connection.
  expect(provLines('job.received', id)).toHaveLength(1);
  expect(provLines('job.copy-ignored', id)).toEqual([]);
  expect(provLines('job.done', id).filter((l) => l.includes('ok=true'))).toHaveLength(1);
  expect(provLines('hub.connected', '').length).toBeGreaterThanOrEqual(2);
});

test('the provisioner restarted while a create runs: it reports the interrupted job once, the hub tries again, and the workspace becomes ready', async () => {
  test.setTimeout(20 * 60_000);
  const handle = `rprov${process.pid}`;
  workspaceOf(handle);
  const page = await person(handle);
  await until('the create to prepare', () => provLines('job.step', `handle=${handle}`).some((l) => l.includes('step=prepare')), 3 * 60_000);
  const id = /id=(pj_[A-Za-z0-9_-]{22})/.exec(provLines('job.step', `handle=${handle}`)[0]!)![1]!;
  // Killed, as a crash or a lost machine would: nothing of it ends by itself.
  must(['kill', PROVISIONER]);
  await sleep(2000);
  if (must(['inspect', '-f', '{{.State.Running}}', PROVISIONER]).trim() !== 'true') must(['start', PROVISIONER]);
  await until('the report of the interrupted job', () => provLines('job.interrupted', id).length === 1, 120_000);
  await expect.poll(() => workspaceState(page), { timeout: 6 * 60_000, intervals: [2000] }).toBe('ready');
  expect(provLines('job.interrupted', id)).toHaveLength(1);
  // The hub's try again: the same job, written anew, run once more.
  expect(provLines('job.received', id).some((l) => l.includes('again=true'))).toBe(true);
  expect(provLines('job.done', id).filter((l) => l.includes('ok=true'))).toHaveLength(1);
});

test('on the real objects: the hub\'s socket for the provisioner, the provisioner\'s container, and nothing under /api/provisioner on the hub\'s ports', async () => {
  test.setTimeout(5 * 60_000);
  expect(must(['exec', HUB, 'stat', '-c', '%a %U %G', '/run/board-provision', SOCKET])).toBe('2750 node board-provision\n660 node board-provision\n');
  expect(must(['exec', PROVISIONER, 'stat', '-c', '%a %u %g', '/run/board-provision', SOCKET])).toBe('2750 1000 4410\n660 1000 4410\n');
  const c = JSON.parse(must(['inspect', PROVISIONER]))[0];
  expect(c.HostConfig.NetworkMode).toBe('none');
  expect(c.HostConfig.ReadonlyRootfs).toBe(true);
  expect(c.HostConfig.CapDrop).toEqual(['ALL']);
  expect(c.HostConfig.CapAdd ?? []).toEqual([]);
  expect(c.HostConfig.SecurityOpt).toEqual(['no-new-privileges:true']);
  expect(c.Config.User).toBe('4411:4411');
  expect(c.HostConfig.GroupAdd).toEqual(expect.arrayContaining(['4410']));
  expect(c.Mounts.map((m: { Destination: string; RW: boolean }) => `${m.Destination}:${m.RW ? 'rw' : 'ro'}`).sort()).toEqual(['/run/board-provision:rw', '/run/secrets:ro', '/var/lib/board-provisioner:rw', '/var/run/docker.sock:rw']);
  for (const l of must(['exec', PROVISIONER, 'sh', '-c', 'for f in /proc/[0-9]*/status; do grep -E "^(Uid|CapEff):" "$f" | tr "\\n" " "; echo; done']).trim().split('\n')) {
    expect(l).toMatch(/Uid:\s+4411\s/);
    expect(l).toMatch(/CapEff:\s+0000000000000000/);
  }
  const token = must(['exec', PROVISIONER, 'cat', '/run/secrets/provisioner-token']).trim();
  expect(logs(PROVISIONER)).not.toContain(token.slice(3));
  expect(logs(HUB)).not.toContain(token.slice(3));
  for (const origin of [server.url, server.widgetOrigin]) {
    for (const [method, route] of [['GET', '/api/provisioner/jobs'], ['POST', '/api/provisioner/jobs/pj_aaaaaaaaaaaaaaaaaaaaaa/events'], ['PUT', '/api/provisioner/inventory'], ['GET', '/api/provisioner']] as const) {
      const res = await fetch(`${origin}${route}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{"step":"accepted"}' });
      expect(res.status, `${method} ${origin}${route}`).toBe(404);
    }
  }
});
