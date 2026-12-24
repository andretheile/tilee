// scripts/export-workspace and scripts/import-workspace as they are, with a stand-in for `docker`
// (fixtures/fake-docker.py: volumes are folders, the hub's admin CLI runs from source, board-db's own
// `cluster` decides where the database lies). The same on real Docker is
// e2e/tests/archive-containers.spec.ts.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { AccountStore, openHubDb } from '../src/accounts.ts';
import { hashPassword } from '../src/secrets.ts';
import { SecretReports } from '../src/secret-reports.ts';
import { AccountFiles } from '../src/account-files.ts';
import { AccountRecords } from '../src/account-records.ts';
import { DataStore } from '../src/store.ts';
import { heldNow } from '../src/workspace-hold.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FAKE = path.join(ROOT, 'hub/test/fixtures/fake-docker.py');
const STAND_IN_AGE = path.join(ROOT, 'hub/test/fixtures/stand-in-age');
const PASSWORD = await hashPassword('correct-horse-battery-staple');
const PASSPHRASE = 'a passphrase of some length';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Machine {
  root: string;
  hubData: string;
  env: NodeJS.ProcessEnv;
  log(): string[][];
  state(): Record<string, any>;
  setState(patch: Record<string, unknown>): void;
  vol(name: string): string;
}

