// Making workspaces on request: the jobs the hub gives the provisioner, their states and times, the
// provisioners' tokens, and where an account's workspace is for the first visit and the
// administrators' list.
//
// The hub gets no rights over Docker; the provisioner takes nothing from the hub but a job. It holds
// GET /api/provisioner/jobs on the hub's Unix socket (provisioner-api.ts), and the hub writes every
// job to that stream. A `create` carries a new workspace token, made at the moment the
// job is written and replacing the account's earlier one; only its SHA-256 is kept, so a job written
// again carries a new one. That is why a job is written again only while its script cannot have
// started: never once it is accepted, and it is accepted only by an `accepted` that names its current
// token. Nothing here ever logs a token.
//
// A job is `queued`, `sent` (written to a stream), `accepted`, `held` (the provisioner waits for its
// daily window), `done` or `failed`; at most one per handle is not done or failed (the table's
// partial unique index). Its times are in the database and every limit is worked out from them, so
// that they hold across a restart of the hub: the timer is set again at start, and set anew after
// every change, to the next one due:
//
//   sent      2 minutes without an answer: back to queued, written again at the next connection
//   accepted  10 minutes without an end: fails with `timeout`
//   done      a create that ended well waits 3 minutes for its runner: then fails with `no_connect`
//   queued    a retry waits 60 seconds (held_until) before it is written again
//
// `updated_at` is when the job entered its state; a step changes only `step`. A create that fails
// with docker_error, prepare_failed, start_failed, no_connect or timeout is queued once more (attempts
// counts the tries that failed); any other code, or a second failure, fails it for good: the hub
// revokes the token it made and tells the administrators (mail.ts). An administrator tries again with
// the retry path or the admin CLI's `provision`, which makes a new job.
//
// The admin CLI works on the same database from another process (`provision`, `provisioner-token`):
// the hub looks for what changed every few seconds (syncMs), and a provisioner's stream checks its
// token as a runner's does.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { handleOf, idOf } from './account-ids.ts';
import type { AccountStore, WorkspaceMove } from './accounts.ts';
import { Machines, type ProvisionerInventory } from './machines.ts';
import { workspaceFailedNotice, workspaceReadyNotice, type Notice } from './mail.ts';
import { repeat, type Repeated } from './repeat.ts';
import { hashSecret, randomSecret } from './secrets.ts';
import { say, wire } from './said.ts';
import type { WorkspaceSetup } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';

/**
 * After this long the first visit's strip says "This is taking longer than usual … we'll e-mail you
 * when it's ready": a workspace that is ready only later is mailed about.
 */
const SLOW_READY_MS = 2 * 60_000;

/** The limits of a job's states, as the table above has them (tests shorten them). */

export interface ProvisionTimes {
  /** A job written to a stream and not accepted goes back to queued after this long. */
  sentMs: number;
  /** A job accepted and not ended fails with `timeout` after this long. */
  acceptedMs: number;
  /** A create that ended well fails with `no_connect` when its runner has not connected after this long. */
  connectMs: number;
  /** A create that failed with a code tried again is queued once more after this long. */
  retryMs: number;
}

export const PROVISION_TIMES: ProvisionTimes = { sentMs: 2 * 60_000, acceptedMs: 10 * 60_000, connectMs: 3 * 60_000, retryMs: 60_000 };

/** How often the hub looks for what the admin CLI changed from its own process. */
const PROVISION_SYNC_MS = 5_000;

type SleepJobType = 'start' | 'stop';
export const JOB_STEPS = ['accepted', 'network', 'volumes', 'prepare', 'start'] as const;
type JobStep = (typeof JOB_STEPS)[number];

/** The codes a provisioner ends a job with; the hub's own are no_connect and timeout. */
export const PROVISIONER_CODES = [
  'invalid_job',
  'busy',
  'exists_unmanaged',
  'not_managed',
  'full',
  'memory_budget',
  'image_missing',
  'hub_missing',
  'prepare_failed',
  'start_failed',
  'docker_error',
] as const;
type ProvisionerCode = (typeof PROVISIONER_CODES)[number];

/** The codes of a create that is queued once more. */
const TRIED_AGAIN: ReadonlySet<string> = new Set(['docker_error', 'prepare_failed', 'start_failed', 'no_connect', 'timeout']);

/** The codes of a create that another machine may still have room for. */
const NO_ROOM: ReadonlySet<string> = new Set(['full', 'memory_budget']);

/** A provisioner's token: `bp_` and 43 url-safe characters. */
export const PROVISIONER_TOKEN_PATTERN = /^bp_[A-Za-z0-9_-]{43}$/;
/** A machine's name, as `provisioner-token [<machine>]` takes it; `main` when none is given. */
export const MACHINE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const DEFAULT_MACHINE = 'main';
/** A job's id: `pj_` and 22 url-safe characters. */
export const JOB_ID_PATTERN = /^pj_[A-Za-z0-9_-]{22}$/;
/** How many hexadecimal characters of the token's SHA-256 an `accepted` names. */
export const TOKEN_PREFIX_LENGTH = 16;
/** What the hub answers a report with (`POST /api/provisioner/jobs/:id/events`). */
type ReportAnswer = 'ok' | 'unknown_job' | 'job_ended' | 'stale_token' | 'not_accepted' | 'already_accepted';
/** A `message` is for the administrators and has at most this many characters. */
export const JOB_MESSAGE_MAX = 500;
/** The admin CLI's `jobs` shows this many jobs that ended, newest first. */
export const ENDED_JOBS_SHOWN = 20;

/** A job as the provisioner's stream carries it: for `create` also the workspace token. */
type WireJob = { id: string; type: 'create'; handle: string; token: string } | { id: string; type: 'remove' | 'start' | 'stop'; handle: string };

/** What a provisioner reports about a job (`POST /api/provisioner/jobs/:id/events`), checked already. */
export type JobReport =
  /** `token`: for `accepted`, the first 16 hexadecimal characters of the SHA-256 of the token the provisioner holds, or null. */
  | { kind: 'step'; step: JobStep; token: string | null }
  | { kind: 'held'; until: string | null }
  | { kind: 'done'; ok: boolean; code: ProvisionerCode | null; message: string; image: string | null };

export interface JobRow {
  id: string;
  handle: string;
  type: string;
  state: string;
  step: string | null;
  code: string | null;
  message: string | null;
  image: string | null;
  machine: string | null;
  attempts: number;
  held_until: string | null;
  created_at: string;
  updated_at: string;
  token_hash: string | null;
  ready_at: string | null;
}

