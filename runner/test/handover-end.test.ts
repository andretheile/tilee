// The end of a hand-over, from the runner: the commit holds the hub's files byte for byte, a
// hand-over is taken once and never again on top of later commits, the published view until the
// mark ends is that commit's, and each handed-over file it does not hold is named with why.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { HANDOVER_MESSAGE, HANDOVER_RECORD, notTakenOf, readTaken, takeHandover, type Handover } from '../src/handover.ts';
import { prepareWorkspace } from '../src/init.ts';
import { buildPublished } from '../src/snapshot.ts';
import { FAKE_CLI_DIR } from './agents-helpers.ts';
import { RUNNER_DIR, TEMPLATE_DIR, cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';
// A runner outside the workspace image starts only for tests, with this switch.
import { UNSEPARATED_FOR_TESTS } from '../src/app.ts';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const MAIN = path.join(RUNNER_DIR, 'src', 'main.ts');
const ID = 'c'.repeat(40);
const CRLF = '<!doctype html>\r\n<p>notes</p>\r\n';

async function workspace(home = tmpDir('home-')): Promise<{ dir: string; git: Git; env: NodeJS.ProcessEnv }> {
  const dir = tmpDir();
  const env = gitEnv(home);
  const g = new Git(dir, env);
  await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: g, log: memoryLogger(), fetchHandover: async () => null });
  return { dir, git: g, env };
}

const handoverOf = (files: Record<string, string>, fromOthers?: string[]): Handover => ({ id: ID, files, ...(fromOthers ? { fromOthers } : {}) });

describe('the commit of a hand-over', () => {
  it('a CRLF text in a repository whose .gitattributes normalises line endings is committed byte for byte, and its published view holds it', async () => {
    const { dir, git: g, env } = await workspace();
    write(dir, '.gitattributes', '* text=auto\n');
    commitAll(dir, env, 'attributes');
    const handover = handoverOf({ 'widgets/notes/index.html': CRLF, 'widgets/notes/widget.json': '{"version":1,"title":"Notes"}' });
    const commit = await takeHandover(g, handover, memoryLogger(), 0o644);
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(await g.text(['cat-file', 'blob', `${commit}:widgets/notes/index.html`])).toBe(CRLF);
    const built = await buildPublished(g, commit!);
    expect(built.snapshot.files['widgets/notes/index.html']).toBe(CRLF);
    expect(notTakenOf(handover, built)).toEqual([]);
    // The folder holds the same text, and git does not show it as changed.
    expect(fs.readFileSync(path.join(dir, 'widgets/notes/index.html'), 'utf8')).toBe(CRLF);
    expect(git(dir, env, 'status', '--porcelain')).not.toContain('widgets/notes');
    expect(await readTaken(g)).toEqual({ id: ID, commit });
  });

  it('so too with core.autocrlf=input in the person\'s own git config, as a native runner reads it', async () => {
    const home = tmpDir('home-');
    fs.writeFileSync(path.join(home, '.gitconfig'), '[core]\n\tautocrlf = input\n');
    const { git: g } = await workspace(home);
    const handover = handoverOf({ 'widgets/notes/index.html': CRLF, 'widgets/notes/widget.json': '{"version":1,"title":"Notes"}\r\n' });
    const commit = await takeHandover(g, handover, memoryLogger(), 0o644);
    const built = await buildPublished(g, commit!);
    expect(built.snapshot.files['widgets/notes/index.html']).toBe(CRLF);
    expect(built.snapshot.files['widgets/notes/widget.json']).toBe('{"version":1,"title":"Notes"}\r\n');
  });

  it('an empty folder whose first commit would change line endings gets the exact texts in the commit noted for the hand-over', async () => {
    const home = tmpDir('home-');
    fs.writeFileSync(path.join(home, '.gitconfig'), '[core]\n\tautocrlf = input\n');
    const dir = tmpDir();
    const g = new Git(dir, gitEnv(home));
    const board = `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }] })}\n`;
    const handover = handoverOf({ 'board.json': board, 'widgets/notes/index.html': CRLF, 'widgets/notes/widget.json': '{"version":1,"title":"Notes"}' });
    const result = await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: g, log: memoryLogger(), fetchHandover: async () => handover });
    expect(result.taken?.commit).toBe(await g.head());
    const built = await buildPublished(g, result.taken!.commit);
    expect(notTakenOf(handover, built)).toEqual([]);
  });

  it('a hand-over taken before is not taken again, so a change committed after it stays', async () => {
    const { dir, git: g, env } = await workspace();
    const hubBoard = `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] })}\n`;
    const handover = handoverOf({ 'board.json': hubBoard });
    const commit = await takeHandover(g, handover, memoryLogger(), 0o644);
    expect(commit).not.toBeNull();
    const arranged = `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [{ widget: 'todo', x: 6, y: 2, w: 4, h: 3 }] })}\n`;
    fs.writeFileSync(path.join(dir, 'board.json'), arranged);
    commitAll(dir, env, 'Rearrange the board');
    expect(await takeHandover(g, handover, memoryLogger(), 0o644)).toBeNull();
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe(arranged);
    expect(git(dir, env, 'log', '--format=%s').split('\n').filter((s) => s === HANDOVER_MESSAGE)).toHaveLength(1);
    // Its commit stays the one the published view is made of until the hub ends the mark.
    expect(await readTaken(g)).toEqual({ id: ID, commit });
    // Another hand-over (a new mark) is taken, on top of what is there now.
    expect(await takeHandover(g, { id: 'd'.repeat(40), files: { 'board.json': hubBoard } }, memoryLogger(), 0o644)).not.toBeNull();
  });

  it('a note whose commit is not in the repository (a folder made anew) is no reason to leave a hand-over untaken', async () => {
    const { dir, git: g } = await workspace();
    fs.writeFileSync(path.join(dir, HANDOVER_RECORD), JSON.stringify({ id: ID, commit: 'f'.repeat(40) }));
    expect(await readTaken(g)).toBeNull();
    expect(await takeHandover(g, handoverOf({ 'theme.json': '{"version":1,"accent":"#123456"}\n' }), memoryLogger(), 0o644)).not.toBeNull();
  });
});

