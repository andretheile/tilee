// runner/exec/board-prep's look at the home volume before it changes anything: the marker it takes,
// the markers it refuses, and what a home volume without a marker may hold. Run on the module itself,
// with its home folder in a temporary one; preparing the volumes, which needs root and the image's
// users, is in containers.test.ts.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RUNNER_DIR, cleanupTmp, tmpDir, write } from './helpers.ts';

afterEach(() => cleanupTmp());

const PREP = path.join(RUNNER_DIR, 'exec', 'board-prep');
const ME = os.userInfo().username;

/** Runs `code` with board-prep loaded as `m`, its HOME and MARKER in `home`. */
function withPrep(home: string, code: string) {
  return spawnSync('python3', ['-I', '-B', '-c', [
    'import importlib.machinery, importlib.util, json, os, sys',
    `loader = importlib.machinery.SourceFileLoader('board_prep', ${JSON.stringify(PREP)})`,
    'spec = importlib.util.spec_from_loader(loader.name, loader); m = importlib.util.module_from_spec(spec); loader.exec_module(m)',
    'm.HOME = sys.argv[1]; m.MARKER = os.path.join(m.HOME, ".board-homes")',
    code,
  ].join('\n'), home, ME], { encoding: 'utf8' });
}
const readMarker = (home: string) => withPrep(home, 'print(json.dumps(m.read_marker()))');
const foreign = (home: string) => withPrep(home, `print(json.dumps(m.foreign_entries({sys.argv[2]: os.path.join(m.HOME, sys.argv[2])})))`);

describe('board-prep: the marker of prepared volumes', () => {
  it('takes the marker a prepared workspace carries, with an empty manifest or one of fingerprints', () => {
    const home = tmpDir('prep-home-');
    expect(readMarker(home).stdout.trim()).toBe('null');
    write(home, '.board-homes', '{\n "layout": "users",\n "phase": "done",\n "manifest": {}\n}\n');
    expect(JSON.parse(readMarker(home).stdout)).toEqual({ layout: 'users', phase: 'done', manifest: {} });
    write(home, '.board-homes', JSON.stringify({ layout: 'users', phase: 'done', manifest: { '.claude': 'a'.repeat(64), '.board': 'b'.repeat(64) } }));
    expect(JSON.parse(readMarker(home).stdout)).toMatchObject({ layout: 'users', phase: 'done' });
  });

  it('refuses a marker of any other state, without a manifest, or without JSON, saying what it found', () => {
    const home = tmpDir('prep-home-');
    for (const [text, found] of [
      ['{"layout": "users", "phase": "copied", "manifest": {}}', '/.board-homes says {"layout": "users", "manifest": {}, "phase": "copied"}; this image takes volumes as prepared only with layout "users", phase "done" and a manifest.'],
      ['{"layout": "users", "phase": "done"}', '/.board-homes says {"layout": "users", "phase": "done"}; this image takes'],
      ['{"layout": "agent", "phase": "done", "manifest": {}}', '/.board-homes says {"layout": "agent", "manifest": {}, "phase": "done"}; this image takes'],
      ['["done"]', '/.board-homes says ["done"]; this image takes'],
      ['done', '/.board-homes holds no JSON (it begins b\'done\')'],
    ] as const) {
      write(home, '.board-homes', text);
      const r = readMarker(home);
      expect(r.status, text).toBe(1);
      expect(r.stderr, text).toContain(`board-prep: ${home}${found}`);
      expect(r.stderr, text).toContain('Nothing was changed.');
      expect(r.stdout, text).toBe('');
    }
  });
});

describe('board-prep: a home volume without a marker', () => {
  it('may hold the image\'s homes (folders of their user), lost+found and a marker\'s temporary file; anything else is named', () => {
    const home = tmpDir('prep-home-');
    expect(JSON.parse(foreign(home).stdout)).toEqual([]);
    fs.mkdirSync(path.join(home, ME));
    write(home, `${ME}/.board/workspace-token`, 'bw_x\n');
    fs.mkdirSync(path.join(home, 'lost+found'));
    write(home, '.board-homes.tmp', '{');
    expect(JSON.parse(foreign(home).stdout)).toEqual([]);

    write(home, '.claude/.credentials.json', '{}');
    write(home, 'notes.txt', 'mine');
    expect(JSON.parse(foreign(home).stdout)).toEqual(['.claude', 'notes.txt']);

    // A home's name that is no folder is no home.
    const other = tmpDir('prep-home-');
    write(other, ME, 'a file');
    expect(JSON.parse(foreign(other).stdout)).toEqual([ME]);
    const linked = tmpDir('prep-home-');
    fs.symlinkSync(home, path.join(linked, ME));
    expect(JSON.parse(foreign(linked).stdout)).toEqual([ME]);
  });
});

