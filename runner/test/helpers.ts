import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger, Fields } from '../src/log.ts';
import { formatLine } from '../src/log.ts';

export const RUNNER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATE_DIR = path.resolve(RUNNER_DIR, '..', 'workspace-template');

const made: string[] = [];

/**
 * A fresh temporary directory (real path), removed by cleanupTmp(). Inside a workspace container
 * (BOARD_TEST_GIT_AS_WORK, see git-as-work.ts) it is shared with the group, so that git, which runs
 * as `work` there, can work in it.
 */
export function tmpDir(prefix = 'runner-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  if (process.env.BOARD_TEST_GIT_AS_WORK === '1') fs.chmodSync(dir, 0o2770);
  made.push(dir);
  return dir;
}

export function cleanupTmp(): void {
  for (const dir of made.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      // In the image, with git and the repo's helper as work, work owns some of what a
      // test made; the throwaway container goes with it.
      if (process.env.BOARD_TEST_GIT_AS_WORK !== '1') throw error;
    }
  }
}

/**
 * Environment for git in tests: a private global config, no system config, so that tests never
 * read or change the developer's own git settings.
 */
export function gitEnv(home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', ...extra };
  for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) {
    if (!(key in extra)) delete env[key];
  }
  return env;
}

export function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  // Inside a workspace container (git-as-work.ts) the test itself looks at repositories that work
  // made, which plain git refuses as someone else's.
  const look = process.env.BOARD_TEST_GIT_AS_WORK === '1' ? ['-c', 'safe.directory=*'] : [];
  return execFileSync('git', [...look, ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A repo with an identity, ready for commits. */
export function initRepo(dir: string, env: NodeJS.ProcessEnv): void {
  git(dir, env, 'init', '--quiet', '--initial-branch=main');
  git(dir, env, 'config', 'user.name', 'Test');
  git(dir, env, 'config', 'user.email', 'test@example.invalid');
}

export function commitAll(dir: string, env: NodeJS.ProcessEnv, message: string): string {
  git(dir, env, 'add', '--all');
  git(dir, env, 'commit', '--quiet', '--allow-empty', '-m', message);
  return git(dir, env, 'rev-parse', 'HEAD');
}

/**
 * A copy of the workspace template with a board of three tiles, as the template's own board had
 * before it started empty: Welcome (a static page), Weather and Todo (the template's reference tiles,
 * examples/weather and examples/todo, copied as widgets), pinned side by side. For the tests of the
 * helper CLI that need widgets to list, place and check.
 */
export function templateWithTiles(dir: string): void {
  fs.cpSync(TEMPLATE_DIR, dir, { recursive: true });
  for (const name of ['todo', 'weather']) fs.cpSync(path.join(TEMPLATE_DIR, 'examples', name), path.join(dir, 'widgets', name), { recursive: true });
  write(dir, 'widgets/welcome/widget.json', `${JSON.stringify({ version: 1, title: 'Welcome', description: 'Explains the board to a new user. Static, no data.', size: { w: 3, h: 3 } }, null, 2)}\n`);
  write(dir, 'widgets/welcome/index.html', '<!doctype html>\n<html>\n<body>\n<p>Welcome to your board.</p>\n</body>\n</html>\n');
  const board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) as Record<string, unknown>;
  const pinned = [{ widget: 'welcome', x: 0, y: 0, w: 3, h: 3 }, { widget: 'weather', x: 3, y: 0, w: 4, h: 3 }, { widget: 'todo', x: 7, y: 0, w: 3, h: 3 }];
  write(dir, 'board.json', `${JSON.stringify({ ...board, pinned }, null, 2)}\n`);
}

export function write(dir: string, rel: string, text: string, mode?: number): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mode !== undefined) fs.chmodSync(file, mode);
}

/** A small workspace: board, theme and one widget, without a refresh script. */
export function writeWorkspace(dir: string): void {
  write(dir, 'board.json', JSON.stringify({ version: 1, title: 'Test', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }] }));
  write(dir, 'theme.json', JSON.stringify({ version: 1, mode: 'auto' }));
  write(dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes' }));
  write(dir, 'widgets/notes/index.html', '<!doctype html><p>notes</p>');
  write(dir, '.gitignore', '.board/\nnode_modules/\n');
}

export interface MemoryLogger extends Logger {
  lines: string[];
  events: Array<{ level: string; event: string; fields: Fields }>;
  has(event: string): boolean;
}

export function memoryLogger(echo = false): MemoryLogger {
  const lines: string[] = [];
  const events: MemoryLogger['events'] = [];
  const at = (level: 'info' | 'warn' | 'error') => (event: string, fields: Fields = {}) => {
    const line = formatLine(level, event, fields);
    lines.push(line);
    events.push({ level, event, fields });
    if (echo) console.log(line);
  };
  return { lines, events, info: at('info'), warn: at('warn'), error: at('error'), has: (event) => events.some((e) => e.event === event) };
}

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs a workspace's bin/board without blocking (a mock hub may live in this process). BOARD_TOKEN
 * and BOARD_HUB_URL come only from `env`, never from the developer's environment.
 */
export function runBoard(workspace: string, args: string[], env: NodeJS.ProcessEnv = {}, input?: string): Promise<CliResult> {
  const base = { ...process.env };
  delete base.BOARD_TOKEN;
  delete base.BOARD_HUB_URL;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(workspace, 'bin/board'), ...args], { cwd: workspace, env: { ...base, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The process still runs. Unlike isAlive, a zombie counts as ended: a killed process whose parent
 * died first waits for init to collect it, which on a busy machine can take a while.
 */
export function isRunning(pid: number): boolean {
  if (!isAlive(pid)) return false;
  try {
    return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().startsWith('Z');
  } catch {
    return false; // gone meanwhile
  }
}

/**
 * The time limit of a test that starts many processes one after another (bin/board, git, scripts):
 * on a busy machine one start of Node can take a second or more, so such a test may need longer
 * than the default 20 s without anything being wrong. It waits for no state; it is the cost of the
 * work itself.
 */
export const MANY_PROCESSES_MS = 60_000;

export async function until<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 10_000, what = 'condition'): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * What a file that another process writes holds, once it is whole: `parse` gets its text and gives
 * the value, or throws or gives nothing while the file is not whole yet. That the file exists is not
 * enough: on a busy machine its writer may have made it and not yet written all of it.
 */
export async function untilWhole<T>(file: string, parse: (text: string) => T | undefined | null, timeoutMs = 10_000, what = file): Promise<T> {
  let last = 'it is not there';
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = parse(fs.readFileSync(file, 'utf8'));
      if (value !== undefined && value !== null) return value;
      last = 'it is not whole yet';
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${last}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** The JSON another process writes into `file`, once it parses. */
export const untilJson = <T = unknown>(file: string, timeoutMs?: number, what?: string): Promise<T> => untilWhole(file, (text) => JSON.parse(text) as T, timeoutMs, what);

/** The process id a script writes into `file` (`echo $$ > file`), once it is there: an empty file is none. */
export const untilPid = (file: string, timeoutMs?: number, what?: string): Promise<number> => untilWhole(file, (text) => Number(text.trim()) || null, timeoutMs, what);
