// Helpers shared by the adapters: short commands, versions, error kinds from text, activity labels,
// reading JSON, and the answer of the image's login programs.

import fs from 'node:fs';
import path from 'node:path';
import { plainSpawn, type Spawner } from '../exec.ts';
import { failure, say, type RunnerCode, type Said, type Sentence } from '../said.ts';
import type { CommandResult, ErrorKind, ParsedResult, ProcessEnd, RunCommand } from './types.ts';

const OUTPUT_KEEP = 64 * 1024;

export type Json = Record<string, unknown>;
/** A JSON object, or an empty one for anything else. */
export const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
/** A string, or an empty one for anything else. */
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** What board-agy-login and board-copilot-login say: never anything of the file, only its state and a fixed word. */
export type LoginAnswer = { state: 'signed-in'; stamp: string } | { state: 'signed-out'; why: string } | { state: 'unknown'; why: string };

export function readLoginAnswer(stdout: string): LoginAnswer | null {
  try {
    const a = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (a.state === 'signed-in' && typeof a.stamp === 'string' && /^[0-9a-f]{16}$/.test(a.stamp)) return { state: 'signed-in', stamp: a.stamp };
    if ((a.state === 'signed-out' || a.state === 'unknown') && typeof a.why === 'string') return { state: a.state, why: a.why };
  } catch {
    /* not an answer */
  }
  return null;
}

/** Where a short command runs: as the user of the CLI it belongs to, in that user's home. */
export type CommandPlace = (command: string) => { spawn: Spawner; cwd: string } | null;

/**
 * Runs a short command (a version or status check, a sign-out) without a terminal and with stdin
 * closed, in its own process group, and stops the group at the time limit. With `place`, each
 * command runs as the user of its CLI; a command that belongs to no CLI is not run.
 */
export function commandRunner(env: NodeJS.ProcessEnv, cwd: string, place?: CommandPlace): RunCommand {
  return (command, args, opts = {}) =>
    new Promise<CommandResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let child;
      const where = place ? place(command) : { spawn: plainSpawn, cwd };
      if (!where) {
        resolve({ code: null, stdout: '', stderr: `${command} belongs to no agent CLI`, failure: 'other' });
        return;
      }
      try {
        child = where.spawn(command, [...args], { cwd: where.cwd, env: opts.env ? { ...env, ...opts.env } : env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch {
        resolve({ code: null, stdout: '', stderr: '', failure: 'other' });
        return;
      }
      child.stdout?.setEncoding('utf8').on('data', (c: string) => {
        if (stdout.length < OUTPUT_KEEP) stdout += c;
      });
      child.stderr?.setEncoding('utf8').on('data', (c: string) => {
        stderr = (stderr + c).slice(-OUTPUT_KEEP);
      });
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          process.kill(-(child.pid as number), 'SIGKILL');
        } catch {
          /* gone */
        }
      }, opts.timeoutMs ?? 20_000);
      child.on('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        resolve({ code: null, stdout, stderr, failure: error.code === 'ENOENT' ? 'missing' : 'other' });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        try {
          process.kill(-(child.pid as number), 'SIGKILL'); // leftovers in its group
        } catch {
          /* gone */
        }
        resolve({ code, stdout, stderr, failure: timedOut ? 'timeout' : undefined });
      });
    });
}

/** The first version-like word: 2.1.326, 0.172.0, 2026.11.22-e9042b2, 1.5.17. */
export function parseVersion(text: string): string | null {
  const match = /\b(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)\b/.exec(text);
  return match ? match[1]!.slice(0, 40) : null;
}

/** The longest model name an `end` event carries. */
const REPORTED_MODEL_MAX = 100;

/**
 * A model name as a CLI reports it, fit for the `end` event: one line of printable text, at most
 * 100 characters; null for anything else, and for Claude Code's `<synthetic>` (an error message,
 * not a model's words).
 */
export function reportedModel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!text || text === '<synthetic>' || text.length > REPORTED_MODEL_MAX) return null;
  return text;
}