describe('board-prep: the walk of /workspace, which a running workspace\'s users may change meanwhile', () => {
  /**
   * repo_groups() on `repo` (its groups the test's own, so that it runs without root). With `swap`,
   * the folder zz is swapped for a link to `outside` ('link') or for the folder `outside` itself
   * ('folder') once the walk has looked at it and before it is listed (when the folder a, which the
   * walk lists before zz, is listed), as a user of a running workspace could at the right moment.
   * Prints the walk's notes.
   */
  const groups = (repo: string, outside: string, swap?: 'link' | 'folder') => withPrep(repo, [
    'm.REPO = sys.argv[1]; m.gid = lambda name: os.getgid(); m.uid = lambda name: os.getuid()',
    `outside = ${JSON.stringify(outside)}; a = os.stat(os.path.join(m.REPO, "a")).st_ino; listdir = os.listdir; swapped = []`,
    'def listing(folder):',
    `    if ${swap ? 'True' : 'False'} and not swapped and os.stat(folder).st_ino == a:`,
    '        os.rename(os.path.join(m.REPO, "zz"), os.path.join(m.REPO, "zz.old")); swapped.append(1)',
    `        ${swap === 'folder' ? 'os.rename' : 'os.symlink'}(outside, os.path.join(m.REPO, "zz"))`,
    '    return listdir(folder)',
    'os.listdir = listing',
    'm.repo_groups()',
    'print(json.dumps(m.WALK_NOTES))',
  ].join('\n'));
  const mode = (file: string) => (fs.lstatSync(file).mode & 0o7777).toString(8);

  function tree() {
    const repo = tmpDir('prep-repo-');
    const outside = tmpDir('prep-outside-');
    write(outside, '.board/workspace-token', 'bw_x\n', 0o600);
    fs.chmodSync(path.join(outside, '.board'), 0o700);
    write(repo, 'board.json', '{}', 0o644);
    write(repo, 'bin/run', '#!/bin/sh\n', 0o755);
    write(repo, '.git/HEAD', 'ref: refs/heads/main\n', 0o644);
    write(repo, 'a/f', 'a', 0o600);
    write(repo, 'zz/x', 'x', 0o600);
    fs.mkdirSync(path.join(repo, 'memory'), { mode: 0o700 });
    fs.symlinkSync(outside, path.join(repo, 'elsewhere'));
    execFileSync('mkfifo', ['-m', '600', path.join(repo, 'bin/pipe')]);
    for (const folder of ['.', 'bin', '.git', 'a', 'zz']) fs.chmodSync(path.join(repo, folder), 0o755);
    return { repo, outside };
  }

  it('gives the repository\'s entries group read and write and its folders setgid, follows no link, and touches nothing outside', () => {
    const { repo, outside } = tree();
    const r = groups(repo, outside);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([]);
    expect(Object.fromEntries(['.', 'board.json', 'bin', 'bin/run', 'bin/pipe', '.git', '.git/HEAD', 'a', 'a/f', 'zz', 'zz/x', 'memory'].map((p) => [p, mode(path.join(repo, p))]))).toEqual({
      '.': '2775', 'board.json': '664', bin: '2775', 'bin/run': '775', 'bin/pipe': '660', '.git': '2770', '.git/HEAD': '664', a: '2775', 'a/f': '660', zz: '2775', 'zz/x': '660', memory: '2770',
    });
    expect([mode(outside), mode(path.join(outside, '.board')), mode(path.join(outside, '.board/workspace-token'))]).toEqual(['700', '700', '600']);
  });

  it('a folder swapped for a link between the look at it and its listing is never followed: nothing outside the tree changes, and a note says so', () => {
    const { repo, outside } = tree();
    const r = groups(repo, outside, 'link');
    expect(r.status, r.stderr).toBe(0);
    expect(fs.lstatSync(path.join(repo, 'zz')).isSymbolicLink()).toBe(true);
    expect([mode(outside), mode(path.join(outside, '.board')), mode(path.join(outside, '.board/workspace-token'))]).toEqual(['700', '700', '600']);
    expect(JSON.parse(r.stdout)).toEqual([`${repo}/zz is no folder any more (it changed while this ran); left as it is`]);
    // The rest of the walk went on.
    expect([mode(path.join(repo, 'a/f')), mode(path.join(repo, 'board.json'))]).toEqual(['660', '664']);
  });

  it('a folder swapped for another folder between the look at it and its listing is not entered', () => {
    const { repo, outside } = tree();
    write(outside, 'other/y', 'y', 0o600);
    fs.chmodSync(path.join(outside, 'other'), 0o700);
    const r = groups(repo, path.join(outside, 'other'), 'folder');
    expect(r.status, r.stderr).toBe(0);
    expect([mode(path.join(repo, 'zz')), mode(path.join(repo, 'zz/y'))]).toEqual(['700', '600']);
    expect(JSON.parse(r.stdout)).toEqual([`${repo}/zz is not the folder that was looked at (it changed while this ran); left as it is`]);
  });
});

