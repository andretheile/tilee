// runner/exec/board-prep's look at the home volume before it changes anything: the marker it takes,
// the markers it refuses, and what a home volume without a marker may hold. Run on the module itself,
// with its home folder in a temporary one; preparing the volumes, which needs root and the image's
// users, is in containers.test.ts.

import { spawnSync } from 'node:child_process';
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
