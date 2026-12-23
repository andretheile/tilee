// The board the hub held, taken over by the workspace: the runner's side.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_NAMES } from '../src/agents/types.ts';
import { Git } from '../src/git.ts';
import { HANDOVER_MESSAGE } from '../src/handover.ts';
import { HubClient, HubError } from '../src/hub.ts';
import { INITIAL_MESSAGE, prepareWorkspace } from '../src/init.ts';
import { FAKE_CLI_DIR, fakeState, signIn } from './agents-helpers.ts';
import { RUNNER_DIR, TEMPLATE_DIR, cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';
import { UNSEPARATED_FOR_TESTS } from '../src/app.ts';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

// A runner outside the workspace image starts only for tests, with this switch.
const MAIN = path.join(RUNNER_DIR, 'src', 'main.ts');
const ID = 'b'.repeat(40);

const hubBoard = (accent = '#2f9e44') => ({
  'board.json': `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }, { widget: 'shopping', x: 4, y: 0, w: 4, h: 3 }] })}\n`,
  'theme.json': `${JSON.stringify({ version: 1, mode: 'dark', accent })}\n`,
  'widgets/notes/index.html': '<!doctype html><p>notes</p>',
  'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
  'widgets/shopping/index.html': '<!doctype html><p>shopping</p>',
  'widgets/shopping/widget.json': JSON.stringify({ version: 1, title: 'Shopping', from: { entry: 'st_shopping', version: 1, by: 'Tilee' } }),
});

describe('the hub client', () => {
  it('a hub that answers 500, 429 or not at all is asked again: only "none" is null', async () => {
    for (const answer of [
      () => new Response(JSON.stringify({ error: { code: 'internal', message: 'x' } }), { status: 500 }),
      () => new Response(JSON.stringify({ error: { code: 'too_many_requests', message: 'x' } }), { status: 429 }),
      () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      },
      () => new Response('{"something":"else"}', { status: 200 }),
    ]) {
      const client = new HubClient('http://hub.invalid', `bw_${'a'.repeat(43)}`, (async () => answer()) as unknown as typeof fetch);
      await expect(client.fetchHandover()).rejects.toThrow();
    }
    const none = new HubClient('http://hub.invalid', `bw_${'a'.repeat(43)}`, (async () => new Response('{"handover":null}', { status: 200 })) as unknown as typeof fetch);
    expect(await none.fetchHandover()).toBeNull();
  });

  it('a 404 (the hub\'s own, a proxy\'s page while the hub restarts, or nothing) is asked again', async () => {
    for (const answer of [
      () => new Response(JSON.stringify({ error: { code: 'not_found', message: 'x' } }), { status: 404 }),
      () => new Response('404 page not found\n', { status: 404, headers: { 'content-type': 'text/plain' } }),
      () => new Response('', { status: 404 }),
      () => new Response(JSON.stringify({ error: { code: 'unknown_route' } }), { status: 404 }),
    ]) {
      const client = new HubClient('https://tilee.example', `bw_${'a'.repeat(43)}`, (async () => answer()) as unknown as typeof fetch);
      await expect(client.fetchHandover()).rejects.toThrow();
    }
  });

  it('the tiles the hub names as someone else\'s are judged; the account\'s own embed and its extended copy go as they are', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    const log = memoryLogger();
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    const files = {
      ...hubBoard(),
      'widgets/budget/widget.json': JSON.stringify({ version: 1, title: 'Budget', kind: 'embed', embed: { url: 'https://notes.example.org/' } }),
      'widgets/runs/index.html': '<p>runs</p>',
      'widgets/runs/widget.json': JSON.stringify({ version: 1, title: 'Runs', from, queries: { all: { sql: 'select 1' } } }),
      'widgets/reader/index.html': '<p>reader</p>',
      'widgets/reader/widget.json': JSON.stringify({ version: 1, title: 'Reader', from, queries: { all: { sql: 'select 1' } } }),
    };
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log, fetchHandover: async () => ({ id: ID, files, fromOthers: ['reader'] }) });
    expect(fs.existsSync(path.join(dir, 'widgets/budget/widget.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'widgets/runs/widget.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'widgets/reader'))).toBe(false);
  });

  it('names the hand-over it took in its snapshot uploads', async () => {
    const seen: Array<Record<string, string>> = [];
    const client = new HubClient('http://hub.invalid', `bw_${'a'.repeat(43)}`, (async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch);
    await client.putSnapshot('draft', { commit: 'abc1234', files: {} });
    client.handover = ID;
    await client.putSnapshot('draft', { commit: 'abc1234', files: {} });
    expect(seen[0]!['x-board-handover']).toBeUndefined();
    expect(seen[1]!['x-board-handover']).toBe(ID);
    expect(new HubError('PUT', '/x', 409, 'handover_pending', 'm').retryable).toBe(false);
  });
});