const ENDED = new Set(['done', 'failed']);

function newJobId(): string {
  return `pj_${randomBytes(16).toString('base64url')}`;
}

/**
 * Queues the `create` job of an account, inside the caller's transaction: the one that makes
 * the account when an invitation is accepted. Returns the job's id.
 */
export function insertCreateJob(db: DatabaseSync, handle: string, now: string): string {
  const id = newJobId();
  db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES (?, ?, 'create', 'queued', ?, ?)").run(id, handle, now, now);
  return id;
}

/** The account's `create` jobs, oldest first: only those since it was made, as a handle can be had again. */
function createsOf(db: DatabaseSync, accounts: AccountStore, user: string): JobRow[] {
  const account = accounts.user(user);
  if (!account) return [];
  return db
    .prepare("SELECT * FROM workspace_jobs WHERE handle = ? AND type = 'create' AND created_at >= ? ORDER BY created_at, rowid")
    .all(account.handle, account.createdAt) as unknown as JobRow[];
}

type RetryResult = { ok: true; job: string } | { ok: false; reason: 'unknown_account' | 'not_failed' };

/**
 * Queues `create` again for an account whose last create failed for good (the administrators' retry
 * path, the admin CLI's `provision`). Refused when its last create is open or ended well, or it never had
 * one; a last create that failed and whose runner connected since (the workspace was made by hand)
 * counts as ended well.
 */
export function queueRetry(db: DatabaseSync, accounts: AccountStore, user: string, now: string): RetryResult {
  const account = accounts.user(user);
  if (!account) return { ok: false, reason: 'unknown_account' };
  try {
    return transaction(db, () => {
      const latest = createsOf(db, accounts, user).at(-1);
      if (!latest || latest.state !== 'failed' || latest.ready_at !== null) return { ok: false, reason: 'not_failed' } as const;
      // An account whose requested workspace failed is a board on the
      // hub again, and asks anew itself; only a managed account is made again here.
      if (accounts.user(user)?.workspaceMode !== 'provisioned') return { ok: false, reason: 'not_failed' } as const;
      return { ok: true, job: insertCreateJob(db, account.handle, now) } as const;
    });
  } catch (error) {
    // Another job of the handle is open (a removal): the unique index says no.
    if (/UNIQUE/.test((error as Error).message)) return { ok: false, reason: 'not_failed' };
    throw error;
  }
}

/** A new token for a provisioner's machine (admin CLI `provisioner-token`); the machine's earlier one stops working. */
export function makeProvisionerToken(db: DatabaseSync, machine: string, now: string): string {
  if (!MACHINE_PATTERN.test(machine)) throw new Error(`"${machine}" is not a machine's name: 1 to 40 lowercase letters, digits, "_" and "-"`);
  const token = `bp_${randomSecret()}`;
  db.prepare(
    `INSERT INTO provisioners (machine, token_hash, created_at) VALUES (?, ?, ?)
     ON CONFLICT (machine) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at`,
  ).run(machine, hashSecret(token), now);
  return token;
}

/** The open jobs, oldest first, and the last 20 that ended, newest first (admin CLI `jobs`). */
export function listJobs(db: DatabaseSync): { open: JobRow[]; ended: JobRow[] } {
  const open = db.prepare("SELECT * FROM workspace_jobs WHERE state NOT IN ('done', 'failed') ORDER BY created_at, rowid").all() as unknown as JobRow[];
  const ended = db
    .prepare("SELECT * FROM workspace_jobs WHERE state IN ('done', 'failed') ORDER BY updated_at DESC, rowid DESC LIMIT ?")
    .all(ENDED_JOBS_SHOWN) as unknown as JobRow[];
  return { open, ended };
}

export interface ProvisionerRow {
  machine: string;
  created_at: string;
  inventory: string | null;
  reported_at: string | null;
}

/**
 * A provisioner sends its inventory every
 * 5 minutes while its job stream is connected, so a machine whose last report is younger than this
 * counts as connected for whoever cannot see the stream (the admin CLI's forget-inventory).
 */
const PROVISIONER_SILENT_MS = 15 * 60_000;

/** Whether a machine's last report (`reported_at`) is recent enough that its provisioner counts as connected. */
export function reportedRecently(reportedAt: string | null, now: number): boolean {
  const at = reportedAt === null ? Number.NaN : Date.parse(reportedAt);
  return Number.isFinite(at) && now - at < PROVISIONER_SILENT_MS;
}

/**
 * Forgets the last inventory of a machine whose provisioner is gone, so that the workspaces it
 * named no longer keep their handles taken or "Removed" refused. Its token stays. `unknown` without
 * such a machine, `nothing` when it holds no inventory, `connected` while it reported within
 * PROVISIONER_SILENT_MS.
 */
export function forgetInventory(db: DatabaseSync, machine: string, now: number): { ok: true; reportedAt: string | null; workspaces: number } | { ok: false; reason: 'unknown' | 'nothing' | 'connected'; reportedAt: string | null } {
  const row = db.prepare('SELECT inventory, reported_at FROM provisioners WHERE machine = ?').get(machine) as { inventory: string | null; reported_at: string | null } | undefined;
  if (!row) return { ok: false, reason: 'unknown', reportedAt: null };
  if (row.inventory === null) return { ok: false, reason: 'nothing', reportedAt: row.reported_at };
  if (reportedRecently(row.reported_at, now)) return { ok: false, reason: 'connected', reportedAt: row.reported_at };
  let workspaces = 0;
  try {
    const parsed = JSON.parse(row.inventory) as { workspaces?: unknown };
    workspaces = Array.isArray(parsed.workspaces) ? parsed.workspaces.length : 0;
  } catch {
    // A damaged record is forgotten all the same.
  }
  db.prepare('UPDATE provisioners SET inventory = NULL, reported_at = NULL WHERE machine = ?').run(machine);
  return { ok: true, reportedAt: row.reported_at, workspaces };
}

export function listProvisioners(db: DatabaseSync): ProvisionerRow[] {
  return db.prepare('SELECT machine, created_at, inventory, reported_at FROM provisioners ORDER BY machine').all() as unknown as ProvisionerRow[];
}

/**
 * Where the account's workspace is, from its latest create, or null without one.
 * `requestedAt` is when its first create was queued. A job that is held waits like a queued one.
 */
