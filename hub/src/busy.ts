// Whether an account's workspace is in use, and what its runner last reported of its agents: for
// `hub admin busy` and `hub admin agents`, which scripts/update-workspaces asks before and after it
// recreates a workspace.
//
// The admin CLI runs as a process of its own beside the running hub and reads what is on disk.
// Agent runs, jobs and routines are in hub.sqlite. Sign-ins and connections in progress and takes
// that wait live in the running hub's memory alone (logins.ts, connects.ts, library-api.ts): the hub
// writes them to {DATA_DIR}/busy-now.json whenever one starts or ends (BusyNowFile), as it writes
// mail-status.json, and the admin CLI reads that file. The file names the hub's process; when that
// process is gone (the hub stopped, or was killed and left the file behind), nothing it held is in
// progress any more, and the file is not believed.

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AgentAccessStore } from './agent-access.ts';
import { AgentStore } from './agents.ts';
import { AGENT_NAMES } from './shared/types.ts';

export const BUSY_FILE = 'busy-now.json';
/** A routine due within this time makes its workspace busy. */
const ROUTINE_SOON_MS = 2 * 60_000;

/** What only the running hub's memory knows: a sign-in, a connection or a take of an account, since when. */
export interface InProgress {
  user: string;
  kind: 'sign-in' | 'connection' | 'take' | 'publish';
  /** The agent of a sign-in, the widget of a connection, the entry of a take, the widget or site of a publish. */
  what: string;
  since: string | null;
}

interface FileContent {
  pid: number;
  writtenAt: string;
  inProgress: InProgress[];
}

/**
 * The hub's side: writes what is in progress to {DATA_DIR}/busy-now.json, once at its start and
 * after every turn of its loop in which a sign-in, a connection or a take began or ended, and removes
 * the file when it closes. Whole or not at all (a temporary file, renamed), readable by the hub's
 * own user alone, as mail-status.json.
 */
export class BusyNowFile {
  readonly #file: string;
  readonly #read: () => InProgress[];
  readonly #log: (line: string) => void;
  #scheduled = false;
  #closed = false;
  #failing = false;

  constructor(options: { dataDir: string; read: () => InProgress[]; log?: (line: string) => void }) {
    this.#file = path.join(options.dataDir, BUSY_FILE);
    this.#read = options.read;
    this.#log = options.log ?? ((line) => console.error(line));
  }