async function machine(containers: Record<string, { running: boolean; labels?: Record<string, string> }> = {}, networks: Record<string, { labels?: Record<string, string> }> = {}): Promise<Machine> {
  const root = await tempDir('archive-machine-');
  const bin = path.join(root, 'bin');
  const hubData = path.join(root, 'hub-data');
  for (const d of [bin, hubData, path.join(root, 'volumes')]) fs.mkdirSync(d);
  fs.mkdirSync(path.join(root, 'staging'), { mode: 0o700 });
  fs.symlinkSync(FAKE, path.join(bin, 'docker'));
  fs.symlinkSync(STAND_IN_AGE, path.join(bin, 'age'));
  const all = { 'board-hub': { running: true }, ...containers };
  fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify({ containers: all, networks, volumeLabels: {} }));
  const m: Machine = {
    root,
    hubData,
    env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_ROOT: root, HUB_DATA: hubData, REPO: ROOT, NODE_OPTIONS: '',
      BOARD_WS_ROUTES_CHECKED: 'left-out', BOARD_WS_ALLOWANCE: '64m', BOARD_REMOVED_DIR: path.join(root, 'removed'), BOARD_ARCHIVE_STAGING: path.join(root, 'staging'),
    },
    log: () => (fs.existsSync(path.join(root, 'log.txt')) ? fs.readFileSync(path.join(root, 'log.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]) : []),
    state: () => JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')),
    setState: (patch) => fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify({ ...m.state(), ...patch })),
    vol: (name) => path.join(root, 'volumes', name),
  };
  return m;
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function accounts(m: Machine, ...handles: string[]): void {
  const db = openHubDb(m.hubData);
  try {
    const store = new AccountStore(db, Date.now, null, idFor);
    for (const h of handles) store.acceptInvite(store.createInvite(h), { handle: h, name: h, password: PASSWORD });
  } finally {
    db.close();
  }
}

/** A workspace as the image lays out its volumes, its database where board-db puts it (17/). */
async function workspace(m: Machine, handle: string, db: 'cluster' | 'none' | 'damaged' = 'cluster'): Promise<void> {
  const v = (k: string) => m.vol(`board-ws-${handle}-${k}`);
  write(path.join(v('repo'), 'board.json'), '{"version":1}\n');
  write(path.join(v('repo'), 'widgets/runs/index.html'), `<p>runs of ${handle}</p>\n`);
  write(path.join(v('home'), 'runner/.board/secrets.json'), '{"API_KEY":"the-value-of-the-secret"}\n');
  write(path.join(v('home'), 'runner/.board/workspace-token'), 'bw_tokentokentokentokentokentokentokentokento\n');
  write(path.join(v('home'), 'claude/.claude/.credentials.json'), '{"accessToken":"sk-ant-oat-login"}\n');
  write(path.join(v('home'), 'work/.config/gh/hosts.yml'), 'github.com:\n  oauth_token: gho_token\n');
  write(path.join(v('home'), 'work/.git-credentials'), 'https://x:ghp_pushtoken@github.com\n');
  write(path.join(v('home'), 'work/notes.md'), 'notes\n');
  fs.mkdirSync(v('db'), { recursive: true });
  if (db === 'cluster') write(path.join(v('db'), '17/PG_VERSION'), '17\n');
  if (db === 'damaged') write(path.join(v('db'), '17/base/1'), 'half a cluster');
  write(path.join(v('files'), 'garmin/2026-12-01.fit'), 'fit file');
  const db2 = openHubDb(m.hubData);
  const files = new AccountFiles(m.hubData);
  const store = new DataStore(files);
  try {
    await store.write(idFor(handle), 'runs', '{"km":[5,10]}', { by: idFor(handle) });
    const secrets = new SecretReports(db2);
    secrets.setMarked(idFor(handle), true);
    const own = await new AccountRecords(files).of(idFor(handle));
    secrets.report(own, [{ name: 'API_KEY', updatedAt: '2026-12-01T12:00:00.000Z' }], { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }, true);
    await own.saved();
  } finally {
    await files.close();
    db2.close();
  }
}

function run(m: Machine, script: string, args: string[], input = '') {
  const r = spawnSync('bash', [path.join(ROOT, 'scripts', script), ...args], { env: m.env, encoding: 'utf8', input, timeout: 120_000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

function partMembers(archive: string, part: string): string[] {
  const dir = fs.mkdtempSync(path.join(path.dirname(archive), 'members-'));
  spawnSync('tar', ['-xf', archive, '-C', dir, part]);
  return spawnSync('tar', ['-tzf', path.join(dir, part)], { encoding: 'utf8' }).stdout.trim().split('\n');
}

const manifestOf = (archive: string) => JSON.parse(spawnSync('tar', ['-xOf', archive, 'manifest.json'], { encoding: 'utf8' }).stdout) as Record<string, any>;
const calls = (m: Machine) => m.log().map((c) => c.join(' '));

/** An encrypted archive opened with the stand-in age, as `age -d` would. */
function opened(m: Machine, archive: string, passphrase: string): string {
  const out = `${archive}.opened.tar`;
  const r = spawnSync('python3', ['-I', path.join(ROOT, 'scripts/archive-tool.py'), 'unseal', '--output', out], {
    input: Buffer.concat([Buffer.from(`${passphrase}\n`), fs.readFileSync(archive)]),
    env: m.env,
  });
  expect(r.status, r.stderr?.toString()).toBe(0);
  return out;
}

describe('scripts/export-workspace', () => {
  it('takes the database where board-db keeps it (17/), by its own server, after the workspace was stopped; starts it again', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice');
    await workspace(m, 'alice');
    const out = path.join(m.root, 'alice.tar');
    const r = run(m, 'export-workspace', ['alice', out]);
    expect(r.status, r.out).toBe(0);
    const manifest = manifestOf(out);
    expect(Object.keys(manifest.parts)).toEqual(['hub.json', 'repo.tar.gz', 'files.tar.gz', 'database.dump']);
    expect(manifest).toMatchObject({ handle: 'alice', live: false, sizes: { database: { bytes: 7654321 } } });
    expect(manifest.accountCreatedAt).toMatch(/^\d{4}-/);
    // Signed by this server: manifest.mac comes right after the manifest.
    expect(spawnSync('tar', ['-tf', out], { encoding: 'utf8' }).stdout.split('\n').slice(0, 2)).toEqual(['manifest.json', 'manifest.mac']);
    const log = calls(m);
    const stop = log.indexOf('stop board-ws-alice');
    const dump = log.findIndex((c) => c.startsWith('run') && c.endsWith('board-db dump'));
    const rows = log.findIndex((c) => c.includes('export-account alice'));
    const firstPart = log.findIndex((c) => c.includes('pack-part'));
    expect(stop).toBeGreaterThan(0);
    expect(log.some((c) => c.startsWith('exec') && c.includes('pg_dump'))).toBe(false);
    expect(stop).toBeLessThan(dump);
    expect(stop).toBeLessThan(rows);
    expect(stop).toBeLessThan(firstPart);
    // Held meanwhile (with its owner, renewed), released at the end, and started again.
    expect(log.findIndex((c) => /hold alice --owner \S+ --minutes 10 --why export/.test(c))).toBeLessThan(stop);
    expect(log.some((c) => /hold alice --release --owner/.test(c))).toBe(true);
    expect(heldNow(m.hubData, idFor('alice'))).toBeNull();
    expect(m.state().containers['board-ws-alice'].running).toBe(true);
    expect(fs.statSync(out).mode & 0o777).toBe(0o600);
    // The export checked its own archive with the import's checker; its staging folder is gone.
    expect(log.some((c) => c.includes('archive-tool.py check --archive -'))).toBe(true);
    expect(fs.readdirSync(path.join(m.root, 'staging'))).toEqual([]);
  }, 60_000);

  it('--live dumps the running database with each project\'s schema board-db names, and the manifest says so', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice');
    await workspace(m, 'alice');
    m.setState({ projectSchemas: ['coach', 'sleep_log'] });
    const out = path.join(m.root, 'alice.tar');
    const r = run(m, 'export-workspace', ['alice', out, '--live']);
    expect(r.status, r.out).toBe(0);
    expect(calls(m).filter((c) => c.includes('pg_dump'))).toEqual([
      'exec --user db board-ws-alice pg_dump --username=backup --dbname=board --schema=public --schema=coach --schema=sleep_log --large-objects --format=custom --compress=6',
    ]);
    expect(manifestOf(out).contents).toContain("the database, dumped by its own server: the schema public and each project's schema");
  }, 60_000);

  it('a database volume that holds something but no cluster stops the export; it is never "none yet"', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice');
    await workspace(m, 'alice', 'damaged');
    const out = path.join(m.root, 'alice.tar');
    const r = run(m, 'export-workspace', ['alice', out]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/the database of "alice" cannot be taken: .*holds files but no PG_VERSION/);
    expect(fs.existsSync(out)).toBe(false);
    expect(m.state().containers['board-ws-alice'].running).toBe(true);
    expect(fs.readdirSync(path.join(m.root, 'staging'))).toEqual([]);
  }, 60_000);

  it('a workspace that sleeps is taken as it lies, not started', async () => {
    const m = await machine({ 'board-ws-alice': { running: false } });
    accounts(m, 'alice');
    await workspace(m, 'alice', 'none');
    const out = path.join(m.root, 'alice.tar');
    const r = run(m, 'export-workspace', ['alice', out]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/taken as it lies/);
    expect(calls(m).some((c) => c.startsWith('start '))).toBe(false);
    expect(m.state().containers['board-ws-alice'].running).toBe(false);
    expect(manifestOf(out).notes).toContain('The workspace had no database yet.');
  }, 60_000);

  it('without --encrypt: no home at all, no secret value, no token, no sign-in; it names what it lacks and that the person\'s own files may hold secrets', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice');
    await workspace(m, 'alice');
    for (const [p, text] of [['work/.npmrc', '//registry/:_authToken=npm_x\n'], ['work/.aws/credentials', '[default]\nk=v\n'], ['script/.garminconnect/oauth2_token.json', '{}']] as const) write(m.vol(`board-ws-alice-home/${p}`), text);
    const out = path.join(m.root, 'alice.tar');
    expect(run(m, 'export-workspace', ['alice', out, '--with-logins']).out).toMatch(/--with-logins needs --encrypt/);
    expect(run(m, 'export-workspace', ['alice', out, '--passphrase-file', '/dev/null']).out).toMatch(/never given as a file/);
    const r = run(m, 'export-workspace', ['alice', out]);
    expect(r.status, r.out).toBe(0);
    const members = spawnSync('tar', ['-tf', out], { encoding: 'utf8' }).stdout.trim().split('\n');
    expect(members).not.toContain('home.tar.gz');
    expect(fs.readFileSync(out).includes(Buffer.from('the-value-of-the-secret'))).toBe(false);
    const manifest = manifestOf(out);
    expect(manifest.missing.join('\n')).toMatch(/the homes of the workspace's users: .*the values of the secrets \(API_KEY\).*an archive without --encrypt holds no home/);
    expect(manifest.notes.join('\n')).toMatch(/may still hold secrets of the person's own/);
    expect(r.out).toMatch(/It does not hold:/);
  }, 60_000);

  it('with --encrypt and --with-logins: the passphrase from standard input as typed, never an argument; the archive in age\'s format, the secret and the login inside', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice');
    await workspace(m, 'alice');
    const out = path.join(m.root, 'alice.tar');
    const r = run(m, 'export-workspace', ['alice', out, '--encrypt', '--with-logins'], ` ${PASSPHRASE} \n`);
    expect(r.status, r.out).toBe(0);
    expect(fs.readFileSync(out).subarray(0, 22).toString()).toBe('age-encryption.org/v1\n');
    expect(fs.readFileSync(out).includes(Buffer.from('the-value-of-the-secret'))).toBe(false);
    expect(calls(m).some((c) => c.includes(PASSPHRASE))).toBe(false);
    const clear = opened(m, out, ` ${PASSPHRASE} `);
    const home = partMembers(clear, 'home.tar.gz');
    expect(home).toContain('runner/.board/secrets.json');
    expect(home).toContain('claude/.claude/.credentials.json');
    expect(home).not.toContain('runner/.board/workspace-token');
    expect(manifestOf(clear)).toMatchObject({ withLogins: true });
    expect(r.out).toMatch(/age --decrypt --output /);
  }, 60_000);

  it('an account whose workspace is on the person\'s own machine is not exported', async () => {
    const m = await machine();
    accounts(m, 'bob');
    const db = openHubDb(m.hubData);
    db.prepare(`UPDATE users SET workspace_mode = 'byo' WHERE id = '${idFor('bob')}'`).run();
    db.close();
    const r = run(m, 'export-workspace', ['bob', path.join(m.root, 'bob.tar')]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/"bob" has no workspace on this server to export: it runs on the person's own machine, whose volumes are not here, and an archive of it is not built; nothing was changed/);
  }, 60_000);

  it('an account whose board lives on the hub has no workspace to export, and says so; one whose hub board waits to be handed over is not exported until that ended', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'carol');
    await workspace(m, 'alice', 'none');
    const db = openHubDb(m.hubData);
    db.prepare(`UPDATE users SET workspace_mode = 'hub' WHERE id = '${idFor('carol')}'`).run();
    db.prepare(`UPDATE users SET board_handover = ? WHERE id = '${idFor('alice')}'`).run('cd'.repeat(20));
    db.close();
    const hub = run(m, 'export-workspace', ['carol', path.join(m.root, 'carol.tar')]);
    expect(hub.status).toBe(1);
    expect(hub.out).toMatch(/"carol" has no workspace to export: its board lives on the hub, and an archive is of a workspace; nothing was changed/);
    const before = calls(m).length;
    const waits = run(m, 'export-workspace', ['alice', path.join(m.root, 'alice.tar')]);
    expect(waits.status).toBe(1);
    expect(waits.out).toMatch(/the board of "alice" waits to be handed over from the hub to its workspace.*end-handover alice/);
    // Refused before the hold and before the workspace is stopped.
    expect(m.log().slice(before).some((c) => c[0] === 'stop' || c.includes('--owner'))).toBe(false);
    expect(m.state().containers['board-ws-alice'].running).toBe(true);
    expect(fs.existsSync(path.join(m.root, 'alice.tar'))).toBe(false);
  }, 60_000);

  it('the staging folder must be the administrator\'s alone', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice');
    await workspace(m, 'alice');
    fs.chmodSync(path.join(m.root, 'staging'), 0o777);
    const r = run(m, 'export-workspace', ['alice', path.join(m.root, 'alice.tar')]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/must be yours alone \(mode 700\)/);
  }, 60_000);
});

