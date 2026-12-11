// A workspace as one archive on a real Docker: the real hub in its
// container, a real workspace made by scripts/add-workspace, with the stand-in agent signed in, a
// database with rows, a file in its file space and a repository with history. It is exported with
// scripts/export-workspace (encrypted, with the logins), imported with scripts/import-workspace under
// another handle, and everything is found there; the first workspace runs on as it was. Opt-in,
// because it builds Docker images and starts containers:
//
//   E2E_CONTAINERS=1 pnpm exec playwright test -c e2e/playwright.config.ts --workers=1 archive-containers
//
// Every Docker object is named board-e2e-archive-<pid>-…, or, where the scripts name it,
// board-ws-<handle>… and board-aside-<handle>… with handles of this run; all are removed at the end.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../support/browser.ts';
import { ROOT, type ServerHub } from '../support/hub.ts';
import { createAccount, signIn } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

test.skip(process.env.E2E_CONTAINERS !== '1', 'set E2E_CONTAINERS=1 to run the real hub and real workspaces, exported and imported');
test.describe.configure({ mode: 'serial' });

const P = `board-e2e-archive-${process.pid}`;
const IMAGE = { hub: `${P}-img-hub`, ws: `${P}-img-ws`, wsTest: `${P}-img-ws-test` };
const HUB = `${P}-hub`;
const HUB_DATA = `${P}-hub-data`;
const HUB_NET = `${P}-hub-net`;
const FAKE_CLI = path.join(ROOT, 'runner', 'test', 'fixtures', 'fake-cli');
const FIXTURES = path.join(ROOT, 'e2e', 'fixtures', 'containers');
/** The code the stand-in `claude` expects after its sign-in; a made-up value. */
const FAKE_CODE = 'fake-code#fake-state';
/** A made-up passphrase of this test, never a real one. */
const PASSPHRASE = 'the passphrase of this test only';

/** What the first test made, for the others. */
const shared: { archive: string; env: NodeJS.ProcessEnv; from: string; work: string } = { archive: '', env: {}, from: '', work: '' };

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

function run(command: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: opts.env ?? process.env, stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let out = '';
    let stdout = '';
    child.stdout?.on('data', (c: Buffer) => {
      out += c.toString();
      stdout += c.toString();
    });
    child.stderr?.on('data', (c: Buffer) => (out += c.toString()));
    if (opts.input !== undefined) child.stdin?.end(opts.input);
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
  const context = fs.mkdtempSync(path.join(os.tmpdir(), 'board-e2e-archive-image-'));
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

/** That a volume or a container is not there: Docker says so, not merely any failure of the look. */
function absent(kind: 'volume' | 'container', name: string): void {
  const r = docker([kind, 'inspect', name]);
  expect(r.code, `${name}: ${r.out}`).not.toBe(0);
  expect(r.out, name).toMatch(/no such (volume|container|object)/i);
}
const logs = (c: string) => docker(['logs', c]).out;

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
  const container = `board-ws-${handle}`;
  made.containers.add(container);
  made.containers.add(`board-prep-${handle}`);
  made.networks.add(container);
  for (const v of ['repo', 'home', 'db', 'files']) {
    made.volumes.add(`board-ws-${handle}-${v}`);
    made.volumes.add(`board-aside-${handle}-${v}`);
  }
  return container;
}

