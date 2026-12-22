// First start: an empty workspace is filled from the template and gets its initial commit.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { INITIAL_MESSAGE, prepareWorkspace } from '../src/init.ts';
import { TEMPLATE_DIR, cleanupTmp, git, gitEnv, memoryLogger, tmpDir, write } from './helpers.ts';

afterEach(cleanupTmp);

describe('first start', () => {
  it('fills an empty folder from the template, writes the hub URL and makes the initial commit', async () => {
    const dir = tmpDir();
    const home = tmpDir('home-');
    const env = gitEnv(home);
    const log = memoryLogger();
    const result = await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log });
    expect(result.created).toBe(true);

    for (const f of ['AGENTS.md', 'CLAUDE.md', 'board.json', 'theme.json', 'bin/board', 'examples/weather/refresh.mjs', 'examples/todo/index.html']) {
      expect(fs.existsSync(path.join(dir, f)), f).toBe(true);
    }
    // The board starts empty: no widget, nothing pinned; To-do and Weather are the builder's references under examples/.
    expect(fs.existsSync(path.join(dir, 'widgets'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).pinned).toEqual([]);
    // Modes survive the copy: the helper CLI and refresh scripts stay executable.
    expect(fs.statSync(path.join(dir, 'bin/board')).mode & 0o111).not.toBe(0);
    expect(fs.statSync(path.join(dir, 'examples/weather/refresh.mjs')).mode & 0o111).not.toBe(0);

    const config = JSON.parse(fs.readFileSync(path.join(dir, '.board/config.json'), 'utf8'));
    expect(config).toEqual({ hubUrl: 'http://hub:4400' });

    expect(git(dir, env, 'log', '--format=%s')).toBe(INITIAL_MESSAGE);
    expect(git(dir, env, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(dir, env, 'status', '--porcelain')).toBe(''); // .board/ is ignored
    expect(git(dir, env, 'ls-files')).not.toContain('.board');
    expect(git(dir, env, 'show', 'HEAD:bin/board').length).toBeGreaterThan(100);
    expect(git(dir, env, 'ls-files', '-s', 'bin/board')).toMatch(/^100755 /);

    // No identity was configured, so one was set for the workspace user (global config only).
    expect(git(dir, env, 'config', '--global', 'user.name')).toBe('Board workspace');
    expect(fs.existsSync(path.join(dir, '.git', 'config')) && fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8')).not.toContain('Board workspace');
    expect(log.has('workspace.created')).toBe(true);
    expect(log.has('git.initial-commit')).toBe(true);
  });

  it('keeps an existing git identity', async () => {
    const dir = tmpDir();
    const home = tmpDir('home-');
    write(home, '.gitconfig', '[user]\n\tname = Alex\n\temail = alex@example.invalid\n');
    const env = gitEnv(home);
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: memoryLogger() });
    expect(git(dir, env, 'log', '--format=%an <%ae>')).toBe('Alex <alex@example.invalid>');
    expect(fs.readFileSync(path.join(home, '.gitconfig'), 'utf8')).not.toContain('Board workspace');
  });

  it('leaves an existing workspace alone apart from the hub URL, and never writes the token', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    const g = new Git(dir, env);
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: g, log: memoryLogger() });
    write(dir, 'board.json', '{"edited":true}');
    write(dir, '.board/config.json', JSON.stringify({ hubUrl: 'http://old:4400', token: 'bw_kept_by_user' }));

    const result = await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: g, log: memoryLogger() });
    expect(result.created).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe('{"edited":true}');
    expect(git(dir, env, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.board/config.json'), 'utf8'))).toEqual({ hubUrl: 'http://hub:4400', token: 'bw_kept_by_user' });
  });

  it('keeps notes that are there already out of the first commit', async () => {
    const dir = tmpDir();
    write(dir, 'board.json', '{}');
    write(dir, 'memory/board/people.md', '- Ann likes trains.\n');
    const env = gitEnv(tmpDir('home-'));
    const log = memoryLogger();
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log });
    expect(log.has('git.initial-commit')).toBe(true);
    expect(git(dir, env, 'log', '--all', '--format=', '--name-only').split('\n').filter((f) => f === 'board.json' || f.startsWith('memory'))).toEqual(['board.json']);
    expect(fs.existsSync(path.join(dir, 'memory/board/people.md'))).toBe(true);
  });

  it('treats a folder holding only .board/ as empty', async () => {
    const dir = tmpDir();
    write(dir, '.board/config.json', '{}');
    const env = gitEnv(tmpDir('home-'));
    const result = await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: memoryLogger() });
    expect(result.created).toBe(true);
    expect(fs.existsSync(path.join(dir, 'AGENTS.md'))).toBe(true);
  });

  it('in a container with users, says when memory/ is not the mount of its own that the workspace\'s container gets', async () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'memory'));
    fs.chmodSync(path.join(dir, 'memory'), 0o2750);
    const env = gitEnv(tmpDir('home-'));
    const own = fs.statSync(path.join(dir, 'memory'));
    const groups = { repo: own.gid, memory: own.gid, runner: own.uid };
    const mounts = tmpDir('mounts-');
    // /proc/self/mountinfo of a container made before the mount, and of one made with it.
    write(mounts, 'before', '25 1 0:31 /_data /workspace rw,relatime - ext4 /dev/vda rw\n');
    write(mounts, 'with', `25 1 0:31 /_data /workspace rw,relatime - ext4 /dev/vda rw\n26 25 0:31 /_data/memory ${path.join(dir, 'memory')} rw,relatime - ext4 /dev/vda rw\n`);
    const before = memoryLogger();
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: before, groups, mountinfo: path.join(mounts, 'before') });
    expect(before.events.filter((e) => e.event.startsWith('workspace.memory-'))).toEqual([
      { level: 'warn', event: 'workspace.memory-not-a-mount', fields: { path: 'memory', fix: expect.stringContaining('scripts/add-workspace <handle> --recreate mounts it') } },
    ]);
    const mounted = memoryLogger();
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: mounted, groups, mountinfo: path.join(mounts, 'with') });
    expect(mounted.events.filter((e) => e.event.startsWith('workspace.memory-'))).toEqual([]);
    // Without users (a developer's machine) nothing is said of it.
    const plain = memoryLogger();
    await prepareWorkspace({ dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(dir, env), log: plain, mountinfo: path.join(mounts, 'before') });
    expect(plain.has('workspace.memory-not-a-mount')).toBe(false);
  });
});