function workspaceFromJobs(creates: readonly JobRow[], appName: string): WorkspaceSetup | null {
  const first = creates[0];
  const latest = creates.at(-1);
  if (!first || !latest) return null;
  const base = { step: null, requestedAt: first.created_at, message: null };
  if (latest.ready_at !== null) return { ...base, state: 'ready', since: latest.ready_at };
  switch (latest.state) {
    case 'accepted':
      return { ...base, state: 'making', step: latest.step, since: latest.updated_at };
    case 'done':
      return { ...base, state: 'starting', since: latest.updated_at };
    case 'failed':
      return { ...base, state: 'failed', since: latest.updated_at, ...wire('message', say('workspace.failed', { app: appName })) };
    default:
      return { ...base, state: 'queued', since: latest.updated_at };
  }
}

/** Letters a terminal would act on, and invisible ones, in what another program sent: shown as a space. */
export const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A provisioner's message as it is kept: at most 500 characters, nothing a terminal would act on. */
export function cleanJobMessage(message: string): string {
  return [...message.replace(UNSHOWN, ' ')].slice(0, JOB_MESSAGE_MAX).join('').trim();
}

interface Connection {
  send(job: WireJob): void;
  close(): void;
}

interface ProvisionHubOptions {
  db: DatabaseSync;
  accounts: AccountStore;
  appName: string;
  publicOrigin: string;
  /** The account's workspace may be somewhere else now (onboarding.workspaceChanged). */
  changed(user: string): void;
  /** The account's last create failed for good, or one after such a failure was queued or ended well: whether its workspace could not be made changed. */
  failedChanged?(user: string): void;
  /** Marks the account's workspace as running with separate users. */
  mark(user: string): void;
  /** Whether the account's runner holds its trigger stream right now. */
  online(user: string): boolean;
  /** Tells the administrators, or the person (mail.ts). */
  notify(notice: Notice): void;
  log(line: string): void;
  now?: () => number;
  times?: Partial<ProvisionTimes>;
  /** How often to look for changes from the admin CLI; 0 starts no timer (tests call sync()). */
  syncMs?: number;
  /** A `start` or `stop` ended, well or not (sleep.ts). */
  sleepJobEnded?(user: string, row: JobRow, ok: boolean, code: string | null): void;
  /** A provisioner's inventory arrived, checked already. */
  inventoryArrived?(machine: string, inventory: ProvisionerInventory): void;
  /**
   * Why the workspace of `user` is held while its archive is written or read, or null.
   * No job of it goes to a provisioner meanwhile; it waits and goes when the hold ends.
   */
  held?(user: string): string | null;
  /**
   * A person's request for a managed workspace ended without one (its create failed for good, or
   * its time was over while the create still waited); the account is a board on the hub again, and
   * its person is told.
   */
  requestEnded?(user: string, why: 'failed' | 'expired', move: WorkspaceMove): void;
  /** A `remove` ended, well or not (deletions.ts). */
  removeEnded?(row: JobRow, ok: boolean, code: string | null): void;
}

/** How long a request for a managed workspace waits for its workspace. */
const MANAGED_REQUEST_TTL_MS = 24 * 60 * 60_000;

export class ProvisionHub {
  readonly #db: DatabaseSync;
  readonly #options: ProvisionHubOptions;
  readonly #now: () => number;
  readonly #times: ProvisionTimes;
  /** The provisioners' streams, by machine, in the order they connected. */
  readonly #connections = new Map<string, Connection>();
  readonly #machines: Machines;
  /** The machines that had no room for a create, by its id. In memory: after a restart each is asked again. */
  readonly #hadNoRoom = new Map<string, Set<string>>();
  /** What the hub last knew of each job that has not ended, to notice a change another process made. */
  readonly #seen = new Map<string, string>();
  /**
   * Jobs that went back to queued unanswered: written again at the provisioner's next
   * connection, not to the stream that let them wait. In memory only: after a restart every stream is
   * a new connection.
   */
  readonly #unanswered = new Set<string>();
  /** Queued jobs of a held workspace whose waiting is logged already. */
  readonly #heldLogged = new Set<string>();
  /**
   * The machines whose provisioner said that it holds a start or a stop for its
   * pause (held, until released), until it accepts a job, tells the end of a start or a stop, or
   * connects anew. In memory: a new connection
   * after a restart of the hub is a new connection.
   */
  readonly #paused = new Set<string>();
  #timer: NodeJS.Timeout | undefined;
  readonly #rounds: Repeated;
  #closed = false;

  constructor(options: ProvisionHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#times = { ...PROVISION_TIMES, ...options.times };
    this.#machines = new Machines(options.db);
    for (const row of this.#live()) this.#seen.set(row.id, signature(row));
    // The limits of jobs from before a restart: due ones at once, the others when they are due.
    this.#schedule();
    this.#rounds = repeat({ name: 'provision.sync', everyMs: options.syncMs ?? PROVISION_SYNC_MS, work: () => this.sync(), log: options.log });
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now() + offsetMs).toISOString();
  }

  #row(id: string): JobRow | null {
    return (this.#db.prepare('SELECT * FROM workspace_jobs WHERE id = ?').get(id) as unknown as JobRow | undefined) ?? null;
  }