/** A program in a workspace's container as one of its users, as an administrator runs it. */
const as = (c: string, user: string, argv: readonly string[]): Run => docker(['exec', '-i', '--user', user, '-e', 'HOME=/tmp', '--workdir', '/', c, ...argv]);
const psql = (c: string, user: string, sql: string) => as(c, user, ['psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
const scriptEnv = (removed: string, staging: string): NodeJS.ProcessEnv => ({
  ...process.env, BOARD_HUB_CONTAINER: HUB, BOARD_WORKSPACE_IMAGE: IMAGE.wsTest, BOARD_REMOVED_DIR: removed, BOARD_ARCHIVE_STAGING: staging,
});
const signedIn = (handle: string) => server.admin('agents', handle).split('\n').some((l) => l === 'claude signed-in');

test.beforeAll(async ({ browser }) => {
  test.setTimeout(60 * 60_000);
  browserOf = browser;
  must(['version']);
  await Promise.all([build(IMAGE.hub, ['-f', path.join(ROOT, 'docker', 'hub.Dockerfile'), ROOT]), build(IMAGE.ws, ['-f', path.join(ROOT, 'docker', 'workspace.Dockerfile'), ROOT])]);
  await buildTestImage(IMAGE.wsTest, IMAGE.ws);
  const port = await freePort();
  const widgetPort = await freePort();
  const url = `http://localhost:${port}`;
  const widgetOrigin = `http://localhost:${widgetPort}`;
  made.networks.add(HUB_NET);
  must(['network', 'create', HUB_NET]);
  made.volumes.add(HUB_DATA);
  must(['volume', 'create', HUB_DATA]);
  made.containers.add(HUB);
  must([
    'run', '-d', '--name', HUB, '--network', HUB_NET, '--init', '--security-opt', 'no-new-privileges:true',
    '-e', 'MODE=server', '-e', 'HOST=0.0.0.0', '-e', 'DATA_DIR=/data', '-e', 'APP_NAME=Tilee',
    '-e', `PUBLIC_ORIGIN=${url}`, '-e', `WIDGET_ORIGIN=${widgetOrigin}`, '-e', 'ALLOWED_HOSTS=hub:4400',
    '-p', `127.0.0.1:${port}:4400`, '-p', `127.0.0.1:${widgetPort}:4401`, '-v', `${HUB_DATA}:/data`, IMAGE.hub,
  ]);
  await until('the hub', async () => (await fetch(`${url}/api/health`).catch(() => null))?.ok, 60_000);
  server = {
    url,
    widgetOrigin,
    dataDir: '',
    output: () => logs(HUB),
    admin: (...args: string[]) => must(['exec', HUB, 'node', '--disable-warning=ExperimentalWarning', 'hub/dist/admin.js', ...args]).trim(),
    skipFirstVisit: (handle: string) => {
      must(['exec', HUB, 'node', '--disable-warning=ExperimentalWarning', '-e',
        "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/data/hub.sqlite'); try { db.exec('PRAGMA busy_timeout = 5000'); db.prepare('DELETE FROM onboarding WHERE user_id = ?').run(process.argv[1]); } finally { db.close(); }",
        handle]);
    },
  };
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

test('a workspace with a database, a file, a repository with history and a signed-in stand-in agent is exported and imported under another handle, and everything is there', async () => {
  test.setTimeout(60 * 60_000);
  const from = `arc${process.pid}`;
  const to = `bea${process.pid}`;
  const A = workspaceOf(from);
  const B = workspaceOf(to);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'board-e2e-archive-'));
  made.dirs.add(work);
  fs.mkdirSync(path.join(work, 'staging'), { mode: 0o700 });
  const env = scriptEnv(path.join(work, 'removed'), path.join(work, 'staging'));
  await createAccount(server, from, 'Arc Example');
  await createAccount(server, to, 'Bea Example');
  const added = await run(path.join(ROOT, 'scripts', 'add-workspace'), [from], { env, timeoutMs: 10 * 60_000 });
  expect(added.code, added.out).toBe(0);

  // The stand-in agent, signed in through the page as a person does.
  const context = await browserOf.newContext({ baseURL: server.url });
  contexts.push(context);
  await signIn(context, server, from);
  const page: Page = await context.newPage();
  await page.goto('/');
  await openSetting(page, 'Agent sign-in');
  const agents = page.getByRole('dialog', { name: 'Agent sign-in' });
  await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Claude Code' });
  await dialog.getByRole('button', { name: 'Start sign-in' }).click();
  const field = dialog.getByLabel('Code from claude.com');
  await expect(field).toBeEnabled({ timeout: 90_000 });
  await field.fill(FAKE_CODE);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('Signed in to Claude Code', { exact: true })).toBeVisible({ timeout: 90_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await until('claude signed in, by the runner\'s report', () => signedIn(from), 120_000);
  await page.close();

  // A database with rows, a file, and a commit of its own in the repository's history. The
  // workspace has no database until its first need, which a builder's bin/board db makes; here db asks.
  await until('the database program', () => /"state": "absent"/.test(as(A, 'db', ['cat', '/run/board/db/state.json']).stdout), 120_000);
  const ensured = as(A, 'db', ['/opt/board/runner/exec/board-db', 'ensure']);
  expect(ensured.code, ensured.out).toBe(0);
  await until('the database', () => psql(A, 'work', 'create table if not exists kept (n int); delete from kept; insert into kept values (42), (43)').code === 0, 300_000, 2_000);
  expect(as(A, 'work', ['sh', '-c', 'mkdir -p /files/garmin && echo still here > /files/garmin/kept.txt']).code).toBe(0);
  const committed = as(A, 'work', ['git', '-C', '/workspace', '-c', 'user.name=Arc', '-c', 'user.email=arc@example.invalid', 'commit', '--allow-empty', '-m', 'Before the archive']);
  expect(committed.code, committed.out).toBe(0);
  const history = as(A, 'work', ['git', '-C', '/workspace', 'log', '--format=%H %s']).stdout.trim();
  expect(history).toMatch(/Before the archive/);
  const login = as(A, 'claude', ['cat', '/home/claude/.claude/.credentials.json']);
  expect(login.code, login.out).toBe(0);

  // Exported: encrypted, with the logins; the passphrase on standard input, never an argument.
  const archive = path.join(work, 'arc.tar');
  const exported = await run(path.join(ROOT, 'scripts', 'export-workspace'), [from, archive, '--encrypt', '--with-logins'], { env, input: `${PASSPHRASE}\n`, timeoutMs: 20 * 60_000 });
  console.log(exported.out);
  expect(exported.code, exported.out).toBe(0);
  expect(fs.readFileSync(archive).subarray(0, 22).toString()).toBe('age-encryption.org/v1\n');
  Object.assign(shared, { archive, env, from, work });
  expect(fs.statSync(archive).mode & 0o777).toBe(0o600);
  expect(exported.out).toMatch(/database\.dump .* by the workspace's own server/);
  // The first workspace was stopped for it and runs again, as it was.
  await until('the first runner back', () => logs(A).split('\n').filter((l) => l.includes('triggers.connected')).length >= 2, 120_000);

  // Checked only: nothing changes, and it says what it would do.
  const checked = await run(path.join(ROOT, 'scripts', 'import-workspace'), [archive, '--as', to, '--check-only'], { env, input: `${PASSPHRASE}\n`, timeoutMs: 20 * 60_000 });
  expect(checked.code, checked.out).toBe(0);
  expect(checked.out).toMatch(/Note: the archive is of "arc\d+", and it goes into "bea\d+"/);
  absent('volume', `board-ws-${to}-repo`);

  // Imported under another handle: the passphrase, then the target's handle typed.
  const imported = await run(path.join(ROOT, 'scripts', 'import-workspace'), [archive, '--as', to], { env, input: `${PASSPHRASE}\n${to}\n`, timeoutMs: 30 * 60_000 });
  console.log(imported.out);
  expect(imported.code, imported.out).toBe(0);

  // Everything is there.
  await until('the database of the imported workspace', () => {
    const r = psql(B, 'quiet', 'select string_agg(n::text, \',\' order by n) from kept');
    return r.code === 0 && r.stdout.trim() === '42,43';
  }, 300_000, 2_000);
  expect(as(B, 'work', ['cat', '/files/garmin/kept.txt']).stdout.trim()).toBe('still here');
  expect(as(B, 'work', ['git', '-C', '/workspace', 'log', '--format=%H %s']).stdout.trim()).toBe(history);
  expect(as(B, 'claude', ['cat', '/home/claude/.claude/.credentials.json']).stdout).toBe(login.stdout);
  await until('claude signed in on the imported workspace, by its runner\'s report', () => signedIn(to), 120_000);
  // Its board reached the hub through the store's own way in: the imported workspace's
  // runner uploaded its views, whose record names its repository's head, and the hub's checked read
  // of them holds (gc-snapshots looks at every view and removes nothing a board uses).
  await until('the imported workspace\'s published view', () => {
    const head = as(B, 'work', ['git', '-C', '/workspace', 'rev-parse', 'HEAD']).stdout.trim();
    const r = docker(['exec', HUB, 'cat', `/data/users/${to}/snapshots/published/.snapshot.json`]);
    return r.code === 0 && head !== '' && (JSON.parse(r.stdout) as { commit: string | null }).commit === head;
  }, 120_000, 2_000);
  expect(server.admin('gc-snapshots')).toMatch(/^store: /);
  // Owners as the image has them, never the archive's.
  expect(as(B, 'root', ['stat', '-c', '%U:%G %a', '/files/garmin/kept.txt']).stdout.trim()).toBe('work:files 664');
  expect(as(B, 'root', ['stat', '-c', '%U', '/home/claude']).stdout.trim()).toBe('claude');
  // Its own token: the first workspace's still works, and is not the second's.
  const tokenA = as(A, 'runner', ['cat', '/home/runner/.board/workspace-token']).stdout.trim();
  const tokenB = as(B, 'runner', ['cat', '/home/runner/.board/workspace-token']).stdout.trim();
  expect(tokenB).toMatch(/^bw_/);
  expect(tokenB).not.toBe(tokenA);
  // The first workspace is as it was.
  expect(psql(A, 'quiet', 'select count(*) from kept').stdout.trim()).toBe('2');
  expect(signedIn(from)).toBe(true);
  // Nothing was left aside, and no hold.
  for (const v of ['repo', 'home', 'db', 'files']) absent('volume', `board-aside-${to}-${v}`);
});

test('the real age: a changed, cut off, reordered or extended archive, and a wrong passphrase, are each refused with one and the same sentence before anything changes', async () => {
  test.setTimeout(30 * 60_000);
  expect(shared.archive).not.toBe('');
  const target = `cee${process.pid}`;
  workspaceOf(target);
  await createAccount(server, target, 'Cee Example');
  const c = fs.readFileSync(shared.archive);
  // age: the header ends with "--- <mac>\n", then a nonce of 16 bytes, then pieces of 64 KiB and 16 of tag.
  const body = c.indexOf(Buffer.from('\n---')) + 1;
  const pieces = c.indexOf(10, body) + 1 + 16;
  const piece = 65536 + 16;
  expect(c.length).toBeGreaterThan(pieces + 2 * piece);
  const reordered = Buffer.concat([c.subarray(0, pieces), c.subarray(pieces + piece, pieces + 2 * piece), c.subarray(pieces, pieces + piece), c.subarray(pieces + 2 * piece)]);
  const changed = Buffer.from(c);
  changed[pieces + piece + 100] = changed[pieces + piece + 100]! ^ 1;
  const variants: [string, Buffer, string][] = [
    ['changed', changed, PASSPHRASE],
    ['cut off', c.subarray(0, c.length - 200), PASSPHRASE],
    ['reordered', reordered, PASSPHRASE],
    ['extended', Buffer.concat([c, Buffer.from('a little more')]), PASSPHRASE],
    ['wrong passphrase', c, 'not the passphrase of this test'],
  ];
  const answers = new Set<string>();
  for (const [what, bytes, passphrase] of variants) {
    const file = path.join(shared.work, `${what.replace(/ /g, '-')}.tar`);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    const r = await run(path.join(ROOT, 'scripts', 'import-workspace'), [file, '--as', target], { env: shared.env, input: `${passphrase}\n${target}\n`, timeoutMs: 10 * 60_000 });
    expect(r.code, `${what}: ${r.out}`).toBe(1);
    const said = r.out.trim().split('\n').filter((l) => l.startsWith('import-workspace:'));
    expect(said, what).toHaveLength(1);
    answers.add(said[0]!);
    expect(r.out, what).not.toMatch(/archive-tool:/);
  }
  expect([...answers]).toEqual(['import-workspace: the archive could not be opened: the passphrase is wrong, or the archive was changed, cut off or damaged; nothing was changed']);
  absent('volume', `board-ws-${target}-repo`);
  // age itself opens the archive without these scripts, with the passphrase as typed.
  const opened = spawnSync('docker', ['run', '--rm', '-i', '--network', 'none', '--entrypoint', 'sh', IMAGE.wsTest, '-c', 'IFS= read -r p; exec 3<<EOF\n$p\nEOF\nAGE_PASSPHRASE_FD=3 age -d -j batchpass | head -c 512 | grep -c manifest.json'], {
    input: Buffer.concat([Buffer.from(`${PASSPHRASE}\n`), c]),
    timeout: 120_000,
  });
  expect(opened.stdout.toString().trim()).toBe('1');
});

test('a workspace that never made its database is exported without one and imported without one, and the imported workspace makes its own at its first need', async () => {
  test.setTimeout(40 * 60_000);
  expect(shared.from).not.toBe('');
  const from = `gil${process.pid}`;
  const to = `hal${process.pid}`;
  const G = workspaceOf(from);
  const H = workspaceOf(to);
  await createAccount(server, from, 'Gil Example');
  await createAccount(server, to, 'Hal Example');
  const added = await run(path.join(ROOT, 'scripts', 'add-workspace'), [from], { env: shared.env, timeoutMs: 10 * 60_000 });
  expect(added.code, added.out).toBe(0);
  const state = (c: string) => as(c, 'db', ['cat', '/run/board/db/state.json']).stdout;
  await until('the first workspace\'s database program, without a database', () => /"state": "absent"/.test(state(G)), 120_000);
  const archive = path.join(shared.work, 'gil.tar');
  const exported = await run(path.join(ROOT, 'scripts', 'export-workspace'), [from, archive], { env: shared.env, timeoutMs: 20 * 60_000 });
  expect(exported.code, exported.out).toBe(0);
  expect(exported.out).toMatch(/no database yet/);
  const listed = spawnSync('tar', ['-tf', archive], { encoding: 'utf8' });
  expect(listed.status, listed.stderr).toBe(0);
  const members = listed.stdout.split('\n');
  expect(members).toContain('manifest.json');
  expect(members).not.toContain('database.dump');
  const imported = await run(path.join(ROOT, 'scripts', 'import-workspace'), [archive, '--as', to], { env: shared.env, input: `${to}\n`, timeoutMs: 30 * 60_000 });
  console.log(imported.out);
  expect(imported.code, imported.out).toBe(0);
  expect(imported.out).not.toMatch(/Putting its database back/);
  // None was made: the volume is empty, and the program says so.
  await until('the imported workspace\'s database program, without a database', () => /"state": "absent"/.test(state(H)), 120_000);
  const looked = as(H, 'db', ['ls', '-A', '/var/lib/board/db']);
  expect(looked.code, looked.out).toBe(0);
  expect(looked.stdout.trim()).toBe('');
  // Its first need makes it, as for any new workspace.
  const ensured = as(H, 'db', ['/opt/board/runner/exec/board-db', 'ensure']);
  expect(ensured.code, ensured.out).toBe(0);
  await until('the database made at its first need', () => psql(H, 'work', 'create table if not exists first_need (n int); select 1').code === 0, 300_000, 2_000);
  expect(state(H)).toMatch(/"state": "ready"/);
});

/**
 * Made in the first workspace by `sql`, exported without encryption, imported into a new account with
 * the allowance `allowance`: the import's restore must fail, and the account be as before. What the
 * import said, with the watch's sentence if it ended the restore (how many bytes it saw, and the bound).
 */
async function boundedImport(what: string, sql: string, undo: string, allowance: string): Promise<{ out: string; watched: { grew: number; bound: number } | null; started: number }> {
  const A = `board-ws-${shared.from}`;
  const crafted = psql(A, 'work', sql);
  expect(crafted.code, crafted.out).toBe(0);
  try {
    const archive = path.join(shared.work, `${what}.tar`);
    const exported = await run(path.join(ROOT, 'scripts', 'export-workspace'), [shared.from, archive], { env: shared.env, timeoutMs: 20 * 60_000 });
    expect(exported.code, exported.out).toBe(0);
    // A dump of kilobytes.
    const target = `${what.slice(0, 3)}${process.pid}`;
    workspaceOf(target);
    await createAccount(server, target, `${what} Example`);
    const started = Date.now();
    const imported = await run(path.join(ROOT, 'scripts', 'import-workspace'), [archive, '--as', target], {
      env: { ...shared.env, BOARD_WS_ALLOWANCE: allowance }, input: `${target}\n`, timeoutMs: 20 * 60_000,
    });
    console.log(imported.out);
    expect(imported.code).toBe(1);
    expect(imported.out.trim().split('\n').at(-1)).toBe(`${target} has no workspace, as before.`);
    for (const v of ['repo', 'home', 'db', 'files']) absent('volume', `board-ws-${target}-${v}`);
    absent('container', `board-ws-${target}`);
    const said = imported.out.match(/The putting back was ended: the database and its temporary files grew to (\d+) bytes, beyond the (\d+) it may take/);
    if (said) console.log(`${what}: the bounded restore ended at ${said[1]} bytes (bound ${said[2]}) within ${((Date.now() - started) / 1000).toFixed(0)} s`);
    return { out: imported.out, watched: said ? { grew: Number(said[1]), bound: Number(said[2]) } : null, started };
  } finally {
    psql(A, 'work', undo);
  }
}

/**
 * What the watch may let pass beyond its bound: what the database writes between two looks, a tenth of
 * a second apart. It must stay within half the import's free-disk margin of 512 MB, the room the import
 * keeps for it beside what the archive unpacks to. Measured: 22 to 98 MB on the two test machines.
 */
const WATCH_PASSES_AT_MOST = 256 * 1024 * 1024;

test('a dump whose materialized view would grow to gigabytes is stopped by the restore\'s bound, and the import puts the account back', async () => {
  test.setTimeout(30 * 60_000);
  expect(shared.from).not.toBe('');
  const r = await boundedImport('dee',
    "create table n(v int); insert into n values (1); create materialized view big as select repeat('x', 1000) as t from generate_series(1, (select v from n)); update n set v = 2000000;",
    'drop materialized view big; drop table n;', '300m');
  expect(r.watched, r.out).not.toBeNull();
  expect(r.watched!.grew - r.watched!.bound).toBeLessThan(WATCH_PASSES_AT_MOST);
});

test('a dump whose function renames its own session is still watched and ended: by the role backup, not by a name', async () => {
  test.setTimeout(30 * 60_000);
  expect(shared.from).not.toBe('');
  // quiet() is checked at every copied row, before the view is refreshed, and sets the session's application_name.
  const r = await boundedImport('eve',
    "create function quiet() returns boolean language sql volatile as $$ select set_config('application_name', 'not-watched', false) is not null $$; " +
      "create table a(x int check (public.quiet())); insert into a values (1); " +
      "create table n(v int); insert into n values (1); create materialized view big as select repeat('x', 1000) as t from generate_series(1, (select v from n)); update n set v = 2000000;",
    'drop materialized view big; drop table n; drop table a; drop function quiet();', '300m');
  expect(r.watched, r.out).not.toBeNull();
  expect(r.watched!.grew - r.watched!.bound).toBeLessThan(WATCH_PASSES_AT_MOST);
});

test('a dump whose refresh sorts gigabytes into temporary files is refused by PostgreSQL at the bound: its temporary files are limited hard', async () => {
  test.setTimeout(30 * 60_000);
  expect(shared.from).not.toBe('');
  // The sort writes all of it to temporary files before a single row of the view; the database itself stays small,
  // and the function renames its session, as in the test before.
  const r = await boundedImport('fay',
    "create function quiet() returns boolean language sql volatile as $$ select set_config('application_name', 'not-watched', false) is not null $$; " +
      "create table a(x int check (public.quiet())); insert into a values (1); " +
      "create table n(v int); insert into n values (1); create materialized view big as select repeat('x', 1000) as t from generate_series(1, (select v from n)) order by random(); update n set v = 3000000;",
    'drop materialized view big; drop table n; drop table a; drop function quiet();', '150m');
  // The limit restore-database gave the role backup, from what the bound leaves beside the database ...
  const limited = r.out.match(/Temporary files of the restore are limited to (\d+) kB \(temp_file_limit of the role backup: what the bound of (\d+) bytes leaves beside the database's (\d+), less a sixteenth;/);
  expect(limited, r.out).not.toBeNull();
  const [kb, bound, before] = [Number(limited![1]), Number(limited![2]), Number(limited![3])];
  expect(before + kb * 1024).toBeLessThanOrEqual(bound);
  expect(kb * 1024).toBeGreaterThanOrEqual(Math.floor(((bound - before) * 15) / 16) - 2048);
  // ... and PostgreSQL's own refusal at it: the view did not come back, and nothing passed the bound.
  expect(r.out).toMatch(new RegExp(`did not come back: MATERIALIZED VIEW DATA (public )?big [\\s\\S]*temporary file size exceeds temp_file_limit \\(${kb}kB\\)`));
  expect(r.watched, 'the watch had nothing to end').toBeNull();
  console.log(`fay: refused by PostgreSQL at its temp_file_limit of ${kb} kB (bound ${bound}, the database ${before} before) within ${((Date.now() - r.started) / 1000).toFixed(0)} s`);
});
