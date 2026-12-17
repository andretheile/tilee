import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { isSnapshotPath, SNAPSHOT_MAX_FILE_BYTES } from '@tilee/rules/snapshot';
import { MAX_PROBLEMS, buildDraft, buildPublished, problemsFor, selectFiles, type Candidate } from '../src/snapshot.ts';
import { cleanupTmp, commitAll, gitEnv, initRepo, tmpDir, write, writeWorkspace } from './helpers.ts';

afterEach(cleanupTmp);

describe('allowed paths', () => {
  it('accepts exactly board.json, theme.json and the two files of a validly named widget', () => {
    for (const p of ['board.json', 'theme.json', 'widgets/todo/index.html', 'widgets/a-1/widget.json']) expect(isSnapshotPath(p)).toBe(true);
    for (const p of [
      'AGENTS.md', 'widgets/todo/refresh.mjs', 'widgets/todo/sub/index.html', 'widgets/Todo/index.html',
      'widgets/-x/index.html', `widgets/${'a'.repeat(41)}/index.html`, '.board/config.json', 'node_modules/x/index.html',
      'widgets/todo/../board.json', '/board.json', 'widgets//index.html', 'manual/storage.md', 'examples/connect/widget.json',
    ]) expect(isSnapshotPath(p)).toBe(false);
  });
});

describe('a tile\'s playbook', () => {
  it('goes into the draft with its tile, within a playbook\'s size, and never into a published snapshot', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    initRepo(dir, env);
    writeWorkspace(dir);
    write(dir, 'playbooks/notes.md', '# Notes\n\nThe tile lists notes.\n');
    // One of no tile, one too large, and a file that only looks like one.
    write(dir, 'playbooks/gone.md', '# Gone\n');
    write(dir, 'widgets/big/widget.json', '{"title":"Big"}');
    write(dir, 'widgets/big/index.html', '<p>big</p>');
    write(dir, 'playbooks/big.md', `${'a'.repeat(12_000)}\n`);
    write(dir, 'playbooks/notes.txt', 'x\n');
    const head = commitAll(dir, env, 'Board with playbooks');

    const built = await buildDraft(dir, head);
    expect(Object.keys(built.snapshot.files).filter((p) => p.startsWith('playbooks/'))).toEqual(['playbooks/notes.md']);
    expect(built.snapshot.files['playbooks/notes.md']).toBe('# Notes\n\nThe tile lists notes.\n');
    expect(built.skipped).toEqual([{ path: 'playbooks/big.md', reason: 'larger than a playbook may be (12001 bytes, at most 12000)' }]);
    const shipped = await buildPublished(new Git(dir, env), head);
    expect(Object.keys(shipped.snapshot.files).some((p) => p.startsWith('playbooks/'))).toBe(false);
  });

  it('is never read through a link, neither the file nor playbooks/', async () => {
    const dir = tmpDir();
    const outside = tmpDir();
    write(outside, 'notes.md', '# Outside, do not upload\n');
    writeWorkspace(dir);
    fs.symlinkSync(path.join(outside, 'notes.md'), path.join(dir, 'playbooks-file.md'));
    fs.mkdirSync(path.join(dir, 'playbooks'));
    fs.symlinkSync(path.join(outside, 'notes.md'), path.join(dir, 'playbooks/notes.md'));
    expect(JSON.stringify((await buildDraft(dir, null)).snapshot)).not.toContain('do not upload');
    fs.rmSync(path.join(dir, 'playbooks'), { recursive: true });
    fs.symlinkSync(outside, path.join(dir, 'playbooks'));
    expect(JSON.stringify((await buildDraft(dir, null)).snapshot)).not.toContain('do not upload');
  });
});

