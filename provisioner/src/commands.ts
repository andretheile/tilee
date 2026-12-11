// The administrator's commands, run as `docker exec board-provisioner board-provisioner <command>`.
// The provisioner listens on nothing, so a command is a file: the command writes a request into
// `commands/` of the state folder, which only the provisioner's user (and root) can open, and waits
// for the answer file the running provisioner writes. A request is small and checked as strictly as
// a job.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HANDLE_PATTERN, JOB_ID_PATTERN } from './checks.ts';

const COMMANDS = ['status', 'adopt', 'release-ownership', 'keep', 'release', 'cancel', 'pause', 'resume', 'allow-sleep', 'forbid-sleep'] as const;
export type CommandName = (typeof COMMANDS)[number];

export interface CommandRequest {
  command: CommandName;
  /** A handle for adopt, release-ownership and keep; a job's id for release and cancel. */
  arg: string | null;
}

export interface CommandAnswer {
  ok: boolean;
  lines: string[];
}

const COMMANDS_DIR = 'commands';
const REQUEST = /^[0-9a-f]{32}\.json$/;

export const COMMAND_USAGE = `Usage: docker exec board-provisioner board-provisioner <command>

  status                      what the provisioner does now: the connection to the hub, the jobs
                              that run, wait or are held and what each waits for, the day's
                              counts, the workspaces it manages, the volumes waiting to be
                              deleted, and the last 200 removals and deletions
  adopt <handle>              treat a workspace made by hand as managed: a remove job may then
                              remove it (it is never made again by a create job); the adoption
                              is of its container now and ends once that one is gone or replaced
  release-ownership <handle>  no longer treat that workspace as managed (also one this provisioner
                              made); a remove job is then refused for it
  keep <handle>               cancel the pending deletion of that workspace's volumes
  release <job>               give a held job a place as soon as one is free, past the day's
                              limit and a pause, for that one place (never a removal while
                              PROVISION_REMOVE is off)
  cancel <job>                end a job that waits or is held, without running it
  pause                       give no job a place: every job that waits is held, also one that
                              waits for the hub to write it again; a job whose acceptance is on
                              its way, and jobs that run, go on
  resume                      give places again, within the day's limits
  allow-sleep <handle>        let the hub have that workspace stopped while nobody needs it and
                              started again: for one made by hand, or one this
                              provisioner made after forbid-sleep; needs PROVISION_SLEEP=on
  forbid-sleep <handle>       never stop or start that workspace, also one this provisioner made`;

const NEEDS: Record<CommandName, 'handle' | 'job' | null> = {
  status: null,
  adopt: 'handle',
  'release-ownership': 'handle',
  keep: 'handle',
  release: 'job',
  cancel: 'job',
  pause: null,
  resume: null,
  'allow-sleep': 'handle',
  'forbid-sleep': 'handle',
};

/** The command line's words as a request, or the reason they are not one. */
export function parseCommand(words: readonly string[]): CommandRequest | string {
  const [command, arg, ...rest] = words;
  if (!command || !(COMMANDS as readonly string[]).includes(command)) return COMMAND_USAGE;
  const name = command as CommandName;
  const needs = NEEDS[name];
  if (rest.length > 0 || (needs === null && arg !== undefined)) return `${name}: too many arguments\n\n${COMMAND_USAGE}`;
  if (needs === null) return { command: name, arg: null };
  if (arg === undefined) return `${name} needs a ${needs === 'handle' ? 'handle' : 'job id (pj_...)'}`;
  if (needs === 'handle' && !HANDLE_PATTERN.test(arg)) return `"${arg.slice(0, 60)}" is not a handle`;
  if (needs === 'job' && !JOB_ID_PATTERN.test(arg)) return `"${arg.slice(0, 60)}" is not a job id (pj_ and 22 url-safe characters)`;
  return { command: name, arg };
}

/** A request as the running provisioner reads it from its file; null for anything else. */
export function readRequest(text: string): CommandRequest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).sort().join(',') !== 'arg,command') return null;
  if (typeof r.command !== 'string') return null;
  const words = r.arg === null ? [r.command] : typeof r.arg === 'string' ? [r.command, r.arg] : null;
  if (!words) return null;
  const parsed = parseCommand(words);
  return typeof parsed === 'string' ? null : parsed;
}

// ------------------------------------------------------------------ the command's side

function writeAtomic(file: string, text: string, mode: number): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

/** Hands a request to the running provisioner and waits for its answer; null when none came in time. */
export async function sendCommand(stateDir: string, request: CommandRequest, timeoutMs = 15_000): Promise<CommandAnswer | null> {
  const dir = path.join(stateDir, COMMANDS_DIR);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = crypto.randomBytes(16).toString('hex');
  const requestFile = path.join(dir, `${name}.json`);
  const answerFile = path.join(dir, `${name}.answer`);
  // Readable by the provisioner's user also when root wrote it (docker exec --user 0).
  writeAtomic(requestFile, JSON.stringify(request), 0o644);
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      try {
        const answer = JSON.parse(fs.readFileSync(answerFile, 'utf8')) as CommandAnswer;
        fs.rmSync(answerFile, { force: true });
        return answer;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    return null;
  } finally {
    fs.rmSync(requestFile, { force: true });
  }
}

// ------------------------------------------------------------------ the provisioner's side

/** Takes every waiting request out of the folder, answers it with `handle`, and clears what is left over from commands that gave up. */
export async function serveCommands(stateDir: string, handle: (request: CommandRequest) => Promise<CommandAnswer>, now = Date.now()): Promise<number> {
  const dir = path.join(stateDir, COMMANDS_DIR);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let served = 0;
  for (const entry of entries.slice(0, 50)) {
    const file = path.join(dir, entry);
    if (!REQUEST.test(entry)) {
      // Answers nobody fetched, and the leftovers of a write that stopped half-way, after 5 minutes.
      try {
        if (now - fs.lstatSync(file).mtimeMs > 5 * 60_000) fs.rmSync(file, { force: true });
      } catch {
        /* gone */
      }
      continue;
    }
    let text = '';
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > 4096) throw new Error('not a request');
      text = fs.readFileSync(file, 'utf8');
    } catch {
      fs.rmSync(file, { force: true });
      continue;
    }
    fs.rmSync(file, { force: true });
    const request = readRequest(text);
    const answer = request ? await handle(request) : { ok: false, lines: ['not a request of board-provisioner'] };
    writeAtomic(path.join(dir, entry.replace(/\.json$/, '.answer')), JSON.stringify(answer), 0o644);
    served++;
  }
  return served;
}
