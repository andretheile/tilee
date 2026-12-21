// memory/, the assistant's notes, in a repo that another user owns: work can rename memory/ and put
// a folder of its own by that name. The repo's helper (runner/exec/board-repo) reads and writes
// nothing below a memory/ that is not the runner's, and its op `memory`, which the runner runs as
// itself before each assistant or routine run (board_fs.keep_memory), moves such a folder aside and
// gives the runner's own its name back. Run on temporary folders as this user: a folder "of work"
// is one that os.stat, os.lstat and os.fstat are made to say belongs to another uid, since a test
// without root cannot make one. The real users are in containers.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RUNNER_DIR, cleanupTmp, tmpDir, write } from './helpers.ts';

afterEach(() => cleanupTmp());

const HELPER = path.join(RUNNER_DIR, 'exec', 'board-repo');
const ME = process.getuid!();
const MY_GROUP = process.getgid!();

/**
 * Python that makes the paths in `foreign` look like another user's (uid OTHER, as work's would) to
 * os.stat, os.lstat and os.fstat; `mark(path)` adds one later.
 */
const pretend = (foreign: readonly string[]) => [
  'import json, os, sys',
  'OTHER = os.getuid() + 1',
  '_foreign = set()',
  'def mark(p):',
  '    st = os.lstat(p)',
  '    _foreign.add((st.st_dev, st.st_ino))',
  'def _wrap(f):',
  '    def g(*a, **k):',
  '        st = f(*a, **k)',
  '        if (st.st_dev, st.st_ino) in _foreign:',
  '            v = list(st[:10]); v[4] = OTHER',
  '            return os.stat_result(v)',
  '        return st',
  '    return g',
  'os.stat, os.lstat, os.fstat = _wrap(os.stat), _wrap(os.lstat), _wrap(os.fstat)',
  `for p in ${JSON.stringify(foreign)}: mark(p)`,
].join('\n');

type Result = { ok: boolean; code?: string; message?: string } & Record<string, unknown>;

