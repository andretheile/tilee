// Workspaces that sleep: a workspace's container stops while nothing needs
// it, and starts again when something does. The hub keeps one of four states per workspace, in
// hub.sqlite (`workspace_sleep`):
//
//   awake           its container runs; its runner is connected (or the hub has no reason to think otherwise)
//   falling_asleep  the runner was asked to get ready (trigger `sleep`), and after its yes the
//                   provisioner's `stop` is queued or under way (taken back when the provisioner has
//                   not accepted it within 90 seconds)
//   asleep          the container is stopped; a wake that failed is kept with it (`failed`) until the next
//   waking          the provisioner's `start` is queued or under way, or the runner is awaited
//
// A workspace whose runner connects is awake, whatever the hub believed, and the
// provisioner's inventory corrects the hub at every connection. Nothing here stops a workspace in
// which something runs: the conditions for falling asleep are looked at before the runner is asked,
// again right before `stop` is queued, and the runner itself answers no while it is in the middle of
// something. Whatever is asked for while a workspace sleeps or falls asleep waits for its runner, at
// most 60 seconds (`awake`), and is then carried out by the route that asked; that route answers
// `workspace_offline` only when the wake failed or the server has no sleeping. A caller that must
// answer sooner (an app's message, mcp-tools.ts) waits less, and the wake goes on without it. A chat run, a
// routine's run and a job's start that wait are kept in the database already; a request that waits
// is held in memory (`#waiters`), and a restart of the hub ends it with its connection, as every
// request.
//
// A tile's refresh window (rules/refresh-window.ts) wakes a sleeping workspace when it opens and keeps
// it awake while it is open, until the script ends it for the day; SLEEP_REFRESH_EVERY, which holds
// for a refresh with `whileAsleep`, does not hold for it. The workspace stays awake rather than
// sleeping between the window's runs: at intervals of 5 to 15 minutes a wake per run would cost a
// start and a stop each time, more than the provisioner allows in an hour (STOPS_PER_HOUR).
//
// Sleeping needs the provisioner: without PROVISIONER_SOCKET, with SLEEP_AFTER=0, or
// while the provisioner does not say in its inventory that it starts and stops a workspace
// (`sleep`, its PROVISION_SLEEP and the workspace being its own or allowed), nothing here acts and
// the workspace's container runs all the time.

import type { DatabaseSync } from 'node:sqlite';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { handleOf, idOf, NOBODY } from './account-ids.ts';
import { busyRound, type InProgress } from './busy.ts';
import type { ProvisionerInventory } from './machines.ts';
import { cleanJobMessage, type JobRow, type ProvisionHub } from './provisioning.ts';
import type { RefreshWakes } from './refresh-wakes.ts';
import { repeat, type Repeated } from './repeat.ts';
import type { TriggerHub } from './triggers.ts';
import type { Notice } from './mail.ts';
import type { SleepState, WorkspaceSleep } from './shared/types.ts';
import { heldNow, holdReason } from './workspace-hold.ts';

export type { SleepState } from './shared/types.ts';

/** Why a workspace woke: what was asked for, or what was due. Kept with its state and in `workspace_wakes`. */
type WakeReason =
  | 'page'
  | 'chat'
  | 'job'
  | 'upload'
  | 'sign-in'
  | 'sign-out'
  | 'connect'
  | 'check'
  | 'take'
  // What a source published waits for the workspace; a quiet wake.
  | 'publish'
  | 'restore'
  | 'edit'
  | 'refresh'
  | 'secret'
  | 'database'
  | 'notes'
  | 'query'
  | 'viewer'
  | 'routine'
  | 'scheduled-refresh'
  | 'retry'
  | 'setting'
  | 'admin'
  | 'project';

/**
 * Wakes after which the workspace sleeps again as soon as nothing runs: its idle time goes on from
 * before the wake. A source's publish wakes it so too: it makes
 * no room on a full server, and its failure is not the account's.
 */
const QUIET_WAKES: ReadonlySet<WakeReason> = new Set(['viewer', 'scheduled-refresh', 'publish']);

export interface SleepTimes {
  /** SLEEP_AFTER: 0 switches sleeping off. */
  afterMs: number;
  /** SLEEP_REFRESH_EVERY. */
  refreshEveryMs: number;
  /** How long what was asked for waits, and how long a wake waits for the runner. */
  wakeMs: number;
  /** How often the conditions for falling asleep and what is due are looked at; 0 starts no timer (tests call tick()). */
  tickMs: number;
  /** After the runner said no, or a stop failed: asked again after this long. */
  retryMs: number;
  /** The provisioner's two minutes, kept by the hub too: a runner connected for less is not asked to sleep. */
  youngMs: number;
  /** At most one wake in this time for viewers who are not the account, per workspace. */
  viewerEveryMs: number;
  /** A wake for the publishes of the account's sources, per workspace. */
  publishEveryMs?: number;
  /**
   * A stop the provisioner has not accepted this long after the runner's yes is taken back,
   * well within the runner's own two minutes (SLEEP_READY_MS), after which it takes its schedules up again.
   */
  stopAcceptMs: number;
}

const SLEEP_TIMES: Omit<SleepTimes, 'afterMs' | 'refreshEveryMs'> = {
  wakeMs: 60_000,
  tickMs: 15_000,
  retryMs: 5 * 60_000,
  youngMs: 2 * 60_000,
  viewerEveryMs: 10 * 60_000,
  stopAcceptMs: 90_000,
};

/** What a runner said, as the hub shows and logs it: nothing a terminal would act on, at most this long. */
const RUNNER_TEXT_MAX = 200;
const runnerText = (text: string): string => [...cleanJobMessage(text)].slice(0, RUNNER_TEXT_MAX).join('');

/**
 * Whose wake failed: a viewer's, a scheduled refresh's, or the account's own (everything
 * else). A source's publish fails as a viewer's does: it holds nothing back.
 */
type FailedKind = 'viewer' | 'refresh' | 'account';
const failedKind = (reason: WakeReason | null): FailedKind => (reason === 'viewer' || reason === 'publish' ? 'viewer' : reason === 'scheduled-refresh' ? 'refresh' : 'account');

/** What the admin CLI asked (`asked`): `sleep-anyway` is `hub admin sleep <handle> --anyway`. */
type AdminAsk = 'sleep' | 'sleep-anyway' | 'wake';
const asksSleep = (asked: string | null): boolean => asked === 'sleep' || asked === 'sleep-anyway';

/** A workspace falls asleep only when nothing is due within this time. */
const DUE_SOON_MS = 5 * 60_000;
/** A routine wakes its workspace this long before its time. */
const ROUTINE_EARLY_MS = 60_000;
/** At most this many stops of one workspace in an hour, as the provisioner counts them, kept by the hub too. */
const STOPS_PER_HOUR = 6;
/** A state the provisioner's inventory may correct only when it is older than this (an inventory made while a job ran comes late). */
const SETTLED_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** After so many accounts a round lets the hub's other work run. */
const ROUND_SLICE = 50;

interface Row {
  user_id: string;
  state: SleepState;
  since: string;
  woke_for: string | null;
  woke_at: string | null;
  failed: 'start' | 'full' | null;
  job: string | null;
  wake_started: string | null;
  page_closed_at: string | null;
  viewer_wake_at: string | null;
  /** The last wake for a source's publish. */
  publish_wake_at?: string | null;
  allowed: number;
  asked: string | null;
  asked_at: string | null;
  answer: string | null;
  /** When the administrators were mailed about a failed wake; cleared when its runner connects. */
  mailed_at: string | null;
}

interface Waiter {
  resolve(awake: boolean): void;
  timer: NodeJS.Timeout;
}

interface SleepHubOptions {
  db: DatabaseSync;
  dataDir: string;
  triggers: TriggerHub;
  provisioning: ProvisionHub | null;
  times: Partial<SleepTimes> & Pick<SleepTimes, 'afterMs' | 'refreshEveryMs'>;
  /** What only the running hub knows is in progress (busy.ts): sign-ins, connections, takes. */
  inProgress(): InProgress[];
  /** Whether a check of an agent is going: something runs. */
  checking(user: string): boolean;
  /** When the accounts' refresh scripts need their workspaces (refresh-wakes.ts). */
  refreshWakes: Pick<RefreshWakes, 'next' | 'openWindow' | 'forget'>;
  /** The workspace is awake again: what waited goes (chat.ts dispatches its queued runs). */
  awakeAgain(user: string): void;
  /** Its state changed: the `workspace` event. */
  publish(user: string): void;
  /** Tells the administrators of a wake that failed (mail.ts), as a failed create of a workspace is told. */
  notify(notice: Notice): void;
  /** The notice of a failed wake. */
  wakeFailedNotice(handle: string, code: string, message: string): Notice;
  log(line: string): void;
  now?: () => number;
}

