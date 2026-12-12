// What a connector keeps of the tiles it runs (connector.ts): their files by the digest the person
// said yes to, the user each runs as with the addresses it may reach (the rules file, which the
// start program reads), and each tile's Python environment.
//
// The files come from the hub by digest and are checked again here: their digest is computed anew
// (tile-runs.ts, the hub's rule) and files whose digest is not the one said yes to are refused and
// never written. A tile's folder is replaced in one step, so a script never sees half of a change.
//
// The rules file (/home/runner/.board/home-rules.json) says which user (home1 to home4) runs which
// tile and the addresses of the places it reaches, from the person's yes. The start program
// (runner/exec/board-start --connector) checks it strictly and sets the packet filter from it, as
// root, before anything else starts; nothing in the running container can change that filter. So a
// change of what the tiles reach ends the runner (connector.ts, exit 75) and the container starts
// again with the new rules.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Spawner } from './exec.ts';
import { WIDGET_NAME } from './limits.ts';
import { tileRunDigest, type TileRunFile } from './tile-runs.ts';

/** At most this many tiles run at one connector (the hub's MAX_CONNECTOR_TILES), one user each. */
export const HOME_USERS = ['home1', 'home2', 'home3', 'home4'] as const;
export type HomeUserName = (typeof HOME_USERS)[number];

/** A place's name, as widget.json declares it (`reaches`). */
const REACH_NAME = /^[a-z][a-z0-9_]{0,23}$/;
const DIGEST = /^[0-9a-f]{64}$/;

/** A tile the person said yes to, as GET /api/connector/tiles gives it. */
export interface ApprovedTile {
  widget: string;
  digest: string;
  /** The address of each place the tile names. */
  reaches: Record<string, string>;
}

/** The tiles of GET /api/connector/tiles, checked; what is not one is left out and named. */
export function approvedTiles(body: unknown): { tiles: ApprovedTile[]; skipped: string[] } {
  const list = (body as { tiles?: unknown } | null)?.tiles;
  const tiles: ApprovedTile[] = [];
  const skipped: string[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const { widget, digest, reaches } = (raw ?? {}) as { widget?: unknown; digest?: unknown; reaches?: unknown };
    const name = typeof widget === 'string' ? widget : '?';
    if (typeof widget !== 'string' || !WIDGET_NAME.test(widget) || typeof digest !== 'string' || !DIGEST.test(digest) || !reaches || typeof reaches !== 'object' || Array.isArray(reaches)) {
      skipped.push(name.slice(0, 40));
      continue;
    }
    const entries = Object.entries(reaches as Record<string, unknown>);
    if (!entries.every(([k, v]) => REACH_NAME.test(k) && typeof v === 'string' && v.length <= 64)) {
      skipped.push(widget);
      continue;
    }
    tiles.push({ widget, digest, reaches: Object.fromEntries(entries) as Record<string, string> });
  }
  tiles.sort((a, b) => (a.widget < b.widget ? -1 : 1));
  return { tiles: tiles.slice(0, HOME_USERS.length), skipped: [...skipped, ...tiles.slice(HOME_USERS.length).map((t) => t.widget)] };
}

/** One tile's line of the rules file. */
export interface TileRule {
  widget: string;
  user: HomeUserName;
  /** Place → address, as the person entered it. */
  reaches: Record<string, string>;
}

export interface HomeRules {
  version: 1;
  tiles: TileRule[];
}

export const NO_RULES: HomeRules = { version: 1, tiles: [] };

/**
 * The rules for these tiles: a tile keeps the user it has in `applied`, a new one gets the first
 * free user. Its user's processes reach exactly its addresses (board-start).
 */
export function rulesFor(tiles: readonly ApprovedTile[], applied: HomeRules): HomeRules {
  const kept = new Map(applied.tiles.map((t) => [t.widget, t.user]));
  const taken = new Set<string>();
  const out: TileRule[] = [];
  for (const tile of tiles) {
    const user = kept.get(tile.widget);
    if (user && !taken.has(user)) {
      taken.add(user);
      out.push({ widget: tile.widget, user, reaches: tile.reaches });
    }
  }
  for (const tile of tiles) {
    if (out.some((t) => t.widget === tile.widget)) continue;
    const user = HOME_USERS.find((u) => !taken.has(u));
    if (!user) break;
    taken.add(user);
    out.push({ widget: tile.widget, user, reaches: tile.reaches });
  }
  out.sort((a, b) => (a.widget < b.widget ? -1 : 1));
  return { version: 1, tiles: out };
}

/** The rules as the start program reads them, in one order: equal rules give equal text. */
export function rulesText(rules: HomeRules): string {
  const tiles = [...rules.tiles]
    .sort((a, b) => (a.widget < b.widget ? -1 : 1))
    .map((t) => ({ widget: t.widget, user: t.user, reaches: Object.fromEntries(Object.entries(t.reaches).sort(([a], [b]) => (a < b ? -1 : 1))) }));
  return `${JSON.stringify({ version: 1, tiles }, null, 2)}\n`;
}