describe('preparing the workspace', () => {
  it('a failing fetch is asked again, and nothing is written or committed until the hub answers', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    const g = new Git(dir, env);
    let calls = 0;
    const result = await prepareWorkspace({
      dir,
      templateDir: TEMPLATE_DIR,
      hubUrl: 'http://hub:4400',
      git: g,
      log: memoryLogger(),
      handoverRetryMinMs: 5,
      fetchHandover: async () => {
        calls++;
        // Until the hub answers, the folder holds nothing of the template.
        expect(fs.existsSync(path.join(dir, 'board.json'))).toBe(false);
        if (calls < 3) throw new HubError('GET', '/api/workspace/handover', calls === 1 ? 500 : 429, '', 'not now');
        return { id: ID, files: hubBoard() };
      },
    });
    expect(calls).toBe(3);
    expect(result).toEqual({ created: true, handover: ID, taken: { handover: { id: ID, files: hubBoard() }, commit: git(dir, env, 'rev-parse', 'HEAD') } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).title).toBe('From the hub');
    expect(git(dir, env, 'log', '--format=%s')).toBe(INITIAL_MESSAGE);
  });

  it('without a hand-over an empty folder starts from the template', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    const result = await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: memoryLogger(), fetchHandover: async () => null });
    expect(result).toEqual({ created: true, handover: null, taken: null });
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe(fs.readFileSync(path.join(TEMPLATE_DIR, 'board.json'), 'utf8'));
  });

  it('a repository that exists takes the hub\'s board on top as one commit; its other widgets and its history stay', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    writeWorkspace(dir); // board, theme, widgets/notes
    write(dir, 'widgets/weather/index.html', '<p>weather</p>');
    write(dir, 'widgets/weather/widget.json', JSON.stringify({ version: 1, title: 'Weather', refresh: { command: './refresh.mjs', every: '1h' } }));
    write(dir, 'widgets/weather/refresh.mjs', 'console.log(1)\n', 0o755);
    initRepo(dir, env);
    const before = commitAll(dir, env, 'The repository\'s own work');
    // A change the builder had not committed to a file the hub holds as it was: it stays.
    write(dir, 'widgets/notes/index.html', '<!doctype html><p>notes v2, half built</p>');
    const hub = hubBoard();
    hub['widgets/notes/index.html'] = git(dir, env, 'show', 'HEAD:widgets/notes/index.html');
    const result = await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: memoryLogger(), fetchHandover: async () => ({ id: ID, files: hub }) });
    expect(result).toEqual({ created: false, handover: ID, taken: { handover: { id: ID, files: hub }, commit: git(dir, env, 'rev-parse', 'HEAD') } });
    const subjects = git(dir, env, 'log', '--format=%s').split('\n');
    expect(subjects[0]).toBe(HANDOVER_MESSAGE);
    expect(subjects).toContain("The repository's own work");
    expect(git(dir, env, 'rev-parse', 'HEAD~1')).not.toBe('');
    expect(git(dir, env, 'log', '--format=%H')).toContain(before);
    // The hub's board and look, and its new tile; the repository's other widget stays, script and all.
    expect(JSON.parse(git(dir, env, 'show', 'HEAD:board.json')).title).toBe('From the hub');
    expect(JSON.parse(git(dir, env, 'show', 'HEAD:theme.json')).accent).toBe('#2f9e44');
    expect(git(dir, env, 'show', 'HEAD:widgets/shopping/widget.json')).toContain('Shopping');
    expect(fs.existsSync(path.join(dir, 'widgets/weather/refresh.mjs'))).toBe(true);
    expect(git(dir, env, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['board.json', 'theme.json', 'widgets/shopping/index.html', 'widgets/shopping/widget.json']);
    expect(fs.readFileSync(path.join(dir, 'widgets/notes/index.html'), 'utf8')).toContain('half built');
    // Started again before its first upload: the same hand-over makes no second commit.
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: memoryLogger(), fetchHandover: async () => ({ id: ID, files: hub }) });
    expect(git(dir, env, 'log', '--format=%s').split('\n').filter((s) => s === HANDOVER_MESSAGE)).toHaveLength(1);
  });

  it('a tile from someone else with a query, which a take refuses, is not written; the account\'s own goes back', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    const log = memoryLogger();
    const files = {
      ...hubBoard(),
      'widgets/reader/index.html': '<p>reader</p>',
      'widgets/reader/widget.json': JSON.stringify({ version: 1, title: 'Reader', queries: { all: { sql: 'select * from notes' } }, from: { entry: 'le_abcdefghijkl', version: 1, by: 'M' } }),
      'widgets/mine/index.html': '<p>mine</p>',
      'widgets/mine/widget.json': JSON.stringify({ version: 1, title: 'Mine', queries: { all: { sql: 'select 1' } } }),
    };
    // The hub names the tile it took from the library; the account's own goes as it is.
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log, fetchHandover: async () => ({ id: ID, files, fromOthers: ['reader'] }) });
    expect(fs.existsSync(path.join(dir, 'widgets/reader'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'widgets/mine/widget.json'))).toBe(true);
    expect(log.events.find((e) => e.event === 'handover.tile-left')?.fields).toMatchObject({ widget: 'reader' });
  });
});