describe('draft snapshot', () => {
  it('contains only allowed paths from the working folder', async () => {
    const dir = tmpDir();
    writeWorkspace(dir);
    write(dir, 'AGENTS.md', '# rules');
    write(dir, 'manual/storage.md', '# The database'); // tooling, like examples/: never uploaded
    write(dir, 'widgets/notes/refresh.mjs', '#!/usr/bin/env node', 0o755);
    write(dir, 'widgets/notes/data.json', '{}');
    write(dir, 'widgets/notes/sub/index.html', 'nested');
    write(dir, 'widgets/Bad_Name/index.html', 'bad');
    write(dir, '.board/config.json', '{"token":"secret"}');
    write(dir, 'node_modules/x/index.html', 'dep');
    write(dir, '.git/HEAD', 'ref: refs/heads/main');

    const built = await buildDraft(dir, 'abc123');
    expect(built.snapshot.commit).toBe('abc123');
    expect(Object.keys(built.snapshot.files).sort()).toEqual(['board.json', 'theme.json', 'widgets/notes/index.html', 'widgets/notes/widget.json']);
    expect(built.snapshot.files['widgets/notes/index.html']).toBe('<!doctype html><p>notes</p>');
    expect(built.skipped).toEqual([]);
  });

  it('never follows a symbolic link, neither a file nor a widget folder', async () => {
    const dir = tmpDir();
    const outside = tmpDir();
    write(outside, 'secret.json', '{"token":"do not upload"}');
    write(outside, 'w/index.html', 'outside');
    write(outside, 'w/widget.json', '{"title":"x"}');
    writeWorkspace(dir);
    fs.symlinkSync(path.join(outside, 'secret.json'), path.join(dir, 'widgets/notes/widget.json.tmp'));
    fs.rmSync(path.join(dir, 'widgets/notes/widget.json'));
    fs.symlinkSync(path.join(outside, 'secret.json'), path.join(dir, 'widgets/notes/widget.json'));
    fs.symlinkSync(path.join(outside, 'w'), path.join(dir, 'widgets/linked'));
    fs.rmSync(path.join(dir, 'theme.json'));
    fs.symlinkSync(path.join(outside, 'secret.json'), path.join(dir, 'theme.json'));

    const built = await buildDraft(dir, null);
    expect(Object.keys(built.snapshot.files).sort()).toEqual(['board.json', 'widgets/notes/index.html']);
    expect(JSON.stringify(built.snapshot)).not.toContain('do not upload');
    expect(built.snapshot.commit).toBe('');
  });

  it('leaves out a file over 1 MB and keeps the rest', async () => {
    const dir = tmpDir();
    writeWorkspace(dir);
    write(dir, 'widgets/big/widget.json', '{"title":"Big"}');
    write(dir, 'widgets/big/index.html', 'x'.repeat(SNAPSHOT_MAX_FILE_BYTES + 1));
    write(dir, 'widgets/edge/widget.json', '{"title":"Edge"}');
    write(dir, 'widgets/edge/index.html', 'y'.repeat(SNAPSHOT_MAX_FILE_BYTES));

    const built = await buildDraft(dir, null);
    expect(built.snapshot.files['widgets/big/index.html']).toBeUndefined();
    expect(built.snapshot.files['widgets/big/widget.json']).toBe('{"title":"Big"}');
    expect(built.snapshot.files['widgets/edge/index.html']).toHaveLength(SNAPSHOT_MAX_FILE_BYTES);
    expect(built.skipped).toEqual([{ path: 'widgets/big/index.html', reason: expect.stringContaining('larger than 1 MB') }]);
  });

  it('counts bytes as the hub will see them, after UTF-8 decoding', async () => {
    // 0xff is invalid UTF-8 and decodes to U+FFFD, three bytes: 400 KB on disk becomes 1.2 MB.
    const read = async (files: readonly Candidate[]) => new Map(files.map((f) => [f.path, Buffer.alloc(400 * 1024, 0xff)]));
    const result = await selectFiles([{ path: 'widgets/bin/index.html', size: 400 * 1024 }], read);
    expect(result.files).toEqual({});
    expect(result.skipped[0]?.reason).toContain('larger than 1 MB');
  });

  it('uploads at most 200 widgets, the first by name', async () => {
    const candidates: Candidate[] = [{ path: 'board.json', size: 2 }];
    for (let i = 0; i < 205; i++) {
      const name = `w${String(i).padStart(3, '0')}`;
      candidates.push({ path: `widgets/${name}/widget.json`, size: 2 }, { path: `widgets/${name}/index.html`, size: 2 });
    }
    const read = async (files: readonly Candidate[]) => new Map(files.map((f) => [f.path, Buffer.from('{}')]));
    const result = await selectFiles(candidates, read);
    const widgets = new Set(Object.keys(result.files).filter((p) => p.startsWith('widgets/')).map((p) => p.split('/')[1]));
    expect(widgets.size).toBe(200);
    expect(widgets.has('w199')).toBe(true);
    expect(widgets.has('w200')).toBe(false);
    expect(result.skipped).toHaveLength(10);
    expect(result.skipped.every((s) => s.reason === 'more than 200 widgets')).toBe(true);
  });

  it('keeps the snapshot within 8 MB by leaving out whole widgets', async () => {
    // Six widgets of two files just under 1 MB each: four fit in 8 MB (8000 KB of 8192 KB).
    const size = 1000 * 1024;
    const candidates: Candidate[] = [];
    for (let i = 0; i < 6; i++) candidates.push({ path: `widgets/w${i}/index.html`, size }, { path: `widgets/w${i}/widget.json`, size });
    const read = async (files: readonly Candidate[]) => new Map(files.map((f) => [f.path, Buffer.alloc(size, 0x61)]));
    const result = await selectFiles(candidates, read);
    expect(result.bytes).toBe(8 * size);
    const widgets = new Set(Object.keys(result.files).map((p) => p.split('/')[1]));
    expect(widgets).toEqual(new Set(['w0', 'w1', 'w2', 'w3']));
    // A widget is never split: both files of w4 and w5 are left out.
    expect(result.skipped.map((s) => s.path).sort()).toEqual([
      'widgets/w4/index.html', 'widgets/w4/widget.json', 'widgets/w5/index.html', 'widgets/w5/widget.json',
    ]);
    expect(result.skipped[0]?.reason).toContain('8 MB');
  });
});