export function sameRules(a: HomeRules, b: HomeRules): boolean {
  return rulesText(a) === rulesText(b);
}

/** The rules file as written last; none when it is missing or not one (the start program then set none). */
export async function readRules(file: string): Promise<HomeRules> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return NO_RULES;
  }
  const tiles = (raw as { tiles?: unknown } | null)?.tiles;
  if ((raw as { version?: unknown } | null)?.version !== 1 || !Array.isArray(tiles)) return NO_RULES;
  const out: TileRule[] = [];
  for (const t of tiles) {
    const { widget, user, reaches } = (t ?? {}) as { widget?: unknown; user?: unknown; reaches?: unknown };
    if (typeof widget !== 'string' || !WIDGET_NAME.test(widget) || !HOME_USERS.includes(user as HomeUserName) || !reaches || typeof reaches !== 'object' || Array.isArray(reaches)) return NO_RULES;
    out.push({ widget, user: user as HomeUserName, reaches: reaches as Record<string, string> });
  }
  return { version: 1, tiles: out };
}

/** Writes the rules file in one step, readable by its owner only (the start program reads it as root). */
export async function writeRules(file: string, rules: HomeRules): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, rulesText(rules), { mode: 0o600 });
  await fs.rename(tmp, file);
}

/** The environment variable of a place: BOARD_REACH_<NAME>, upper case. */
export function reachEnv(reaches: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(reaches).map(([name, address]) => [`BOARD_REACH_${name.toUpperCase()}`, address]));
}

// ---------------------------------------------------------------- files

/** The files of a tile's folder as they are on disk, with their digest; null when there is no folder. */
export async function filesOnDisk(dir: string): Promise<TileRunFile[] | null> {
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return null;
  } catch {
    return null;
  }
  const out: TileRunFile[] = [];
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        const full = path.join(dir, child);
        const st = await fs.stat(full);
        out.push({ path: child, exec: (st.mode & 0o100) !== 0, bytes: await fs.readFile(full) });
      } else {
        // A link or anything else was never written here: the folder is not ours as it is.
        out.push({ path: child, exec: false, bytes: Buffer.from(`not a file: ${entry.name}`) });
      }
    }
  };
  await walk('');
  return out;
}

export class TileRefused extends Error {}

/** A path of a tile's files as the hub sends it: relative, no `..`, no dot names, never index.html. */
function pathProblem(rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel || rel.length > 400) return 'a path is text of at most 400 characters';
  if (rel === 'index.html') return 'index.html never runs at a connector';
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.') || /[\u0000-\u001f\\]/.test(p))) return `"${rel.slice(0, 80)}" is not a path inside the tile's folder`;
  return null;
}

/**
 * The files of the hub's answer to GET /api/connector/tiles/:widget/files, checked: the digest the
 * person said yes to, or TileRefused.
 */
export function checkedFiles(body: unknown, digest: string): TileRunFile[] {
  const list = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(list)) throw new TileRefused('the hub did not answer with the tile\'s files');
  const files: TileRunFile[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const { path: rel, exec, content } = (raw ?? {}) as { path?: unknown; exec?: unknown; content?: unknown };
    const problem = pathProblem(rel);
    if (problem) throw new TileRefused(problem);
    if (typeof exec !== 'boolean' || typeof content !== 'string') throw new TileRefused('a file is { path, exec, content }');
    const key = (rel as string).toLowerCase();
    if (seen.has(key)) throw new TileRefused(`"${(rel as string).slice(0, 80)}" is there twice`);
    seen.add(key);
    files.push({ path: rel as string, exec, bytes: Buffer.from(content, 'base64') });
  }
  const got = tileRunDigest(files);
  if (got !== digest) throw new TileRefused(`the files the hub sent have the digest ${got.slice(0, 12)}…, not ${digest.slice(0, 12)}…, the one the person said yes to; nothing of them was written`);
  return files;
}

/**
 * Puts `files` in place as the tile's folder, replacing what was there in one step. The runner owns
 * them; with `gid` they belong to that group (the tile's user's own), folders 0750, files 0640 or
 * 0750: the tile's user reads them and changes none, no other tile's user reads them.
 */
export async function placeFiles(dir: string, files: readonly TileRunFile[], gid: number | null): Promise<void> {
  const parent = path.dirname(dir);
  await fs.mkdir(parent, { recursive: true });
  const fresh = await fs.mkdtemp(path.join(parent, `.${path.basename(dir)}-`));
  const own = async (p: string, mode: number) => {
    if (gid !== null) await fs.chown(p, process.getuid?.() ?? -1, gid);
    await fs.chmod(p, mode);
  };
  try {
    await own(fresh, 0o750);
    for (const file of files) {
      const full = path.join(fresh, ...file.path.split('/'));
      const rel = path.relative(fresh, full);
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw new TileRefused(`"${file.path.slice(0, 80)}" is outside the tile's folder`);
      const folders = path.dirname(rel).split(path.sep).filter((p) => p && p !== '.');
      let at = fresh;
      for (const folder of folders) {
        at = path.join(at, folder);
        try {
          await fs.mkdir(at);
          await own(at, 0o750);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      await fs.writeFile(full, file.bytes, { flag: 'wx' });
      await own(full, file.exec ? 0o750 : 0o640);
    }
    const old = `${dir}.old-${process.pid}`;
    let moved = false;
    try {
      await fs.rename(dir, old);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await fs.rename(fresh, dir);
    if (moved) await fs.rm(old, { recursive: true, force: true });
  } catch (error) {
    await fs.rm(fresh, { recursive: true, force: true });
    throw error;
  }
}