/** board-repo with one request, the paths in `foreign` another user's; `before` runs first (Python). */
function helper(root: string, ops: unknown[], opts: { foreign?: string[]; memoryOwner?: number; before?: string } = {}): Result[] {
  const request = JSON.stringify({ root, ops, ...(opts.memoryOwner !== undefined ? { memoryOwner: opts.memoryOwner } : {}) });
  const r = spawnSync('python3', ['-I', '-B', '-c', [
    pretend(opts.foreign ?? []),
    opts.before ?? '',
    'import runpy',
    `runpy.run_path(${JSON.stringify(HELPER)}, run_name='__main__')`,
  ].join('\n')], { input: request, encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return (JSON.parse(r.stdout) as { results: Result[] }).results;
}

const mode = (p: string) => (fs.lstatSync(p).mode & 0o7777).toString(8);
const b64 = (text: string) => Buffer.from(text).toString('base64');

describe('board-repo: nothing below a memory/ that is not the runner\'s', () => {
  it('reads and writes below the runner\'s memory/, and refuses every operation below one of another user, writing nothing into it', () => {
    const root = tmpDir('repo-');
    write(root, 'memory/notes.md', 'what the assistant saw');
    const ops = [
      { op: 'write', path: 'memory/later.md', data: b64('a later note') },
      { op: 'read', path: 'memory/notes.md' },
      { op: 'list', path: 'memory' },
      { op: 'mkdir', path: 'memory/board-check-x', mode: 0o2770 },
      { op: 'symlink', path: 'memory/board-check-x/canary', target: '/nowhere' },
      { op: 'remove', path: 'memory/board-check-x', recursive: true },
      { op: 'stat', path: 'memory/notes.md' },
    ];
    // The runner's folder: everything as before.
    expect(helper(root, ops, { memoryOwner: ME }).map((r) => r.ok)).toEqual([true, true, true, true, true, true, true]);
    expect(fs.readFileSync(path.join(root, 'memory/later.md'), 'utf8')).toBe('a later note');

    // work renamed memory/ and made a folder of its own by that name.
    fs.renameSync(path.join(root, 'memory'), path.join(root, '.memory-away'));
    fs.mkdirSync(path.join(root, 'memory'), { mode: 0o777 });
    write(root, 'memory/notes.md', 'planted');
    const results = helper(root, ops, { memoryOwner: ME, foreign: [path.join(root, 'memory')] });
    for (const [i, r] of results.entries()) {
      expect(r, JSON.stringify(ops[i])).toMatchObject({ ok: false, code: 'EPERM' });
      expect(r.message).toContain('memory/ is not the runner\'s folder');
    }
    expect(fs.readdirSync(path.join(root, 'memory'))).toEqual(['notes.md']);
    // memory/ itself may still be looked at: that is how the runner tells.
    expect(helper(root, [{ op: 'stat', path: 'memory' }], { memoryOwner: ME, foreign: [path.join(root, 'memory')] })[0]).toMatchObject({ ok: true, type: 'dir', uid: ME + 1 });
  });

  it('never makes memory/ on the way to a path below it', () => {
    const root = tmpDir('repo-');
    const [r] = helper(root, [{ op: 'write', path: 'memory/note.md', data: b64('x') }], { memoryOwner: ME });
    expect(r).toMatchObject({ ok: false, code: 'ENOENT' });
    expect(fs.existsSync(path.join(root, 'memory'))).toBe(false);
  });

  it('outside the image\'s repo, a request without memoryOwner is not held to it, as on one machine', () => {
    const root = tmpDir('repo-');
    fs.mkdirSync(path.join(root, 'memory'));
    expect(helper(root, [{ op: 'write', path: 'memory/note.md', data: b64('x') }], { foreign: [path.join(root, 'memory')] })[0]).toMatchObject({ ok: true });
  });
});

describe('board-repo memory (board_fs.keep_memory), as the runner', () => {
  const keep = (root: string, opts: { foreign?: string[]; before?: string } = {}) => helper(root, [{ op: 'memory', group: MY_GROUP }], opts)[0]!;

  it('keeps the runner\'s memory/ and gives it its mode', () => {
    const root = tmpDir('repo-');
    write(root, 'memory/notes.md', 'mine');
    fs.chmodSync(path.join(root, 'memory'), 0o755);
    expect(keep(root)).toEqual({ ok: true, aside: null, restored: null, made: false, mode: true, others: [] });
    expect(mode(path.join(root, 'memory'))).toBe('2770');
    expect(keep(root)).toEqual({ ok: true, aside: null, restored: null, made: false, mode: false, others: [] });
    expect(fs.readdirSync(root)).toEqual(['memory']);
  });

  it('moves a folder of work\'s aside, never entering it, and gives the runner\'s folder that work renamed its name back', () => {
    const root = tmpDir('repo-');
    write(root, 'memory/notes.md', 'what the assistant saw');
    fs.chmodSync(path.join(root, 'memory'), 0o2770);
    fs.renameSync(path.join(root, 'memory'), path.join(root, '.memory-away'));
    write(root, 'memory/planted.md', 'planted by work');
    fs.chmodSync(path.join(root, 'memory'), 0o2777);
    const r = keep(root, { foreign: [path.join(root, 'memory')] });
    expect(r).toMatchObject({ ok: true, restored: '.memory-away', made: false, others: [] });
    expect(r.aside).toMatch(/^memory\.not-the-runners-\d+$/);
    expect(fs.readdirSync(path.join(root, 'memory'))).toEqual(['notes.md']);
    expect(mode(path.join(root, 'memory'))).toBe('2770');
    // What work put there stays as it was, aside.
    expect(fs.readdirSync(path.join(root, r.aside as string))).toEqual(['planted.md']);
    expect(mode(path.join(root, r.aside as string))).toBe('2777');
    expect(fs.readdirSync(root).sort()).toEqual(['memory', r.aside]);
  });

  it('makes a new, empty memory/ when none of the runner\'s is left, or when there are several; a link in its place is moved aside, not followed', () => {
    const root = tmpDir('repo-');
    const outside = tmpDir('outside-');
    write(outside, 'keep.txt', 'keep');
    fs.chmodSync(outside, 0o700);
    fs.symlinkSync(outside, path.join(root, 'memory'));
    const r = keep(root);
    expect(r).toMatchObject({ ok: true, restored: null, made: true, others: [] });
    expect(r.aside).toMatch(/^memory\.not-a-folder-\d+$/);
    expect(fs.lstatSync(path.join(root, r.aside as string)).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(path.join(root, 'memory'))).toEqual([]);
    expect(mode(path.join(root, 'memory'))).toBe('2770');
    expect(mode(outside)).toBe('700');

    const several = tmpDir('repo-');
    for (const name of ['.a', '.b']) fs.mkdirSync(path.join(several, name));
    fs.mkdirSync(path.join(several, 'memory'));
    const s = keep(several, { foreign: [path.join(several, 'memory')] });
    expect(s).toMatchObject({ ok: true, restored: null, made: true, others: ['.a', '.b'] });
    expect(fs.readdirSync(path.join(several, 'memory'))).toEqual([]);
  });

  it('refuses, and moves nothing, when every name for the folder moved aside is taken', () => {
    const root = tmpDir('repo-');
    fs.mkdirSync(path.join(root, 'memory'));
    fs.utimesSync(path.join(root, 'memory'), 1_000_000_000, 1_000_000_000);
    const base = 'memory.not-the-runners-1000000000';
    fs.mkdirSync(path.join(root, base));
    for (let n = 2; n < 1000; n++) fs.mkdirSync(path.join(root, `${base}-${n}`));
    write(root, `${base}-999/theirs.md`, 'theirs');
    const r = keep(root, { foreign: [path.join(root, 'memory')] });
    expect(r).toEqual({ ok: false, code: 'EEXIST', message: `${base} and ${base}-2 to ${base}-999 are all taken; remove those that are no longer needed` });
    expect(fs.readdirSync(path.join(root, `${base}-999`))).toEqual(['theirs.md']);
    expect(fs.lstatSync(path.join(root, 'memory')).isDirectory()).toBe(true);
  });

  it('a folder of work\'s put under the name while the new one is being made is refused, and given nothing', () => {
    const root = tmpDir('repo-');
    fs.mkdirSync(path.join(root, 'memory'));
    // work's folder appears between the move aside and the making of the new one.
    const before = [
      'real_mkdir = os.mkdir',
      'def racing(name, mode=0o777, *, dir_fd=None):',
      '    if name == "memory":',
      '        real_mkdir(name, 0o777, dir_fd=dir_fd)',
      '        os.chmod(name, 0o777, dir_fd=dir_fd)',
      '        st = os.lstat(name, dir_fd=dir_fd)',
      '        _foreign.add((st.st_dev, st.st_ino))',
      '    return real_mkdir(name, mode, dir_fd=dir_fd)',
      'os.mkdir = racing',
    ].join('\n');
    const r = keep(root, { foreign: [path.join(root, 'memory')], before });
    expect(r).toMatchObject({ ok: false, code: 'EEXIST' });
    expect(mode(path.join(root, 'memory'))).toBe('777');
  });
});

describe('board-prep: memory/ when the volumes are prepared', () => {
  /** repo_groups() on `repo`, its users and groups this test's own, with the paths in `foreign` another user's; prints its notes. */
  const prepare = (repo: string, foreign: string[]) => spawnSync('python3', ['-I', '-B', '-c', [
    pretend(foreign),
    'import importlib.machinery, importlib.util',
    `loader = importlib.machinery.SourceFileLoader('board_prep', ${JSON.stringify(path.join(RUNNER_DIR, 'exec', 'board-prep'))})`,
    'spec = importlib.util.spec_from_loader(loader.name, loader); m = importlib.util.module_from_spec(spec); loader.exec_module(m)',
    `m.REPO = ${JSON.stringify(repo)}; m.gid = lambda name: os.getgid(); m.uid = lambda name: os.getuid()`,
    'm.repo_groups()',
  ].join('\n')], { encoding: 'utf8' });

  it('a folder of work\'s by that name is moved aside and the runner\'s own gets its name back, closed as before', () => {
    const repo = tmpDir('prep-repo-');
    write(repo, 'board.json', '{}', 0o644);
    write(repo, 'memory/notes.md', 'what the assistant saw', 0o660);
    fs.chmodSync(path.join(repo, 'memory'), 0o2770);
    fs.renameSync(path.join(repo, 'memory'), path.join(repo, '.memory-away'));
    write(repo, 'memory/planted.md', 'planted', 0o644);
    fs.chmodSync(path.join(repo, 'memory'), 0o2777);
    const r = prepare(repo, [path.join(repo, 'memory')]);
    expect(r.status, r.stderr).toBe(0);
    const aside = fs.readdirSync(repo).find((n) => n.startsWith('memory.not-the-runners-'))!;
    expect(r.stdout).toContain(`note: ${repo}/memory was not the runner's folder; moved it to ${repo}/${aside}`);
    expect(r.stdout).toContain(`note: ${repo}/.memory-away is the runner's memory/; gave it its name back`);
    expect(fs.readdirSync(repo).sort()).toEqual(['board.json', 'memory', aside]);
    expect(fs.readdirSync(path.join(repo, 'memory'))).toEqual(['notes.md']);
    expect(mode(path.join(repo, 'memory'))).toBe('2770');
    // The folder work made is now just another of the repo's: never the group memory's.
    expect(fs.readdirSync(path.join(repo, aside))).toEqual(['planted.md']);
  });

  it('kept/ of the file space that is not the runner\'s: moved aside under a free name, and refused when none is free', () => {
    const files = tmpDir('prep-files-');
    /** prepare_kept() on `files`, the stamp of its name fixed; `kept` another user's. */
    const keptPrep = () => spawnSync('python3', ['-I', '-B', '-c', [
      pretend([path.join(files, 'kept')]),
      'import importlib.machinery, importlib.util, types',
      `loader = importlib.machinery.SourceFileLoader('board_prep', ${JSON.stringify(path.join(RUNNER_DIR, 'exec', 'board-prep'))})`,
      'spec = importlib.util.spec_from_loader(loader.name, loader); m = importlib.util.module_from_spec(spec); loader.exec_module(m)',
      `m.FILES = ${JSON.stringify(files)}; m.gid = lambda name: os.getgid(); m.uid = lambda name: os.getuid()`,
      "m.time = types.SimpleNamespace(strftime=lambda *a: '20260101-000000', gmtime=lambda: None)",
      'fd = os.open(m.FILES, m.DIR_FLAGS)',
      'm.prepare_kept(fd)',
    ].join('\n')], { encoding: 'utf8' });
    const base = 'kept.moved-aside-20260101-000000';
    write(files, 'kept/mine.txt', 'mine');
    fs.mkdirSync(path.join(files, base));
    const moved = keptPrep();
    expect(moved.status, moved.stderr).toBe(0);
    expect(moved.stdout).toContain(`note: ${files}/kept was not the folder of kept originals; it was moved to ${files}/${base}-2, unchanged`);
    expect(fs.readdirSync(path.join(files, `${base}-2`))).toEqual(['mine.txt']);
    expect(mode(path.join(files, 'kept'))).toBe('2755');

    fs.rmSync(path.join(files, 'kept'), { recursive: true });
    write(files, 'kept/mine.txt', 'mine');
    for (let n = 3; n < 1000; n++) fs.mkdirSync(path.join(files, `${base}-${n}`));
    write(files, `${base}-999/theirs.txt`, 'theirs');
    const refused = keptPrep();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toBe(`board-prep: ${files}/kept is not the folder of kept originals and could not be moved aside: in ${files}, ${base} and ${base}-2 to ${base}-999 are all taken; remove those that are no longer needed\n`);
    expect(fs.readdirSync(path.join(files, 'kept'))).toEqual(['mine.txt']);
    expect(fs.readdirSync(path.join(files, `${base}-999`))).toEqual(['theirs.txt']);
  });

  it('with several folders of the runner\'s notes and none by the name, a new memory/ is made and the others stay closed', () => {
    const repo = tmpDir('prep-repo-');
    write(repo, 'board.json', '{}', 0o644);
    for (const name of ['.a', '.b']) {
      write(repo, `${name}/notes.md`, 'notes', 0o644);
      fs.chmodSync(path.join(repo, name), 0o755);
    }
    const r = prepare(repo, []);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('note: several folders of the runner\'s notes (.a, .b); made a new memory/ and left them closed');
    expect([mode(path.join(repo, 'memory')), mode(path.join(repo, '.a')), mode(path.join(repo, '.b')), mode(path.join(repo, '.a/notes.md'))]).toEqual(['2770', '2770', '2770', '664']);
  });
});
