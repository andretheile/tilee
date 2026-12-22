// Reads the scripts of every widget: `refresh` in widget.json, with the secrets it declares and
// whether it writes the file space, `connect`, and `jobs`. A tile without a page of its own has no
// data and no refresh script.

import fs from 'node:fs/promises';
import path from 'node:path';
import { WIDGET_NAME } from './limits.ts';
import { SNAPSHOT_MAX_FILE_BYTES } from '@tilee/rules/snapshot';
import type { RepoFiles } from './repo-files.ts';
import { MAX_SECRETS, secretNameProblem } from './secrets.ts';
import { projectNameProblem } from './projects.ts';
import type { ExecUser } from './exec.ts';
import { readIntake } from '@tilee/rules/intake';
import { readAsk, type JobAsk } from '@tilee/rules/job-ask';
import { readWindow, windowsOverLimit, type RefreshWindow } from '@tilee/rules/refresh-window';
import { hasOwnPage } from '@tilee/rules/tile-kinds';

/** A script inside a widget's folder, started without a shell. */
export interface ScriptSpec {
  widget: string;
  /** The command as written, which identifies it. */
  command: string;
  /** Absolute path of the script, inside the widget's folder. */
  script: string;
  args: string[];
  cwd: string;
  /** The secrets the script gets, by name. */
  secrets: string[];
  /** The project this widget wraps (`"project"` in widget.json). */
  project?: string;
  /** Set by the runner for a project's script: the project's own user. */
  user?: ExecUser;
}

export interface RefreshSpec extends ScriptSpec {
  everyMs: number;
  /** It writes the file space, so it is not started while the workspace is over its allowance. */
  files?: boolean;
  /** It uses the workspace's database, so the runner ensures the database exists before starting it. */
  database?: boolean;
  /** Hours of the day in which it runs at the window's own interval (rules/refresh-window.ts). */
  window?: RefreshWindow;
}

/** A widget's job, which the user starts. */
export interface JobSpec extends ScriptSpec {
  job: string;
  title: string;
  limitMs: number;
  /** It uses the workspace's database, so the runner ensures the database exists before starting it. */
  database?: boolean;
  /** The one question the person answers when they start it (job-ask.ts). */
  ask?: JobAsk;
}

/** A job's name, as the hub takes it: lower-case letters, digits and -, starting with a letter. */
const JOB_NAME = /^[a-z][a-z0-9-]{0,39}$/;
/** The longest limit a job may ask for. */
const MAX_JOB_MS = 12 * 3_600_000;
/** A job that names no limit. */
const DEFAULT_JOB_MS = 3_600_000;
/** The hub's limit: at most 10 jobs per widget. */
const MAX_JOBS = 10;

/** The script that connects a widget to a service. */
export interface ConnectSpec extends ScriptSpec {
  title: string;
  /** It uses the workspace's database. */
  database?: boolean;
}

/** The script that reads a file for a widget. It gets no secret, no project and no database. */
export interface IntakeSpec {
  widget: string;
  /** The script's path in the widget's folder. */
  script: string;
  args: string[];
  /** The ends of the names of the files it reads. */
  files: string[];
}

/** A widget whose refresh settings cannot be run, with the reason. */
export interface RefreshProblem {
  widget: string;
  command: string;
  error: string;
}

export type RefreshEntry = RefreshSpec | RefreshProblem;

export function isProblem(entry: RefreshEntry): entry is RefreshProblem {
  return 'error' in entry;
}

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** `every`: a number followed by m, h or d, at least 1m. */
function parseEvery(every: unknown): number | null {
  if (typeof every !== 'string') return null;
  const match = /^(\d+)([mhd])$/.exec(every);
  if (!match) return null;
  const ms = Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
  return ms >= 60_000 && Number.isSafeInteger(ms) ? ms : null;
}

/** A job's `limit`, a number followed by m or h, from 1m to 12h; absent, 1 hour. */
export function parseJobLimit(limit: unknown): number | null {
  if (limit === undefined) return DEFAULT_JOB_MS;
  if (typeof limit !== 'string') return null;
  const match = /^(\d+)([mh])$/.exec(limit);
  if (!match) return null;
  const ms = Number(match[1]) * (match[2] === 'h' ? 3_600_000 : 60_000);
  return ms >= 60_000 && ms <= MAX_JOB_MS ? ms : null;
}