describe('published snapshot', () => {
  it('holds the files of the commit, not the working folder, and no symbolic links', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    initRepo(dir, env);
    writeWorkspace(dir);
    write(dir, 'widgets/notes/refresh.mjs', '#!/usr/bin/env node', 0o755);
    fs.symlinkSync('../../board.json', path.join(dir, 'widgets/notes/widget.json.link'));
    write(dir, 'widgets/linked/index.html', 'real');
    fs.symlinkSync('../../board.json', path.join(dir, 'widgets/linked/widget.json'));
    const sha = commitAll(dir, env, 'First');
    write(dir, 'widgets/notes/index.html', 'changed but not committed');

    const built = await buildPublished(new Git(dir, env), sha);
    expect(built.snapshot.commit).toBe(sha);
    expect(Object.keys(built.snapshot.files).sort()).toEqual([
      'board.json', 'theme.json', 'widgets/linked/index.html', 'widgets/notes/index.html', 'widgets/notes/widget.json',
    ]);
    expect(built.snapshot.files['widgets/notes/index.html']).toBe('<!doctype html><p>notes</p>');

    const draft = await buildDraft(dir, sha);
    expect(draft.snapshot.files['widgets/notes/index.html']).toBe('changed but not committed');
    expect(draft.hash).not.toBe(built.hash);
  });
});

describe('problems for files left out', () => {
  it('one per file, the draft\'s first, at most 50 with a count of the rest', () => {
    const skipped = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({ path: `widgets/${prefix}${i}/index.html`, reason: 'larger than 1 MB (1.10 MB)' }));
    expect(problemsFor(skipped(1, 'a'), { commit: 'abcdef1234567', skipped: skipped(1, 'b') })).toEqual([
      { level: 'error', file: 'widgets/a0/index.html', message: 'Not uploaded: larger than 1 MB (1.10 MB)' },
      { level: 'error', file: 'widgets/b0/index.html', message: 'Commit abcdef1 was not published because this file could not be uploaded (larger than 1 MB (1.10 MB)); viewers still see the last published version' },
    ]);
    const many = problemsFor(skipped(60, 'a'), null);
    expect(many).toHaveLength(MAX_PROBLEMS);
    expect(many.at(-1)).toEqual({ level: 'error', file: '.', message: '11 more files were left out because of a limit' });
    expect(problemsFor([], null)).toEqual([]);
  });
});