  /** Jobs that have not ended, and creates that ended well and wait for their runner. */
  #live(): JobRow[] {
    return this.#db
      .prepare("SELECT * FROM workspace_jobs WHERE state NOT IN ('done', 'failed') OR (state = 'done' AND type = 'create' AND ready_at IS NULL) ORDER BY created_at, rowid")
      .all() as unknown as JobRow[];
  }

  // --- the provisioners' tokens ----------------------------------------------------------------

  /** The machine a provisioner's token belongs to, or null. Compared by hash, in constant time, against every machine. */
  machineFor(token: string): string | null {
    if (!PROVISIONER_TOKEN_PATTERN.test(token)) return null;
    const hash = Buffer.from(hashSecret(token), 'hex');
    let found: string | null = null;
    for (const row of this.#db.prepare('SELECT machine, token_hash FROM provisioners').all() as { machine: string; token_hash: string }[]) {
      const stored = Buffer.from(row.token_hash, 'hex');
      const same = stored.length === hash.length && timingSafeEqual(stored, hash);
      if (same && found === null) found = row.machine;
    }
    return found;
  }

  /** Whether `token` is still the machine's: a new one from the admin CLI ends the stream of the old. */
  tokenStillValid(machine: string, token: string): boolean {
    return this.machineFor(token) === machine;
  }

  // --- the stream (GET /api/provisioner/jobs) -----------------------------------------------

  /**
   * A provisioner connected. A newer stream of the same machine replaces an older one. The jobs that
   * are queued, sent or held come first, oldest first, each with a new token; never one that
   * is accepted, whose script runs with the token it was given (a retry that waits its 60 seconds
   * comes when they are over), nor one of a workspace held while its archive is written or read (it
   * goes when the hold ends, as #dispatch sends it), nor one that is another machine's (#machineOf).
   * Returns the disconnect function.
   */
  connect(machine: string, connection: Connection): () => void {
    const previous = this.#connections.get(machine);
    this.#connections.delete(machine);
    this.#connections.set(machine, connection);
    this.#paused.delete(machine);
    previous?.close();
    this.#options.log(`provision.connected ${machine}`);
    for (const row of this.#open()) {
      if (row.state === 'accepted' || !this.#due(row) || this.#machineOf(row) !== machine) continue;
      // This connection is the one it waited for: held, it goes to it when the hold ends.
      this.#unanswered.delete(row.id);
      if (this.#held(row)) continue;
      this.#write(row.id, machine, connection);
    }
    this.#schedule();
    return () => {
      if (this.#connections.get(machine) !== connection) return;
      this.#connections.delete(machine);
      this.#options.log(`provision.disconnected ${machine}`);
    };
  }

  /** Whether the provisioner of `machine` holds its job stream to this process now. */
  connectedTo(machine: string): boolean {
    return this.#connections.has(machine);
  }

  /**
   * Why a stop of the workspace of `handle` would not be taken now, or null: the provisioner of its
   * machine does not hold its job stream, or said since its connection that it holds a start or a stop
   * for its pause, and nothing else of a start or a stop since (an acceptance, or an end).
   */
  noStopOf(handle: string): string | null {
    const machine = this.#machineOf({ handle, type: 'stop', machine: null });
    if (machine === null) return this.#connections.size === 0 ? 'no provisioner is connected' : "its machine's provisioner is not connected";
    return this.#paused.has(machine) ? 'the provisioner holds what it is given for its pause' : null;
  }

  /**
   * The connected machine that `job` goes to, or null while there is none: the home of its workspace,
   * and, for a workspace that has none yet, the machine with most room. A create that a machine had no
   * room for goes to one that was not asked yet.
   */
  #machineOf(job: Pick<JobRow, 'handle' | 'type' | 'machine'> & { id?: string }): string | null {
    const home = this.#machines.home(job, new Set(this.#connections.keys()));
    if (home !== null) return this.#connections.has(home) ? home : null;
    const asked = job.id === undefined ? undefined : this.#hadNoRoom.get(job.id);
    const candidates = [...this.#connections.keys()].filter((machine) => !asked?.has(machine));
    if (job.type !== 'create' || candidates.length < 2) return candidates[0] ?? null;
    const given = this.#open().filter((row) => row.type === 'create' && row.state !== 'queued');
    return this.#machines.roomiest(candidates, (machine) => given.filter((row) => row.machine === machine && !this.#machines.lists(machine, row.handle)).length);
  }

  #open(): JobRow[] {
    return this.#db.prepare("SELECT * FROM workspace_jobs WHERE state NOT IN ('done', 'failed') ORDER BY created_at, rowid").all() as unknown as JobRow[];
  }

  /** Whether a job that has not ended may be written now: a retry only after its wait. */
  #due(row: JobRow): boolean {
    return !(row.state === 'queued' && row.held_until !== null && Date.parse(row.held_until) > this.#now());
  }

  /** Whether the workspace of `row` is held while its archive is written or read: its job waits, logged once. */
  #held(row: JobRow): boolean {
    const held = this.#options.held?.(this.#userOf(row)) ?? null;
    if (held === null) {
      this.#heldLogged.delete(row.id);
      return false;
    }
    if (!this.#heldLogged.has(row.id)) this.#options.log(`provision.held ${row.id} ${row.type} @${row.handle}: ${held}; it goes when the hold ends`);
    this.#heldLogged.add(row.id);
    return true;
  }

  /** Writes queued jobs that are due, each to the provisioner of its machine (#machineOf); the others wait. */
  #dispatch(): void {
    if (this.#connections.size === 0) return;
    for (const row of this.#open()) {
      if (row.state !== 'queued' || !this.#due(row) || this.#unanswered.has(row.id) || this.#held(row)) continue;
      const machine = this.#machineOf(row);
      if (machine !== null) this.#write(row.id, machine, this.#connections.get(machine)!);
    }
  }

  /**
   * Writes one job to a stream: a `create` gets a new workspace token at this moment, which
   * replaces the account's earlier one, and only its hash is kept. The job is `sent`.
   */
  #write(id: string, machine: string, connection: Connection): void {
    const job = transaction(this.#db, (): WireJob | 'gone' | 'unmanaged' | null => {
      const row = this.#row(id);
      if (!row || ENDED.has(row.state)) return null;
      let wire: WireJob;
      let tokenHash: string | null = null;
      if (row.type === 'create') {
        const account = this.#options.accounts.byHandle(row.handle);
        if (!account) return 'gone';
        // Nothing makes a workspace for an account that is not managed now.
        if (account.workspaceMode !== 'provisioned') return 'unmanaged';
        const token = this.#options.accounts.createWorkspaceToken(account.id);
        tokenHash = hashSecret(token);
        wire = { id: row.id, type: 'create', handle: row.handle, token };
      } else {
        // A start or a stop of an account that is gone has nothing to act on.
        if (isSleepJob(row.type) && !this.#options.accounts.byHandle(row.handle)) return 'gone';
        wire = { id: row.id, type: row.type as 'remove' | 'start' | 'stop', handle: row.handle };
      }
      this.#db
        .prepare("UPDATE workspace_jobs SET state = 'sent', updated_at = ?, machine = ?, held_until = NULL, token_hash = COALESCE(?, token_hash) WHERE id = ?")
        .run(this.#iso(), machine, tokenHash, id);
      return wire;
    });
    if (job === 'gone') {
      // The account is gone (deleted since): nothing to make.
      this.#fail(id, 'invalid_job', 'the account no longer exists');
      return;
    }
    if (job === 'unmanaged') {
      this.#fail(id, 'not_needed', 'the account is not managed (its board is on the hub, or it has a workspace of its own)');
      return;
    }
    if (!job) return;
    this.#options.log(`provision.sent ${job.id} ${job.type} @${job.handle} to ${machine}`);
    this.#changed(job.handle);
    connection.send(job);
  }

  // --- what the provisioner reports (POST /api/provisioner/jobs/:id/events) -----------------

  /**
   * A provisioner's report about a job. `unknown_job` for an id that names no job of this
   * machine's; `job_ended` for one that is done or failed. A job becomes `accepted` only by the report
   * `accepted`, and a create's only with its current token (`stale_token` otherwise), so that no
   * script starts with a token replaced meanwhile. Before that, only `held` and a failure are taken
   * (a refusal comes without accepting); the other steps and a good end are `not_accepted`. A job
   * whose script runs never becomes held again (`already_accepted`): a held job is written again,
   * with a new token, at the next connection. A second `accepted` changes nothing.
   */
  report(machine: string, id: string, report: JobReport): ReportAnswer {
    // A provisioner that accepts a job, or tells the end of a start or a stop, also
    // of one the hub ended meanwhile (it resumed, and refused the held stop at its place), is not
    // holding what it is given for its pause any more.
    if (report.kind === 'step' && report.step === 'accepted') this.#paused.delete(machine);
    if (report.kind === 'done' && JOB_ID_PATTERN.test(id)) {
      const told = this.#row(id);
      if (told && told.machine === machine && isSleepJob(told.type)) this.#paused.delete(machine);
    }
    const result = transaction(this.#db, (): { answer: ReportAnswer; row?: JobRow; line?: string } => {
      const row = JOB_ID_PATTERN.test(id) ? this.#row(id) : null;
      if (!row || row.machine !== machine) return { answer: 'unknown_job' };
      if (ENDED.has(row.state)) return { answer: 'job_ended' };
      const accepted = row.state === 'accepted';
      const now = this.#iso();
      switch (report.kind) {
        case 'step': {
          if (report.step === 'accepted') {
            if (!tokenNamed(row, report.token)) return { answer: 'stale_token' };
            // Said again after a lost answer: the job, its step and the time it was accepted stay.
            if (accepted) return { answer: 'ok', row };
            this.#db.prepare("UPDATE workspace_jobs SET state = 'accepted', step = 'accepted', held_until = NULL, updated_at = ? WHERE id = ?").run(now, id);
            return { answer: 'ok', row, line: `provision.accepted ${id} ${row.type} @${row.handle}` };
          }
          if (!accepted) return { answer: 'not_accepted' };
          this.#db.prepare('UPDATE workspace_jobs SET step = ? WHERE id = ?').run(report.step, id);
          return { answer: 'ok', row, line: `provision.step ${id} ${row.type} @${row.handle} ${report.step}` };
        }
        case 'held':
          if (accepted) return { answer: 'already_accepted' };
          this.#db.prepare("UPDATE workspace_jobs SET state = 'held', held_until = ?, updated_at = ? WHERE id = ?").run(report.until, now, id);
          return { answer: 'ok', row, line: `provision.held ${id} ${row.type} @${row.handle} until ${report.until ?? 'released'}` };
        case 'done':
          // A failure is #fail's, after this transaction; a good end only comes after `accepted`.
          if (!report.ok) return { answer: 'ok', row };
          if (!accepted) return { answer: 'not_accepted' };
          this.#db
            .prepare("UPDATE workspace_jobs SET state = 'done', code = NULL, message = ?, image = ?, held_until = NULL, updated_at = ? WHERE id = ?")
            .run(report.message, report.image, now, id);
          return { answer: 'ok', row, line: `provision.done ${id} ${row.type} @${row.handle} ok` };
      }
    });
    const { row } = result;
    if (result.answer !== 'ok' || !row) return result.answer;
    // A late answer to a job that waited for the next connection: it is answered now.
    this.#unanswered.delete(id);
    // A start or a stop held until released is held for the provisioner's pause.
    if (report.kind === 'held' && isSleepJob(row.type) && report.until === null) this.#paused.add(machine);
    if (report.kind === 'done' && !report.ok) {
      this.#fail(id, report.code ?? 'docker_error', report.message, report.image);
      return 'ok';
    }
    if (result.line) this.#options.log(result.line);
    if (report.kind === 'done' && row.type === 'create') {
      // The administrator's mark that the workspace runs with separate users, set by the hub
      // as scripts/add-workspace does by hand; then the hub waits for the runner.
      const user = this.#userOf(row);
      this.#options.mark(user);
      if (this.#options.online(user)) this.#ready(id);
    }
    this.#changed(row.handle);
    this.#schedule();
    // What a start or a stop did is the sleeping workspaces' to act on.
    if (report.kind === 'done' && isSleepJob(row.type)) this.#options.sleepJobEnded?.(this.#userOf(row), this.#row(id) ?? row, true, null);
    // A removal that ended well.
    if (report.kind === 'done' && row.type === 'remove') this.#options.removeEnded?.(this.#row(id) ?? row, true, null);
    return 'ok';
  }

  /**
   * A job failed: with a code tried again, a create that failed for the first time is queued once more
   * after 60 seconds; one its machine had no room for goes to a machine that was not asked yet, while
   * one is connected; otherwise it fails for good, the token it made is revoked, and the
   * administrators are told. The provisioner's message is for the administrators only.
   */
  #fail(id: string, code: string, message: string, image: string | null = null): void {
    const now = this.#iso();
    const outcome = transaction(this.#db, (): 'again' | 'elsewhere' | 'failed' | null => {
      const row = this.#row(id);
      if (!row || row.state === 'failed' || (row.state === 'done' && (row.type !== 'create' || row.ready_at !== null))) return null;
      // A create is queued again only for an account that is managed at this moment; any other fails
      // for good here.
      const managed = this.#options.accounts.byHandle(row.handle)?.workspaceMode === 'provisioned';
      if (row.type === 'create' && NO_ROOM.has(code) && managed && this.#roomElsewhere(row)) {
        this.#db
          .prepare("UPDATE workspace_jobs SET state = 'queued', machine = NULL, code = ?, message = ?, step = NULL, held_until = NULL, updated_at = ? WHERE id = ?")
          .run(code, message, now, id);
        return 'elsewhere';
      }
      if (row.type === 'create' && TRIED_AGAIN.has(code) && row.attempts === 0 && managed) {
        try {
          this.#db
            .prepare(
              "UPDATE workspace_jobs SET state = 'queued', attempts = 1, code = ?, message = ?, image = COALESCE(?, image), step = NULL, held_until = ?, updated_at = ? WHERE id = ?",
            )
            .run(code, message, image, this.#iso(this.#times.retryMs), now, id);
          return 'again';
        } catch (error) {
          // Another job of the handle opened meanwhile: this one ends here.
          if (!/UNIQUE/.test((error as Error).message)) throw error;
        }
      }
      this.#db
        .prepare("UPDATE workspace_jobs SET state = 'failed', attempts = attempts + 1, code = ?, message = ?, image = COALESCE(?, image), held_until = NULL, updated_at = ? WHERE id = ?")
        .run(code, message, image, now, id);
      if (row.type === 'create' && row.token_hash !== null) this.#options.accounts.revokeWorkspaceTokenIf(this.#userOf(row), row.token_hash);
      return 'failed';
    });
    if (outcome === null) return;
    this.#unanswered.delete(id);
    const row = this.#row(id)!;
    const user = this.#userOf(row);
    this.#options.log(`provision.failed ${id} ${row.type} @${row.handle} ${code}${{ again: ', tried again in a moment', elsewhere: ', tried on another machine', failed: ', for good' }[outcome]}`);
    if (outcome === 'failed') this.#hadNoRoom.delete(id);
    if (outcome === 'failed' && row.type === 'create') this.#options.notify(workspaceFailedNotice(this.#options.appName, row.handle, code, message));
    // A requested workspace that failed for good leaves no account in a mode it
    // cannot leave: it is a board on the hub again, and its place is free.
    const ended = outcome === 'failed' && row.type === 'create' ? this.#options.accounts.endManagedRequest(user) : null;
    if (ended) {
      this.#options.log(`provision.request-ended @${row.handle}: its create failed for good`);
      this.#options.requestEnded?.(user, 'failed', ended);
    }
    this.#changed(row.handle);
    if (outcome === 'failed' && row.type === 'create') this.#options.failedChanged?.(user);
    if (outcome === 'elsewhere') this.#dispatch();
    this.#schedule();
    if (isSleepJob(row.type)) this.#options.sleepJobEnded?.(user, row, false, code);
    // A removal the provisioner did not do (`invalid_job` while its removals are off).
    if (row.type === 'remove') this.#options.removeEnded?.(row, false, code);
  }

  /** Remembers that the machine of this create had no room, and says whether a connected one is left to ask. */
  #roomElsewhere(row: JobRow): boolean {
    if (row.machine === null) return false;
    const asked = this.#hadNoRoom.get(row.id) ?? new Set<string>();
    this.#hadNoRoom.set(row.id, asked.add(row.machine));
    const next = this.#machineOf({ ...row, machine: null });
    return next !== null && !asked.has(next);
  }

  /** The workspace is there: its runner connected after a create. */
  #ready(id: string): void {
    const row = this.#row(id);
    if (!row || row.ready_at !== null) return;
    if (this.#db.prepare('UPDATE workspace_jobs SET ready_at = ? WHERE id = ? AND ready_at IS NULL').run(this.#iso(), id).changes === 0) return;
    this.#options.log(`provision.ready ${id} @${row.handle}`);
    const user = this.#userOf(row);
    // A request is over once its workspace is there.
    this.#options.accounts.fulfilManagedRequest(user);
    // A later try that succeeded after one failed for good: the person is told. So is one
    // whose workspace took longer than the 2 minutes after which its page says "we'll e-mail you
    // when it's ready".
    const creates = createsOf(this.#db, this.#options.accounts, user);
    const earlier = creates.some((job) => job.id !== id && job.state === 'failed' && job.ready_at === null);
    const slow = creates.length > 0 && Date.parse(this.#iso()) - Date.parse(creates[0]!.created_at) >= SLOW_READY_MS;
    if ((earlier || slow) && row.state === 'done') this.#options.notify(workspaceReadyNotice(this.#options.appName, row.handle, this.#options.publicOrigin));
    this.#changed(row.handle);
    if (earlier) this.#options.failedChanged?.(user);
    this.#schedule();
  }

  /**
   * The account's runner connected. After a create that ended well, the workspace is
   * ready; after one that failed for good, it was made by hand, and is ready too.
   */
  runnerConnected(user: string): void {
    const latest = createsOf(this.#db, this.#options.accounts, user).at(-1);
    if (latest && latest.ready_at === null && (latest.state === 'done' || latest.state === 'failed')) this.#ready(latest.id);
  }

  /** The inventory a provisioner reported, checked already. */
  inventory(machine: string, inventory: ProvisionerInventory): void {
    this.#machines.report(machine, inventory, this.#iso());
    this.#options.inventoryArrived?.(machine, inventory);
  }

  /** Every machine's last inventory, with when it came. */
  inventories(): ReturnType<Machines['inventories']> {
    return this.#machines.inventories();
  }

  /** Whether the hub had the workspace of `handle` made on `machine`. */
  madeOn(machine: string, handle: string): boolean {
    return this.#machines.madeOn(machine, handle);
  }

  // --- start and stop of workspaces that sleep -----------------------------------------------

  /** One job as stored, or null. */
  job(id: string): JobRow | null {
    return JOB_ID_PATTERN.test(id) ? this.#row(id) : null;
  }

  /**
   * Queues a `start` or a `stop` for `handle`, as a job of the stream without a token, and writes it
   * to a connected provisioner. At most one job per handle is open: when one is, nothing is queued
   * and that one is answered.
   */
  queueSleepJob(handle: string, type: SleepJobType): { ok: true; id: string } | { ok: false; open: JobRow } {
    const now = this.#iso();
    const result = transaction(this.#db, (): { ok: true; id: string } | { ok: false; open: JobRow } => {
      const open = this.#db.prepare("SELECT * FROM workspace_jobs WHERE handle = ? AND state NOT IN ('done', 'failed')").get(handle) as JobRow | undefined;
      if (open) return { ok: false, open };
      const id = newJobId();
      this.#db.prepare('INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES (?, ?, ?, \'queued\', ?, ?)').run(id, handle, type, now, now);
      return { ok: true, id };
    });
    if (!result.ok) return result;
    this.#options.log(`provision.queued ${result.id} ${type} @${handle}`);
    this.#seen.set(result.id, signature(this.#row(result.id)!));
    this.#dispatch();
    this.#schedule();
    return result;
  }

  /**
   * Ends a `start` or `stop` the provisioner has not accepted yet (queued, sent or held) with the
   * hub's code `not_needed`: its `accepted` then gets 409 `job_ended`, so the provisioner never runs
   * it. False when it is accepted already (or ended): then it runs to its end.
   */
  takeBack(id: string): boolean {
    const now = this.#iso();
    const taken = transaction(this.#db, () => {
      const row = this.#row(id);
      if (!row || !isSleepJob(row.type) || !['queued', 'sent', 'held'].includes(row.state)) return null;
      this.#db
        .prepare("UPDATE workspace_jobs SET state = 'failed', code = 'not_needed', message = 'taken back by the hub before the provisioner accepted it', held_until = NULL, updated_at = ? WHERE id = ?")
        .run(now, id);
      return row;
    });
    if (!taken) return false;
    this.#unanswered.delete(id);
    this.#seen.delete(id);
    this.#options.log(`provision.failed ${id} ${taken.type} @${taken.handle} not_needed, taken back`);
    this.#schedule();
    return true;
  }

  // --- removing the workspace of an account that is deleted ---------------------------------

  /**
   * Every job of `handle` that the provisioner has not begun
   * ends (`not_needed`), and, when the server made a workspace for it (`made`), `remove` is queued and
   * goes out. Returns the remove's id (also one queued before), null when nothing is to be removed, or
   * `busy` while a job the provisioner accepted still runs (it ends within its own times; asked again).
   */
  queueRemove(handle: string, made: boolean): string | 'busy' | null {
    const now = this.#iso();
    const result = transaction(this.#db, (): { id: string | 'busy' | null; ended: JobRow[]; queued: boolean } => {
      const open = this.#db.prepare("SELECT * FROM workspace_jobs WHERE handle = ? AND state NOT IN ('done', 'failed') ORDER BY created_at, rowid").all(handle) as unknown as JobRow[];
      const removing = open.find((row) => row.type === 'remove');
      if (removing) return { id: removing.id, ended: [], queued: false };
      if (open.some((row) => row.state === 'accepted')) return { id: 'busy', ended: [], queued: false };
      for (const row of open) {
        this.#db
          .prepare("UPDATE workspace_jobs SET state = 'failed', code = 'not_needed', message = 'the account is being deleted', held_until = NULL, updated_at = ? WHERE id = ?")
          .run(now, row.id);
      }
      if (!made) return { id: null, ended: open, queued: false };
      const id = newJobId();
      this.#db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES (?, ?, 'remove', 'queued', ?, ?)").run(id, handle, now, now);
      return { id, ended: open, queued: true };
    });
    for (const row of result.ended) {
      this.#unanswered.delete(row.id);
      this.#seen.delete(row.id);
      this.#options.log(`provision.failed ${row.id} ${row.type} @${handle} not_needed, the account is being deleted`);
    }
    if (result.queued && typeof result.id === 'string') {
      this.#options.log(`provision.queued ${result.id} remove @${handle}`);
      this.#seen.set(result.id, signature(this.#row(result.id)!));
      this.#dispatch();
    }
    this.#schedule();
    return result.id;
  }

  /** A job of a deleted account that ended is forgotten (its handle stays readable nowhere else). */
  forgetJob(id: string): void {
    this.#db.prepare("DELETE FROM workspace_jobs WHERE id = ? AND state IN ('done', 'failed')").run(id);
    this.#seen.delete(id);
    this.#unanswered.delete(id);
  }

  /**
   * The administrator removed the workspace of a deleted account by hand. A `remove`
   * of it that the provisioner has not begun ends, and every job of the handle that ended is forgotten;
   * one that runs goes on to its end. Only for a handle that has no account.
   */
  endRemove(handle: string): void {
    if (this.#options.accounts.byHandle(handle)) return;
    const now = this.#iso();
    const ended = this.#db
      .prepare("UPDATE workspace_jobs SET state = 'failed', code = 'not_needed', message = 'the administrator removed the workspace', held_until = NULL, updated_at = ? WHERE handle = ? AND type = 'remove' AND state IN ('queued', 'sent', 'held') RETURNING id")
      .all(now, handle) as { id: string }[];
    for (const { id } of ended) this.#options.log(`provision.failed ${id} remove @${handle} not_needed, removed by the administrator`);
    for (const { id } of this.#db.prepare("SELECT id FROM workspace_jobs WHERE handle = ? AND state IN ('done', 'failed')").all(handle) as { id: string }[]) this.forgetJob(id);
    this.#schedule();
  }

  // --- queueing ---------------------------------------------------------------------------

  /** A create was queued for `user` in another transaction (accepting an invitation): it goes out. */
  queued(user: string): void {
    const handle = handleOf(this.#db, user);
    for (const row of this.#open()) if (row.handle === handle) this.#options.log(`provision.queued ${row.id} ${row.type} @${handle}`);
    this.#changed(handle);
    this.#dispatch();
    this.#schedule();
  }

  /** The administrators' retry path: a new create for an account whose last one failed for good. */
  retry(user: string): RetryResult {
    const result = queueRetry(this.#db, this.#options.accounts, user, this.#iso());
    if (result.ok) {
      this.queued(user);
      this.#options.failedChanged?.(user);
    }
    return result;
  }

  /** Where the account's workspace is, or null when it has no create. */
  setup(user: string): WorkspaceSetup | null {
    return workspaceFromJobs(createsOf(this.#db, this.#options.accounts, user), this.#options.appName);
  }

  // --- the times --------------------------------------------------------------------------

  /** When something is due for this job, or null. */
  #deadline(row: JobRow): number | null {
    const at = Date.parse(row.updated_at);
    switch (row.state) {
      case 'queued':
        return row.held_until === null ? null : Date.parse(row.held_until);
      case 'sent':
        return at + this.#times.sentMs;
      case 'accepted':
        return at + this.#times.acceptedMs;
      case 'done':
        return row.type === 'create' && row.ready_at === null ? at + this.#times.connectMs : null;
      default:
        return null;
    }
  }

  /** Does what is due now, then sets the timer to the next. */
  tick(): void {
    if (this.#closed) return;
    const now = this.#now();
    for (const row of this.#live()) {
      const due = this.#deadline(row);
      if (due === null || due > now) continue;
      if (row.state === 'sent') {
        // Not accepted in time; written again at the provisioner's next connection.
        if (this.#db.prepare("UPDATE workspace_jobs SET state = 'queued', updated_at = ? WHERE id = ? AND state = 'sent' AND updated_at = ?").run(this.#iso(), row.id, row.updated_at).changes > 0) {
          this.#unanswered.add(row.id);
          this.#options.log(`provision.unanswered ${row.id} ${row.type} @${row.handle}: queued again for the provisioner's next connection`);
          this.#changed(row.handle);
        }
      } else if (row.state === 'accepted') {
        this.#fail(row.id, 'timeout', `the provisioner reported no end within ${Math.round(this.#times.acceptedMs / 60_000)} minutes after it accepted the job`);
      } else if (row.state === 'done') {
        // The runner may have connected while nobody looked.
        if (this.#options.online(this.#userOf(row))) this.#ready(row.id);
        else this.#fail(row.id, 'no_connect', `the workspace's runner did not connect within ${Math.round(this.#times.connectMs / 60_000)} minutes after it was made`);
      }
    }
    this.#endRequests();
    // A retry whose wait is over goes out.
    this.#dispatch();
    this.#schedule();
  }

  /**
   * A request whose time is over while its create still waits (queued, sent or held: the provisioner
   * has not begun) ends: the create is taken back with the hub's code `expired`,
   * and the account is a board on the hub again. One whose create has begun runs to its end, which
   * comes within the job's own times.
   */
  #endRequests(): void {
    for (const user of this.#options.accounts.endedManagedRequests(this.#now())) {
      const handle = handleOf(this.#db, user);
      // By time only while the create still waits; once the provisioner has
      // accepted it (and while a create that is done waits for its runner) it runs to its own end,
      // which makes the workspace ready (the request is fulfilled) or fails it (the request ends).
      // The request's own create: the newest since the request, on this hub's clock.
      const since = this.#options.accounts.managedRequest(user)?.requestedAt ?? '';
      const latest = this.#db
        .prepare("SELECT * FROM workspace_jobs WHERE handle = ? AND type = 'create' AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .get(handle, since) as JobRow | undefined;
      if (latest && latest.ready_at !== null) {
        this.#options.accounts.fulfilManagedRequest(user);
        continue;
      }
      if (latest && (latest.state === 'accepted' || latest.state === 'done')) continue;
      const open = latest && ['queued', 'sent', 'held'].includes(latest.state) ? latest : undefined;
      if (open) {
        this.#db
          .prepare("UPDATE workspace_jobs SET state = 'failed', code = 'expired', message = 'the request for a managed workspace ended before the workspace could be made', held_until = NULL, updated_at = ? WHERE id = ? AND state IN ('queued', 'sent', 'held')")
          .run(this.#iso(), open.id);
        if (open.token_hash !== null) this.#options.accounts.revokeWorkspaceTokenIf(user, open.token_hash);
        this.#unanswered.delete(open.id);
        this.#seen.delete(open.id);
        this.#options.log(`provision.failed ${open.id} create @${handle} expired, taken back`);
      }
      const ended = this.#options.accounts.endManagedRequest(user);
      if (ended) {
        this.#options.log(`provision.request-ended @${handle}: its time was over`);
        this.#options.requestEnded?.(user, 'expired', ended);
        this.#changed(handle);
      }
    }
  }

  /**
   * A person's request for a managed workspace, while a place is left: the
   * account becomes managed and its create is queued in one step, and the request ends by itself
   * after MANAGED_REQUEST_TTL_MS if its create still waits then.
   */
  request(user: string, total: number): ReturnType<AccountStore['requestManagedWorkspace']> {
    const result = this.#options.accounts.requestManagedWorkspace(user, { total, queue: insertCreateJob, ttlMs: MANAGED_REQUEST_TTL_MS, now: this.#now() });
    if (result.ok) this.queued(user);
    return result;
  }

  #schedule(): void {
    if (this.#closed) return;
    clearTimeout(this.#timer);
    let next: number | null = null;
    for (const row of this.#live()) {
      const due = this.#deadline(row);
      if (due !== null && (next === null || due < next)) next = due;
    }
    // The next request that ends.
    const ends = this.#options.accounts.nextManagedRequestEnd(this.#now());
    if (ends !== null && (next === null || Date.parse(ends) < next)) next = Date.parse(ends);
    this.#timer = undefined;
    if (next === null) return;
    // At most a day at a time: a timer cannot wait longer than about 24.8 days.
    this.#timer = setTimeout(() => this.tick(), Math.min(Math.max(next - this.#now(), 0), 24 * 60 * 60 * 1000));
    this.#timer.unref();
  }

  /**
   * Looks for what the admin CLI changed from its own process (`provision` queues a job,
   * `forget-inventory` ends the waiting for a machine), sends the events for it, and does what is due.
   */
  sync(): void {
    if (this.#closed) return;
    this.#machines.dropForgotten();
    const live = this.#live();
    const ids = new Set<string>();
    for (const row of live) {
      ids.add(row.id);
      const known = this.#seen.get(row.id);
      if (known === signature(row)) continue;
      if (known === undefined && row.state === 'queued') this.#options.log(`provision.queued ${row.id} ${row.type} @${row.handle}`);
      this.#seen.set(row.id, signature(row));
      this.#options.changed(this.#userOf(row));
    }
    for (const known of [this.#seen, this.#hadNoRoom]) for (const id of known.keys()) if (!ids.has(id)) known.delete(id);
    this.tick();
  }

  /** Tells the pages that the account's workspace may be somewhere else, and remembers what it told. */
  #changed(handle: string): void {
    for (const row of this.#live()) if (row.handle === handle) this.#seen.set(row.id, signature(row));
    this.#options.changed(idOf(this.#db, handle));
  }

  /** The account a job is for: a job names its workspace, by the handle the provisioner's machine knows. NOBODY once it is deleted. */
  #userOf(row: Pick<JobRow, 'handle'>): string {
    return idOf(this.#db, row.handle);
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#rounds.close();
    for (const connection of [...this.#connections.values()]) connection.close();
    this.#connections.clear();
  }
}

/**
 * Whether an `accepted` names the job's current token: for a create, the first 16
 * hexadecimal characters of the SHA-256 of the token it was last written with; a removal has none,
 * and its `accepted` names none.
 */
function tokenNamed(row: JobRow, named: string | null): boolean {
  if (row.type !== 'create') return named === null;
  if (named === null || row.token_hash === null) return false;
  const expected = Buffer.from(row.token_hash.slice(0, TOKEN_PREFIX_LENGTH), 'utf8');
  const given = Buffer.from(named.toLowerCase(), 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The two kinds of job of workspaces that sleep. */
function isSleepJob(type: string): type is SleepJobType {
  return type === 'start' || type === 'stop';
}

function signature(row: JobRow): string {
  return `${row.state}|${row.step ?? ''}|${row.updated_at}|${row.ready_at ?? ''}|${row.attempts}`;
}