async function inside(folder: string, file: string): Promise<boolean> {
  const [realFolder, realFile] = await Promise.all([fs.realpath(folder), fs.realpath(file)]);
  return realFile.startsWith(realFolder + path.sep);
}

/** The `secrets` list of a refresh or connect declaration, checked. */
function parseSecretNames(value: unknown, what: string): string[] | { error: string } {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_SECRETS) return { error: `"${what}.secrets" must be a list of at most ${MAX_SECRETS} secret names` };
  const names: string[] = [];
  for (const name of value) {
    const problem = secretNameProblem(name);
    if (problem) return { error: `"${what}.secrets": "${String(name).slice(0, 64)}" is not usable: ${problem}` };
    if (!names.includes(name as string)) names.push(name as string);
  }
  return names;
}

/**
 * The first word of `command` is the script, relative to the widget's folder, which it must be
 * inside of; the rest are its arguments. No shell is used. `what` is "refresh" or "connect".
 */
async function resolveScript(widget: string, widgetDir: string, command: string, what: string, files?: RepoFiles): Promise<{ script: string; args: string[] } | { error: string }> {
  const [first = '', ...args] = command.split(/\s+/);
  const script = path.resolve(widgetDir, first);
  const outside = { error: `the ${what} script must be inside widgets/${widget}/, such as ./${what}.mjs` };
  if (!script.startsWith(path.resolve(widgetDir) + path.sep)) return outside;
  if (files) {
    // Looked at as work, through no link (a script that is a link is refused).
    const stat = await files.stat(script).catch(() => null);
    if (!stat) return { error: `cannot use ${what} script ${first}: a link on the way, or it cannot be looked at` };
    if (stat.type === 'missing') return { error: `${what} script ${first} does not exist` };
    if (stat.type !== 'file') return { error: `${what} script ${first} is not a file` };
    if (!(stat.mode & 0o111)) return { error: `${what} script ${first} is not executable (chmod +x)` };
    return { script, args };
  }
  try {
    const stat = await fs.stat(script);
    if (!stat.isFile()) return { error: `${what} script ${first} is not a file` };
    if (!(await inside(widgetDir, script))) return outside;
    await fs.access(script, fs.constants.X_OK).catch(() => {
      throw Object.assign(new Error('not executable'), { code: 'NOEXEC' });
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { error: `${what} script ${first} does not exist` };
    if (code === 'NOEXEC') return { error: `${what} script ${first} is not executable (chmod +x)` };
    return { error: `cannot use ${what} script ${first}: ${(error as Error).message}` };
  }
  return { script, args };
}

/**
 * `"project"` of a widget's manifest. One that is there and not a project's
 * name is an error of the widget: its scripts never run as `script` instead of the project's user.
 */
function manifestProject(manifest: Record<string, unknown>): { project?: string } | { error: string } {
  const raw = manifest.project;
  if (raw === undefined) return {};
  const problem = projectNameProblem(raw);
  return problem ? { error: `"project": ${problem}` } : { project: raw as string };
}

/**
 * Turns one widget's `refresh` into something the scheduler can run. The first word of `command`
 * is the script, relative to the widget's folder; the rest are its arguments. No shell is used.
 */
export async function resolveRefresh(widget: string, widgetDir: string, refresh: unknown, manifest: Record<string, unknown> = {}, files?: RepoFiles): Promise<RefreshEntry | null> {
  if (refresh === undefined || refresh === null) return null;
  // A tile that names a connector in "runsAt" runs there, never here; one whose "runsAt" is not a
  // connector's name runs nowhere, and the hub's check says why.
  if (manifest.runsAt !== undefined) return null;
  const r = refresh as { command?: unknown; every?: unknown; secrets?: unknown; files?: unknown; database?: unknown; whileAsleep?: unknown; window?: unknown };
  const command = typeof r.command === 'string' ? r.command.trim() : '';
  if (manifest.kind === 'embed') return { widget, command, error: 'an embed has no data, so it has no refresh script; remove "refresh"' };
  // A site's tile shows sites/<name>/ and has no data either; a job builds a site's files.
  if (manifest.kind === 'site') return { widget, command, error: 'a site has no data, so it has no refresh script; remove "refresh" (a job of another widget can build its files)' };
  if (!hasOwnPage(manifest)) return { widget, command, error: 'this tile shows what the assistant knows and has no data, so it has no refresh script; remove "refresh"' };
  if (typeof refresh !== 'object' || Array.isArray(refresh) || !command) {
    return { widget, command, error: '"refresh.command" must be a non-empty string' };
  }
  const everyMs = parseEvery(r.every);
  if (everyMs === null) return { widget, command, error: '"refresh.every" must be a number followed by m, h or d, at least "1m"' };
  const secrets = parseSecretNames(r.secrets, 'refresh');
  if (!Array.isArray(secrets)) return { widget, command, error: secrets.error };
  if (r.files !== undefined && typeof r.files !== 'boolean') return { widget, command, error: '"refresh.files" is true (the script writes the file space) or false' };
  // The script uses the workspace's database, so the runner ensures it exists first.
  if (r.database !== undefined && typeof r.database !== 'boolean') return { widget, command, error: '"refresh.database" is true (the script uses the workspace database) or false' };
  // The hub wakes a sleeping workspace for it; the runner runs it as any other.
  if (r.whileAsleep !== undefined && typeof r.whileAsleep !== 'boolean') return { widget, command, error: '"refresh.whileAsleep" is true (the script also runs while nobody looks, waking a sleeping workspace for it) or false' };
  const window = r.window === undefined ? null : readWindow(r.window, everyMs);
  if (window && 'problem' in window) return { widget, command, error: window.problem };
  const resolved = await resolveScript(widget, widgetDir, command, 'refresh', files);
  if ('error' in resolved) return { widget, command, error: resolved.error };
  const project = manifestProject(manifest);
  if ('error' in project) return { widget, command, error: project.error };
  return { widget, command, everyMs, ...resolved, cwd: widgetDir, secrets, files: r.files === true, ...project, ...(r.database === true ? { database: true } : {}), ...(window ? { window: window.window } : {}) };
}

/** One job of a widget, read fresh from its widget.json when the user starts it. */
export async function readJob(dir: string, widget: string, job: string, files?: RepoFiles): Promise<JobSpec | { error: string }> {
  if (!WIDGET_NAME.test(widget)) return { error: `"${widget.slice(0, 40)}" is not a widget name` };
  if (!JOB_NAME.test(job)) return { error: `"${job.slice(0, 40)}" is not a job's name` };
  const widgetDir = path.join(dir, 'widgets', widget);
  const manifest = await readManifest(path.join(widgetDir, 'widget.json'), files);
  if (manifest === 'missing') return { error: `There is no widget "${widget}" in this workspace.` };
  if (manifest === 'unreadable') return { error: `widgets/${widget}/widget.json cannot be read right now.` };
  const jobs = manifest.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) return { error: `Widget "${widget}" has no jobs.` };
  if (Object.keys(jobs).length > MAX_JOBS) return { error: `Widget "${widget}" declares more than ${MAX_JOBS} jobs.` };
  const j = (jobs as Record<string, unknown>)[job] as { command?: unknown; title?: unknown; secrets?: unknown; limit?: unknown; database?: unknown; ask?: unknown } | undefined;
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: `Widget "${widget}" has no job "${job}".` };
  const command = typeof j.command === 'string' ? j.command.trim() : '';
  if (!command) return { error: `"jobs.${job}.command" of widget "${widget}" must be a non-empty string.` };
  const limitMs = parseJobLimit(j.limit);
  if (limitMs === null) return { error: `"jobs.${job}.limit" of widget "${widget}" must be a number followed by m or h, from 1m to 12h.` };
  const secrets = parseSecretNames(j.secrets, `jobs.${job}`);
  if (!Array.isArray(secrets)) return { error: `Widget "${widget}": ${secrets.error}.` };
  if (j.database !== undefined && typeof j.database !== 'boolean') return { error: `"jobs.${job}.database" of widget "${widget}" must be true or false.` };
  const asked = j.ask === undefined ? null : readAsk(j.ask);
  if (asked && 'problem' in asked) return { error: `"jobs.${job}.${asked.problem.field}" of widget "${widget}" ${asked.problem.rule}.` };
  const resolved = await resolveScript(widget, widgetDir, command, `job ${job}`, files);
  if ('error' in resolved) return { error: `Widget "${widget}": ${resolved.error}.` };
  const title = typeof j.title === 'string' && j.title.trim() ? j.title.trim().slice(0, 80) : job;
  const project = manifestProject(manifest);
  if ('error' in project) return { error: `Widget "${widget}": ${project.error}.` };
  return { widget, job, command, title, limitMs, ...resolved, cwd: widgetDir, secrets, ...project, ...(j.database === true ? { database: true } : {}), ...(asked ? { ask: asked.ask } : {}) };
}