// ---------------------------------------------------------------- environments

/**
 * The problem of a tile's requirements.txt at a connector, or null: every line names one package
 * at an exact version (`name==1.2.3`), optionally with extras, a marker and `--hash`es; no option
 * of pip's of its own (an index, a file, another requirements file), no link, no path.
 */
export function requirementsProblem(text: string): string | null {
  const lines = text.split(/\r?\n/);
  if (lines.length > 200) return 'requirements.txt has more than 200 lines';
  for (const [i, raw] of lines.entries()) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9._,-]+\])?==[A-Za-z0-9.!+_-]+(\s*;[^#]*?)?(\s+--hash=sha256:[0-9a-f]{64})*$/.test(line)) {
      return `requirements.txt, line ${i + 1}: at a connector each line names one package at an exact version, such as "requests==2.32.3" (no other option, link or path)`;
    }
  }
  return null;
}

/** Where a tile's environment is: the folder its script's first line names, as in a workspace. */
export function venvDir(workspaceDir: string, widget: string): string {
  return path.join(workspaceDir, '.board', 'venvs', widget);
}

const MARKER = '.board-requirements';
const VENV_MS = 10 * 60_000;

/** Runs a program as `spawn`'s user; its exit code and the end of its output. */
function runAs(spawn: Spawner, command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs: number }): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const keep = (chunk: Buffer | string) => {
      output = (output + chunk.toString()).slice(-4000);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const timer = setTimeout(() => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // gone already
        }
      }
    }, opts.timeoutMs);
    child.on('error', (error: Error) => {
      clearTimeout(timer);
      resolve({ code: null, output: error.message });
    });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

/**
 * The tile's Python environment, made when its requirements.txt changed: as `work` (which reaches
 * the internet and none of the home network), from wheels only (`--only-binary=:all:`), so that no
 * package runs code of its own while it is installed. Null when it is ready or the tile has none;
 * otherwise why not.
 */
export async function ensureEnvironment(opts: { workspaceDir: string; widget: string; tileDir: string; spawn: Spawner; env: NodeJS.ProcessEnv; python?: string }): Promise<string | null> {
  let requirements: string;
  try {
    requirements = await fs.readFile(path.join(opts.tileDir, 'requirements.txt'), 'utf8');
  } catch {
    return null;
  }
  const problem = requirementsProblem(requirements);
  if (problem) return problem;
  const dir = venvDir(opts.workspaceDir, opts.widget);
  const want = createHash('sha256').update(requirements).digest('hex');
  try {
    if ((await fs.readFile(path.join(dir, MARKER), 'utf8')).trim() === want) return null;
  } catch {
    // none yet, or another one: made anew
  }
  await fs.mkdir(path.dirname(dir), { recursive: true });
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', HOME: '/tmp', PIP_NO_CACHE_DIR: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PIP_NO_INPUT: '1', ...opts.env };
  const made = await runAs(opts.spawn, opts.python ?? '/usr/bin/python3', ['-I', '-m', 'venv', '--clear', dir], { cwd: '/', env, timeoutMs: 120_000 });
  if (made.code !== 0) return `the environment could not be made: ${made.output.trim().slice(-300)}`;
  const installed = await runAs(opts.spawn, path.join(dir, 'bin', 'python'), ['-I', '-m', 'pip', 'install', '--only-binary=:all:', '--no-cache-dir', '--disable-pip-version-check', '--no-input', '-r', '/dev/stdin'], {
    cwd: '/',
    env,
    input: requirements,
    timeoutMs: VENV_MS,
  });
  if (installed.code !== 0) return `pip could not install requirements.txt from wheels: ${installed.output.trim().slice(-300)}`;
  await fs.writeFile(path.join(dir, MARKER), `${want}\n`);
  return null;
}