describe('what the published view of a hand-over does not hold, and why', () => {
  it('a file with the value of one of the person\'s secrets', async () => {
    const { git: g } = await workspace();
    const handover = handoverOf({ 'widgets/keys/index.html': '<p>tok_0123456789</p>', 'widgets/keys/widget.json': '{"version":1,"title":"Keys"}' });
    const commit = await takeHandover(g, handover, memoryLogger(), 0o644);
    const built = await buildPublished(g, commit!, (text) => (text.includes('tok_0123456789') ? 'API_KEY' : null));
    expect(notTakenOf(handover, built)).toEqual([{ path: 'widgets/keys/index.html', reason: expect.stringContaining('the secret API_KEY') }]);
  });

  it('a tile over the 200 widgets of a snapshot, with the repository\'s own', async () => {
    const { dir, git: g, env } = await workspace();
    for (let i = 0; i < 200; i++) {
      const name = `a${String(i).padStart(3, '0')}`;
      write(dir, `widgets/${name}/index.html`, '<p>x</p>');
      write(dir, `widgets/${name}/widget.json`, `{"version":1,"title":"${name}"}`);
    }
    commitAll(dir, env, 'Many widgets');
    const handover = handoverOf({ 'widgets/zz/index.html': '<p>zz</p>', 'widgets/zz/widget.json': '{"version":1,"title":"zz"}' });
    const commit = await takeHandover(g, handover, memoryLogger(), 0o644);
    const notTaken = notTakenOf(handover, await buildPublished(g, commit!));
    expect(notTaken.map((n) => n.path)).toEqual(['widgets/zz/index.html', 'widgets/zz/widget.json']);
    expect(notTaken[0]!.reason).toContain('more than 200 widgets');
  });

  it('a tile over the 8 MB of a snapshot, with the repository\'s own', async () => {
    const { dir, git: g, env } = await workspace();
    for (let i = 0; i < 8; i++) {
      write(dir, `widgets/big${i}/index.html`, `<p>${'x'.repeat(1_000_000)}</p>`);
      write(dir, `widgets/big${i}/widget.json`, `{"version":1,"title":"big${i}"}`);
    }
    commitAll(dir, env, 'Big widgets');
    const handover = handoverOf({ 'widgets/zz/index.html': `<p>${'z'.repeat(500_000)}</p>`, 'widgets/zz/widget.json': '{"version":1,"title":"zz"}' });
    const commit = await takeHandover(g, handover, memoryLogger(), 0o644);
    const notTaken = notTakenOf(handover, await buildPublished(g, commit!));
    expect(notTaken.map((n) => n.path)).toEqual(['widgets/zz/index.html', 'widgets/zz/widget.json']);
    expect(notTaken[0]!.reason).toContain('8 MB');
  });

  it('a tile from someone else that this runner does not take by its own rules', async () => {
    const { git: g } = await workspace();
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    const handover = handoverOf(
      { 'widgets/reader/index.html': '<p>reader</p>', 'widgets/reader/widget.json': JSON.stringify({ version: 1, title: 'Reader', queries: { all: { sql: 'select * from notes' } }, from }) },
      ['reader'],
    );
    const commit = await takeHandover(g, handover, memoryLogger(), 0o644);
    const notTaken = notTakenOf(handover, await buildPublished(g, commit ?? (await g.head())!));
    expect(notTaken.map((n) => n.path)).toEqual(['widgets/reader/index.html', 'widgets/reader/widget.json']);
    expect(notTaken[0]!.reason).toContain('does not take this tile');
  });

  it('a text the repository already holds otherwise, from an earlier commit', async () => {
    const { dir, git: g, env } = await workspace();
    write(dir, 'widgets/notes/index.html', CRLF.replace(/\r\n/g, '\n'));
    write(dir, 'widgets/notes/widget.json', '{"version":1,"title":"Notes"}');
    commitAll(dir, env, 'Notes with LF');
    const handover = handoverOf({ 'widgets/notes/index.html': CRLF, 'widgets/notes/widget.json': '{"version":1,"title":"Notes"}' });
    expect(notTakenOf(handover, await buildPublished(g, (await g.head())!))).toEqual([{ path: 'widgets/notes/index.html', reason: 'the repository holds another text of it' }]);
  });
});