/** One widget's `connect`, read fresh from its widget.json when the user presses Connect. */
export async function readConnect(dir: string, widget: string, files?: RepoFiles): Promise<ConnectSpec | { error: string }> {
  if (!WIDGET_NAME.test(widget)) return { error: `"${widget.slice(0, 40)}" is not a widget name` };
  const widgetDir = path.join(dir, 'widgets', widget);
  const manifest = await readManifest(path.join(widgetDir, 'widget.json'), files);
  if (manifest === 'missing') return { error: `There is no widget "${widget}" in this workspace.` };
  if (manifest === 'unreadable') return { error: `widgets/${widget}/widget.json cannot be read right now.` };
  const c = manifest.connect as { command?: unknown; title?: unknown; secrets?: unknown; database?: unknown } | undefined;
  if (c === undefined || c === null) return { error: `Widget "${widget}" has no connect script.` };
  const command = typeof c === 'object' && !Array.isArray(c) && typeof c.command === 'string' ? c.command.trim() : '';
  if (!command) return { error: `"connect.command" of widget "${widget}" must be a non-empty string.` };
  const secrets = parseSecretNames(c.secrets, 'connect');
  if (!Array.isArray(secrets)) return { error: `Widget "${widget}": ${secrets.error}.` };
  // Anything but true or false is refused, as for refresh.database and a job's.
  if (c.database !== undefined && typeof c.database !== 'boolean') return { error: `"connect.database" of widget "${widget}" must be true or false.` };
  const resolved = await resolveScript(widget, widgetDir, command, 'connect', files);
  if ('error' in resolved) return { error: `Widget "${widget}": ${resolved.error}.` };
  const title = typeof c.title === 'string' && c.title.trim() ? c.title.trim().slice(0, 80) : `Connect ${widget}`;
  const project = manifestProject(manifest);
  if ('error' in project) return { error: `Widget "${widget}": ${project.error}.` };
  return { widget, command, title, ...resolved, cwd: widgetDir, secrets, ...project, ...(c.database === true ? { database: true } : {}) };
}