  /** Something began or ended: written once this turn of the loop is over, however many changed in it. */
  changed(): void {
    if (this.#closed || this.#scheduled) return;
    this.#scheduled = true;
    setImmediate(() => {
      this.#scheduled = false;
      this.write();
    });
  }

  write(): void {
    if (this.#closed) return;
    const content: FileContent = { pid: process.pid, writtenAt: new Date().toISOString(), inProgress: this.#read() };
    try {
      const temp = `${this.#file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(content)}\n`, { mode: 0o600 });
      fs.renameSync(temp, this.#file);
      if (this.#failing) this.#log('busy.written-again');
      this.#failing = false;
    } catch (error) {
      // Said once until it works again: `hub admin busy` then sees what was last written, or nothing.
      if (!this.#failing) this.#log(`busy.not-written: ${(error as NodeJS.ErrnoException).code ?? 'error'}`);
      this.#failing = true;
    }
  }

  close(): void {
    this.#closed = true;
    try {
      fs.rmSync(this.#file, { force: true });
    } catch {
      // A file left behind names a process that is gone, and is not believed (readInProgress).
    }
  }
}

/** Whether a process of that id runs here. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What the running hub last wrote of what is in progress; empty when no hub runs on this data. */
export function readInProgress(dataDir: string): InProgress[] {
  let content: FileContent;
  try {
    content = JSON.parse(fs.readFileSync(path.join(dataDir, BUSY_FILE), 'utf8')) as FileContent;
  } catch {
    return [];
  }
  if (!Number.isSafeInteger(content.pid) || content.pid <= 0 || !alive(content.pid) || !Array.isArray(content.inProgress)) return [];
  return content.inProgress.filter((e) => e && typeof e.user === 'string' && typeof e.kind === 'string');
}

function at(iso: string | null): string {
  return iso ? iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : 'a moment unknown';
}

/**
 * Why the workspace of `user` is in use now, one sentence each; empty when it is not. From the database:
 * an agent run that waits or runs, a job that runs, a routine due within the next 2 minutes (switched on
 * and allowed, so that it will run); from the running hub's file: a sign-in or a connection in progress,
 * a take that waits. Ids and names of the hub's own, never what a person wrote.
 */
export function busyReasons(db: DatabaseSync, dataDir: string, user: string, now: number, inProgress: InProgress[] = readInProgress(dataDir)): string[] {
  const reasons: string[] = [];
  const runs = db
    .prepare("SELECT id, status, conversation, origin, created_at, started_at FROM chat_runs WHERE user_id = ? AND status IN ('queued', 'running') ORDER BY seq")
    .all(user) as Array<{ id: string; status: string; conversation: string; origin: string; created_at: string; started_at: string | null }>;
  for (const run of runs) {
    const kind = run.origin === 'routine' ? 'a routine\'s run' : run.conversation.startsWith('assistant:') ? `a tile chat's run, of ${run.conversation.slice('assistant:'.length)}` : `the ${run.conversation}'s run`;
    reasons.push(run.status === 'running' ? `an agent run runs (${run.id}, ${kind}, since ${at(run.started_at)})` : `an agent run waits (${run.id}, ${kind}, since ${at(run.created_at)})`);
  }
  const jobs = db.prepare("SELECT id, started_at FROM jobs WHERE user_id = ? AND state = 'running' ORDER BY started_at").all(user) as Array<{ id: string; started_at: string }>;
  for (const job of jobs) reasons.push(`a job runs (${job.id}, since ${at(job.started_at)})`);
  // A change of a project the person agreed to, being carried out.
  const projects = db.prepare("SELECT name, answered_at FROM project_requests WHERE user_id = ? AND status = 'applying' ORDER BY answered_at").all(user) as Array<{ name: string; answered_at: number | null }>;
  for (const p of projects) reasons.push(`a project is being changed (${p.name}, since ${p.answered_at ? new Date(p.answered_at).toISOString() : 'just now'})`);
  for (const entry of inProgress.filter((e) => e.user === user)) {
    if (entry.kind === 'sign-in') reasons.push(`a sign-in is in progress (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'connection') reasons.push(`a connection is in progress (widget ${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'take') reasons.push(`a take waits for the workspace's answer (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'publish') reasons.push(`a publish waits for the workspace (${entry.what}, since ${at(entry.since)})`);
  }
  const soon = new Date(now + ROUTINE_SOON_MS).toISOString();
  const routines = db
    .prepare('SELECT id, next_run FROM routines WHERE user_id = ? AND enabled = 1 AND approved = 1 AND next_run IS NOT NULL AND next_run <= ? ORDER BY next_run')
    .all(user, soon) as Array<{ id: string; next_run: string }>;
  for (const routine of routines) reasons.push(`a routine is due at ${at(routine.next_run)} (${routine.id})`);
  // A routine that came due and waits for its turn is due now.
  const waiting = db
    .prepare('SELECT id, waiting_since FROM routines WHERE user_id = ? AND enabled = 1 AND approved = 1 AND waiting_since IS NOT NULL ORDER BY waiting_since')
    .all(user) as Array<{ id: string; waiting_since: string }>;
  for (const routine of waiting) reasons.push(`a routine waits for its turn since ${at(routine.waiting_since)} (${routine.id})`);
  return reasons;
}

/**
 * `hub admin agents <handle>`: what the runner last reported of each agent, as scripts read it. The
 * first line is `reported <time>` (the hub's time of the last report) or `reported never`; then one line
 * per agent it reported: `<agent> signed-in`, `signed-out`, `unknown` (its CLI cannot say) or
 * `not-installed`, followed by `time-up` when the time the person chose for its sign-in is up and
 * `paused` while it is paused.
 */
export function agentLines(db: DatabaseSync, user: string, now: () => number = Date.now): string[] {
  const row = db.prepare('SELECT reported_at FROM agent_state WHERE user_id = ?').get(user) as { reported_at: string | null } | undefined;
  const lines = [`reported ${row?.reported_at ?? 'never'}`];
  const report = new AgentStore(db, now).report(user);
  const access = new AgentAccessStore(db, now);
  for (const agent of AGENT_NAMES) {
    const state = report[agent];
    if (!state) continue;
    const words = [agent, !state.installed ? 'not-installed' : state.signedIn === true ? 'signed-in' : state.signedIn === false ? 'signed-out' : 'unknown'];
    const unavailable = access.unavailable(user, agent);
    if (unavailable?.reason === 'time_up') words.push('time-up');
    if (unavailable?.reason === 'paused') words.push('paused');
    lines.push(words.join(' '));
  }
  return lines;
}
