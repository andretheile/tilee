// Restore in real temporary git repositories.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { SAVE_MESSAGE, formatCommitTime, restore } from '../src/restore.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, tmpDir, write } from './helpers.ts';

afterEach(cleanupTmp);

function setup() {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  return { dir, env, g: new Git(dir, env) };
}

const files = (dir: string) =>
  git(dir, gitEnv(dir), 'ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter(Boolean).sort();

describe('restore', () => {
  it('saves uncommitted, added and deleted files first, then restores so that git diff <sha> HEAD is empty', async () => {
    const { dir, env, g } = setup();
    write(dir, '.gitignore', '.board/\n');
    write(dir, 'board.json', '{"v":"A"}');
    write(dir, 'widgets/a/index.html', 'A');
    write(dir, 'widgets/b/index.html', 'B');
    const shaA = commitAll(dir, env, 'State A');

    write(dir, 'board.json', '{"v":"B"}');
    fs.rmSync(path.join(dir, 'widgets/b'), { recursive: true });
    write(dir, 'widgets/c/index.html', 'C');
    const shaB = commitAll(dir, env, 'State B');

    // Uncommitted work: a change, an added file, a deleted file, and an ignored file.
    write(dir, 'widgets/c/index.html', 'C edited');
    write(dir, 'widgets/d/index.html', 'D new');
    fs.rmSync(path.join(dir, 'widgets/a/index.html'));
    write(dir, '.board/config.json', '{"hubUrl":"x"}');

    const result = await restore(g, shaA);
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(new RegExp(`^Restore the board from \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC(?:[+-]\\d{2}:\\d{2})? \\(${shaA.slice(0, 7)}\\)$`));

    const log = git(dir, env, 'log', '--format=%s').split('\n');
    expect(log).toEqual([result.message, SAVE_MESSAGE, 'State B', 'State A']);
    expect(git(dir, env, 'diff', shaA, 'HEAD')).toBe('');
    expect(git(dir, env, 'status', '--porcelain')).toBe('');

    // The working folder equals A; the saved work is in history, the ignored file is untouched.
    expect(files(dir)).toEqual(['.gitignore', 'board.json', 'widgets/a/index.html', 'widgets/b/index.html']);
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe('{"v":"A"}');
    expect(fs.existsSync(path.join(dir, 'widgets/d'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, '.board/config.json'), 'utf8')).toBe('{"hubUrl":"x"}');
    const saved = git(dir, env, 'rev-parse', 'HEAD~1');
    expect(git(dir, env, 'show', `${saved}:widgets/d/index.html`)).toBe('D new');
    expect(git(dir, env, 'show', `${saved}:widgets/c/index.html`)).toBe('C edited');

    // History is never rewritten: B is still an ancestor, and a restore of B brings it back.
    expect(git(dir, env, 'merge-base', '--is-ancestor', shaB, 'HEAD')).toBe('');
    const again = await restore(g, shaB);
    expect(again.ok).toBe(true);
    expect(git(dir, env, 'diff', shaB, 'HEAD')).toBe('');
    expect(files(dir)).toEqual(['.gitignore', 'board.json', 'widgets/a/index.html', 'widgets/c/index.html']);
  });

  it('makes no save commit when nothing changed, and no restore commit when the board already matches', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '{}');
    const sha = commitAll(dir, env, 'Only');
    const result = await restore(g, sha);
    expect(result.ok).toBe(true);
    expect(result.message).toContain('already matches');
    expect(git(dir, env, 'rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('accepts a short sha, and refuses unknown commits and anything that is not a commit id', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '{"v":1}');
    const first = commitAll(dir, env, 'One');
    write(dir, 'board.json', '{"v":2}');
    commitAll(dir, env, 'Two');
    expect((await restore(g, first.slice(0, 7))).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe('{"v":1}');

    for (const bad of ['0000000000000000000000000000000000000000', '--output=/tmp/x', 'HEAD~1', 'main', '']) {
      const result = await restore(g, bad);
      expect(result.ok, bad).toBe(false);
      expect(result.message).toContain('does not exist');
    }
  });

  it('works without a configured git identity, and ignores hooks the agent wrote', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    git(dir, env, 'init', '--quiet', '--initial-branch=main');
    write(dir, 'board.json', '{"v":1}');
    git(dir, env, 'add', '--all');
    git(dir, env, '-c', 'user.name=X', '-c', 'user.email=x@x.invalid', 'commit', '--quiet', '-m', 'One');
    const first = git(dir, env, 'rev-parse', 'HEAD');
    write(dir, 'board.json', '{"v":2}');
    write(dir, '.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n', 0o755);

    const result = await restore(new Git(dir, env), first);
    expect(result.ok).toBe(true);
    expect(git(dir, env, 'log', '-1', '--format=%an <%ae>')).toBe('Board workspace <workspace@board.invalid>');
    expect(git(dir, env, 'diff', first, 'HEAD')).toBe('');
  });

  it('lists the history from the commit it was given, so head and list always agree', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '1');
    const one = commitAll(dir, env, 'One');
    write(dir, 'board.json', '2');
    commitAll(dir, env, 'Two');
    const fromOne = await g.history(200, one);
    expect(fromOne.map((c) => c.message)).toEqual(['One']);
    expect(fromOne[0]).toEqual({ sha: one, message: 'One', at: expect.stringMatching(/Z$/), author: 'Test' });
    expect((await g.history(1, (await g.head())!)).map((c) => c.message)).toEqual(['Two']);
  });

  it('formats the time of the restored commit', () => {
    expect(formatCommitTime('2026-11-25T14:03:59+00:00')).toBe('2026-11-25 14:03 UTC');
    expect(formatCommitTime('2026-11-25T15:03:00+01:00')).toBe('2026-11-25 15:03 UTC+01:00');
  });
});