/** One widget's `intake`, read fresh from its widget.json when a file is to be read. */
export async function readIntakeSpec(dir: string, widget: string, files?: RepoFiles): Promise<IntakeSpec | { error: string }> {
  if (!WIDGET_NAME.test(widget)) return { error: `"${widget.slice(0, 40)}" is not a widget name` };
  const widgetDir = path.join(dir, 'widgets', widget);
  const manifest = await readManifest(path.join(widgetDir, 'widget.json'), files);
  if (manifest === 'missing') return { error: `There is no widget "${widget}" in this workspace.` };
  if (manifest === 'unreadable') return { error: `widgets/${widget}/widget.json cannot be read right now.` };
  if (manifest.intake === undefined || manifest.intake === null) return { error: `Widget "${widget}" has no script that reads a file ("intake" in its widget.json).` };
  const read = readIntake(manifest.intake);
  if ('problem' in read) return { error: `Widget "${widget}": ${read.problem}.` };
  const resolved = await resolveScript(widget, widgetDir, read.intake.command, 'intake', files);
  if ('error' in resolved) return { error: `Widget "${widget}": ${resolved.error}.` };
  return { widget, script: path.relative(widgetDir, resolved.script), args: resolved.args, files: read.intake.files };
}

/** A widget.json as an object; 'missing', or 'unreadable' for one too large, not JSON or not an object. */
export async function readManifest(file: string, files?: RepoFiles): Promise<Record<string, unknown> | 'missing' | 'unreadable'> {
  if (files) {
    // Read as work, through no link.
    const found = await files.read(file, SNAPSHOT_MAX_FILE_BYTES).catch((error: unknown) => ((error as { code?: string }).code === 'EFBIG' ? ('unreadable' as const) : ('missing' as const)));
    if (found === 'unreadable' || found === 'missing') return found;
    if (found.type !== 'file') return found.type === 'missing' || found.type === 'link' ? 'missing' : 'unreadable';
    try {
      const manifest: unknown = JSON.parse(found.data.toString('utf8'));
      return manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest) ? (manifest as Record<string, unknown>) : 'unreadable';
    } catch {
      return 'unreadable';
    }
  }
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) return 'missing';
    if (stat.size > SNAPSHOT_MAX_FILE_BYTES) return 'unreadable';
    const manifest: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return 'unreadable';
    return manifest as Record<string, unknown>;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

