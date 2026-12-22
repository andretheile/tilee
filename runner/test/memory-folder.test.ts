// memory/, the assistant's notes, in a repo that another user owns: work can rename memory/ and put
// a folder of its own by that name. The repo's helper (runner/exec/board-repo) reads and writes
// nothing below a memory/ that is not the runner's, and its op `memory`, which the runner runs as
// itself before each assistant or routine run (board_fs.keep_memory), moves such a folder aside and
// gives the runner's own its name back. Then it opens the notes of that run and closes every other
// set, and moves what lies in memory/ from before there were sets into the board's
// (board_fs.settle_notes). Run on temporary folders as this user: a folder "of work"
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
  const keep = (root: string, opts: { foreign?: string[]; before?: string } = {}) => helper(root, [{ op: 'memory', group: MY_GROUP, notes: 'closed' }], opts)[0]!;

  it('keeps the runner\'s memory/ and gives it its mode', () => {
    const root = tmpDir('repo-');
    write(root, 'memory/notes.md', 'mine');
    fs.chmodSync(path.join(root, 'memory'), 0o755);
    expect(keep(root)).toEqual({ ok: true, aside: null, restored: null, made: false, mode: true, others: [], moved: 1, stuck: [] });
    expect(mode(path.join(root, 'memory'))).toBe('2750');
    expect(keep(root)).toEqual({ ok: true, aside: null, restored: null, made: false, mode: false, others: [], moved: 0, stuck: [] });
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
    expect(fs.readdirSync(path.join(root, 'memory'))).toEqual(['board', 'tiles']);
    expect(fs.readdirSync(path.join(root, 'memory/board'))).toEqual(['notes.md']);
    expect(mode(path.join(root, 'memory'))).toBe('2750');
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
    expect(fs.readdirSync(path.join(root, 'memory'))).toEqual(['board', 'tiles']);
    expect(mode(path.join(root, 'memory'))).toBe('2750');
    expect(mode(outside)).toBe('700');

    const several = tmpDir('repo-');
    for (const name of ['.a', '.b']) fs.mkdirSync(path.join(several, name));
    fs.mkdirSync(path.join(several, 'memory'));
    const s = keep(several, { foreign: [path.join(several, 'memory')] });
    expect(s).toMatchObject({ ok: true, restored: null, made: true, others: ['.a', '.b'] });
    expect(fs.readdirSync(path.join(several, 'memory'))).toEqual(['board', 'tiles']);
    // The others stay where they are, closed to every run: nobody knows whose notes they are.
    expect(['.a', '.b'].map((name) => mode(path.join(several, name)))).toEqual(['2700', '2700']);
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

describe('board-repo memory: the sets of notes (board_fs.settle_notes)', () => {
  const settle = (root: string, notes: unknown, opts: { foreign?: string[]; before?: string } = {}) => helper(root, [{ op: 'memory', group: MY_GROUP, notes }], opts)[0]!;
  const BOARD = { own: null, read: 'all' };
  /** Every file below `dir`, by its path, with its content; a link with where it leads. */
  const contents = (dir: string): Record<string, string> => Object.fromEntries((fs.readdirSync(dir, { recursive: true }) as string[]).sort().flatMap((rel) => {
    const st = fs.lstatSync(path.join(dir, rel));
    return st.isDirectory() ? [] : [[rel, st.isSymbolicLink() ? `-> ${fs.readlinkSync(path.join(dir, rel))}` : fs.readFileSync(path.join(dir, rel), 'utf8')]];
  }));
  const modes = (root: string, ...sets: string[]) => Object.fromEntries(sets.map((s) => [s, mode(path.join(root, 'memory', s))]));

  /** A repo with a coach's, a savings tile's and the board's notes, every set closed. */
  function three(): string {
    const root = tmpDir('repo-');
    fs.mkdirSync(path.join(root, 'memory'));
    for (const own of ['coach', 'savings']) expect(settle(root, { own, read: [] })).toMatchObject({ ok: true });
    write(root, 'memory/tiles/coach/knee.md', 'the knee hurts');
    write(root, 'memory/tiles/savings/goal.md', 'a boat');
    write(root, 'memory/board/people.md', 'Ann');
    expect(settle(root, 'closed')).toMatchObject({ ok: true, moved: 0, stuck: [] });
    return root;
  }

  it('opens a run its own set, made when it is missing, and those it may read; every other one is closed, and nobody but the runner makes anything beside them', () => {
    const root = three();
    const all = ['board', 'tiles', 'tiles/coach', 'tiles/savings'];
    expect(modes(root, '.', ...all)).toEqual({ '.': '2750', board: '2700', tiles: '2750', 'tiles/coach': '2700', 'tiles/savings': '2700' });
    // A tile's chat: its own alone, not the board's.
    settle(root, { own: 'coach', read: [] });
    expect(modes(root, ...all)).toEqual({ board: '2700', tiles: '2750', 'tiles/coach': '2770', 'tiles/savings': '2700' });
    // The next run finds the one before closed.
    settle(root, { own: 'savings', read: [] });
    expect(modes(root, ...all)).toEqual({ board: '2700', tiles: '2750', 'tiles/coach': '2700', 'tiles/savings': '2770' });
    // A folder's chat, its set new: also the tiles in it, one of which has no notes yet, and none is made for it.
    settle(root, { own: 'health', read: ['coach', 'sleep'] });
    expect(modes(root, ...all, 'tiles/health')).toEqual({ board: '2700', tiles: '2750', 'tiles/coach': '2770', 'tiles/savings': '2700', 'tiles/health': '2770' });
    expect(fs.readdirSync(path.join(root, 'memory/tiles'))).toEqual(['coach', 'health', 'savings']);
    // The board's: every one, and one is made for a tile that had none, so that it can pass something on.
    settle(root, { ...BOARD, make: ['coach', 'sleep'] });
    expect(modes(root, ...all, 'tiles/health', 'tiles/sleep')).toEqual({ board: '2770', tiles: '2750', 'tiles/coach': '2770', 'tiles/savings': '2770', 'tiles/health': '2770', 'tiles/sleep': '2770' });
    settle(root, 'closed');
    expect(modes(root, ...all, 'tiles/health')).toEqual({ board: '2700', tiles: '2750', 'tiles/coach': '2700', 'tiles/savings': '2700', 'tiles/health': '2700' });
    expect(contents(path.join(root, 'memory'))).toEqual({ 'board/people.md': 'Ann', 'tiles/coach/knee.md': 'the knee hurts', 'tiles/savings/goal.md': 'a boat' });
  });

  it('refuses what is no key, before anything is opened', () => {
    const root = three();
    for (const notes of [
      { own: '../board', read: [] }, { own: 'coach/..', read: [] }, { own: 'coach', read: ['..'] }, { own: 'coach', read: ['/etc'] }, { own: 'Coach', read: [] }, { own: '', read: [] },
      { own: 'coach\n', read: [] }, { own: 7, read: [] }, { own: 'a'.repeat(41), read: [] }, { own: 'coach' }, { own: 'coach', read: 'every' }, { ...BOARD, make: ['..'] }, { ...BOARD, make: 'coach' }, 'open', undefined, null, 7,
    ]) {
      expect(settle(root, notes), JSON.stringify(notes)).toMatchObject({ ok: false, code: 'EINVAL' });
    }
    expect(modes(root, 'board', 'tiles/coach', 'tiles/savings')).toEqual({ board: '2700', 'tiles/coach': '2700', 'tiles/savings': '2700' });
    expect(fs.readdirSync(path.join(root, 'memory/tiles'))).toEqual(['coach', 'savings']);
  });

  it('moves the notes from before there were sets whole into the board\'s, whatever they are, and does it once', () => {
    const root = tmpDir('repo-');
    const outside = tmpDir('outside-');
    write(outside, 'keep.txt', 'keep');
    write(root, 'memory/people.md', 'Ann');
    write(root, 'memory/.hidden', 'dot');
    write(root, 'memory/training/plan.md', 'three times a week');
    write(root, 'memory/training/2026/december.md', 'knee');
    write(root, 'memory/name with space ü.md', 'umlaut');
    fs.symlinkSync('people.md', path.join(root, 'memory/link.md'));
    fs.symlinkSync(outside, path.join(root, 'memory/away'));
    fs.chmodSync(path.join(root, 'memory'), 0o2770);
    const before = contents(path.join(root, 'memory'));
    expect(settle(root, { own: 'coach', read: [] })).toMatchObject({ ok: true, moved: 6, stuck: [] });
    expect(contents(path.join(root, 'memory/board'))).toEqual(before);
    expect(fs.readdirSync(path.join(root, 'memory'))).toEqual(['board', 'tiles']);
    expect(modes(root, 'board', 'tiles/coach')).toEqual({ board: '2700', 'tiles/coach': '2770' });
    expect(fs.readdirSync(path.join(root, 'memory/tiles/coach'))).toEqual([]);
    expect(fs.readdirSync(outside)).toEqual(['keep.txt']);
    expect(settle(root, BOARD)).toMatchObject({ ok: true, moved: 0, stuck: [] });
    expect(contents(path.join(root, 'memory/board'))).toEqual(before);
  });

  it('a name that is taken gets a number; a folder an agent had made by the name of the sets is no set, and moves too', () => {
    const root = tmpDir('repo-');
    write(root, 'memory/people.md', 'old');
    write(root, 'memory/board/people.md', 'an agent\'s folder named board');
    write(root, 'memory/tiles/coach/notes.md', 'an agent\'s folder named tiles');
    const foreign = ['memory/board', 'memory/tiles'].map((p) => path.join(root, p));
    expect(settle(root, { own: 'coach', read: [] }, { foreign })).toMatchObject({ ok: true, moved: 3, stuck: [] });
    expect(contents(path.join(root, 'memory'))).toEqual({
      'board/people.md': 'old', 'board/board-2/people.md': 'an agent\'s folder named board', 'board/tiles-2/coach/notes.md': 'an agent\'s folder named tiles',
    });
    // An older runner went once more in between, and an agent wrote where it always had, one name taken by now, and beside the tiles' sets.
    write(root, 'memory/people.md', 'newer');
    write(root, 'memory/tiles/stray.md', 'beside the sets');
    write(root, 'memory/tiles/loose/x.md', 'a folder of an agent\'s');
    expect(settle(root, 'closed', { foreign: [path.join(root, 'memory/tiles/loose')] })).toMatchObject({ ok: true, moved: 3 });
    expect(contents(path.join(root, 'memory'))).toEqual({
      'board/people.md': 'old', 'board/people.md-2': 'newer', 'board/stray.md': 'beside the sets', 'board/loose/x.md': 'a folder of an agent\'s',
      'board/board-2/people.md': 'an agent\'s folder named board', 'board/tiles-2/coach/notes.md': 'an agent\'s folder named tiles',
    });
  });

  it('stopped half-way, the rest moves the next time, and until then the run does not start', () => {
    const root = tmpDir('repo-');
    for (const n of [1, 2, 3, 4, 5]) write(root, `memory/note-${n}.md`, `note ${n}`);
    const before = contents(path.join(root, 'memory'));
    const breaks = [
      'real_rename, count = os.rename, 0',
      'def breaking(*a, **k):',
      '    global count',
      '    count += 1',
      '    if count > 2: raise OSError(5, "the disk went away")',
      '    return real_rename(*a, **k)',
      'os.rename = breaking',
    ].join('\n');
    expect(settle(root, { own: 'coach', read: [] }, { before: breaks })).toMatchObject({ ok: false, code: 'EIO' });
    expect(fs.readdirSync(path.join(root, 'memory/board'))).toEqual(['note-1.md', 'note-2.md']);
    expect(modes(root, 'board', 'tiles/coach')).toEqual({ board: '2700', 'tiles/coach': '2700' });
    expect(settle(root, { own: 'coach', read: [] })).toMatchObject({ ok: true, moved: 3 });
    expect(contents(path.join(root, 'memory/board'))).toEqual(before);
  });

  it('what cannot be moved stays, named, and keeps every run but the board\'s from starting', () => {
    const root = tmpDir('repo-');
    write(root, 'memory/closed/x.md', 'x');
    write(root, 'memory/a.md', 'a');
    // As the kernel answers for a folder of another user that its group may not write.
    const denied = [
      'real_rename = os.rename',
      'def denying(src, dst, **k):',
      '    if src == "closed": raise PermissionError(13, "Permission denied")',
      '    return real_rename(src, dst, **k)',
      'os.rename = denying',
    ].join('\n');
    const refused = settle(root, { own: 'coach', read: [] }, { before: denied });
    expect(refused).toMatchObject({ ok: false, code: 'EACCES' });
    expect(refused.message).toContain('closed in memory/ could not be moved to memory/board/');
    expect(modes(root, 'board', 'tiles/coach')).toEqual({ board: '2700', 'tiles/coach': '2700' });
    expect(settle(root, 'closed', { before: denied })).toMatchObject({ ok: true, stuck: ['closed'] });
    expect(settle(root, BOARD, { before: denied })).toMatchObject({ ok: true, stuck: ['closed'] });
    expect(contents(path.join(root, 'memory'))).toEqual({ 'board/a.md': 'a', 'closed/x.md': 'x' });
  });

  it('a link in place of a set is never followed: it moves like anything else, and the set is made', () => {
    const root = three();
    const outside = tmpDir('outside-');
    fs.chmodSync(outside, 0o700);
    fs.renameSync(path.join(root, 'memory/tiles/coach'), path.join(root, 'memory/tiles/coach-away'));
    fs.symlinkSync(outside, path.join(root, 'memory/tiles/coach'));
    expect(settle(root, { own: 'coach', read: [] })).toMatchObject({ ok: true, moved: 1 });
    expect(fs.lstatSync(path.join(root, 'memory/tiles/coach')).isDirectory()).toBe(true);
    expect(fs.readlinkSync(path.join(root, 'memory/board/coach-2'))).toBe(outside);
    expect([mode(outside), mode(path.join(root, 'memory/tiles/coach-away'))]).toEqual(['700', '2700']);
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
    expect(r.stdout).toContain(`note: moved what lay in ${repo}/memory (1) into ${repo}/memory/board, the notes of the board's chat`);
    expect(fs.readdirSync(path.join(repo, 'memory/board'))).toEqual(['notes.md']);
    expect(['memory', 'memory/board', 'memory/tiles'].map((p) => mode(path.join(repo, p)))).toEqual(['2750', '2700', '2750']);
    // The folder work made is now just another of the repo's: never the group memory's.
    expect(fs.readdirSync(path.join(repo, aside))).toEqual(['planted.md']);
  });

  it('moves the notes from before there were sets, makes them writable for the group, and opens no set; one that a run has open stays open', () => {
    const repo = tmpDir('prep-repo-');
    write(repo, 'board.json', '{}', 0o644);
    write(repo, 'memory/people.md', 'Ann', 0o644);
    write(repo, 'memory/training/plan.md', 'plan', 0o600);
    fs.chmodSync(path.join(repo, 'memory/training'), 0o755);
    fs.chmodSync(path.join(repo, 'memory'), 0o2770);
    const first = prepare(repo, []);
    expect(first.status, first.stderr).toBe(0);
    const at = (...paths: string[]) => paths.map((p) => mode(path.join(repo, 'memory', p)));
    expect(at('.', 'board', 'tiles', 'board/people.md', 'board/training', 'board/training/plan.md')).toEqual(['2750', '2700', '2750', '664', '2775', '660']);
    expect(fs.readdirSync(path.join(repo, 'memory'))).toEqual(['board', 'tiles']);
    // Prepared again beside a running workspace, whose coach's run is going.
    for (const [name, m] of [['coach', 0o2770], ['savings', 0o2700]] as const) {
      write(repo, `memory/tiles/${name}/note.md`, name, 0o644);
      fs.chmodSync(path.join(repo, 'memory/tiles', name), m);
    }
    const again = prepare(repo, []);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).not.toContain('moved');
    expect(at('.', 'board', 'tiles', 'tiles/coach', 'tiles/savings', 'tiles/savings/note.md')).toEqual(['2750', '2700', '2750', '2770', '2700', '664']);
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
    expect([mode(path.join(repo, 'memory')), mode(path.join(repo, '.a')), mode(path.join(repo, '.b')), mode(path.join(repo, '.a/notes.md'))]).toEqual(['2750', '2700', '2700', '664']);
  });
});