export function truncate(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
}

// --------------------------------------------------------------------------- error kinds from text

const AUTH = [
  /not logged in/i, /please (run )?\/?log ?in/i, /log ?in again/i, /re-?authenticate/i, /failed to authenticate/i,
  /authentication (failed|required|error)/i, /not authenticated/i, /login (has )?expired/i, /login reached its time limit/i,
  /oauth (access )?token (has expired|is invalid|revoked|expired)/i, /invalid api key/i,
  /(access|refresh) token (could not be refreshed|has expired|expired|is invalid)/i, /\bunauthori[sz]ed\b/i,
  /(api error|status|http)\W{0,3}(401|403)\b/i, /your account is on hold/i, /sign ?in (again|required)/i,
];
const RATE = [
  /hit your [\w' ]{0,40}limit/i, /usage limit/i, /spend limit/i, /rate[ _-]?limit/i, /too many requests/i, /\boverloaded\b/i,
  /(api error|status|http)\W{0,3}(429|529)\b/i, /credit balance (is )?too low/i, /exceeded your (current )?quota/i,
  /insufficient[_ ]quota/i, /quota exceeded/i, /resource[_ ]exhausted/i, /out of credits/i,
];

/** `auth` or `rate_limit` when a text clearly says so. */
export function classifyText(...texts: Array<string | null | undefined>): 'auth' | 'rate_limit' | null {
  const joined = texts.filter(Boolean).join('\n');
  if (!joined) return null;
  if (AUTH.some((re) => re.test(joined))) return 'auth';
  if (RATE.some((re) => re.test(joined))) return 'rate_limit';
  return null;
}

export function kindFromStatus(status: unknown): 'auth' | 'rate_limit' | null {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status === 529) return 'rate_limit';
  return null;
}

/** A failure without a structured result: classified from the error output, else `crash`. */
export function failureFromExit(label: string, end: ProcessEnd, said = ''): ParsedResult {
  if (end.startMissing) return { ok: false, text: said, error: failure('crash', say('run.cli_missing', { agent: label, command: end.startMissing })) };
  if (end.startError) return { ok: false, text: said, error: failure('crash', say('run.cli_not_started', { agent: label, error: end.startError })) };
  const lastLines = end.stderr.trim().split('\n').slice(-3).join(' ');
  const kind: ErrorKind = classifyText(end.stderr, said) ?? 'crash';
  // The runner's sentence, with the CLI's own last lines as a value.
  const output = truncate(lastLines, 400);
  const sentence = end.signal
    ? say(lastLines ? 'run.cli_signal_output' : 'run.cli_signal', { agent: label, signal: end.signal, ...(lastLines ? { output } : {}) })
    : end.code === 0
      ? say(lastLines ? 'run.cli_no_result_output' : 'run.cli_no_result', { agent: label, ...(lastLines ? { output } : {}) })
      : say(lastLines ? 'run.cli_exit_output' : 'run.cli_exit', { agent: label, code: String(end.code), ...(lastLines ? { output } : {}) });
  const message = truncate(sentence.text, 500);
  return { ok: false, text: said, error: { kind, message, ...(sentence.said && message === sentence.text ? { messageSaid: sentence.said } : {}) } };
}

// --------------------------------------------------------------------------- activity labels