/** An archive of alice's workspace, exported by the script, for the import tests. */
async function aliceArchive(m: Machine, args: string[] = [], input = ''): Promise<string> {
  const out = path.join(m.root, `alice-${Math.random().toString(36).slice(2)}.tar`);
  const r = run(m, 'export-workspace', ['alice', out, ...args], input);
  expect(r.status, r.out).toBe(0);
  return out;
}

describe('scripts/import-workspace', () => {
  it('always names its target; shows what the archive is and what the target is; changes nothing until the handle is typed', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'victim');
    await workspace(m, 'alice', 'none');
    const archive = await aliceArchive(m);
    expect(run(m, 'import-workspace', [archive]).out).toMatch(/an import always names its target: .*--as <handle>/);
    expect(run(m, 'import-workspace', [archive, '--as', 'victim', '--yes']).out).toMatch(/--yes is not taken/);
    const before = calls(m).length;
    const r = run(m, 'import-workspace', [archive, '--as', 'victim']);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/from: +this server \(its MAC holds\)/);
    expect(r.out).toMatch(/account: +alice, made /);
    expect(r.out).toMatch(/The target "victim"[\s\S]*workspace: none yet/);
    expect(r.out).toMatch(/Note: the archive is of "alice", and it goes into "victim"/);
    expect(r.out).toMatch(/no restore, but a move or a copy \(it is of "alice", not of "victim"\)/);
    expect(r.out).toMatch(/not confirmed; nothing was changed/);
    const after = m.log().slice(before);
    expect(after.some((c) => c[0] === 'volume' && c[1] === 'create')).toBe(false);
    expect(after.some((c) => c.includes('hold') && !c.includes('--check'))).toBe(false);
    expect(fs.existsSync(m.vol('board-ws-victim-repo'))).toBe(false);
    expect(fs.readdirSync(path.join(m.root, 'staging'))).toEqual([]);
  }, 90_000);

  it('refuses an archive whose manifest and hub rows name different accounts, before anything changes', async () => {
    const m = await machine({ 'board-ws-mallory': { running: true } });
    accounts(m, 'mallory', 'victim');
    await workspace(m, 'mallory', 'none');
    const out = path.join(m.root, 'mallory.tar');
    expect(run(m, 'export-workspace', ['mallory', out]).status).toBe(0);
    // The manifest is changed to name "victim", and the archive packed again with its checksums (and without a MAC).
    const dir = fs.mkdtempSync(path.join(m.root, 'repack-'));
    spawnSync('tar', ['-xf', out, '-C', dir]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    for (const f of ['manifest.json', 'manifest.mac']) fs.rmSync(path.join(dir, f));
    fs.writeFileSync(path.join(m.root, 'm.in'), JSON.stringify({ ...manifest, handle: 'victim', parts: undefined, version: undefined }));
    const tool = (args: string[]) => spawnSync('python3', ['-I', path.join(ROOT, 'scripts/archive-tool.py'), ...args]).status;
    expect(tool(['pack-manifest', '--parts-dir', dir, '--manifest', path.join(m.root, 'm.in'), '--output', path.join(m.root, 'm.json')])).toBe(0);
    const forged = path.join(m.root, 'forged.tar');
    expect(tool(['pack', '--parts-dir', dir, '--manifest-file', path.join(m.root, 'm.json'), '--output', forged])).toBe(0);
    const r = run(m, 'import-workspace', [forged, '--as', 'victim'], 'victim\n');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/rows for the hub are refused; nothing was changed: .*name different accounts or servers/);
    expect(fs.existsSync(m.vol('board-ws-victim-repo'))).toBe(false);
  }, 90_000);

  it('an archive whose database holds projects\' schemas is taken, also into an account without those projects; the person is told what comes back and what does not', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice');
    const archive = await aliceArchive(m);
    m.setState({ dumpSchemas: ['coach', 'sleep_log'] });
    const moved = run(m, 'import-workspace', [archive, '--as', 'bob', '--check-only']);
    expect(moved.status, moved.out).toBe(0);
    expect(moved.out).toMatch(/projects: +the data of coach, sleep_log, in the database \(each project's schema\)/);
    expect(moved.out).toContain("The projects' data (coach, sleep_log) comes back in the database, the projects do not: a project added again under the same name finds its data, builds its environment and needs its sign-in again.");
    const restored = run(m, 'import-workspace', [archive, '--as', 'alice', '--replace', '--check-only']);
    expect(restored.status, restored.out).toBe(0);
    expect(restored.out).toContain("The projects' data (coach, sleep_log) comes back in the database; each project the account still has finds it, rebuilds its environment and needs its sign-in again.");
    m.setState({ dumpSchemas: [] });
    expect(run(m, 'import-workspace', [archive, '--as', 'bob', '--check-only']).out).not.toMatch(/projects' data|projects: /);
  }, 120_000);

  it('the import\'s look at a dump names the projects\' schemas as the restore takes them: a schema under a project\'s name, whatever owner the dump names', async () => {
    const dir = await tempDir('measure-dump-');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    write(path.join(bin, 'pg_restore'), [
      '#!/bin/sh',
      'if [ "$1" = --list ]; then',
      "  printf '%s\\n' ';' '6; 2615 16389 SCHEMA - coach board_rw' '7; 2615 16390 SCHEMA - board db' '8; 2615 16391 SCHEMA - board board_rw' '9; 2615 16392 SCHEMA - Odd board_rw' '10; 2615 16393 SCHEMA - tides proj_tides' '215; 1259 16400 TABLE coach activities board_rw' '11; 2615 16394 SCHEMA - pg_x board_rw' '12; 2615 16395 SCHEMA - sleep_log board_rw' '13; 2615 16396 SCHEMA - runs' '14; 2615 16397 SCHEMA - information_schema db'",
      'else echo "CREATE TABLE coach.activities ();"; fi',
    ].join('\n') + '\n');
    fs.chmodSync(path.join(bin, 'pg_restore'), 0o755);
    const dump = path.join(dir, 'database.dump');
    fs.writeFileSync(dump, 'PGDMP a dump');
    const r = spawnSync('python3', ['-I', path.join(ROOT, 'scripts/archive-tool.py'), 'measure-dump', '--dump', dump, '--max', '1000000'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ bytes: 34, entries: 10, schemas: ['coach', 'runs', 'sleep_log', 'tides'] });
  });

  it('--check-only makes every check and shows everything, and changes nothing; the data limit is one of them', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    const files = new AccountFiles(m.hubData);
    const store = new DataStore(files);
    try {
      for (const w of ['big-a', 'big-b']) await store.write(idFor('alice'), w, JSON.stringify({ pad: 'x'.repeat(700 * 1024) }), { by: idFor('alice') });
    } finally {
      await files.close();
    }
    const archive = await aliceArchive(m);
    const before = calls(m).length;
    const r = run(m, 'import-workspace', [archive, '--as', 'bob', '--check-only']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/Checked; nothing was changed/);
    expect(m.log().slice(before).some((c) => (c[0] === 'volume' && c[1] === 'create') || (c.includes('hold') && !c.includes('--check')))).toBe(false);
    m.env.DATA_LIMIT_MB = '1';
    const limited = run(m, 'import-workspace', [archive, '--as', 'bob', '--check-only']);
    delete m.env.DATA_LIMIT_MB;
    expect(limited.status).toBe(1);
    expect(limited.out).toMatch(/rows for the hub are refused; nothing was changed: .*exceeds this server's data limit/);
  }, 90_000);

  it('into an account without a workspace: every part in its volume, a new token, the hub\'s rows last', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    const archive = await aliceArchive(m, ['--encrypt', '--with-logins'], `${PASSPHRASE}\n`);
    const wrong = run(m, 'import-workspace', [archive, '--as', 'bob'], 'not the passphrase at all\nbob\n');
    expect(wrong.out).toMatch(/the archive could not be opened: the passphrase is wrong, or the archive was changed, cut off or damaged; nothing was changed/);
    const r = run(m, 'import-workspace', [archive, '--as', 'bob'], `${PASSPHRASE}\nbob\n`);
    expect(r.status, r.out).toBe(0);
    expect(fs.readFileSync(m.vol('board-ws-bob-repo/widgets/runs/index.html'), 'utf8')).toBe('<p>runs of alice</p>\n');
    expect(fs.readFileSync(m.vol('board-ws-bob-files/garmin/2026-12-01.fit'), 'utf8')).toBe('fit file');
    expect(fs.existsSync(m.vol('board-ws-bob-home/claude/.claude/.credentials.json'))).toBe(true);
    expect(fs.readFileSync(m.vol('board-ws-bob-home/runner/.board/workspace-token'), 'utf8')).toMatch(/^bw_/);
    expect(fs.readFileSync(m.vol('board-ws-bob-home/runner/.board/workspace-token'), 'utf8')).not.toMatch(/tokentoken/);
    const log = calls(m);
    const start = log.findIndex((c) => c.startsWith('run --detach') && c.includes('board-ws-bob'));
    const rows = log.findIndex((c) => c.includes('import-account bob --framed --opened-encrypted --keep-since'));
    expect(start).toBeGreaterThan(0);
    expect(rows).toBeGreaterThan(start);
    const files = new AccountFiles(m.hubData);
    const store = new DataStore(files);
    try {
      expect((await store.get(idFor('bob'), 'runs'))?.json).toBe('{"km":[5,10]}');
    } finally {
      await files.close();
    }
    expect(heldNow(m.hubData, idFor('bob'))).toBeNull();
    expect(r.out.trim().split('\n').at(-1)).toBe('Imported the archive of "alice" into "bob".');
  }, 120_000);

  it('the opened copy of an encrypted archive is not encrypted: its home is refused, whatever its manifest says', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    const archive = await aliceArchive(m, ['--encrypt', '--with-logins'], `${PASSPHRASE}\n`);
    const clear = opened(m, archive, PASSPHRASE);
    const r = run(m, 'import-workspace', [clear, '--as', 'bob'], 'bob\n');
    expect(r.status).toBe(1);
    expect(r.out).not.toMatch(/Passphrase/);
    expect(r.out).toMatch(/the archive is refused; nothing was changed: an archive that is not encrypted never carries a home/);
    expect(fs.existsSync(m.vol('board-ws-bob-home'))).toBe(false);
  }, 120_000);

  it('a failure after the first change leaves the account as it was: no volumes, no rows, and the last sentence says so', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'victim');
    await workspace(m, 'alice', 'none');
    const archive = await aliceArchive(m);
    m.setState({ networkCreateFails: true });
    const r = run(m, 'import-workspace', [archive, '--as', 'victim'], 'victim\n');
    expect(r.status).toBe(1);
    expect(r.out.trim().split('\n').at(-1)).toBe('victim has no workspace, as before.');
    expect(m.log().some((c) => c.includes('import-account') && c.includes('victim') && !c.includes('--check-only'))).toBe(false);
    for (const k of ['repo', 'home', 'db', 'files']) expect(fs.existsSync(m.vol(`board-ws-victim-${k}`))).toBe(false);
    const db = openHubDb(m.hubData);
    try {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM pages WHERE user_id = '${idFor('victim')}'`).get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
    expect(fs.existsSync(path.join(m.hubData, 'users', idFor('victim'), 'data.sqlite'))).toBe(false);
    m.setState({ networkCreateFails: false });
    const again = run(m, 'import-workspace', [archive, '--as', 'victim'], 'victim\n');
    expect(again.status, again.out).toBe(0);
  }, 120_000);

  it('--replace keeps what it replaces aside and puts it back when the new one does not come up; only the administrator\'s --replace is passed on', async () => {
    const m = await machine({ 'board-ws-alice': { running: true }, 'board-ws-bob': { running: true } }, { 'board-ws-bob': {} });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    await workspace(m, 'bob', 'none');
    write(m.vol('board-ws-bob-files/precious.txt'), 'only bob has this');
    const archive = await aliceArchive(m);
    expect(run(m, 'import-workspace', [archive, '--as', 'bob'], 'bob\n').out).toMatch(/"bob" has a workspace on this server and data on the hub, which an import would replace; give --replace/);
    m.setState({ failStarts: 1 });
    const r = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/Kept board-ws-bob-files aside as board-aside-bob-files/);
    expect(r.out.trim().split('\n').at(-1)).toBe('The workspace of bob is back as it was, with a new workspace token.');
    expect(fs.readFileSync(m.vol('board-ws-bob-files/precious.txt'), 'utf8')).toBe('only bob has this');
    expect(fs.readFileSync(m.vol('board-ws-bob-repo/widgets/runs/index.html'), 'utf8')).toBe('<p>runs of bob</p>\n');
    expect(fs.existsSync(m.vol('board-aside-bob-files'))).toBe(false);
    expect(m.state().containers['board-ws-bob']?.running).toBe(true);
    const good = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(good.status, good.out).toBe(0);
    expect(fs.existsSync(m.vol('board-ws-bob-files/precious.txt'))).toBe(false);
    expect(fs.existsSync(m.vol('board-aside-bob-files'))).toBe(false);
    expect(m.log().some((c) => c.includes('import-account') && c.includes('bob') && c.includes('--replace') && c.includes('--keep-since'))).toBe(true);
  }, 120_000);

  it('a volume kept aside by an earlier import stops the next one before anything changes, and the workspace stays as it is', async () => {
    const m = await machine({ 'board-ws-alice': { running: true }, 'board-ws-bob': { running: true } }, { 'board-ws-bob': {} });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    await workspace(m, 'bob', 'none');
    const archive = await aliceArchive(m);
    fs.mkdirSync(m.vol('board-aside-bob-repo'));
    const r = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/an earlier import of "bob" kept volumes aside that are still there: board-aside-bob-repo\..*nothing was changed/);
    for (const k of ['repo', 'home', 'db', 'files']) expect(fs.existsSync(m.vol(`board-ws-bob-${k}`)), k).toBe(true);
    expect(fs.readFileSync(m.vol('board-ws-bob-home/work/notes.md'), 'utf8')).toBe('notes\n');
    expect(m.state().containers['board-ws-bob'].running).toBe(true);
    const listed = run(m, 'import-workspace', ['--aside']);
    expect(listed.out).toMatch(/board-aside-bob-repo/);
  }, 120_000);

  it('a copy aside that fails half-way (a full disk) leaves every original untouched, removes its copies, and starts the workspace again', async () => {
    const m = await machine({ 'board-ws-alice': { running: true }, 'board-ws-bob': { running: true } }, { 'board-ws-bob': {} });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    await workspace(m, 'bob', 'none');
    const archive = await aliceArchive(m);
    m.setState({ failCopyTo: 'board-aside-bob-home' });
    const r = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/Kept board-ws-bob-repo aside/);
    expect(r.out.trim().split('\n').at(-1)).toBe('The workspace of bob is as it was; nothing of it was changed, and it runs again.');
    expect(fs.readFileSync(m.vol('board-ws-bob-repo/widgets/runs/index.html'), 'utf8')).toBe('<p>runs of bob</p>\n');
    expect(fs.readFileSync(m.vol('board-ws-bob-home/work/notes.md'), 'utf8')).toBe('notes\n');
    expect(fs.readFileSync(m.vol('board-ws-bob-files/garmin/2026-12-01.fit'), 'utf8')).toBe('fit file');
    expect(fs.existsSync(m.vol('board-ws-bob-db'))).toBe(true);
    for (const k of ['repo', 'home', 'db', 'files']) expect(fs.existsSync(m.vol(`board-aside-bob-${k}`)), k).toBe(false);
    expect(m.state().containers['board-ws-bob'].running).toBe(true);
  }, 120_000);

  it('a workspace of the provisioner\'s is replaced as the provisioner\'s (its label, --managed), and one that is partly labelled is not touched', async () => {
    const labelled = { labels: { 'board.provisioned': 'main', 'board.workspace': 'bob' } };
    const m = await machine({ 'board-ws-alice': { running: true }, 'board-ws-bob': { running: true, ...labelled } }, { 'board-ws-bob': labelled });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    await workspace(m, 'bob', 'none');
    const st = m.state();
    for (const k of ['repo', 'home', 'db', 'files']) st.volumeLabels[`board-ws-bob-${k}`] = labelled.labels;
    m.setState({ volumeLabels: st.volumeLabels });
    const archive = await aliceArchive(m);
    const r = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/the provisioner's of main/);
    expect(m.state().containers['board-ws-bob'].labels['board.provisioned']).toBe('main');
    expect(m.state().volumeLabels['board-ws-bob-repo']['board.provisioned']).toBe('main');
    const st2 = m.state();
    st2.volumeLabels['board-ws-bob-files'] = {};
    m.setState({ volumeLabels: st2.volumeLabels });
    const mixed = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(mixed.status).toBe(1);
    expect(mixed.out).toMatch(/partly the provisioner's and partly not/);
  }, 120_000);

  it('a database is put back before anything of the workspace runs: when that fails, its runner never started and the hub heard nothing of it', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'victim');
    await workspace(m, 'alice', 'cluster');
    const archive = await aliceArchive(m);
    expect(Object.keys(manifestOf(archive).parts)).toContain('database.dump');
    const before = calls(m).length;
    // The stand-in has no database server: restore-database fails at its first question to it.
    const r = run(m, 'import-workspace', [archive, '--as', 'victim'], 'victim\n');
    expect(r.status).toBe(1);
    const after = calls(m).slice(before);
    // Never the workspace itself, never a token for its runner.
    expect(after.some((c) => c.startsWith('run --detach') && c.includes('--restart unless-stopped'))).toBe(false);
    expect(after.some((c) => c.includes('workspace-token'))).toBe(false);
    const alone = after.findIndex((c) => c.startsWith('run --detach --name board-ws-victim') && c.includes('--network none') && c.endsWith('board-db serve -'));
    expect(alone).toBeGreaterThan(0);
    expect(r.out).toMatch(/Putting its database back first, before anything of the workspace runs/);
    expect(r.out).toMatch(/the database was not restored whole/);
    expect(r.out.trim().split('\n').at(-1)).toBe('victim has no workspace, as before.');
    for (const k of ['repo', 'home', 'db', 'files']) expect(fs.existsSync(m.vol(`board-ws-victim-${k}`)), k).toBe(false);
    expect(m.state().containers['board-ws-victim']).toBeUndefined();
  }, 120_000);

  it('a second Ctrl-C does not cut off the putting back: it says so, and the last sentence is true', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'victim');
    await workspace(m, 'alice', 'none');
    const archive = await aliceArchive(m);
    m.setState({ networkCreateFails: true, slowVolumeRm: 2 });
    const before = m.log().length;
    // As at a terminal: the script leads its own process group, and a Ctrl-C goes to the whole group.
    const child = spawn('bash', [path.join(ROOT, 'scripts', 'import-workspace'), archive, '--as', 'victim'], { env: m.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.stdin.end('victim\n');
    const ended = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    for (let i = 0; i < 600 && !m.log().slice(before).some((c) => c[0] === 'volume' && c[1] === 'rm'); i++) await sleep(100);
    process.kill(-child.pid!, 'SIGINT');
    await sleep(700);
    process.kill(-child.pid!, 'SIGINT');
    const code = await ended;
    expect(code, out).not.toBe(0);
    expect(out).toMatch(/not stopped: it is putting things back as they were/);
    expect(out.trim().split('\n').at(-1)).toBe('victim has no workspace, as before.');
    for (const k of ['repo', 'home', 'db', 'files']) expect(fs.existsSync(m.vol(`board-ws-victim-${k}`)), k).toBe(false);
    expect(fs.readdirSync(path.join(m.root, 'staging'))).toEqual([]);
  }, 120_000);

  it('interrupted between a step and its mark (the old workspace stopped), the last sentence is still true and the workspace runs again', async () => {
    const m = await machine({ 'board-ws-alice': { running: true }, 'board-ws-bob': { running: true } }, { 'board-ws-bob': {} });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    await workspace(m, 'bob', 'none');
    const archive = await aliceArchive(m);
    m.setState({ slowStop: 2 });
    const before = m.log().length;
    const child = spawn('bash', [path.join(ROOT, 'scripts', 'import-workspace'), archive, '--as', 'bob', '--replace'], { env: m.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.stdin.end('bob\n');
    const ended = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    for (let i = 0; i < 600 && !m.log().slice(before).some((c) => c[0] === 'stop'); i++) await sleep(100);
    child.kill('SIGTERM');
    expect(await ended, out).toBe(143);
    expect(out.trim().split('\n').at(-1)).toBe('The workspace of bob is as it was; nothing of it was changed, and it runs again.');
    expect(m.state().containers['board-ws-bob'].running).toBe(true);
  }, 120_000);

  it('the staging folders of runs that were killed are listed by --aside and removed by the next run, with what they had begun to write; a run that is still going keeps its own', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice');
    await workspace(m, 'alice', 'none');
    const staging = path.join(m.root, 'staging');
    const gone = path.join(staging, 'import-gonegone');
    write(path.join(gone, 'x/hub.json'), '{"the":"clear rows of somebody"}');
    // A process that has ended: its id, and a start that no process with that id has now.
    fs.writeFileSync(path.join(gone, '.owner'), '999999\nThu Jan  1 00:00:00 1970\n');
    write(path.join(gone, '.note'), 'the import into bob had begun to make its workspace');
    const partial = path.join(m.root, '.out.tar.partial-999999');
    write(partial, 'half an archive');
    fs.writeFileSync(path.join(gone, '.partial'), `${partial}\n`);
    const live = path.join(staging, 'export-stillgoing');
    write(path.join(live, 'x/hub.json'), '{}');
    const started = spawnSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(live, '.owner'), `${process.pid}\n${started}\n`);
    const listed = run(m, 'import-workspace', ['--aside']);
    expect(listed.out).toMatch(/import-gonegone {2}\(left by a run that is gone; the import into bob had begun to make its workspace\)/);
    expect(listed.out).toMatch(/export-stillgoing {2}\(in use by a run that is still going, process \d+\)/);
    expect(fs.existsSync(gone)).toBe(true);
    const r = run(m, 'export-workspace', ['alice', path.join(m.root, 'alice-again.tar')]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/Removed .*import-gonegone, the staging folder of a run that is gone \(and what it had begun to write, .*\.out\.tar\.partial-999999\)/);
    expect(fs.existsSync(gone)).toBe(false);
    expect(fs.existsSync(partial)).toBe(false);
    expect(fs.existsSync(live)).toBe(true);
  }, 120_000);

  it('what the hub answers is shown without what a terminal would act on', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    const out = await aliceArchive(m);
    // Two lists of one name, which carries a CSI and a direction override: the hub refuses it, naming it.
    const dir = fs.mkdtempSync(path.join(m.root, 'repack-'));
    spawnSync('tar', ['-xf', out, '-C', dir]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const hub = JSON.parse(fs.readFileSync(path.join(dir, 'hub.json'), 'utf8'));
    const name = '\u009b31m‮evil';
    hub.shares.lists = [1, 2].map((n) => ({ id: `list-${n}`, name, createdAt: '2026-12-01T10:00:00.000Z', members: [] }));
    fs.writeFileSync(path.join(dir, 'hub.json'), JSON.stringify(hub));
    for (const f of ['manifest.json', 'manifest.mac']) fs.rmSync(path.join(dir, f), { force: true });
    fs.writeFileSync(path.join(m.root, 'm.in'), JSON.stringify({ ...manifest, parts: undefined, version: undefined }));
    const tool = (args: string[]) => spawnSync('python3', ['-I', path.join(ROOT, 'scripts/archive-tool.py'), ...args]).status;
    expect(tool(['pack-manifest', '--parts-dir', dir, '--manifest', path.join(m.root, 'm.in'), '--output', path.join(m.root, 'm.json')])).toBe(0);
    const forged = path.join(m.root, 'lists.tar');
    expect(tool(['pack', '--parts-dir', dir, '--manifest-file', path.join(m.root, 'm.json'), '--output', forged])).toBe(0);
    const r = run(m, 'import-workspace', [forged, '--as', 'bob', '--check-only']);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/rows for the hub are refused; nothing was changed: .*\?31m\?evil/);
    expect(r.out).not.toMatch(/[\u0080-\u009f‪-‮]/);
  }, 90_000);

  it('into an account whose hub board waits to be handed over: refused before anything changes, with how to end the wait', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    const archive = await aliceArchive(m);
    const db = openHubDb(m.hubData);
    db.prepare(`UPDATE users SET board_handover = ? WHERE id = '${idFor('bob')}'`).run('ef'.repeat(20));
    db.close();
    const before = calls(m).length;
    const r = run(m, 'import-workspace', [archive, '--as', 'bob'], 'bob\n');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/the board of "bob" waits to be handed over from the hub to its workspace: an imported workspace's runner would put that board over the archive's.*end-handover bob/);
    expect(m.log().slice(before).some((c) => (c[0] === 'volume' && c[1] === 'create') || c.includes('--owner'))).toBe(false);
  }, 90_000);

  it('a restore over a workspace with a database, from an archive without one: that database goes with the replaced workspace, and the account has none until its first need', async () => {
    const m = await machine({ 'board-ws-alice': { running: true }, 'board-ws-bob': { running: true } }, { 'board-ws-bob': {} });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    await workspace(m, 'bob', 'cluster');
    const archive = await aliceArchive(m);
    expect(Object.keys(manifestOf(archive).parts)).not.toContain('database.dump');
    const r = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/database: +the archive has none: the workspace's database goes with it, and the imported one makes its own at its first need/);
    // Nothing of bob's database is left under the account, and nothing kept aside.
    expect(fs.readdirSync(m.vol('board-ws-bob-db'))).toEqual([]);
    expect(fs.existsSync(m.vol('board-aside-bob-db'))).toBe(false);
    // No database was put back and none made: no container of the database alone.
    expect(calls(m).some((c) => c.endsWith('board-db serve -'))).toBe(false);
  }, 120_000);

  it('what stays on this server with an account (given files, a tile\'s people) is named by the export as not in the archive, and a move says that the replaced workspace\'s go', async () => {
    const m = await machine({ 'board-ws-alice': { running: true }, 'board-ws-bob': { running: true } }, { 'board-ws-bob': {} });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    await workspace(m, 'bob', 'none');
    const db = openHubDb(m.hubData);
    for (const [user, id] of [['alice', 'a'.repeat(24)], ['bob', 'b'.repeat(24)]] as [string, string][]) {
      db.prepare("INSERT INTO given_files (id, user_id, kind, name, size, picture, type, widget, pic_key, created_at) VALUES (?, ?, 'widget', 'map.png', 3, 1, 'image/png', 'runs', 'map', 1)").run(id, idFor(user));
    }
    db.prepare(`INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES ('${idFor('bob')}', 'runs', 'bob', '2026-12-01T10:00:00.000Z')`).run();
    db.close();
    const out = path.join(m.root, 'alice.tar');
    const exported = run(m, 'export-workspace', ['alice', out]);
    expect(exported.status, exported.out).toBe(0);
    expect(exported.out).toMatch(/1 file\(s\) and picture\(s\) the workspace gave its person: they stay with the account on this server, where a restore finds them; a move brings none/);
    const r = run(m, 'import-workspace', [out, '--as', 'bob', '--replace'], 'bob\n');
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/Removed with what the import replaces, since they belong to the workspace it replaces: 1 file\(s\) and picture\(s\) its workspace gave and the people of 1 tile\(s\) of "bob"/);
    const after = openHubDb(m.hubData);
    try {
      expect(after.prepare(`SELECT id FROM given_files WHERE user_id = '${idFor('bob')}'`).all()).toEqual([]);
      expect(after.prepare(`SELECT 1 FROM people_switches WHERE owner_id = '${idFor('bob')}'`).all()).toEqual([]);
      expect(after.prepare(`SELECT id FROM given_files WHERE user_id = '${idFor('alice')}'`).all()).toEqual([{ id: 'a'.repeat(24) }]);
    } finally {
      after.close();
    }
  }, 120_000);

  it('into an account whose workspace is on the person\'s own machine: refused, nothing overwritten, no token replaced', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } });
    accounts(m, 'alice', 'bob');
    await workspace(m, 'alice', 'none');
    const archive = await aliceArchive(m);
    const db = openHubDb(m.hubData);
    db.prepare(`UPDATE users SET workspace_mode = 'byo' WHERE id = '${idFor('bob')}'`).run();
    db.close();
    const before = calls(m).length;
    const r = run(m, 'import-workspace', [archive, '--as', 'bob', '--replace'], 'bob\n');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/on the person's own machine; an import into such an account is not built, and nothing was overwritten nor its token replaced/);
    expect(m.log().slice(before).some((c) => c.includes('workspace-token') || (c[0] === 'volume' && c[1] === 'create'))).toBe(false);
  }, 90_000);
});

describe('the hold, for everything that changes a workspace', () => {
  it('add-workspace, remove-workspace and restore-database refuse a held workspace with the reason; its holder passes', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } }, { 'board-ws-alice': {} });
    accounts(m, 'alice');
    await workspace(m, 'alice', 'none');
    const db = openHubDb(m.hubData);
    db.close();
    const held = spawnSync(process.execPath, [path.join(ROOT, 'hub/src/admin.ts'), 'hold', 'alice', '--owner', 'the-export-of-alice-1', '--why', 'export'], { env: { ...m.env, DATA_DIR: m.hubData, MODE: 'server' }, encoding: 'utf8' });
    expect(held.status, held.stderr).toBe(0);
    for (const [script, args] of [['add-workspace', ['alice', '--recreate']], ['remove-workspace', ['alice']], ['restore-database', ['alice', '/dev/null', '--yes']]] as const) {
      const r = run(m, script, [...args]);
      expect(r.status, script).toBe(1);
      expect(r.out, script).toMatch(/not to be touched now: it is held while its archive is written \(scripts\/export-workspace\).*nothing was changed/);
    }
    expect(m.state().containers['board-ws-alice'].running).toBe(true);
    const holder = run(m, 'add-workspace', ['alice', '--recreate', '--no-wait']);
    expect(holder.status).toBe(1);
    m.env.BOARD_ARCHIVE_HOLD = 'the-export-of-alice-1';
    const passes = run(m, 'add-workspace', ['alice', '--recreate', '--no-wait']);
    delete m.env.BOARD_ARCHIVE_HOLD;
    expect(passes.status, passes.out).toBe(0);
  }, 90_000);

  it('the renewer of a script killed with SIGKILL ends within seconds, and a release by hand then stays', async () => {
    const m = await machine();
    accounts(m, 'alice');
    const keeperFile = path.join(m.root, 'keeper');
    const script = `source ${JSON.stringify(path.join(ROOT, 'scripts/lib.sh'))}; hold_begin alice import; echo "$HOLD_KEEPER" >${JSON.stringify(keeperFile)}; sleep 600`;
    const child = spawn('bash', ['-c', script], { env: m.env, stdio: 'ignore' });
    for (let i = 0; i < 200 && !fs.existsSync(keeperFile); i++) await sleep(100);
    const keeper = Number(fs.readFileSync(keeperFile, 'utf8'));
    expect(heldNow(m.hubData, idFor('alice'))?.why).toBe('import');
    child.kill('SIGKILL');
    const lives = () => {
      try {
        process.kill(keeper, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      for (let i = 0; i < 120 && lives(); i++) await sleep(100);
      expect(lives()).toBe(false);
    } finally {
      if (lives()) process.kill(keeper, 'SIGKILL');
    }
    const admin = (...args: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'hub/src/admin.ts'), ...args], { env: { ...m.env, DATA_DIR: m.hubData, MODE: 'server' }, encoding: 'utf8' });
    expect(admin('hold', 'alice', '--release').status).toBe(0);
    expect(heldNow(m.hubData, idFor('alice'))).toBeNull();
    // A renewal is only of a hold its owner has now: the old holder does not take it again.
    const renewed = admin('hold', 'alice', '--renew', '--owner', 'an-owner-whose-hold-was-released', '--why', 'import');
    expect(renewed.status).toBe(3);
    expect(renewed.stderr).toMatch(/not held by you any more \(released, or ended\); not renewed/);
    expect(heldNow(m.hubData, idFor('alice'))).toBeNull();
  }, 60_000);

  it('of two that ask for the hold in the same moment, exactly one is told yes', async () => {
    const dir = await tempDir('hold-race-');
    const worker = `
      import { holdWorkspace } from ${JSON.stringify(path.join(ROOT, 'hub/src/workspace-hold.ts'))};
      const [dataDir, owner, at] = process.argv.slice(1);
      while (Date.now() < Number(at)) {}
      process.stdout.write(holdWorkspace(dataDir, '${idFor('alice')}', 'import', 600000, owner).ok ? 'yes' : 'no');
    `;
    const ask = (owner: string, at: string) =>
      new Promise<string>((resolve) => {
        const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', worker, dir, owner, at]);
        let out = '';
        c.stdout.on('data', (d: Buffer) => (out += d.toString()));
        c.on('close', () => resolve(out));
      });
    const answers: string[] = [];
    for (let round = 0; round < 15; round++) {
      fs.rmSync(path.join(dir, 'holds'), { recursive: true, force: true });
      const at = String(Date.now() + 600);
      const [a, b] = await Promise.all([ask('the-export-of-alice-1', at), ask('the-import-of-alice-2', at)]);
      answers.push([a, b].sort().join(' '));
    }
    expect(new Set(answers)).toEqual(new Set(['no yes']));
  }, 120_000);

  it('remove-workspace --delete-volumes takes what an import kept aside with the workspace', async () => {
    const m = await machine({ 'board-ws-alice': { running: true } }, { 'board-ws-alice': {} });
    accounts(m, 'alice');
    await workspace(m, 'alice', 'none');
    fs.mkdirSync(m.vol('board-aside-alice-home'));
    const r = run(m, 'remove-workspace', ['alice', '--delete-volumes', '--no-dump', '--yes']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/Deleted volume board-aside-alice-home \(kept aside by an import\)/);
    expect(fs.existsSync(m.vol('board-aside-alice-home'))).toBe(false);
  }, 90_000);
});

describe('the restore\'s watch on the database\'s growth', () => {
  /** The program restore-database runs inside the container, as it is written there. */
  const WATCH = (() => {
    const text = fs.readFileSync(path.join(ROOT, 'scripts', 'restore-database'), 'utf8');
    const m = /sh -c '\n(max=[\s\S]*?done)' sh/.exec(text);
    if (!m) throw new Error('the watcher was not found in scripts/restore-database');
    return m[1]!;
  })();

  /** A stand-in psql: each look says the database grew by `step` bytes; a termination is noted. */
  async function world(step: number) {
    const dir = await tempDir('restore-watch-');
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'psql'), `#!/bin/sh
case "$*" in *pg_terminate_backend*) echo ended >>"${dir}/terminated"; echo 1; exit 0 ;; esac
n=$(cat "${dir}/n" 2>/dev/null || echo 0); n=$((n + ${step})); echo "$n" >"${dir}/n"; echo "$n 0"
`, { mode: 0o755 });
    return dir;
  }

  it('looks ten times a second, and past the bound ends the restore\'s process and sessions itself, at once, saying how large it was', async () => {
    // 10 MB a look: a second of looks once a second would let 100 MB of it pass; ten a second, 10 MB.
    const dir = await world(10 * 1024 * 1024);
    const victim = spawn('sleep', ['60']);
    fs.writeFileSync(path.join(dir, 'pid'), `${victim.pid}\n`);
    const ended = new Promise<number | null>((resolve) => victim.on('exit', (_code, signal) => resolve(signal === 'SIGKILL' ? 9 : 0)));
    const started = Date.now();
    const r = spawnSync('sh', ['-c', WATCH, 'sh', String(100 * 1024 * 1024), '1800', '21600', '0.1', path.join(dir, 'pid'), 'look', 'select pg_terminate_backend'], {
      env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` }, encoding: 'utf8', timeout: 30_000,
    });
    expect(r.stdout.trim()).toBe(`size ${11 * 10 * 1024 * 1024}`);
    expect(await ended).toBe(9);
    expect(fs.readFileSync(path.join(dir, 'terminated'), 'utf8').trim()).toBe('ended');
    // Eleven looks, a tenth of a second apart (and the time of each look).
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('ends by itself when the restore has ended, or when the script says that it returned', async () => {
    const dir = await world(1);
    // A process that is nobody's child here (as pg_restore is not the watcher's), gone after 0.3 s.
    const gone = spawnSync('sh', ['-c', 'sleep 0.3 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(dir, 'pid'), `${gone}\n`);
    const env = { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` };
    const args = ['-c', WATCH, 'sh', '999999999999', '1800', '21600', '0.1', path.join(dir, 'pid'), 'look', 'stop'];
    const byItself = spawnSync('sh', args, { env, encoding: 'utf8', timeout: 10_000 });
    expect(byItself.status).toBe(0);
    expect(byItself.stdout).toBe('');
    fs.rmSync(path.join(dir, 'pid'));
    fs.writeFileSync(path.join(dir, 'pid.end'), '');
    const told = spawnSync('sh', args, { env, encoding: 'utf8', timeout: 10_000 });
    expect(told.status).toBe(0);
    expect(told.stdout).toBe('');
  });
});

describe('the scripts start python only as python3 -I', () => {
  it('no python3 without -I in either script or in what they share', () => {
    for (const file of ['export-workspace', 'import-workspace', 'lib.sh']) {
      const text = fs.readFileSync(path.join(ROOT, 'scripts', file), 'utf8').replace(/\\\n\s*/g, ' ');
      const lines = text.split('\n').filter((l) => /\bpython3\b/.test(l) && !/^\s*#/.test(l) && !/command -v python3|python3 is needed/.test(l));
      for (const line of lines) expect(line, `${file}: ${line}`).toMatch(/python3\b.*\s-I\b/);
    }
  });
});