describe('the runner process', () => {
  it('waits for the hub, takes the board on top of its repository, and its first upload names the hand-over', async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const user = hub.user('ann');
    user.handover = { id: ID, files: hubBoard('#123456') };
    user.handoverFailures = [500, 429];

    const template = tmpDir('template-');
    writeWorkspace(template);
    const dir = path.join(tmpDir('ws-'), 'workspace');
    const home = tmpDir('home-');
    const env = { ...gitEnv(home, { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` }), BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, WORKSPACE_DIR: dir, BOARD_TEMPLATE_DIR: template, [UNSEPARATED_FOR_TESTS]: '1' };
    // A repository that exists, as on the laptop that is paired again.
    writeWorkspace(dir);
    initRepo(dir, env);
    commitAll(dir, env, 'Work from before');

    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    cleanups.push(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    await hub.waitFor(() => user.snapshots.draft && user.snapshots.published, 20_000, 'uploads from the workspace');
    expect(user.handover).toBeNull();
    expect(JSON.parse(user.snapshots.published!.files['theme.json']!).accent).toBe('#123456');
    expect(git(dir, env, 'log', '--format=%s').split('\n').slice(0, 2)).toEqual([HANDOVER_MESSAGE, 'Work from before']);
    expect(stdout).toContain('handover.fetch-failed');
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
  }, 60_000);

  it('a workspace whose upload is refused for a hand-over that came up while it runs takes it then, and uploads', async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const user = hub.user('ann');
    const template = tmpDir('template-');
    writeWorkspace(template);
    const dir = path.join(tmpDir('ws-'), 'workspace');
    const env = { ...gitEnv(tmpDir('home-'), { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` }), BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, WORKSPACE_DIR: dir, BOARD_TEMPLATE_DIR: template, [UNSEPARATED_FOR_TESTS]: '1' };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    cleanups.push(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    await hub.waitFor(() => user.snapshots.draft && user.snapshots.published, 20_000, 'the first uploads');
    // The hub now holds a board for this workspace (as after a mark set while it ran), and the next upload is refused.
    user.handover = { id: ID, files: hubBoard('#abcdef') };
    fs.writeFileSync(path.join(dir, 'widgets/notes/index.html'), '<!doctype html><p>notes, changed</p>');
    await hub.waitFor(() => user.handover === null, 20_000, 'the hand-over taken after the refusal');
    await hub.waitFor(() => JSON.parse(user.snapshots.published?.files['theme.json'] ?? '{}').accent === '#abcdef', 20_000, 'the hand-over published');
    expect(git(dir, env, 'log', '--format=%s').split('\n')[0]).toBe(HANDOVER_MESSAGE);
    expect(stdout).not.toContain('upload.rejected');
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
  }, 60_000);

  it('a stop while it waits for the hub ends the runner cleanly, with nothing written', async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    hub.user('ann').handoverFailures = Array.from({ length: 50 }, () => 503);
    const template = tmpDir('template-');
    writeWorkspace(template);
    const dir = path.join(tmpDir('ws-'), 'workspace');
    const env = { ...gitEnv(tmpDir('home-'), { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` }), BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, WORKSPACE_DIR: dir, BOARD_TEMPLATE_DIR: template, [UNSEPARATED_FOR_TESTS]: '1' };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    cleanups.push(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    const until = Date.now() + 15_000;
    while (!stdout.includes('handover.fetch-failed') && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
    expect(fs.existsSync(path.join(dir, 'board.json'))).toBe(false);
    expect(hub.user('ann').snapshots.draft).toBeUndefined();
  }, 30_000);

  it('while it waits for a hub it cannot reach, an end of a sign-in that passed while it was off signs the agent out, and nothing else starts', async () => {
    const port = await new Promise<number>((resolve, reject) => {
      const server = net.createServer().on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as net.AddressInfo;
        server.close(() => resolve(port));
      });
    });
    const template = tmpDir('template-');
    writeWorkspace(template);
    const dir = path.join(tmpDir('ws-'), 'workspace');
    const home = tmpDir('home-');
    signIn(home, 'claude');
    // The record of the last start: Claude Code for 4 hours, whose end passed a minute ago.
    const ended = new Date(Date.now() - 60_000).toISOString();
    const record = path.join(home, '.board', 'agent-access.json');
    fs.mkdirSync(path.dirname(record), { recursive: true, mode: 0o700 });
    const agents: Record<string, unknown> = Object.fromEntries(AGENT_NAMES.map((a) => [a, { unknown: 'no-record' }]));
    agents.claude = { staySignedIn: 4, signedInUntil: ended, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null };
    fs.writeFileSync(record, JSON.stringify({ version: 1, agents }), { mode: 0o600 });
    const env = { ...gitEnv(home, { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` }), BOARD_HUB_URL: `http://127.0.0.1:${port}`, BOARD_TOKEN: `bw_${'a'.repeat(43)}`, WORKSPACE_DIR: dir, BOARD_TEMPLATE_DIR: template, [UNSEPARATED_FOR_TESTS]: '1' };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    cleanups.push(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    const logouts = path.join(fakeState(home), 'logouts.log');
    const until = Date.now() + 20_000;
    while (!stdout.includes('access.signed-out') && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    expect(stdout).toContain('handover.fetch-failed');
    expect(stdout).toContain('access.signed-out');
    expect(fs.readFileSync(logouts, 'utf8')).toBe('claude\n');
    expect(fs.existsSync(path.join(fakeState(home), 'claude.json'))).toBe(false);
    // The record follows the log's line: waited for, not read at once.
    await expect.poll(() => JSON.parse(fs.readFileSync(record, 'utf8')).agents.claude, { timeout: 10_000 }).toMatchObject({ staySignedIn: 4, signedInUntil: null, signedOutFor: ended });
    // The workspace waits for the hub: nothing of it is written, and nothing else of the runner started.
    expect(fs.existsSync(path.join(dir, 'board.json'))).toBe(false);
    expect(stdout).not.toContain('runner.start');
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
  }, 40_000);
});