/** `rel` (from path.relative) names something inside the folder, not the folder itself or outside it. */
function isInside(rel: string): boolean {
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * The path with every symlink resolved. A file that does not exist yet (an agent about to write
 * it) keeps its missing tail, appended to its nearest existing folder, resolved.
 */
function resolvedPath(file: string): string {
  const absolute = path.resolve(file);
  const tail: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...tail);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** The last two segments of a path outside the workspace: `…/claude/settings.json`; shorter ones as they are. */
function lastSegments(file: string): string {
  const parts = file.split(path.sep).filter(Boolean);
  return parts.length > 2 ? `…${path.sep}${parts.slice(-2).join(path.sep)}` : file;
}

/**
 * A path as the user knows it: relative to the workspace when it is inside, else its last two
 * segments. Both sides are compared as written and then with symlinks resolved, because an agent
 * may report the real path of a folder that the runner reached through a link (`/var` is a link to
 * `/private/var` on macOS).
 */
function displayPath(file: string, cwd: string): string {
  if (!path.isAbsolute(file)) return file;
  const rel = path.relative(cwd, file);
  if (isInside(rel)) return rel;
  const resolved = path.relative(resolvedPath(cwd), resolvedPath(file));
  return isInside(resolved) ? resolved : lastSegments(file);
}

const ACTIVITY_MAX = 120;

function activity(text: string): string {
  return truncate(text, ACTIVITY_MAX);
}

/** An activity line of one of the runner's sentences: its values and its text cut to fit a line. */
function activitySaid(code: RunnerCode, values: Record<string, string | number> = {}): Sentence {
  const cut = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? truncate(v, 100) : v]));
  const sentence = say(code, cut);
  return { text: activity(say(code, values).text), said: sentence.said };
}

/** An activity event of the runner's sentence: the line and its code. */
export function activityEvent(sentence: Sentence): { type: 'activity'; label: string; labelSaid?: Said } {
  return { type: 'activity', label: sentence.text, ...(sentence.said ? { labelSaid: sentence.said } : {}) };
}

/** "Editing widgets/weather/index.html", "Running git status": what a tool call does, in a few words. */
export function describeTool(name: string, input: Record<string, unknown>, cwd: string): string {
  return describeToolSaid(name, input, cwd).text;
}

/** describeTool with the code of its sentence, for the activity event. */
export function describeToolSaid(name: string, input: Record<string, unknown>, cwd: string): Sentence {
  const str = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '');
  const file = str('file_path') || str('path') || str('notebook_path') || str('filePath') || str('file');
  const n = name.toLowerCase();
  if (n.startsWith('mcp__')) {
    const [, server = 'mcp', tool = 'tool'] = name.split('__');
    // Connectors from the user's Claude account: mcp__claude_ai_Google_Calendar__list_events.
    const label = server.startsWith('claude_ai_') ? server.slice('claude_ai_'.length).replace(/_/g, ' ') : server;
    return activitySaid('activity.using_connector', { connector: label || server, tool });
  }
  if (['edit', 'multiedit', 'write', 'notebookedit', 'str_replace', 'apply_patch', 'edit_file', 'write_file'].includes(n)) {
    return file ? activitySaid('activity.editing', { file: displayPath(file, cwd) }) : activitySaid('activity.editing_files');
  }
  if (['read', 'read_file', 'view'].includes(n)) return file ? activitySaid('activity.reading', { what: displayPath(file, cwd) }) : activitySaid('activity.reading_files');
  if (['bash', 'shell', 'run_command', 'terminal', 'exec'].includes(n)) {
    const command = str('command') || str('cmd');
    return command ? activitySaid('activity.running', { command }) : activitySaid('activity.running_command');
  }
  if (['grep', 'glob', 'search', 'ls', 'find'].includes(n)) {
    const what = str('pattern') || str('query') || str('glob') || file;
    return what ? activitySaid('activity.searching', { what }) : activitySaid('activity.searching_workspace');
  }
  if (n === 'websearch' || n === 'web_search') return str('query') ? activitySaid('activity.searching_web_for', { query: str('query') }) : activitySaid('activity.searching_web');
  if (n === 'webfetch' || n === 'web_fetch' || n === 'fetch') return str('url') ? activitySaid('activity.reading', { what: str('url') }) : activitySaid('activity.reading_page');
  if (n === 'task' || n === 'agent') return str('description') ? activitySaid('activity.delegating', { task: str('description') }) : activitySaid('activity.delegating_helper');
  if (n === 'todowrite' || n === 'todo_write') return say('activity.plan');
  return activitySaid('activity.using', { tool: name });
}