/** What `hub admin workspaces` prints of one workspace. */
interface SleepListing {
  handle: string;
  state: SleepState;
  since: string;
  wokeFor: string | null;
  wokeAt: string | null;
  failed: string | null;
  wakesToday: number;
  allowed: boolean;
}

/** `hub admin workspaces`, from the database alone (the admin CLI's own process). */
export function sleepListing(db: DatabaseSync, now: number): SleepListing[] {
  const rows = db.prepare('SELECT s.*, u.handle FROM workspace_sleep s JOIN users u ON u.id = s.user_id ORDER BY u.handle').all() as unknown as (Row & { handle: string })[];
  const since = new Date(now - DAY_MS).toISOString();
  const count = db.prepare('SELECT COUNT(*) AS n FROM workspace_wakes WHERE user_id = ? AND at > ?');
  return rows.map((row) => ({
    handle: row.handle,
    state: row.state,
    since: row.since,
    wokeFor: row.woke_for,
    wokeAt: row.woke_at,
    failed: row.failed,
    wakesToday: (count.get(row.user_id, since) as { n: number }).n,
    allowed: row.allowed === 1,
  }));
}

/** `hub admin sleep` and `wake`: written for the running hub, which looks every few seconds (tick). */
export function askSleep(db: DatabaseSync, user: string, asked: AdminAsk, now: number): void {
  const at = new Date(now).toISOString();
  db.prepare(
    `INSERT INTO workspace_sleep (user_id, state, since, asked, asked_at, answer) VALUES (?, 'awake', ?, ?, ?, NULL)
     ON CONFLICT (user_id) DO UPDATE SET asked = excluded.asked, asked_at = excluded.asked_at, answer = NULL`,
  ).run(user, at, asked, at);
}

/** What the running hub answered the admin CLI's `sleep` or `wake`, once it has; the state as it is now. */
export function askedAnswer(db: DatabaseSync, user: string): { state: SleepState | null; asked: string | null; answer: string | null } {
  const row = db.prepare('SELECT state, asked, answer FROM workspace_sleep WHERE user_id = ?').get(user) as { state: SleepState; asked: string | null; answer: string | null } | undefined;
  return { state: row?.state ?? null, asked: row?.asked ?? null, answer: row?.answer ?? null };
}

export class SleepHub {
  readonly #db: DatabaseSync;
  readonly #options: SleepHubOptions;
  readonly #times: SleepTimes;
  readonly #now: () => number;
  /** Open board streams of a session of the account, or of one acting for it. */
  readonly #pages = new Map<string, number>();
  /** Since when the conditions for falling asleep have held without a break; it goes on while a workspace sleeps. */
  readonly #idleSince = new Map<string, number>();
  /** When each runner last connected: the hub asks none that connected less than two minutes ago. */
  readonly #connectedAt = new Map<string, number>();
  /** Requests that wait for a workspace to be awake. */
  readonly #waiters = new Map<string, Set<Waiter>>();
  /** The trigger `sleep` on its way, and what it is for. */
  readonly #asking = new Map<string, { id: string; why: 'idle' | 'budget' | 'admin' }>();
  /** Not asked to sleep again before this time: its runner said no, or its stop failed. */
  readonly #notBefore = new Map<string, number>();
  /** Woken as soon as its stop has ended: something needed it while the stop was under way. */
  readonly #wakeAfter = new Map<string, WakeReason>();
  /** A workspace put to sleep to make room, and the one waiting for that room. */
  readonly #making = new Map<string, string>();
  /** The 60 seconds of a wake, per workspace. */
  readonly #deadlines = new Map<string, NodeJS.Timeout>();
  /** The 90 seconds a stop has, after the runner's yes, to be accepted by the provisioner. */
  readonly #stopDeadlines = new Map<string, NodeJS.Timeout>();
  /**
   * A wake asked for while the provisioner does not start this workspace (it may no longer
   * sleep, or is not in its inventory): what it was for, and its 60 seconds, after which it failed.
   */
  readonly #unstartable = new Map<string, { reason: WakeReason; timer: NodeJS.Timeout }>();
  /** The provisioners' last word on each workspace: whether they start and stop it, whether it runs, and when they said so. */
  readonly #inventory = new Map<string, { machine: string; sleep: boolean; running: boolean; at: number }>();
  /**
   * When a wake of the workspace last failed, and of which kind: a viewer's, a scheduled
   * refresh's (both quiet, leaving no `failed` behind) or the account's own. The 5 minutes after it hold
   * back only a try of the same kind (`#failedLately`). In memory; after a restart a kept `failed`
   * stands for the account's own.
   */
  readonly #failedAt = new Map<string, { at: number; tried: number; kind: FailedKind }>();
  /** Since when a workspace slept before a quiet wake of it began, for a quiet failure to keep. */
  readonly #sleptSince = new Map<string, string>();
  readonly #rounds: Repeated;
  #closed = false;

  constructor(options: SleepHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#times = { ...SLEEP_TIMES, ...options.times };
    const start = this.#now();
    // What the provisioners said before the restart holds until they say it again, within seconds.
    for (const { machine, reportedAt, inventory } of options.provisioning?.inventories() ?? []) this.#remember(machine, inventory, Date.parse(reportedAt));
    // Before it listens to anyone, the hub takes back every stop not accepted yet: the yes
    // it was queued for may have run out while the hub was down.
    this.#takeBackStops();
    for (const row of this.#rows()) {
      this.#idleSince.set(row.user_id, start);
      this.#resume(row);
    }
    this.#rounds = repeat({ name: 'sleep.round', everyMs: this.#times.tickMs, work: () => this.#round(), log: options.log });
  }

  /**
   * At the start, every `stop` that is queued, sent or held ends at the hub (`not_needed`), so
   * that a provisioner that connects before the first round gets 409 for its acceptance; its workspace
   * is awake, and asked again as for a stop not accepted in time (not for 5 minutes).
   */
  #takeBackStops(): void {
    const provisioning = this.#options.provisioning;
    if (!provisioning) return;
    const stops = this.#db.prepare("SELECT id, handle FROM workspace_jobs WHERE type = 'stop' AND state IN ('queued', 'sent', 'held')").all() as { id: string; handle: string }[];
    for (const stop of stops) {
      if (!provisioning.takeBack(stop.id)) continue;
      this.#options.log(`sleep.stop-taken-back @${stop.handle}: the hub restarted before the provisioner accepted it`);
      const user = idOf(this.#db, stop.handle);
      const row = this.#row(user);
      if (row.state !== 'falling_asleep' || row.job !== stop.id) continue;
      this.#notBefore.set(user, this.#now() + this.#times.retryMs);
      this.#set(user, 'awake', { job: null });
      if (asksSleep(row.asked) && !row.answer) this.#answerAdmin(user, 'not asleep: the hub restarted before the provisioner accepted its stop');
    }
  }

