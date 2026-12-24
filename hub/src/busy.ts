// Whether an account's workspace is in use, and what its runner last reported of its agents: for
// `hub admin busy` and `hub admin agents`, which scripts/update-workspaces asks before and after it
// recreates a workspace.
//
// The admin CLI runs as a process of its own beside the running hub and reads what is on disk.
// Jobs and routines are in hub.sqlite. The agents' runs that wait or go, sign-ins and connections in
// progress and takes that wait are in the running hub's memory (chat-runs.ts, logins.ts, connects.ts,
// library-api.ts): the hub writes them to {DATA_DIR}/busy-now.json whenever one starts or ends
// (BusyNowFile), as it writes
// mail-status.json, and the admin CLI reads that file. The file names the hub's process; when that
// process is gone (the hub stopped, or was killed and left the file behind), nothing it held is in
// progress any more, and the file is not believed.

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AgentAccessStore } from './agent-access.ts';
import { AgentStore } from './agents.ts';
import type { StoredRun } from './chat-store.ts';
import { AGENT_NAMES, tileOfConversation } from './shared/types.ts';
import { writeFileAtomic } from './files.ts';

export const BUSY_FILE = 'busy-now.json';
/** A routine due within this time makes its workspace busy. */
const ROUTINE_SOON_MS = 2 * 60_000;

/** What the running hub's memory knows of an account: an agent's run that goes or waits, a sign-in, a connection or a take, since when. */
export interface InProgress {
  user: string;
  kind: 'run' | 'waiting-run' | 'sign-in' | 'connection' | 'take' | 'publish';
  /** A run with whose it is (runInProgress), the agent of a sign-in, the widget of a connection, the entry of a take, the widget or site of a publish. */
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
 * after every turn of its loop in which one of them began or ended, and removes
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
      writeFileAtomic(this.#file, `${JSON.stringify(content)}\n`, { mode: 0o600 });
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

/** A run that goes or waits, as what is in progress. */
export function runInProgress(user: string, { id, status, conversation, origin, startedAt, takenAt }: StoredRun): InProgress {
  const tile = tileOfConversation(conversation);
  const whose = origin === 'routine' ? "a routine's run" : tile ? `a tile chat's run, of ${tile}` : `the ${conversation}'s run`;
  return { user, kind: status === 'running' ? 'run' : 'waiting-run', what: `${id}, ${whose}`, since: status === 'running' ? startedAt : takenAt };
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
 * Why workspaces are in use now, read once for a round over the accounts: what is returned says it of one
 * account, one sentence each, and nothing of one that is not in use. From the database: a job that runs, a
 * routine due within the next 2 minutes (switched on and allowed, so that it will run); from the running
 * hub: an agent run that waits or runs, a sign-in or a connection in progress, a take that waits. Ids and
 * names of the hub's own, never what a person wrote.
 *
 * One statement for each of them however many accounts there are, `only` narrows them to one account. None
 * of them reads what has ended, which outnumbers what is in progress by far: each finds its rows by an index
 * of the live ones (schema.ts), and says what that index says in its WHERE.
 */
export function busyRound(db: DatabaseSync, now: number, inProgress: readonly InProgress[], only?: string): (user: string) => readonly string[] {
  const found = new Map<string, string[]>();
  const say = (user: string, reason: string): void => {
    const reasons = found.get(user);
    if (reasons) reasons.push(reason);
    else found.set(user, [reason]);
  };
  const rows = <T>(from: string, order: string, ...params: string[]): Array<T & { user_id: string }> =>
    db.prepare(`${from}${only === undefined ? '' : ' AND user_id = ?'} ORDER BY ${order}`).all(...params, ...(only === undefined ? [] : [only])) as Array<T & { user_id: string }>;

  for (const job of rows<{ id: string; started_at: string }>("SELECT id, user_id, started_at FROM jobs WHERE state = 'running'", 'started_at')) say(job.user_id, `a job runs (${job.id}, since ${at(job.started_at)})`);
  // A change of a project the person agreed to, being carried out.
  for (const p of rows<{ name: string; answered_at: number | null }>("SELECT user_id, name, answered_at FROM project_requests WHERE status = 'applying'", 'answered_at')) {
    say(p.user_id, `a project is being changed (${p.name}, since ${p.answered_at ? new Date(p.answered_at).toISOString() : 'just now'})`);
  }
  for (const entry of inProgress) {
    if (entry.kind === 'run') say(entry.user, `an agent run runs (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'waiting-run') say(entry.user, `an agent run waits (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'sign-in') say(entry.user, `a sign-in is in progress (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'connection') say(entry.user, `a connection is in progress (widget ${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'take') say(entry.user, `a take waits for the workspace's answer (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'publish') say(entry.user, `a publish waits for the workspace (${entry.what}, since ${at(entry.since)})`);
  }
  const soon = new Date(now + ROUTINE_SOON_MS).toISOString();
  for (const routine of rows<{ id: string; next_run: string }>('SELECT id, user_id, next_run FROM routines WHERE enabled = 1 AND approved = 1 AND next_run IS NOT NULL AND next_run <= ?', 'next_run', soon)) {
    say(routine.user_id, `a routine is due at ${at(routine.next_run)} (${routine.id})`);
  }
  // A routine that came due and waits for its turn is due now.
  for (const routine of rows<{ id: string; waiting_since: string }>('SELECT id, user_id, waiting_since FROM routines WHERE enabled = 1 AND approved = 1 AND waiting_since IS NOT NULL', 'waiting_since')) {
    say(routine.user_id, `a routine waits for its turn since ${at(routine.waiting_since)} (${routine.id})`);
  }
  return (user) => found.get(user) ?? [];
}

/** Why the workspace of `user` is in use now (busyRound); empty when it is not. */
export function busyReasons(db: DatabaseSync, dataDir: string, user: string, now: number, inProgress: readonly InProgress[] = readInProgress(dataDir)): readonly string[] {
  return busyRound(db, now, inProgress, user)(user);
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
