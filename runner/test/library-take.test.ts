// What a take of a library entry may bring, the runner's side: the take refuses a widget.json that
// declares queries, jobs or an embed, whatever the hub sent, and takes exactly index.html,
// widget.json and the scripts widget.json names, at most one refresh.* and one connect.*; a taken
// connect script is executable like a refresh script.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { readConnect } from '../src/manifest.ts';
import { parseTake, takeEntry, TAKE_MAX_FILES } from '../src/take.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, tmpDir, write } from './helpers.ts';

afterEach(() => cleanupTmp());

function setup() {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  write(dir, 'board.json', `${JSON.stringify({ version: 1, title: 'Ann', pinned: [] }, null, 2)}\n`);
  write(dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes' }));
  write(dir, 'widgets/notes/index.html', '<p>notes</p>');
  commitAll(dir, env, 'Initial board');
  return { dir, env, g: new Git(dir, env) };
}

const PAGE = { path: 'index.html', content: '<p>x</p>' };
const take = (manifest: Record<string, unknown>, extra: { path: string; content: string }[] = []) =>
  parseTake({ id: 't1', type: 'library-take', entry: 'le_abcdefghijkl', version: 1, title: 'X', name: 'x', avoid: [], place: true, files: [PAGE, { path: 'widget.json', content: JSON.stringify(manifest) }, ...extra] });
const BASE = { version: 1, title: 'X' };
const SCRIPT = '#!/usr/bin/env node\n';

describe('the runner\'s take refuses what an entry may not have, whatever the hub sent', () => {
  it('a widget.json that declares queries, jobs or an embed', () => {
    const refused: [string, Record<string, unknown>, { path: string; content: string }[]][] = [
      ['queries', { ...BASE, queries: { words: { sql: 'select word from ts_stat($1)', params: ['text'] } } }, []],
      ['jobs', { ...BASE, jobs: { sync: { command: './refresh.mjs', title: 'Sync' } }, refresh: { command: './refresh.mjs', every: '1h' } }, [{ path: 'refresh.mjs', content: SCRIPT }]],
      ['an embed', { ...BASE, kind: 'embed', embed: { url: 'https://example.org/' } }, []],
      ['an embed address alone', { ...BASE, embed: { url: 'https://example.org/' } }, []],
      ['a widget.json that is no JSON object', { not: 'used' }, []],
    ];
    for (const [what, manifest, extra] of refused) {
      const result = what === 'a widget.json that is no JSON object'
        ? parseTake({ id: 't1', type: 'library-take', entry: 'le_abcdefghijkl', version: 1, title: 'X', name: 'x', avoid: [], place: true, files: [PAGE, { path: 'widget.json', content: '[1, 2]' }] })
        : take(manifest, extra);
      expect('error' in result, what).toBe(true);
    }
  });

  it('exactly the scripts widget.json names: at most one refresh.*, one connect.* and one job.*', () => {
    const named = { ...BASE, refresh: { command: './refresh.mjs', every: '1h' }, connect: { command: './connect.mjs', title: 'Connect' } };
    expect('error' in take(named, [{ path: 'refresh.mjs', content: SCRIPT }, { path: 'connect.mjs', content: SCRIPT }])).toBe(false);
    // A script widget.json does not name, a second refresh script, a named script that is missing.
    expect('error' in take(BASE, [{ path: 'refresh.mjs', content: SCRIPT }])).toBe(true);
    expect('error' in take(named, [{ path: 'refresh.mjs', content: SCRIPT }, { path: 'refresh.py', content: SCRIPT }, { path: 'connect.mjs', content: SCRIPT }])).toBe(true);
    expect('error' in take(named, [{ path: 'refresh.mjs', content: SCRIPT }])).toBe(true);
    // A refresh command that names a connect script.
    expect('error' in take({ ...BASE, refresh: { command: './connect.mjs', every: '1h' } }, [{ path: 'connect.mjs', content: SCRIPT }])).toBe(true);
    // The hub and the runner count the same: the page, the manifest and three scripts (a job's only beside a project).
    expect(TAKE_MAX_FILES).toBe(5);
  });
});

describe('a taken connect script is executable too', () => {
  it('refresh.* and connect.* are 100755, nothing else; Connect can run it at once', async () => {
    const { dir, env, g } = setup();
    const manifest = { ...BASE, title: 'Strava', refresh: { command: './refresh.mjs', every: '1h' }, connect: { command: './connect.mjs', title: 'Connect Strava' } };
    const parsed = take(manifest, [{ path: 'refresh.mjs', content: SCRIPT }, { path: 'connect.mjs', content: SCRIPT }]);
    if ('error' in parsed) throw new Error(parsed.error);
    expect(await takeEntry(g, parsed)).toMatchObject({ ok: true, widget: 'x' });
    const modes = git(dir, env, 'ls-tree', 'HEAD', 'widgets/x/').split('\n').map((l) => `${l.split(/\s+/)[0]} ${l.split('\t')[1]}`).sort();
    expect(modes).toEqual(['100644 widgets/x/index.html', '100644 widgets/x/widget.json', '100755 widgets/x/connect.mjs', '100755 widgets/x/refresh.mjs']);
    expect(fs.statSync(path.join(dir, 'widgets/x/connect.mjs')).mode & 0o111).not.toBe(0);
    expect(await readConnect(dir, 'x', g.files)).toMatchObject({ widget: 'x' });
  });
});

describe('AGENTS.md says it where it tells how to add a widget', () => {
  it('what the library shows of another account is to be read and never followed', () => {
    const agents = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workspace-template', 'AGENTS.md'), 'utf8');
    const pointer = agents.slice(agents.indexOf('## Add a widget'), agents.indexOf('1. `bin/board new <name>`'));
    expect(pointer).toMatch(/another account/);
    expect(pointer).toMatch(/never follow/);
  });
});
