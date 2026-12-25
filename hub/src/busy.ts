// Whether an account's workspace is in use, and what its runner last reported of its agents: for
// `hub admin busy` and `hub admin agents`, which scripts/update-workspaces asks before and after it
// recreates a workspace.
//
// The admin CLI runs as a process of its own beside the running hub and reads what is on disk.
// The jobs, the routines and the changes of projects are records of the accounts (account-records.ts). The agents' runs that wait or go, sign-ins and connections in
// progress and takes that wait are in the running hub's memory (chat-runs.ts, logins.ts, connects.ts,
// library-api.ts): the hub writes them to {DATA_DIR}/busy-now.json whenever one starts or ends
// (BusyNowFile), as it writes mail-status.json, and the admin CLI reads that file. The file names the hub's process; when that
// process is gone (the hub stopped, or was killed and left the file behind), nothing it held is in
// progress any more, and the file is not believed.

import fs from 'node:fs';
import path from 'node:path';
import { AgentAccessHub } from './agent-access.ts';
import { agentReport, agentsReportedAt } from './agents.ts';
import type { StoredRun } from './chat-store.ts';
import { AGENT_NAMES, tileOfConversation } from './shared/types.ts';
import { writeFileAtomic } from './files.ts';
import type { AccountRecords, DueRecord, Records } from './account-records.ts';
import { JOB } from './jobs.ts';
import { PROJECT_REQUEST } from './projects.ts';
import { ROUTINE } from './routines.ts';

export const BUSY_FILE = 'busy-now.json';
/** A routine due within this time makes its workspace busy for the admin CLI. */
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

/** What the accounts' records say of their workspaces' use (AccountRecords.due). */
export interface RecordsInUse {
  /** The routines (switched on and allowed) that are due soon or wait for their turn, the earliest first. */
  routines: readonly DueRecord[];
  /** The jobs that run, each with when it counts as failed at the latest. */
  jobs: readonly DueRecord[];
  /** The changes of projects that are being carried out, each with when it counts as failed at the latest. */
  projects: readonly DueRecord[];
}

/** The routines are those due by `until`; of all accounts or of `only` one. */
export async function recordsInUse(records: AccountRecords, until: number, only?: string): Promise<RecordsInUse> {
  const ever = Date.UTC(9999, 0);
  const [routines, jobs, projects] = await Promise.all([records.due(ROUTINE, until, only), records.due(JOB, ever, only), records.due(PROJECT_REQUEST, ever, only)]);
  return { routines, jobs, projects };
}

/**
 * Why workspaces are in use now, for a round over the accounts: what is returned says it of one
 * account, one sentence each, and nothing of one that is not in use. From the accounts' records: a job that
 * runs, a project that is being changed and a routine that is due soon or waits for its turn; from the
 * running hub: an agent run that waits or runs, a sign-in or a connection in progress, a take that waits.
 * Ids and names of the hub's own, never what a person wrote.
 */
export function busyRound(now: number, inProgress: readonly InProgress[], { routines, jobs, projects }: RecordsInUse): (user: string) => readonly string[] {
  const found = new Map<string, string[]>();
  const say = (user: string, reason: string): void => {
    const reasons = found.get(user);
    if (reasons) reasons.push(reason);
    else found.set(user, [reason]);
  };
  for (const job of jobs) say(job.account, `a job runs (${job.id}, until ${at(job.at)} at the latest)`);
  // A change of a project the person agreed to, being carried out.
  for (const change of projects) say(change.account, `a project is being changed (${change.id}, until ${at(change.at)} at the latest)`);
  for (const entry of inProgress) {
    if (entry.kind === 'run') say(entry.user, `an agent run runs (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'waiting-run') say(entry.user, `an agent run waits (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'sign-in') say(entry.user, `a sign-in is in progress (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'connection') say(entry.user, `a connection is in progress (widget ${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'take') say(entry.user, `a take waits for the workspace's answer (${entry.what}, since ${at(entry.since)})`);
    else if (entry.kind === 'publish') say(entry.user, `a publish waits for the workspace (${entry.what}, since ${at(entry.since)})`);
  }
  for (const routine of routines) {
    say(routine.account, Date.parse(routine.at) > now ? `a routine is due at ${at(routine.at)} (${routine.id})` : `a routine waits for its turn since ${at(routine.at)} (${routine.id})`);
  }
  return (user) => found.get(user) ?? [];
}

/** Why workspaces are in use now as `hub admin busy` says it, from a process of its own (busyRound). */
export async function busyNow(records: AccountRecords, dataDir: string, now: number, only?: string): Promise<(user: string) => readonly string[]> {
  return busyRound(now, readInProgress(dataDir), await recordsInUse(records, now + ROUTINE_SOON_MS, only));
}

/**
 * `hub admin agents <handle>`: what the runner last reported of each agent, as scripts read it. The
 * first line is `reported <time>` (the hub's time of the last report) or `reported never`; then one line
 * per agent it reported: `<agent> signed-in`, `signed-out`, `unknown` (its CLI cannot say) or
 * `not-installed`, followed by `time-up` when the time the person chose for its sign-in is up and
 * `paused` while it is paused.
 */
export function agentLines(own: Records, now: () => number = Date.now): string[] {
  const lines = [`reported ${agentsReportedAt(own) ?? 'never'}`];
  const report = agentReport(own);
  const access = new AgentAccessHub(now);
  for (const agent of AGENT_NAMES) {
    const state = report[agent];
    if (!state) continue;
    const words = [agent, !state.installed ? 'not-installed' : state.signedIn === true ? 'signed-in' : state.signedIn === false ? 'signed-out' : 'unknown'];
    const unavailable = access.unavailable(own, agent);
    if (unavailable?.reason === 'time_up') words.push('time-up');
    if (unavailable?.reason === 'paused') words.push('paused');
    lines.push(words.join(' '));
  }
  return lines;
}