describe('the runner process', () => {
  it('a refused published view is sent again, never taken again; a commit made meanwhile stays, and is published once the mark ends', async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const user = hub.user('ann');
    const hubBoard = `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }] })}\n`;
    user.handover = { id: ID, files: { 'board.json': hubBoard, 'theme.json': '{"version":1,"accent":"#abcdef"}\n' } };
    user.handoverRefusals = 3;
    const template = tmpDir('template-');
    writeWorkspace(template);
    const dir = path.join(tmpDir('ws-'), 'workspace');
    const env = { ...gitEnv(tmpDir('home-'), { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` }), BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, WORKSPACE_DIR: dir, BOARD_TEMPLATE_DIR: template, [UNSEPARATED_FOR_TESTS]: '1' };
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
    await hub.waitFor(() => (user.handoverRefused ?? 0) >= 1, 20_000, 'a refused published view');
    const taken = git(dir, env, 'rev-parse', 'HEAD');
    expect(git(dir, env, 'log', '-1', '--format=%s')).toBe(HANDOVER_MESSAGE);
    // The person's arrangement reaches the folder and is committed while the hub still refuses.
    const arranged = `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [{ widget: 'notes', x: 6, y: 2, w: 4, h: 3 }] })}\n`;
    fs.writeFileSync(path.join(dir, 'board.json'), arranged);
    commitAll(dir, env, 'Rearrange the board');
    await hub.waitFor(() => user.handover === null, 30_000, 'the hand-over ended');
    expect(user.handoverRefused).toBe(3);
    expect(user.handoverEndedWith).toBe(taken);
    // Commits made meanwhile are published after the mark ended; nothing was written over them.
    await hub.waitFor(() => user.snapshots.published?.files['board.json'] === arranged, 20_000, 'the later commit published');
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe(arranged);
    expect(git(dir, env, 'log', '--format=%s').split('\n').filter((s) => s === HANDOVER_MESSAGE)).toHaveLength(1);
    expect(stdout).not.toContain('upload.rejected');
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
  }, 90_000);

  it('a published view that cannot hold a handed-over file names it, and the hub takes it', async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const user = hub.user('ann');
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    user.handover = {
      id: ID,
      files: {
        'board.json': `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [] })}\n`,
        'widgets/reader/index.html': '<p>reader</p>',
        'widgets/reader/widget.json': JSON.stringify({ version: 1, title: 'Reader', queries: { all: { sql: 'select * from notes' } }, from }),
      },
      fromOthers: ['reader'],
    };
    const template = tmpDir('template-');
    writeWorkspace(template);
    const dir = path.join(tmpDir('ws-'), 'workspace');
    const env = { ...gitEnv(tmpDir('home-'), { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` }), BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, WORKSPACE_DIR: dir, BOARD_TEMPLATE_DIR: template, [UNSEPARATED_FOR_TESTS]: '1' };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    cleanups.push(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    await hub.waitFor(() => user.handover === null, 20_000, 'the hand-over ended');
    expect(user.handoverNotTaken?.map((n) => n.path)).toEqual(['widgets/reader/index.html', 'widgets/reader/widget.json']);
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
  }, 60_000);
});