  // --- reading --------------------------------------------------------------------------------

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  #rows(): Row[] {
    return this.#db.prepare('SELECT * FROM workspace_sleep ORDER BY user_id').all() as unknown as Row[];
  }

  #row(user: string): Row {
    const row = this.#db.prepare('SELECT * FROM workspace_sleep WHERE user_id = ?').get(user) as Row | undefined;
    if (row) return row;
    return { user_id: user, state: 'awake', since: this.#iso(), woke_for: null, woke_at: null, failed: null, job: null, wake_started: null, page_closed_at: null, viewer_wake_at: null, allowed: 1, asked: null, asked_at: null, answer: null, mailed_at: null };
  }

  /** Whether the account exists: a row is kept only for one that does (its foreign key). */
  #exists(user: string): boolean {
    return this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(user) !== undefined;
  }

  #set(user: string, state: SleepState, fields: Partial<Omit<Row, 'user_id' | 'state'>> = {}): void {
    if (!this.#exists(user)) return;
    const before = this.#row(user);
    const changed = before.state !== state;
    const next: Row = { ...before, ...fields, state, since: fields.since ?? (changed ? this.#iso() : before.since) };
    this.#db
      .prepare(
        `INSERT INTO workspace_sleep (user_id, state, since, woke_for, woke_at, failed, job, wake_started, page_closed_at, viewer_wake_at, allowed, asked, asked_at, answer)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET state = excluded.state, since = excluded.since, woke_for = excluded.woke_for, woke_at = excluded.woke_at,
           failed = excluded.failed, job = excluded.job, wake_started = excluded.wake_started, page_closed_at = excluded.page_closed_at,
           viewer_wake_at = excluded.viewer_wake_at, allowed = excluded.allowed, asked = excluded.asked, asked_at = excluded.asked_at, answer = excluded.answer`,
      )
      .run(user, next.state, next.since, next.woke_for, next.woke_at, next.failed, next.job, next.wake_started, next.page_closed_at, next.viewer_wake_at, next.allowed, next.asked, next.asked_at, next.answer);
    if (changed) this.#options.log(`sleep.${state} @${user}`);
    if (changed || before.failed !== next.failed) this.#options.publish(user);
  }

  /** Whether the server has sleeping at all: a provisioner, and SLEEP_AFTER above 0. */
  get on(): boolean {
    return this.#options.provisioning !== null && this.#times.afterMs > 0;
  }

  /** Whether the provisioner starts and stops this workspace now (its last inventory). */
  #startable(user: string): boolean {
    return this.#options.provisioning !== null && this.#inventory.get(user)?.sleep === true;
  }

  /**
   * Whether this workspace sleeps on this server at all: sleeping is on and the provisioner starts and
   * stops it (the page's `possible`), whatever the account chose. Only for such a workspace do viewers
   * get stored answers with a coarse time; on a server where sleeping is off, nothing changes for them.
   */
  possible(user: string): boolean {
    return this.on && this.#startable(user);
  }

  /** Whether the workspace may fall asleep: sleeping on, the provisioner's word, and the account's own choice. */
  #maySleep(user: string, row: Row = this.#row(user)): boolean {
    return this.on && row.allowed === 1 && this.#startable(user) && !this.#held(user);
  }

  /**
   * The administrator holds the workspace while its archive is written or read
   * (DATA_DIR/holds, workspace-hold.ts): it is neither started nor stopped meanwhile. Read from the
   * file each time, so that the admin CLI's own process can set it and a restart keeps it.
   */
  #held(user: string): boolean {
    return heldNow(this.#options.dataDir, user, this.#now()) !== null;
  }

  /** For the page (WorkspaceStatus.sleep); undefined on a server without a provisioner, so that nothing changes there. */
  status(user: string): WorkspaceSleep | undefined {
    if (!this.#options.provisioning) return undefined;
    const row = this.#row(user);
    return { state: row.state, since: row.since, failed: row.failed, possible: this.possible(user), on: row.allowed === 1 };
  }

  /** The state as kept (tests, the admin CLI's answers). */
  state(user: string): SleepState {
    return this.#row(user).state;
  }

  /** Whether the workspace sleeps (or falls asleep, or wakes) and can be woken: what is sent for it may wait. */
  sleeps(user: string): boolean {
    return this.#row(user).state !== 'awake' && this.#startable(user);
  }

  /** Whether the hub must not give the runner work now: it is getting ready to sleep, or its stop is under way. */
  holds(user: string): boolean {
    return this.#row(user).state === 'falling_asleep';
  }

  /**
   * Whether something asked for now will be carried out by a wake, so that it may wait
   * (a routine due is then started as always and waits in its queue). Starts that wake.
   */
  wakeIfAsleep(user: string, reason: WakeReason): boolean {
    const row = this.#row(user);
    if (row.state === 'awake' || !this.#startable(user)) return false;
    // Shortly after the account's own failed wake, what came due waits; the round wakes it for
    // it in 5 minutes. After a viewer's or a refresh's it wakes at once.
    if (row.state === 'asleep' && this.#failedLately(user, row, 'account')) return true;
    this.#wake(user, reason);
    return true;
  }

  /**
   * Whether a try of this kind waits, because a wake of the same kind failed and the last try
   * began less than 5 minutes ago. The same kind: the account's own failed wake (`failed` kept) holds
   * back everything that is due, a scheduled refresh's holds back the next scheduled refresh, and a
   * viewer's holds back nothing here (a viewers' wake waits its 10 minutes anyway).
   */
  #failedLately(user: string, row: Row, kind: 'account' | 'refresh'): boolean {
    const known = this.#failedAt.get(user);
    // The account's own failed wake is there while `failed` is kept, through quiet wakes too; its 5
    // minutes count from the account's own last try, which a viewer's wake does not move.
    if (row.failed) {
      const tried = known?.kind === 'account' ? known.tried : row.woke_at ? Date.parse(row.woke_at) : 0;
      return this.#now() - tried < this.#times.retryMs;
    }
    if (known?.kind !== 'refresh' || kind !== 'refresh') return false;
    return this.#now() - known.tried < this.#times.retryMs;
  }

  /** Counts for `hub admin load`. */
  counts(): Record<SleepState, number> {
    const out: Record<SleepState, number> = { awake: 0, falling_asleep: 0, asleep: 0, waking: 0 };
    for (const row of this.#db.prepare('SELECT state, COUNT(*) AS n FROM workspace_sleep GROUP BY state').all() as { state: SleepState; n: number }[]) {
      if (row.state in out) out[row.state] = row.n;
    }
    return out;
  }

  // --- what happens elsewhere -----------------------------------------------------------------

  /**
   * A board stream of a session of the account opened: it wakes a sleeping workspace,
   * and nothing sleeps while one is open. Returns how to say that it closed.
   */
  pageOpened(user: string): () => void {
    // Without a provisioner nothing here acts, and nothing is kept.
    if (!this.#options.provisioning) return () => {};
    this.#pages.set(user, (this.#pages.get(user) ?? 0) + 1);
    this.#idleSince.delete(user);
    if (this.#row(user).state !== 'awake') this.#wake(user, 'page');
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      const left = (this.#pages.get(user) ?? 1) - 1;
      if (left > 0) {
        this.#pages.set(user, left);
        return;
      }
      this.#pages.delete(user);
      this.#idleSince.set(user, this.#now());
      if (!this.#closed && this.#exists(user)) {
        this.#ensure(user);
        this.#db.prepare('UPDATE workspace_sleep SET page_closed_at = ? WHERE user_id = ?').run(this.#iso(), user);
      }
    };
  }

  /** The account's own choice (PATCH /api/account): switched off, a sleeping workspace wakes. */
  setAllowed(user: string, on: boolean): void {
    // Kept also on a server without sleeping, where it changes nothing.
    this.#ensure(user);
    this.#db.prepare('UPDATE workspace_sleep SET allowed = ? WHERE user_id = ?').run(on ? 1 : 0, user);
    if (!on) this.wakeIfAsleep(user, 'setting');
    this.#idleSince.set(user, this.#now());
    this.#options.publish(user);
  }

  /** A stop the provisioner has not accepted yet, ended at the hub (provisioning.ts, takeBack). */
  #takeBack(job: string): boolean {
    return this.#options.provisioning?.takeBack(job) ?? false;
  }

  #ensure(user: string): void {
    if (!this.#exists(user)) return;
    this.#db.prepare("INSERT INTO workspace_sleep (user_id, state, since) VALUES (?, 'awake', ?) ON CONFLICT (user_id) DO NOTHING").run(user, this.#iso());
  }

  /**
   * The runner connected or went away. Connected, the workspace is awake, whatever the
   * hub believed, and what waited goes: a `stop` it has not given to the provisioner yet is
   * taken back; one under way is left to end, and the workspace wakes after it.
   */
  presence(user: string, online: boolean): void {
    if (!online || !this.#options.provisioning) return;
    this.#connectedAt.set(user, this.#now());
    this.#ensure(user);
    const row = this.#row(user);
    this.#clearDeadline(user);
    this.#clearUnstartable(user);
    // Its runner is there, so a wake has worked; a later failure is a new trouble.
    if (row.mailed_at !== null) this.#db.prepare('UPDATE workspace_sleep SET mailed_at = NULL WHERE user_id = ?').run(user);
    this.#failedAt.delete(user);
    this.#sleptSince.delete(user);
    if (row.state === 'falling_asleep') {
      // The runner connected again while it was being put to sleep: a stop not yet accepted is taken
      // back; one under way stops this runner too, and the workspace wakes after it.
      if (row.job && !this.#takeBack(row.job)) {
        if (this.#waiters.has(user) || this.#pages.has(user)) this.#wakeAfter.set(user, 'retry');
        return;
      }
      this.#asking.delete(user);
    }
    if (row.state !== 'awake') {
      if (row.state !== 'falling_asleep') this.#options.log(`sleep.runner-connected @${user} (it was ${row.state})`);
      this.#set(user, 'awake', { job: null, failed: null, wake_started: null });
    }
    this.#awake(user);
  }

  /** The runner answered `sleep`, or did not in time. */
  answered(user: string, ok: boolean, message: string, timedOut: boolean): void {
    const asking = this.#asking.get(user);
    if (!asking) return;
    this.#asking.delete(user);
    const row = this.#row(user);
    // A wake took it back meanwhile.
    if (row.state !== 'falling_asleep' || row.job) return;
    const back = (why: string) => {
      this.#options.log(`sleep.not-now @${user}: ${why}`);
      this.#notBefore.set(user, this.#now() + this.#times.retryMs);
      this.#set(user, 'awake');
      this.#madeNoRoom(user);
      if (asking.why === 'admin') this.#answerAdmin(user, `not asleep: ${why}`);
      this.#awake(user);
    };
    // The runner's reason, cleaned as a provisioner's message is, before it is logged or shown.
    if (!ok || timedOut) return back(timedOut ? 'the runner did not answer' : `the runner is busy (${runnerText(message) || 'no reason given'})`);
    // The conditions once more, right before `stop` is queued.
    const reasons = this.#reasons(user, asking.why !== 'idle');
    if (reasons.length > 0) return back(reasons.join('; '));
    // A stop that no provisioner would take now (none connected, or one that holds a stop for its pause) would only wait.
    const away = this.#noStopOf(user);
    if (away) return back(away);
    const queued = this.#options.provisioning?.queueSleepJob(handleOf(this.#db, user), 'stop');
    if (!queued?.ok) return back(queued ? `a ${queued.open.type} job of this workspace is open (${queued.open.id})` : 'there is no provisioner');
    this.#set(user, 'falling_asleep', { job: queued.id });
    this.#armStop(user);
  }

  /** Why the runner of `user` is not asked now, or null: its machine's provisioner would not take the stop. */
  #noStopOf(user: string): string | null {
    const { provisioning } = this.#options;
    return provisioning ? provisioning.noStopOf(handleOf(this.#db, user)) : 'no provisioner is connected';
  }

  /** The stop's 90 seconds from the runner's yes (the stop's queueing), looked at again by every round too. */
  #armStop(user: string): void {
    clearTimeout(this.#stopDeadlines.get(user));
    const row = this.#row(user);
    const job = row.job ? this.#options.provisioning?.job(row.job) : null;
    const left = job ? Date.parse(job.created_at) + this.#times.stopAcceptMs - this.#now() : this.#times.stopAcceptMs;
    const timer = setTimeout(() => {
      this.#stopDeadlines.delete(user);
      this.#stopOverdue(user);
    }, Math.max(0, left));
    timer.unref();
    this.#stopDeadlines.set(user, timer);
  }

  /**
   * A stop the provisioner has not accepted within 90 seconds of the runner's yes (held by its
   * pause, queued while it is away, or waiting for a place) is taken back: the job ends at the hub with
   * `not_needed`, so that the provisioner's acceptance, whenever it comes, gets 409 `job_ended` and it
   * never runs the stop. The workspace is awake and is not asked again for 5 minutes. A stop it accepted
   * meanwhile goes on (the acceptance and the taking back are one transaction each, in one process).
   */
  #stopOverdue(user: string): void {
    if (this.#closed || !this.#exists(user)) return;
    const row = this.#row(user);
    if (row.state !== 'falling_asleep' || !row.job) return;
    const job = this.#options.provisioning?.job(row.job);
    if (!job || job.type !== 'stop' || this.#now() - Date.parse(job.created_at) < this.#times.stopAcceptMs) return;
    if (!this.#takeBack(row.job)) return;
    const why = `the provisioner did not accept its stop within ${Math.round(this.#times.stopAcceptMs / 1000)} seconds`;
    this.#options.log(`sleep.stop-taken-back @${user}: ${why}`);
    this.#notBefore.set(user, this.#now() + this.#times.retryMs);
    this.#set(user, 'awake', { job: null });
    this.#madeNoRoom(user);
    if (asksSleep(row.asked) && !row.answer) this.#answerAdmin(user, `not asleep: ${why}`);
    this.#awake(user);
  }

  /** A `start` or `stop` ended (provisioning.ts). */
  jobEnded(user: string, job: JobRow, ok: boolean, code: string | null): void {
    const row = this.#row(user);
    if (row.job !== job.id) {
      // An earlier job that the state no longer waits for (taken back, replaced): nothing to do,
      // but a start that went well after its wake failed has a runner coming (its connection makes it awake).
      return;
    }
    if (job.type === 'stop') {
      if (ok) {
        this.#set(user, 'asleep', { job: null, failed: null, wake_started: null });
        if (asksSleep(row.asked) && !row.answer) this.#answerAdmin(user, 'asleep');
        const beneficiary = [...this.#making].find(([victim]) => victim === user)?.[1];
        if (beneficiary !== undefined) {
          this.#making.delete(user);
          this.#start(beneficiary, (this.#row(beneficiary).woke_for as WakeReason | null) ?? 'retry');
        }
        const after = this.#wakeAfter.get(user);
        this.#wakeAfter.delete(user);
        // What came while the stop was under way wakes it at once: a request that waits, a page, a
        // run that waits in its queue (a routine that was due meanwhile).
        const queued = this.#queuedRun(user);
        if (after || this.#waiters.has(user) || this.#pages.has(user) || queued) this.#wake(user, after ?? queued ?? 'page');
        return;
      }
      // A stop that was taken back has set the state already; any other failure leaves it awake.
      this.#options.log(`sleep.stop-failed @${user}: ${code ?? 'unknown'}`);
      this.#notBefore.set(user, this.#now() + this.#times.retryMs);
      this.#set(user, 'awake', { job: null });
      this.#madeNoRoom(user);
      if (asksSleep(row.asked) && !row.answer) this.#answerAdmin(user, `not asleep: the provisioner's stop failed (${code ?? 'unknown'})`);
      this.#awake(user);
      return;
    }
    // A start.
    if (ok) {
      // Then the runner is awaited, until the wake's 60 seconds are over.
      if (this.#options.triggers.isOnline(user)) this.presence(user, true);
      return;
    }
    if (code === 'memory_budget') {
      // Only its own person makes room; a wake for a viewer or a refresh fails on a full
      // server and puts nobody to sleep (one for the account that came meanwhile made the wake its own).
      if (QUIET_WAKES.has(row.woke_for as WakeReason)) return this.#failed(user, 'full', `the running workspaces fill the memory budget, and a wake for ${row.woke_for === 'viewer' ? 'a viewer' : row.woke_for === 'publish' ? "a source's publish" : 'a refresh'} makes no room`);
      return this.#makeRoom(user);
    }
    this.#failed(user, 'start', `the provisioner's start failed (${code ?? 'unknown'})`);
  }

  /** A provisioner's inventory: whether it starts and stops each workspace, and which run. */
  inventory(machine: string, inventory: ProvisionerInventory): void {
    this.#remember(machine, inventory, this.#now());
    const now = this.#now();
    for (const w of inventory.workspaces) {
      const user = idOf(this.#db, w.handle);
      if (user === NOBODY) continue;
      const row = this.#row(user);
      const online = this.#options.triggers.isOnline(user);
      // A wake that waited because the provisioner did not start this workspace goes on once it does.
      const waiting = this.#unstartable.get(user);
      if (waiting && w.sleep === true && !online && row.state === 'asleep') {
        this.#start(user, waiting.reason);
        continue;
      }
      // An inventory made while a job ran can come after its end: only a settled state is corrected.
      if (row.job || online || now - Date.parse(row.since) < SETTLED_MS) continue;
      if (!w.running && (row.state === 'awake' || row.state === 'falling_asleep' || row.state === 'waking') && w.sleep === true) {
        this.#options.log(`sleep.corrected @${user}: its container is not running (it was ${row.state})`);
        this.#set(user, 'asleep', { job: null, wake_started: null });
        if (this.#waiters.has(user) || this.#pages.has(user)) this.#wake(user, 'retry');
      } else if (w.running && row.state === 'asleep') {
        this.#options.log(`sleep.corrected @${user}: its container runs (it was asleep)`);
        this.#set(user, 'awake', { failed: null });
      }
    }
  }

  #remember(machine: string, inventory: ProvisionerInventory, at: number): void {
    // A workspace whose account is gone waits for its removal: it neither sleeps nor wakes.
    const named = new Map(inventory.workspaces.map((w) => [idOf(this.#db, w.handle), w]));
    named.delete(NOBODY);
    for (const [user, known] of this.#inventory) if (known.machine === machine && !named.has(user)) this.#inventory.delete(user);
    for (const [user, w] of named) this.#inventory.set(user, { machine, sleep: w.sleep === true, running: w.running, at });
  }

  // --- waking -----------------------------------------------------------------------

  /**
   * Whatever needs the runner waits here for it, at most 60 seconds (or `waitMs`, for a caller that
   * must answer sooner; the wake itself goes on), and a sleeping workspace is woken for it. True when
   * the workspace is awake with its runner connected; false when the wake failed, the time is up, or
   * the server has no sleeping for it (then the route answers `workspace_offline`).
   */
  awake(user: string, reason: WakeReason, waitMs?: number): Promise<boolean> {
    const row = this.#row(user);
    const online = this.#options.triggers.isOnline(user);
    if (row.state === 'awake') return Promise.resolve(online);
    if (!this.#startable(user) && row.state !== 'falling_asleep') return Promise.resolve(online);
    this.#wake(user, reason);
    // The wake may have settled at once: a stop taken back leaves it awake with its runner, and a
    // start that cannot be queued fails it; only what is still under way is waited for.
    const now = this.#row(user);
    if (now.state === 'awake') return Promise.resolve(this.#options.triggers.isOnline(user));
    if (now.state === 'asleep' && now.failed) return Promise.resolve(false);
    return this.#wait(user, waitMs ?? this.#times.wakeMs);
  }

  /** "Try again" (POST /api/wake): wakes, and answers at once. */
  retry(user: string): void {
    if (this.#row(user).state === 'awake') return;
    this.#wake(user, 'retry');
  }

  /**
   * A viewer's query that the hub has no stored answer for. Viewers who are not the account
   * wake a workspace at most once in 10 minutes; true when the query may wait for a wake.
   */
  viewerMayWake(owner: string, own: boolean): boolean {
    const row = this.#row(owner);
    if (row.state === 'awake' || !this.#startable(owner)) return false;
    if (own) return true;
    // A wake under way is waited for; it costs nothing more. One whose start is held after it failed is
    // the account's, and a viewer gets no new wake of it.
    if (row.state === 'waking') return !row.failed;
    const last = row.viewer_wake_at ? Date.parse(row.viewer_wake_at) : null;
    if (last !== null && this.#now() - last < this.#times.viewerEveryMs) return false;
    this.#ensure(owner);
    this.#db.prepare('UPDATE workspace_sleep SET viewer_wake_at = ? WHERE user_id = ?').run(this.#iso(), owner);
    return true;
  }

  /**
   * Whether a source's publish may wake this workspace now, as a viewer's query
   * may: the publishes of all the account's sources wake it at most once in 10 minutes; a wake
   * under way is waited for and costs nothing; an account's failed wake whose start is held gets no new
   * one. With `take`, the wake is counted. Otherwise the milliseconds until one may come, at least a
   * minute: what the source is told to wait (`Retry-After`).
   */
  publishMayWake(owner: string, take: boolean): true | { retryAfterMs: number } {
    const row = this.#row(owner);
    const minute = 60_000;
    if (!this.#startable(owner)) return { retryAfterMs: minute };
    if (row.state === 'awake') return true;
    if (row.state === 'waking') return row.failed ? { retryAfterMs: minute } : true;
    const every = this.#times.publishEveryMs ?? 10 * minute;
    const last = row.publish_wake_at ? Date.parse(row.publish_wake_at) : null;
    if (last !== null && this.#now() - last < every) return { retryAfterMs: Math.max(minute, last + every - this.#now()) };
    if (take) {
      this.#ensure(owner);
      this.#db.prepare('UPDATE workspace_sleep SET publish_wake_at = ? WHERE user_id = ?').run(this.#iso(), owner);
    }
    return true;
  }

  #wait(user: string, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      let set = this.#waiters.get(user);
      if (!set) {
        set = new Set();
        this.#waiters.set(user, set);
      }
      const waiters = set;
      const waiter: Waiter = {
        resolve: (awake) => {
          clearTimeout(waiter.timer);
          waiters.delete(waiter);
          if (waiters.size === 0 && this.#waiters.get(user) === waiters) this.#waiters.delete(user);
          resolve(awake);
        },
        timer: setTimeout(() => waiter.resolve(this.#options.triggers.isOnline(user) && this.#row(user).state === 'awake'), Math.max(0, ms)),
      };
      waiter.timer.unref();
      waiters.add(waiter);
    });
  }

  #release(user: string, awake: boolean): void {
    for (const waiter of [...(this.#waiters.get(user) ?? [])]) waiter.resolve(awake);
  }

  /** The workspace is awake with its runner: whoever waited goes on, and so does what waited in the database. */
  #awake(user: string): void {
    if (!this.#options.triggers.isOnline(user) || this.#row(user).state !== 'awake') return;
    this.#release(user, true);
    this.#options.awakeAgain(user);
  }

  #wake(user: string, reason: WakeReason): void {
    if (this.#closed || !this.#exists(user)) return;
    const row = this.#row(user);
    if (!QUIET_WAKES.has(reason)) this.#idleSince.set(user, this.#now());
    switch (row.state) {
      case 'awake':
        return;
      case 'falling_asleep': {
        // Before the runner's yes: it stays awake, and its answer is not acted on.
        if (!row.job) {
          this.#asking.delete(user);
          this.#options.log(`sleep.kept-awake @${user} for ${reason}`);
          this.#set(user, 'awake');
          this.#madeNoRoom(user);
          this.#awake(user);
          return;
        }
        // A stop the provisioner has not accepted is taken back; one under way ends first.
        if (this.#takeBack(row.job)) {
          this.#options.log(`sleep.kept-awake @${user} for ${reason}: its stop was taken back`);
          this.#set(user, 'awake', { job: null });
          this.#madeNoRoom(user);
          if (this.#options.triggers.isOnline(user)) this.#awake(user);
          else this.#set(user, 'asleep');
          if (this.#row(user).state === 'asleep') this.#start(user, reason);
          return;
        }
        this.#wakeAfter.set(user, reason);
        return;
      }
      case 'waking':
        // A quiet wake takes nothing of the account's failed wake away.
        if (row.failed && QUIET_WAKES.has(reason)) return;
        if (row.failed) {
          // "Try again" while the start of the failed wake is still open: the wait begins again.
          this.#set(user, 'waking', { failed: null, wake_started: this.#iso(), woke_for: reason });
          this.#arm(user);
        } else if (!QUIET_WAKES.has(reason) && QUIET_WAKES.has(row.woke_for as WakeReason)) {
          // The account itself needs it now (a page, a message): the wake is its own, and a full
          // server makes room for it.
          this.#set(user, 'waking', { woke_for: reason });
        }
        return;
      case 'asleep':
        this.#start(user, reason);
        return;
    }
  }

  /** Queues the provisioner's `start` and waits for the runner. */
  #start(user: string, reason: WakeReason): void {
    const provisioning = this.#options.provisioning;
    if (!provisioning) return;
    if (!this.#startable(user) || this.#held(user)) return this.#cannotStart(user, reason);
    this.#clearUnstartable(user);
    const queued = provisioning.queueSleepJob(handleOf(this.#db, user), 'start');
    let job: string;
    if (queued.ok) job = queued.id;
    else if (queued.open.type === 'start') job = queued.open.id;
    else if (queued.open.type === 'stop') {
      // A stop of its own still open (accepted): the wake comes after it.
      this.#wakeAfter.set(user, reason);
      return;
    } else {
      this.#failed(user, 'start', `a ${queued.open.type} job of this workspace is open (${queued.open.id})`);
      return;
    }
    const now = this.#iso();
    // A quiet wake that fails leaves the workspace asleep since when it was.
    const before = this.#row(user);
    if (QUIET_WAKES.has(reason) && before.state === 'asleep') this.#sleptSince.set(user, before.since);
    else this.#sleptSince.delete(user);
    // A quiet wake keeps the account's failed wake, so that its page goes on saying so,
    // with "Try again", through the wake; a wake for the account begins anew.
    this.#set(user, 'waking', { job, woke_for: reason, woke_at: now, wake_started: now, failed: QUIET_WAKES.has(reason) ? before.failed : null });
    // As #set: nothing for an account whose row went meanwhile.
    this.#db.prepare('INSERT INTO workspace_wakes (user_id, at, reason) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)').run(user, now, reason, user);
    this.#db.prepare('DELETE FROM workspace_wakes WHERE at < ?').run(this.#iso(this.#now() - DAY_MS));
    this.#options.log(`sleep.wake @${user} for ${reason}`);
    this.#arm(user);
  }

  /**
   * A workspace that sleeps and that the provisioner does not start now (it may no longer
   * sleep, or is not in its inventory) cannot be woken. The page says "Waking…" for the 60 seconds of
   * a wake, in which its runner may still come (started by hand) or the provisioner say that it starts
   * it again (inventory), and then it is a failed wake, told as every other, with "Try again".
   */
  #cannotStart(user: string, reason: WakeReason): void {
    if (this.#closed || this.#unstartable.has(user) || this.#options.triggers.isOnline(user)) return;
    const row = this.#row(user);
    if (row.state !== 'asleep') return;
    this.#options.log(`sleep.cannot-start @${user} for ${reason}: the provisioner does not start this workspace now`);
    if (row.failed && !QUIET_WAKES.has(reason)) this.#set(user, 'asleep', { failed: null });
    const timer = setTimeout(() => {
      this.#unstartable.delete(user);
      if (this.#closed || !this.#exists(user) || this.#options.triggers.isOnline(user) || this.#row(user).state !== 'asleep') return;
      if (this.#startable(user) && !this.#held(user)) return this.#start(user, reason);
      const hold = heldNow(this.#options.dataDir, user, this.#now());
      if (hold) return this.#failed(user, 'start', `the administrator holds it: ${holdReason(hold)}`, reason);
      this.#failed(user, 'start', 'the provisioner does not start this workspace (PROVISION_SLEEP, forbid-sleep, or it is not in its inventory)', reason);
    }, this.#times.wakeMs);
    timer.unref();
    this.#unstartable.set(user, { reason, timer });
  }

  #clearUnstartable(user: string): void {
    clearTimeout(this.#unstartable.get(user)?.timer);
    this.#unstartable.delete(user);
  }

  /**
   * The wake's 60 seconds from its start; `from` gives them anew from that time instead (the hub's
   * own start, so that a wake under way at a restart is not called failed at once).
   */
  #arm(user: string, from?: number): void {
    this.#clearDeadline(user);
    const started = from ?? (this.#row(user).wake_started ? Date.parse(this.#row(user).wake_started!) : this.#now());
    const left = started + this.#times.wakeMs - this.#now();
    const timer = setTimeout(() => this.#deadline(user), Math.max(0, left));
    timer.unref();
    this.#deadlines.set(user, timer);
  }

  #clearDeadline(user: string): void {
    clearTimeout(this.#deadlines.get(user));
    this.#deadlines.delete(user);
  }

  #deadline(user: string): void {
    this.#deadlines.delete(user);
    const row = this.#row(user);
    if (row.state !== 'waking' || this.#options.triggers.isOnline(user)) return;
    this.#failed(user, 'start', `its runner did not connect within ${Math.round(this.#times.wakeMs / 1000)} seconds`);
  }

  /**
   * A wake failed: told to the person in one sentence with "Try again" (the page, `failed`), and to
   * the administrators once until a wake works again. A start still open goes on: its runner is
   * awake when it connects.
   */
  #failed(user: string, kind: 'start' | 'full', why: string, reason: WakeReason | null = null): void {
    const row = this.#row(user);
    const job = row.job ? this.#options.provisioning?.job(row.job) : null;
    const open = job !== null && job !== undefined && !['done', 'failed'].includes(job.state);
    this.#clearDeadline(user);
    this.#options.log(`sleep.wake-failed @${user}: ${why}`);
    const wokeFor = reason ?? (row.woke_for as WakeReason | null);
    const quiet = wokeFor !== null && QUIET_WAKES.has(wokeFor);
    // What failed, and when its try began; a quiet failure leaves the account's own as it was.
    if (!(quiet && row.failed && this.#failedAt.get(user)?.kind === 'account')) {
      this.#failedAt.set(user, { at: this.#now(), tried: row.woke_at ? Date.parse(row.woke_at) : this.#now(), kind: failedKind(wokeFor) });
    }
    // One mail per trouble, whatever repeats it ("Try again", a page reloaded, a viewer's wake,
    // the retry of a waiting run), also across a restart; only the runner's connection clears the mark.
    if (row.mailed_at === null && this.#exists(user)) {
      this.#ensure(user);
      this.#db.prepare('UPDATE workspace_sleep SET mailed_at = ? WHERE user_id = ?').run(this.#iso(), user);
      this.#options.notify(this.#options.wakeFailedNotice(handleOf(this.#db, user), kind === 'full' ? 'full' : 'start_failed', why));
    }
    if (quiet) {
      // A wake nobody of the account asked for fails quietly and changes nothing for the
      // account: the workspace sleeps as it did and since when it did (so a refresh with whileAsleep
      // stays due when it was; after a restart of the hub in between, since that wake began), and a
      // failed wake of the account's that was there is there again, with nothing new for its page.
      // A start still open stays the workspace's one open job, for the next wake to wait for.
      const since = this.#sleptSince.get(user) ?? row.woke_at ?? undefined;
      this.#sleptSince.delete(user);
      this.#set(user, 'asleep', { failed: row.failed, job: open ? row.job : null, wake_started: null, ...(since ? { since } : {}) });
    } else {
      this.#set(user, open ? 'waking' : 'asleep', { failed: kind, job: open ? row.job : null, wake_started: open ? row.wake_started : null });
    }
    if (row.asked === 'wake' && !row.answer) this.#answerAdmin(user, `not awake: ${why}`);
    this.#release(user, false);
  }

  // --- how many fit --------------------------------------------------------------------------

  /**
   * The provisioner refused a start because the running workspaces' memory limits fill its budget:
   * the workspace without an open page for the longest, and not in use, is put to sleep first; with
   * none, the person is told that the server is full.
   */
  #makeRoom(user: string): void {
    const inUse = this.#inUse(this.#now());
    // Only a workspace that may sleep, by the account's own choice too.
    const victim = this.#rows()
      .filter((r) => r.user_id !== user && r.state === 'awake' && this.#options.triggers.isOnline(r.user_id) && !this.#making.has(r.user_id))
      .sort((a, b) => (a.page_closed_at ?? '').localeCompare(b.page_closed_at ?? ''))
      .find((r) => this.#maySleep(r.user_id, r) && inUse(r.user_id).length === 0);
    if (!victim) return this.#failed(user, 'full', 'the running workspaces fill the memory budget, and none of them can sleep now');
    this.#options.log(`sleep.making-room @${user}: @${victim.user_id} is put to sleep first`);
    this.#set(user, 'waking', { job: null });
    this.#making.set(victim.user_id, user);
    this.#fallAsleep(victim.user_id, 'budget');
  }

  /** Room could not be made with this one: the workspace that waited for it is told the server is full. */
  #madeNoRoom(victim: string): void {
    const user = this.#making.get(victim);
    if (user === undefined) return;
    this.#making.delete(victim);
    this.#failed(user, 'full', `@${handleOf(this.#db, victim)} could not be put to sleep to make room`);
  }

  // --- falling asleep ----------------------------------------------------------------

  /**
   * What the workspaces are used for at `at`, read once for a round over the accounts, or for the one account
   * `only`: what is returned says it of one, and is empty for a workspace nothing needs. `start` false leaves an
   * open `start` out: a wake is no use of the workspace by itself, what it was for is.
   */
  #inUse(at: number, only?: string): (user: string, start?: boolean) => string[] {
    const busy = busyRound(this.#db, at, this.#options.inProgress(), only);
    const routines = this.#routinesDue(at, only);
    const jobs = this.#openJobs(only);
    return (user, start = true) => {
      const reasons: string[] = [];
      if (this.#pages.has(user)) reasons.push('a page of the account is open');
      reasons.push(...busy(user));
      if (this.#options.checking(user)) reasons.push('a check of an agent is going');
      const routine = routines.get(user);
      if (routine !== undefined) reasons.push(`a routine is due at ${this.#iso(routine)}`);
      const open = jobs.get(user);
      if (open && open.type !== 'stop' && (start || open.type !== 'start')) reasons.push(`a ${open.type} job of this workspace is open (${open.id})`);
      return reasons;
    };
  }

  /**
   * Why the workspace may not sleep now; empty when it may. `now` leaves the waiting time out (making
   * room, the administrator): what is in use and what is due still counts.
   */
  #reasons(user: string, now = false): string[] {
    const at = this.#now();
    const reasons = this.#inUse(at, user)(user);
    if (!now) {
      const idle = this.#idleSince.get(user);
      if (idle === undefined || at - idle < this.#times.afterMs) reasons.push('it has not had nothing to do for SLEEP_AFTER yet');
    }
    return reasons;
  }

  /** The provisioner's jobs that are open, by account (at most one is, of each). */
  #openJobs(only?: string): Map<string, { id: string; type: string }> {
    const jobs = this.#db.prepare(`SELECT u.id AS user_id, j.id, j.type FROM workspace_jobs j JOIN users u ON u.handle = j.handle WHERE j.state NOT IN ('done', 'failed')${only === undefined ? '' : ' AND u.id = ?'}`).all(...(only === undefined ? [] : [only]));
    return new Map((jobs as { user_id: string; id: string; type: string }[]).map((job) => [job.user_id, job]));
  }

  /** Whether a chat run of the account waits in its queue, and for what: it needs the runner. */
  #queuedRun(user: string): WakeReason | null {
    const row = this.#db.prepare("SELECT origin FROM chat_runs WHERE user_id = ? AND status = 'queued' ORDER BY seq LIMIT 1").get(user) as { origin: string } | undefined;
    return row ? (row.origin === 'routine' ? 'routine' : 'chat') : null;
  }

  /**
   * The accounts with a routine (switched on and allowed) that is due within DUE_SOON_MS of `at`, with the
   * time of the first. One that came due and waits for its turn behind another routine's run is due since then,
   * so that the workspace does not fall asleep before its turn, and is woken for it when it sleeps.
   */
  #routinesDue(at: number, only?: string): Map<string, number> {
    // In two halves, each with an index of its rows: with an OR between them SQLite reads every routine there is.
    const one = only === undefined ? '' : ' AND user_id = ?';
    const args = only === undefined ? [] : [only];
    const rows = this.#db
      .prepare(
        `SELECT user_id, MIN(due) AS next FROM (
           SELECT user_id, waiting_since AS due FROM routines WHERE enabled = 1 AND approved = 1 AND waiting_since IS NOT NULL${one}
           UNION ALL
           SELECT user_id, next_run FROM routines WHERE enabled = 1 AND approved = 1 AND next_run IS NOT NULL AND next_run <= ? AND waiting_since IS NULL${one}
         ) GROUP BY user_id`,
      )
      .all(...args, this.#iso(at + DUE_SOON_MS), ...args) as { user_id: string; next: string }[];
    return new Map(rows.map((row) => [row.user_id, Date.parse(row.next)]));
  }

  /**
   * Whatever keeps the hub from asking a runner now, apart from the conditions for falling asleep.
   * `byHand`: the administrator's `hub admin sleep`, which leaves the hub's own copy of the
   * provisioner's bounds (two minutes, six stops an hour) to the provisioner, which refuses such a
   * stop itself, and asks a runner that said no a moment ago once more.
   */
  #gate(user: string, byHand = false): string | null {
    const at = this.#now();
    if (!this.#options.triggers.isOnline(user)) return 'its runner is not connected';
    if (this.#asking.has(user)) return 'it is being asked already';
    // Its stop would wait for a provisioner, and the runner's yes does not wait for ever.
    const away = this.#noStopOf(user);
    if (away) return away;
    if (!byHand && (this.#notBefore.get(user) ?? 0) > at) return 'it said no a moment ago';
    const connected = this.#connectedAt.get(user);
    if (!byHand && (connected === undefined || at - connected < this.#times.youngMs)) return 'its runner connected less than two minutes ago';
    const stops = this.#db
      .prepare("SELECT COUNT(*) AS n FROM workspace_jobs WHERE handle = ? AND type = 'stop' AND state = 'done' AND updated_at > ?")
      .get(handleOf(this.#db, user), this.#iso(at - 60 * 60_000)) as { n: number };
    if (!byHand && stops.n >= STOPS_PER_HOUR) return `it was stopped ${stops.n} times in the last hour`;
    return null;
  }

  /** Asks the runner to get ready; its answer (answered) queues the stop. */
  #fallAsleep(user: string, why: 'idle' | 'budget' | 'admin'): void {
    // No runner is asked while no provisioner would take its stop.
    const away = this.#noStopOf(user);
    const record = away ? null : this.#options.triggers.send(user, { type: 'sleep' });
    if (!record) {
      if (why === 'budget') this.#madeNoRoom(user);
      if (why === 'admin') this.#answerAdmin(user, `not asleep: ${away ?? 'its runner is not connected'}`);
      return;
    }
    this.#asking.set(user, { id: record.id, why });
    this.#options.log(`sleep.asking @${user} (${why})`);
    this.#set(user, 'falling_asleep', { job: null });
  }

  /**
   * Every 15 seconds: workspaces with nothing to do for SLEEP_AFTER fall asleep; sleeping
   * ones are woken for a routine a minute before its time, for a refresh with `whileAsleep` and for a
   * refresh window; what the admin CLI asked is done. Public for the tests.
   */
  tick(): Promise<void> {
    return this.#rounds.now();
  }

  /**
   * A few statements for all accounts together say which workspaces may have to be woken or put to sleep, or
   * have a question of the admin CLI open; only those are looked at for themselves (#look). What changes
   * while a round is going is seen by that look, which reads it anew, or by the next round.
   */
  async #round(): Promise<void> {
    if (this.#closed || !this.#options.provisioning) return;
    const at = this.#now();
    const inUse = this.#inUse(at);
    const looks: { row: Row; onlyForRefresh: boolean }[] = [];
    for (const row of this.#rows()) {
      const user = row.user_id;
      const used = inUse(user, false).length > 0;
      this.#keepIdle(user, used, at);
      const startable = this.#startable(user);
      const asleep = row.state === 'asleep' && startable;
      const idle = row.state === 'awake' && startable && this.on && row.allowed === 1 && !used && at - this.#idleSince.get(user)! >= this.#times.afterMs;
      // What a sleeping one is in use for may need its runner.
      const look = (row.asked && !row.answer) || (row.state === 'falling_asleep' && row.job) || (asleep && (used || !this.on)) || idle;
      if (look || asleep) looks.push({ row, onlyForRefresh: !look });
    }
    let failed = 0;
    let first = '';
    for (const [i, { row, onlyForRefresh }] of looks.entries()) {
      if (i > 0 && i % ROUND_SLICE === 0) await yieldToLoop();
      if (this.#closed) return;
      try {
        if (!onlyForRefresh || (await this.#refreshDue(row))) await this.#look(row.user_id, at);
      } catch (error) {
        // One account that cannot be looked at now (its board is not read while the workers are busy)
        // holds nobody else's workspace up; the next round looks at it again.
        if (failed++ === 0) first = `@${row.user_id} ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`;
      }
    }
    if (failed > 0 && !this.#closed) this.#options.log(`sleep.look-failed accounts=${failed}, the first ${first}`);
  }

  /**
   * The conditions for falling asleep, kept as a time since which they have held. A wake's own
   * `start` breaks nothing; a wake for the account set the time anew already (#wake), one for a
   * viewer or a refresh leaves it as it was.
   */
  #keepIdle(user: string, used: boolean, at: number): void {
    if (used) this.#idleSince.delete(user);
    else if (!this.#idleSince.has(user)) this.#idleSince.set(user, at);
  }

  /** Whether the sleeping workspace is to be woken for a refresh with whileAsleep or a refresh window now. */
  async #refreshDue(row: Row): Promise<boolean> {
    const next = await this.#options.refreshWakes.next(row.user_id, Date.parse(row.since), this.#times.refreshEveryMs);
    return next !== null && next <= this.#now();
  }

  /** One account in the round that began at `at`, all of it read anew. */
  async #look(user: string, at: number): Promise<void> {
    if (!this.#exists(user)) return;
    const row = this.#row(user);
    if (row.asked && !row.answer) await this.#asked(user, row);
    // A stop not accepted within its 90 seconds (also one queued before a restart of the hub).
    if (row.state === 'falling_asleep' && row.job) this.#stopOverdue(user);
    const used = this.#inUse(at, user)(user, false).length > 0;
    this.#keepIdle(user, used, at);
    const current = this.#row(user);
    if (current.state === 'asleep' && !this.on && this.#startable(user) && !current.failed) {
      // SLEEP_AFTER=0 switches sleeping off: what sleeps is woken.
      this.#wake(user, 'setting');
      return;
    }
    if (current.state === 'asleep' && this.#startable(user)) {
      // What is due wakes it: a run that waits in its queue (it needs the runner), a
      // routine a minute before its time, a refresh with whileAsleep and a refresh window; also
      // after a failed wake of any kind, then at most every 5 minutes.
      const queued = this.#queuedRun(user);
      const routine = this.#routinesDue(at, user).get(user);
      let due: WakeReason | null = queued ?? (routine !== undefined && routine - ROUTINE_EARLY_MS <= at ? 'routine' : null);
      if (!due && (await this.#refreshDue(current))) due = 'scheduled-refresh';
      if (due && !this.#failedLately(user, current, due === 'scheduled-refresh' ? 'refresh' : 'account')) this.#wake(user, current.failed && queued ? 'retry' : due);
      return;
    }
    if (current.state !== 'awake' || !this.#maySleep(user, current)) return;
    if (used || this.#openJobs(user).get(user)?.type === 'start' || this.#gate(user) !== null) return;
    const idle = this.#idleSince.get(user) ?? at;
    if (at - idle < this.#times.afterMs) return;
    // A refresh with whileAsleep due within 5 minutes, were it to sleep now, or a window that is
    // open or opens within them. A window counts for nothing of the idle time: once it is over,
    // or its script ended it, the workspace sleeps as soon as nothing else keeps it.
    const refresh = await this.#options.refreshWakes.next(user, at, this.#times.refreshEveryMs);
    if (refresh !== null && refresh <= at + DUE_SOON_MS) return;
    this.#fallAsleep(user, 'idle');
  }

  /** `hub admin sleep` and `wake`, from the admin CLI's own process. */
  async #asked(user: string, row: Row): Promise<void> {
    if (row.asked === 'wake') {
      if (row.state === 'awake') return this.#answerAdmin(user, this.#options.triggers.isOnline(user) ? 'awake' : 'awake, but its runner is not connected');
      if (!this.#startable(user)) return this.#answerAdmin(user, 'not awake: the provisioner does not start this workspace (PROVISION_SLEEP, allow-sleep)');
      if (this.#held(user)) return this.#answerAdmin(user, `not awake: ${holdReason(heldNow(this.#options.dataDir, user, this.#now())!)}`);
      this.#idleSince.set(user, this.#now());
      this.#wake(user, 'admin');
      if (this.#row(user).state === 'awake') this.#answerAdmin(user, 'awake');
      return;
    }
    if (row.state === 'asleep') return this.#answerAdmin(user, 'asleep');
    if (row.state !== 'awake') return;
    if (!this.#startable(user)) return this.#answerAdmin(user, 'not asleep: the provisioner does not stop this workspace (PROVISION_SLEEP, allow-sleep)');
    if (this.#held(user)) return this.#answerAdmin(user, `not asleep: ${holdReason(heldNow(this.#options.dataDir, user, this.#now())!)}`);
    // The account's own choice holds also for the administrator, unless they say otherwise.
    if (row.allowed !== 1 && row.asked !== 'sleep-anyway') {
      return this.#answerAdmin(user, `not asleep: its account switched sleeping off (hub admin sleep ${handleOf(this.#db, user)} --anyway puts it to sleep all the same)`);
    }
    const reasons = this.#reasons(user, true);
    if (reasons.length > 0) return this.#answerAdmin(user, `not asleep: ${reasons.join('; ')}`);
    const gate = this.#gate(user, true);
    if (gate !== null) return this.#answerAdmin(user, `not asleep: ${gate}`);
    // A window would wake it again within seconds.
    const window = await this.#options.refreshWakes.openWindow(user);
    if (window) return this.#answerAdmin(user, `not asleep: the refresh window of the tile ${window.widget} is open until ${this.#iso(window.until)}`);
    this.#fallAsleep(user, 'admin');
  }

  #answerAdmin(user: string, answer: string): void {
    if (!this.#exists(user)) return;
    this.#db.prepare('UPDATE workspace_sleep SET answer = ? WHERE user_id = ? AND asked IS NOT NULL').run(answer.slice(0, 500), user);
  }

  /** A row read at start: what was under way goes on where it can, and what cannot is set right. */
  #resume(row: Row): void {
    const user = row.user_id;
    const job = row.job ? this.#options.provisioning?.job(row.job) : null;
    const ended = !job || ['done', 'failed'].includes(job.state);
    if (row.state === 'falling_asleep') {
      // The runner's answer was in this process's memory; a stop that is queued or under way goes on.
      if (!row.job) return this.#set(user, 'awake');
      if (ended && job) return this.jobEnded(user, job, job.state === 'done', job.code);
      if (ended) return this.#set(user, 'awake', { job: null });
      return;
    }
    if (row.state === 'waking') {
      if (row.job && ended && job) {
        if (job.state === 'failed') return this.jobEnded(user, job, false, job.code);
      }
      if (!row.wake_started) return this.#set(user, 'asleep', { job: ended ? null : row.job });
      // The 60 seconds count from the hub's start: its runner may have been on its way while
      // the hub was down, and reconnects to the new one within seconds.
      this.#arm(user, this.#now());
    }
  }

  /**
   * Everything memory holds of a deleted account's workspace goes; whoever
   * waited for its wake is told it did not wake, and a workspace that waited for room it made waits no
   * more for it. Its rows went with the account.
   */
  forget(user: string): void {
    this.#release(user, false);
    this.#waiters.delete(user);
    for (const map of [this.#pages, this.#idleSince, this.#connectedAt, this.#asking, this.#notBefore, this.#wakeAfter, this.#inventory, this.#failedAt, this.#sleptSince]) map.delete(user);
    for (const [victim, waiting] of [...this.#making]) if (victim === user || waiting === user) this.#making.delete(victim);
    for (const map of [this.#deadlines, this.#stopDeadlines]) {
      clearTimeout(map.get(user));
      map.delete(user);
    }
    clearTimeout(this.#unstartable.get(user)?.timer);
    this.#unstartable.delete(user);
    this.#options.refreshWakes.forget(user);
  }

  close(): void {
    this.#closed = true;
    this.#rounds.close();
    for (const timer of this.#deadlines.values()) clearTimeout(timer);
    this.#deadlines.clear();
    for (const timer of this.#stopDeadlines.values()) clearTimeout(timer);
    this.#stopDeadlines.clear();
    for (const { timer } of this.#unstartable.values()) clearTimeout(timer);
    this.#unstartable.clear();
    for (const user of [...this.#waiters.keys()]) this.#release(user, false);
  }

  /** Accounts with what (tests): the pages counted, the idle time. */
  pagesOpen(user: string): number {
    return this.#pages.get(user) ?? 0;
  }
}