/**
 * Whether a widget manifest declares that it needs the workspace's database
 * (queries, or `database: true` on its refresh script, a job, or its connect script).
 */
export function manifestNeedsDatabase(manifest: Record<string, unknown>): boolean {
  if (!hasOwnPage(manifest)) return false;
  if (manifest.queries && typeof manifest.queries === 'object' && !Array.isArray(manifest.queries) && Object.keys(manifest.queries).length > 0) return true;
  const r = manifest.refresh as { database?: unknown } | undefined;
  if (r && typeof r === 'object' && !Array.isArray(r) && r.database === true) return true;
  const c = manifest.connect as { database?: unknown } | undefined;
  if (c && typeof c === 'object' && !Array.isArray(c) && c.database === true) return true;
  if (manifest.jobs && typeof manifest.jobs === 'object' && !Array.isArray(manifest.jobs)) {
    for (const j of Object.values(manifest.jobs as Record<string, unknown>)) {
      if (j && typeof j === 'object' && !Array.isArray(j) && (j as { database?: unknown }).database === true) return true;
    }
  }
  return false;
}

/**
 * Refresh settings of all widgets. A widget whose widget.json is missing, unreadable or invalid is
 * left out of the result but named in `unreadable`, so that the scheduler can keep its previous
 * settings while an agent is halfway through an edit. Also reports whether any widget declares
 * that it needs the workspace's database.
 */
export async function readRefreshEntries(
  dir: string,
  files?: RepoFiles,
): Promise<{ entries: Map<string, RefreshEntry>; unreadable: Set<string>; needsDatabase: boolean }> {
  const entries = new Map<string, RefreshEntry>();
  const unreadable = new Set<string>();
  let needsDatabase = false;
  const widgetsDir = path.join(dir, 'widgets');
  let names: string[] = [];
  try {
    if (files) {
      names = (await files.list(widgetsDir)).filter((d) => d.type === 'dir' && WIDGET_NAME.test(d.name)).map((d) => d.name).sort();
    } else {
      const stat = await fs.lstat(widgetsDir);
      if (stat.isDirectory()) {
        names = (await fs.readdir(widgetsDir, { withFileTypes: true }))
          .filter((d) => d.isDirectory() && WIDGET_NAME.test(d.name))
          .map((d) => d.name)
          .sort();
      }
    }
  } catch {
    return { entries, unreadable, needsDatabase };
  }
  for (const name of names) {
    const widgetDir = path.join(widgetsDir, name);
    const manifest = await readManifest(path.join(widgetDir, 'widget.json'), files);
    if (manifest === 'missing') continue;
    if (manifest === 'unreadable') {
      unreadable.add(name);
      continue;
    }
    if (manifestNeedsDatabase(manifest)) needsDatabase = true;
    const entry = await resolveRefresh(name, widgetDir, manifest.refresh, manifest, files);
    if (entry) entries.set(name, entry);
  }
  // The windows beyond the workspace's hours run without one, as the hub's check says.
  const windows = [...entries.values()].flatMap((e) => (!isProblem(e) && e.window ? [{ name: e.widget, window: e.window }] : []));
  for (const name of windowsOverLimit(windows).keys()) delete (entries.get(name) as RefreshSpec).window;
  return { entries, unreadable, needsDatabase };
}