describe('board-prep: the files attached to chat messages, as an import before this image left them', () => {
  /** close_uploads() on the file space `files`, whose work is `work` (the test's own uid, or another one). */
  const close = (files: string, work: 'me' | 'other') => withPrep(files, [
    `m.FILES = sys.argv[1]; m.uid = lambda name: os.getuid()${work === 'other' ? ' + 1' : ''}`,
    'm.close_uploads()',
    'print(json.dumps(m.WALK_NOTES))',
  ].join('\n'));
  const mode = (file: string) => (fs.lstatSync(file).mode & 0o7777).toString(8);

  function files() {
    const root = tmpDir('prep-files-');
    write(root, 'uploads/2026-01-01/report.pdf', '%PDF', 0o664);
    write(root, 'uploads/2026-01-01/run.sh', '#!/bin/sh\n', 0o775);
    // A file board-upload is writing right now: it stays as it is, closed.
    write(root, 'uploads/2026-01-01/.board-upload-0a1b.part', 'half', 0o600);
    write(root, 'garmin/shared.csv', 'x', 0o664);
    write(root, 'garmin/a.fit', 'fit', 0o664);
    // A second name of a file elsewhere, and a link out of uploads/: neither changes what is there.
    fs.linkSync(path.join(root, 'garmin/shared.csv'), path.join(root, 'uploads/2026-01-01/shared.csv'));
    fs.symlinkSync('../../garmin', path.join(root, 'uploads/2026-01-01/out'));
    for (const folder of ['uploads', 'uploads/2026-01-01', 'garmin']) fs.chmodSync(path.join(root, folder), 0o2775);
    return root;
  }

  it('what is work\'s in uploads/ is closed to the group files and runnable by nobody, as board-upload makes it; nothing else in /files changes', () => {
    const root = files();
    const r = close(root, 'me');
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1)!)).toEqual([]);
    expect(r.stdout).toContain(`4 folders and files in ${root}/uploads were open to more than board-upload makes them`);
    expect(Object.fromEntries(['uploads', 'uploads/2026-01-01', 'uploads/2026-01-01/report.pdf', 'uploads/2026-01-01/run.sh', 'uploads/2026-01-01/.board-upload-0a1b.part', 'uploads/2026-01-01/shared.csv', 'garmin', 'garmin/shared.csv', 'garmin/a.fit'].map((p) => [p, mode(path.join(root, p))]))).toEqual({
      uploads: '2755', 'uploads/2026-01-01': '2755', 'uploads/2026-01-01/report.pdf': '644', 'uploads/2026-01-01/run.sh': '644', 'uploads/2026-01-01/.board-upload-0a1b.part': '600',
      'uploads/2026-01-01/shared.csv': '664', garmin: '2775', 'garmin/shared.csv': '664', 'garmin/a.fit': '664',
    });
    expect(fs.readFileSync(path.join(root, 'uploads/2026-01-01/report.pdf'), 'utf8')).toBe('%PDF');
    // Once closed, nothing more to say.
    const again = close(root, 'me');
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).not.toContain('closed again');
  });

  it('an uploads/ that is not work\'s, or a link, or missing is left as it is', () => {
    const root = files();
    const r = close(root, 'other');
    expect(r.status, r.stderr).toBe(0);
    expect([mode(path.join(root, 'uploads')), mode(path.join(root, 'uploads/2026-01-01/report.pdf'))]).toEqual(['2775', '664']);

    const linked = tmpDir('prep-files-');
    fs.symlinkSync(path.join(root, 'uploads'), path.join(linked, 'uploads'));
    expect(close(linked, 'me').status).toBe(0);
    expect([mode(path.join(root, 'uploads')), mode(path.join(root, 'uploads/2026-01-01/report.pdf'))]).toEqual(['2775', '664']);
    expect(close(tmpDir('prep-files-'), 'me').status).toBe(0);
  });
});

describe('board-prep: the home of a user the image does not have', () => {
  it('cursor\'s home is removed with all in it; a link in its place is removed itself, and what it leads to stays; nothing else is touched', () => {
    const home = tmpDir('prep-home-');
    write(home, 'cursor/.cursor/cli-config.json', '{}');
    write(home, 'cursor/.config/cursor/auth.json', '{"accessToken": "STAND-IN"}');
    write(home, 'grok/.grok/auth.json', '{"access_token": "STAND-IN"}');
    const r = withPrep(home, 'm.remove_gone_homes()');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout + r.stderr).toContain(`removed ${path.join(home, 'cursor')}, the home of a user this image does not have`);
    expect(fs.existsSync(path.join(home, 'cursor'))).toBe(false);
    expect(fs.existsSync(path.join(home, 'grok/.grok/auth.json'))).toBe(true);

    const outside = tmpDir('outside-');
    write(outside, 'keep.txt', 'keep');
    fs.symlinkSync(outside, path.join(home, 'cursor'));
    expect(withPrep(home, 'm.remove_gone_homes()').status).toBe(0);
    expect(fs.existsSync(path.join(home, 'cursor'))).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('keep');

    // Nothing there: nothing to say.
    const again = withPrep(home, 'm.remove_gone_homes()');
    expect(again.status).toBe(0);
    expect(again.stdout + again.stderr).not.toContain('removed');
  });
});
