// Deleting an account, from its mark on. The mark is AccountStore's beginDeletion, in one transaction
// with the retired handle; from then on the account is for everyone what a suspended one is, in every
// process, because every check of a suspension asks the database. This file carries out the rest
// without the person, step by step, each step recorded in the mark's row (`account_deletions.step`)
// once it is done and each one safe to do again, so that a hub that stops in between finishes at its
// next start what it began: every hub looks at the marks when it starts and every few seconds after (a
// mark the admin CLI made, from its own process, is found so).
//
// The steps, in their order:
//   marked    the account is marked (the mark, the retired handle, the sessions ended)
//   logout    a `logout` trigger for each agent signed in, answered or 30 seconds over (connected runners only)
//   tokens    every token ended: the workspace's, a run's, a check's, a source's, a push address's; the runner is disconnected
//   remove    a workspace the server made: its open jobs ended and `remove` queued
//   database  one transaction: the account's row and everything that refers to it; its invitation marked
//   disk      what the data folder holds of it, also in other accounts' files
//   memory    what this process's memory holds of it, and its streams
//   workspace the provisioner removed the workspace, or it waits for the administrator; the days the mail promises
//   mailed    the person's mail is queued (in the transaction that records this step)
// and then the mark's row goes, a few seconds later, when every process has seen it past `memory`.
//
// Several processes: what one process deletes, the others drop from their memory when their next
// look finds the mark past `disk`; the mark stays that long. Each step is idempotent, so
// two processes that both carry one out (without a shared state) do no harm; the person's mail is
// queued by whichever records `mailed` first.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AccountStore, DeletionRecord, UserRecord } from './accounts.ts';
import { parseAddress } from './addresses.ts';
import { isAccountId } from './account-ids.ts';
import type { HubContext, ServerParts } from './context.ts';
import type { JobRow } from './provisioning.ts';
import { accountDeletedMail, ADMIN_MAILS, adminMail } from './mail-texts.ts';
import { repeat, type Repeated } from './repeat.ts';
import type { LargeFile } from './account-files.ts';
import { agentReport } from './agents.ts';
import { AGENT_NAMES } from './shared/types.ts';
import { removeSiteHostsOf } from './site-hosts.ts';
import { type Database, secureDelete, transaction } from './sqlite-db.ts';
import { applyTakedowns, forgetTakedowns, TAKEDOWNS_FILE, TAKEDOWNS_REMEDY } from './takedowns.ts';
import { releaseWorkspace } from './workspace-hold.ts';
import { writeFileAtomic } from './files.ts';

export const DELETION_STEPS = ['marked', 'logout', 'tokens', 'remove', 'database', 'disk', 'memory', 'workspace', 'mailed'] as const;
export type DeletionStep = (typeof DELETION_STEPS)[number];

/**
 * The command that removes a deleted account's workspace, for the administrators' list, the log and
 * the mail to ADMIN_MAIL. Without a dump: a dump of a deleted person's database would be one more thing
 * for the operator to remember to delete.
 */
export function removeCommand(handle: string): string {
  return `scripts/remove-workspace ${handle} --delete-volumes --no-dump`;
}

/**
 * What an administrator's deletion of another account refuses, the admin command's
 * (`delete-account`) and the page's (Settings, Accounts) alike, in the command's words: an unknown
 * handle, one being deleted, one named in ADMINS. Otherwise the account and the page accounts whose
 * last manager it is, which go with it only when they are named (the command's --with-page-accounts).
 */
export function adminDeletionCheck(
  accounts: Pick<AccountStore, 'byHandle' | 'beingDeleted' | 'lastManagerOf'>,
  admins: readonly string[],
  handle: string,
): { ok: true; user: UserRecord; pageAccounts: string[] } | { ok: false; code: 'unknown_account' | 'deleting' | 'administrator'; message: string } {
  const user = accounts.byHandle(handle);
  if (!user) return { ok: false, code: 'unknown_account', message: `Failed: there is no account "${handle}"` };
  if (accounts.beingDeleted(user.id)) return { ok: false, code: 'deleting', message: `"${handle}" is being deleted already; the running hub finishes it (users shows it as [being deleted] until then).` };
  if (admins.includes(handle)) return { ok: false, code: 'administrator', message: `Refused: "${handle}" is named in ADMINS. Take it out of ADMINS and restart the hub first.` };
  return { ok: true, user, pageAccounts: user.kind === 'person' ? accounts.lastManagerOf(user.id).map((page) => page.handle) : [] };
}

/** The refusal of a last manager whose page accounts were not named to go with it. */
export function lastManagerWords(handle: string, pageAccounts: readonly string[]): string {
  return `Refused: "${handle}" is the last manager of the page accounts ${pageAccounts.join(', ')}, which would be deleted with it. Give --with-page-accounts to delete them too, or give them another manager first.`;
}

/** The page accounts that go changed between what was shown and the mark. */
export function pageAccountsChangedWords(pageAccounts: readonly string[]): string {
  return `Refused: its page accounts changed meanwhile (${pageAccounts.join(', ')}); try again.`;
}

/** The handle typed again was another. */
export const HANDLE_MISMATCH_WORDS = 'The handle did not match: nothing was deleted.';

/** The days the person's mail promises where the administrator removes the workspace. */
const ADMIN_REMOVE_DAYS = 7;

export interface DeletionTimes {
  /** How long the `logout` triggers are waited for. */
  logoutMs: number;
  /** How long a `remove` may wait for a provisioner before the workspace waits for the administrator instead. */
  removeWaitMs: number;
  /** After a `remove` ended well: how long the hub waits for an inventory that says when the volumes go. */
  inventoryWaitMs: number;
  /** How often a hub looks at the marks (the admin CLI's, and the other processes'). */
  syncMs: number;
  /** How long a finished mark stays, so that every process has seen it (several times syncMs). */
  keepMs: number;
  /** How long the one process that carries out a mark holds it without renewing (renewed every third of it). */
  leaseMs: number;
  /** How soon the hub asks again for a checkpoint that a reader held back, or that a waiting mail put off. */
  checkpointMs: number;
}

export const DELETION_TIMES: DeletionTimes = { logoutMs: 30_000, removeWaitMs: 60 * 60_000, inventoryWaitMs: 10 * 60_000, syncMs: 5_000, keepMs: 20_000, leaseMs: 30_000, checkpointMs: 5_000 };

/** How often the checkpoint is asked for again before the hub gives up until the next deletion (about 10 minutes). */
const CHECKPOINT_TRIES = 120;

/**
 * One try of `wal_checkpoint(TRUNCATE)` that never waits: a reader of another connection makes it
 * answer busy at once (it is tried again later), where the connection's busy timeout would hold the
 * hub's main loop for 5 seconds a try. True when the log was written back and emptied.
 */
function checkpointNow(db: Database): boolean {
  const before = (db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout;
  db.exec('PRAGMA busy_timeout = 0');
  try {
    return (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number }).busy === 0;
  } finally {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(before))}`);
  }
}

/** What is still to be emptied after deletions (AccountDeletions.#cleanup). */
interface Cleanup {
  hub: boolean;
  waitFor: Set<string>;
  files: Set<string>;
  tries: number;
  timer: NodeJS.Timeout | null;
  running: boolean;
}

/** The `job` column of the mark, besides a job's id: nothing to remove, or no provisioner to do it. */
const NO_WORKSPACE = 'none';
const NO_PROVISIONER = 'no_provisioner';
/** The `remove` ended well, and the workspace no longer uses a place. */
const REMOVED = 'removed';
/** Kinds of mail to the administrator: kept when an account with the same address is deleted. */
const ADMIN_MAIL_KINDS: readonly string[] = Object.keys(ADMIN_MAILS);

export interface AccountDeletionsOptions {
  times?: Partial<DeletionTimes>;
  log(line: string): void;
  /** The provisioning's clock (its jobs' times are read against it); the marks' own times are real time. */
  now?: () => number;
  /**
   * Tests only: told after each step that was done (`marked` too, by begin); `stop` ends this
   * process's work on the account there, as if the hub had stopped right after that step.
   */
  afterStep?(user: string, step: DeletionStep): 'stop' | void;
}

const stepIndex = (step: string): number => DELETION_STEPS.indexOf(step as DeletionStep);

/**
 * The copy of the retired handles outside the database: `{DATA_DIR}/retired-handles`, one HMAC
 * and its day per line. A database restored alone from a backup older than a deletion lacks the
 * handle in `retired_handles`; the copy gives it back at the start, which then deletes the account
 * the backup brought back. Both ways: what the file has goes into the table, and the table's 12
 * months are written to the file (by whole, then renamed). Safe from several processes: each writes
 * the one table's rows.
 */
export function syncRetiredHandles(dataDir: string, accounts: Pick<AccountStore, 'mergeRetired'>): void {
  const file = path.join(dataDir, RETIRED_FILE);
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const kept = text
    .split('\n')
    .map((line) => line.trim().split(' '))
    .filter(([hash = '', retiredAt = '', ...more]) => /^[0-9a-f]{64}$/.test(hash) && Number.isFinite(Date.parse(retiredAt)) && more.length === 0)
    .map(([hash, retiredAt]) => ({ hash: hash!, retiredAt: retiredAt! }));
  const rows = accounts.mergeRetired(kept);
  const next = rows.map((r) => `${r.hash} ${r.retiredAt}\n`).join('');
  if (next === text) return;
  writeFileAtomic(file, next, { mode: 0o600 });
}

/** The file of syncRetiredHandles, under the data folder. */
export const RETIRED_FILE = 'retired-handles';

export class AccountDeletions {
  readonly #ctx: HubContext;
  readonly #server: ServerParts;
  readonly #times: DeletionTimes;
  readonly #options: AccountDeletionsOptions;
  readonly #running = new Map<string, Promise<void>>();
  /** Marks this process has seen, and ended at once what a mark ends (#marked). */
  readonly #seen = new Set<string>();
  /** Accounts whose memory this process dropped once their mark was past `disk`. */
  readonly #forgotten = new Set<string>();
  /** Accounts this process stopped working on (tests: afterStep said `stop`). */
  readonly #stopped = new Set<string>();
  /** Whatever else forgets an account: the versions of its tiles' documents, and the web front, which keeps them compressed (hub.ts). */
  readonly #alsoForget: ((user: string) => void)[] = [];
  readonly #now: () => number;
  /** This process, as the owner of a mark's lease. */
  readonly #owner = `${process.pid}.${randomBytes(6).toString('hex')}`;
  /**
   * What is still to be emptied of a deleted account, and its tries: the hub's own log (`hub`,
   * once a mark went), put off while a mail of `waitFor` waits; and other accounts' data files that a
   * deletion changed and another connection held back.
   */
  #cleanup: Cleanup | null = null;
  /** Data files held back for all the tries, which the next deletion's tries take up again (in this process). */
  readonly #heldFiles = new Set<string>();
  readonly #rounds: Repeated;
  /** Ends the waits of the steps under way when the hub closes. */
  readonly #closing = new AbortController();

  constructor(ctx: HubContext, options: AccountDeletionsOptions) {
    if (!ctx.server) throw new Error('deleting an account needs server mode');
    this.#ctx = ctx;
    this.#server = ctx.server;
    this.#times = { ...DELETION_TIMES, ...options.times };
    this.#options = options;
    this.#now = options.now ?? Date.now;
    // An account whose handle is retired was brought back by a restored backup; it is deleted again,
    // at every start.
    this.#retired();
    for (const [user, ...pages] of this.#server.accounts.deleteRestored()) {
      this.#options.log(`account.restored @${user}: its handle is retired, so a restored database brought it back; it is deleted again${pages.length > 0 ? ` with ${pages.map((a) => `@${a}`).join(' ')}` : ''}`);
    }
    // And what the administrator took down since the backup is taken down again (takedowns.ts).
    applyTakedowns({
      dataDir: ctx.config.dataDir,
      db: this.#server.db,
      accounts: this.#server.accounts,
      library: this.#server.library,
      galleries: this.#server.galleries.store,
      now: this.#now,
      log: (line) => this.#options.log(line),
    });
    // What a hub that stopped began, and what the admin CLI marks, goes on from here.
    setImmediate(() => this.sync());
    this.#rounds = repeat({ name: 'account.sync', everyMs: this.#times.syncMs, work: () => this.sync(), log: options.log });
  }

  /** Something else that holds an account in memory and forgets it with the rest. */
  alsoForget(forget: (user: string) => void): void {
    this.#alsoForget.push(forget);
  }

  /**
   * Marks `user` (and, for a person, the page accounts named) as being deleted, and starts the
   * deletion's steps. What the mark ends in this process ends now: the streams of the sessions it
   * ended. The person is taken off the page accounts they manage with others when the mark is made,
   * and the sources they made for those end here.
   */
  begin(user: string, options: { by: 'person' | 'admin'; pageAccounts: readonly string[] | 'all'; admin?: string }): ReturnType<ServerParts['accounts']['beginDeletion']> {
    const result = this.#server.accounts.beginDeletion(user, { by: options.by, pageAccounts: options.pageAccounts });
    if (!result.ok) return result;
    const others = result.accounts.slice(1);
    // An administrator in the page is named; never an address.
    const by = options.admin ? `admin @${options.admin}` : options.by;
    this.#options.log(`account.deleting @${user} by ${by}${others.length > 0 ? `, with its page accounts ${others.map((a) => `@${a}`).join(' ')}` : ''}`);
    for (const off of result.takenOff) this.#sourcesEnded(off.account, off.sources);
    this.#retired();
    this.#marked(result.accounts);
    for (const account of result.accounts) {
      if (this.#options.afterStep?.(account, 'marked') === 'stop') this.#stopped.add(account);
      else void this.run(account);
    }
    return result;
  }

  /** The sources that a person made for `account` ended, as they manage it no longer. */
  #sourcesEnded(account: string, sources: readonly { id: string }[]): void {
    for (const source of sources) this.#server.publishes.dropSource(source.id);
    if (sources.length > 0) this.#ctx.bus.publish(account, { event: 'sources', data: {} });
  }

  /** The copy of the retired handles (syncRetiredHandles); a failure to write it is logged, not fatal. */
  #retired(): void {
    try {
      syncRetiredHandles(this.#ctx.config.dataDir, this.#server.accounts);
    } catch (error) {
      this.#options.log(`account.retired-file-failed: ${(error as Error).message}`);
    }
  }

  /** What a mark ends at once in this process: sessions' streams, the board's and the page's streams. */
  #marked(accounts: readonly string[]): void {
    const server = this.#server;
    this.#ctx.sessionStreams.recheck();
    for (const account of accounts) {
      this.#seen.add(account);
      this.#ctx.bus.disconnect(account);
      server.pageBus.disconnect(account);
      for (const hash of this.#linkHashes(account)) server.publicBus.disconnect(hash);
    }
    server.invitations.changed();
  }

  /** Looks at every mark: goes on with those nobody works on here, and forgets what is past `disk`. */
  sync(): void {
    if (this.#closing.signal.aborted) return;
    let marks: DeletionRecord[];
    try {
      marks = this.#server.accounts.deletions();
    } catch {
      // The database closed under a hub that is ending.
      return;
    }
    const present = new Set(marks.map((m) => m.user));
    // A mark another process made (the admin CLI): its sessions' streams and the board's end here too.
    const fresh = marks.filter((m) => !this.#seen.has(m.user)).map((m) => m.user);
    if (fresh.length > 0) this.#marked(fresh);
    for (const mark of marks) {
      if (stepIndex(mark.step) > stepIndex('disk') && !this.#forgotten.has(mark.user)) {
        void this.#forget(mark.user).catch((error: unknown) => this.#options.log(`account.forget-failed: ${(error as Error).name}`));
      }
      if (!this.#running.has(mark.user) && !this.#stopped.has(mark.user)) void this.run(mark.user);
    }
    for (const set of [this.#forgotten, this.#seen]) for (const user of [...set]) if (!present.has(user)) set.delete(user);
  }

  /** Carries out the steps for one marked account, from the step after the last one done. One run at a time per account. */
  run(user: string): Promise<void> {
    const running = this.#running.get(user);
    if (running) return running;
    const work = this.#work(user)
      .catch((error: unknown) => {
        // Tried again at the next look; the step that failed was not recorded.
        this.#options.log(`account.delete-failed @${user}: ${(error as Error).message}; tried again in a moment`);
      })
      .finally(() => {
        if (this.#running.get(user) === work) this.#running.delete(user);
      });
    this.#running.set(user, work);
    return work;
  }

  /**
   * A `remove` ended (provisioning.ts). While the deletion has not come to its `workspace` step, that
   * step reads it. After it (the remove ended once the workspace already waited for the administrator),
   * one that ended well ends the entry: the provisioner removed the workspace after all.
   */
  removeEnded(row: JobRow, ok: boolean, code: string | null): void {
    const accounts = this.#server.accounts;
    const mark = accounts.deletions().find((one) => one.handle === row.handle);
    if (mark && stepIndex(mark.step) < stepIndex('workspace')) return;
    // A `remove` of an account that is not being deleted, and whose workspace waits for nobody, is the
    // provisioning's alone.
    if (!mark && !accounts.workspaceRemovals().some((removal) => removal.handle === row.handle)) return;
    if (ok && mark) accounts.deletionJob(mark.user, REMOVED);
    if (ok && accounts.endWorkspaceRemoval(row.handle)) {
      this.#options.log(`account.workspace-removed @${row.handle}: the provisioner removed it after all`);
      this.#server.invitations.changed();
    } else if (!ok) this.#options.log(`account.remove-failed @${row.handle} ${code ?? 'failed'}: the workspace still waits for the administrator`);
    this.#server.provisioning?.forgetJob(row.id);
  }

  /**
   * An administrator says the workspace of a deleted account is removed: the entry goes, and a
   * `remove` of it that has not begun. False when there was no entry.
   */
  workspaceRemoved(handle: string, by: string): 'removed' | 'unknown' | { listed: string; reportedAt: string | null } {
    const accounts = this.#server.accounts;
    if (!accounts.workspaceRemovals().some((removal) => removal.handle === handle)) return 'unknown';
    // Not on the administrator's word while a provisioner still reports the workspace on its machine
    // (which machine, and when it reported).
    const listing = accounts.inventoryListing(handle);
    if (listing !== null) return { listed: listing.machine, reportedAt: listing.reportedAt };
    if (!accounts.endWorkspaceRemoval(handle)) return 'unknown';
    const mark = accounts.deletions().find((one) => one.handle === handle);
    if (mark) accounts.deletionJob(mark.user, REMOVED);
    this.#server.provisioning?.endRemove(handle);
    this.#options.log(`account.workspace-removed @${handle} by @${by}`);
    this.#server.invitations.changed();
    return 'removed';
  }

  /** Tests: resolves once every deletion this process works on has done what it can now. */
  async settled(): Promise<void> {
    while (this.#running.size > 0) await Promise.all([...this.#running.values()]);
  }

  /**
   * Resolves once no step is under way any more: until then the database and the accounts' files stay open,
   * and afterwards nothing is written to the disk. A step cut short is done again at the next start.
   */
  async close(): Promise<void> {
    this.#closing.abort();
    this.#rounds.close();
    if (this.#cleanup?.timer) clearTimeout(this.#cleanup.timer);
    this.#cleanup = null;
    await this.settled();
  }

  /**
   * After the mark went. The account's folders go once more: a write that arrived after the disk step
   * may have brought a folder back. The database's log is
   * written into it and emptied, so that the files hold none of the rows the deletion wrote over
   * (#truncateLog).
   */
  #ended(mark: DeletionRecord): void {
    this.#removeFolders(mark.user);
    this.#truncateLog(mark.mailTo);
  }

  #removeFolders(user: string): void {
    if (!isAccountId(user)) return;
    const dataDir = this.#ctx.config.dataDir;
    for (const dir of [path.join(dataDir, 'users', user), path.join(dataDir, 'uploads', user), path.join(dataDir, 'publish', user)]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (error) {
        this.#options.log(`account.folder-left @${user}: ${(error as Error).message}`);
      }
    }
  }

  /**
   * The old versions of the pages the deletion changed stay in the write-ahead log, and a deleted row's
   * bytes in the database file, until a checkpoint copies the pages back and the log is emptied
   * (`wal_checkpoint(TRUNCATE)`). Asked for once the mark went, and again every few seconds while a
   * reader of another connection holds it back or the person's mail (whose row names the handle) still
   * waits to be sent; given up after about 10 minutes, until the next deletion asks again.
   */
  #truncateLog(mailTo: string | null): void {
    const cleanup = this.#cleanupState();
    cleanup.hub = true;
    if (mailTo) cleanup.waitFor.add(mailTo.toLowerCase());
    this.#cleanupNow(cleanup);
  }

  /** What forgetPerson's scrubs came to: those held back are tried again with the log, a large one is said in the log. */
  #scrubbed(result: { held: string[]; large: LargeFile[] }): void {
    for (const { account, bytes } of result.large) this.#largeFile(account, bytes);
    this.#scrubLater(result.held);
  }

  /**
   * A data file that is not written anew, as that would hold the person's writes for too long (crates/storage):
   * its log is emptied, and the hub's log says so.
   */
  #largeFile(user: string, bytes: number): void {
    this.#options.log(
      `account.scrub-large @${user}: users/${user}/data.sqlite is ${(bytes / 1024 / 1024).toFixed(1)} MB, too large to be written anew; its log is emptied, and what it freed before its connections overwrote freed bytes may remain`,
    );
  }

  /** Data files a step changed that another connection held back, tried again with the log. */
  #scrubLater(users: readonly string[]): void {
    if (users.length === 0) return;
    const cleanup = this.#cleanupState();
    for (const user of users) cleanup.files.add(user);
    this.#cleanupNow(cleanup);
  }

  #cleanupState(): Cleanup {
    if (!this.#cleanup) {
      this.#cleanup = { hub: false, waitFor: new Set(), files: new Set(this.#heldFiles), tries: 0, timer: null, running: false };
      this.#heldFiles.clear();
    }
    return this.#cleanup;
  }

  /** A new deletion asks anew: its tries begin again, and the next one is now (or once the one running ends). */
  #cleanupNow(cleanup: Cleanup): void {
    cleanup.tries = 0;
    if (cleanup.running) return;
    if (cleanup.timer) clearTimeout(cleanup.timer);
    cleanup.timer = null;
    void this.#cleanupTry(cleanup);
  }

  async #cleanupTry(cleanup: Cleanup): Promise<void> {
    if (this.#closing.signal.aborted || this.#cleanup !== cleanup) return;
    cleanup.running = true;
    try {
      for (const user of [...cleanup.files]) {
        const answer = await this.#ctx.accountFiles.scrub(user).catch((error: Error) => ({ failed: error.message }));
        if (this.#closing.signal.aborted) return;
        if (answer === 'busy') continue;
        cleanup.files.delete(user);
        if (answer === 'done') continue;
        if ('failed' in answer) this.#options.log(`account.scrub-failed @${user}: ${answer.failed}`);
        else this.#largeFile(user, answer.large);
      }
      if (cleanup.hub) {
        const db = this.#server.db;
        for (const address of [...cleanup.waitFor]) if (!db.prepare('SELECT 1 FROM mail_waiting WHERE lower(recipient) = ?').get(address)) cleanup.waitFor.delete(address);
        if (cleanup.waitFor.size === 0 && checkpointNow(db)) {
          cleanup.hub = false;
          this.#options.log('account.checkpoint: the database log is written back and emptied');
        }
      }
    } catch {
      // The database closed under a hub that is ending.
      return;
    } finally {
      cleanup.running = false;
    }
    if (!cleanup.hub && cleanup.files.size === 0) {
      this.#cleanup = null;
      return;
    }
    if (cleanup.tries >= CHECKPOINT_TRIES) {
      this.#cleanup = null;
      if (cleanup.hub) this.#options.log('account.checkpoint-held: a reader or a waiting mail held the database log back; the next deletion asks again');
      if (cleanup.files.size > 0) this.#options.log(`account.scrub-held: another connection held ${cleanup.files.size} data ${cleanup.files.size === 1 ? 'file' : 'files'} back; the next deletion asks again`);
      for (const user of cleanup.files) this.#heldFiles.add(user);
      return;
    }
    cleanup.tries += 1;
    cleanup.timer = setTimeout(() => {
      cleanup.timer = null;
      void this.#cleanupTry(cleanup);
    }, this.#times.checkpointMs);
    cleanup.timer.unref();
  }

  /**
   * One process carries out a mark at a time, the one that holds its lease
   * (`account_deletions.lease_owner`), renewed while it works; a lease that is lost stops the work at
   * once, and a step is recorded only over the one before it, by the lease's owner. Without the lease,
   * this process leaves the mark to whoever holds it.
   */
  async #work(user: string): Promise<void> {
    const accounts = this.#server.accounts;
    if (this.#closing.signal.aborted || this.#stopped.has(user)) return;
    if (!accounts.takeDeletionLease(user, this.#owner, Date.now(), this.#times.leaseMs)) return;
    const lease = new AbortController();
    const signal = AbortSignal.any([lease.signal, this.#closing.signal]);
    const renew = setInterval(() => {
      try {
        if (!accounts.takeDeletionLease(user, this.#owner, Date.now(), this.#times.leaseMs)) lease.abort();
      } catch {
        lease.abort();
      }
    }, Math.max(10, Math.floor(this.#times.leaseMs / 3)));
    renew.unref();
    try {
      for (;;) {
        if (signal.aborted || this.#stopped.has(user)) return;
        const mark = accounts.deletion(user);
        if (!mark) return;
        const next = DELETION_STEPS[stepIndex(mark.step) + 1];
        if (next === undefined) {
          // Every step is done: the mark goes once every process has had time to see it.
          if (Date.now() - Date.parse(mark.stepAt) < this.#times.keepMs) return;
          if (!accounts.endDeletion(user, this.#owner)) return;
          this.#options.log(`account.deleted @${mark.handle}`);
          this.#server.events?.tell('account.deleted', { account: user });
          this.#ended(mark);
          return;
        }
        const done = await this.#step(next, mark, signal);
        if (!done || lease.signal.aborted) return;
        // `mailed` is recorded by the step itself, with its mail.
        if (next !== 'mailed' && !accounts.deletionStepIf(user, mark.step, next, this.#owner)) {
          this.#options.log(`account.step-lost @${user} ${next}: another process holds the deletion`);
          return;
        }
        this.#options.log(`account.step @${user} ${next}`);
        if (this.#options.afterStep?.(user, next) === 'stop') {
          this.#stopped.add(user);
          return;
        }
      }
    } finally {
      clearInterval(renew);
      try {
        accounts.releaseDeletionLease(user, this.#owner);
      } catch {
        // The database closed under a hub that is ending; the lease ends by itself.
      }
    }
  }

  /**
   * Does one step; false while it waits for something (the next look goes on), when it was cut short, or
   * when it was not recorded.
   */
  async #step(step: DeletionStep, mark: DeletionRecord, signal: AbortSignal): Promise<boolean> {
    switch (step) {
      case 'marked':
        return true;
      case 'logout':
        await this.#logout(mark, signal);
        return !signal.aborted;
      case 'tokens':
        this.#tokens(mark.user);
        return true;
      case 'remove':
        return this.#remove(mark);
      case 'database':
        return this.#database(mark, signal);
      case 'disk':
        await this.#disk(mark, signal);
        return !signal.aborted;
      case 'memory':
        await this.#forget(mark.user);
        return true;
      case 'workspace':
        return this.#workspace(mark);
      case 'mailed':
        return this.#mail(mark);
    }
  }

  // --- the steps ------------------------------------------------------------------------------

  /**
   * `logout` for every agent signed in, and up to 30 seconds for the answers; only for a runner that is
   * connected, and only for a workspace the server made: a workspace of one's own is the person's, and
   * nothing of the server reaches into it, not even to sign its agents out.
   */
  async #logout(mark: DeletionRecord, signal: AbortSignal): Promise<void> {
    const user = mark.user;
    const { triggers, accountRecords } = this.#server;
    if (mark.workspace !== 'provisioned' || !triggers.isOnline(user)) return;
    const report = agentReport(await accountRecords.last(user));
    if (signal.aborted) return;
    const waits: Promise<unknown>[] = [];
    for (const agent of AGENT_NAMES) {
      if (report[agent]?.signedIn !== true) continue;
      const sent = triggers.send(user, { type: 'logout', agent });
      const settled = sent ? triggers.settled(user, sent.id) : null;
      if (settled) waits.push(settled);
      this.#options.log(`account.logout @${user} ${agent}${sent ? '' : ': the runner went away'}`);
    }
    if (waits.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    let onLost: (() => void) | undefined;
    await Promise.race([
      Promise.all(waits),
      new Promise((resolve) => (timer = setTimeout(resolve, this.#times.logoutMs))),
      new Promise<void>((resolve) => {
        onLost = resolve;
        signal.addEventListener('abort', onLost, { once: true });
      }),
    ]);
    clearTimeout(timer);
    if (onLost) signal.removeEventListener('abort', onLost);
  }

  /** Every token of the account ends, and its runner is disconnected and refused. */
  #tokens(user: string): void {
    const server = this.#server;
    const db = server.db;
    const sources = (db.prepare('SELECT id FROM publish_sources WHERE user_id = ?').all(user) as { id: string }[]).map((r) => r.id);
    secureDelete(db, () => transaction(db, () => {
      db.prepare('DELETE FROM workspace_tokens WHERE user_id = ?').run(user);
      db.prepare('DELETE FROM publish_sources WHERE user_id = ?').run(user);
      db.prepare('DELETE FROM push_addresses WHERE owner_id = ?').run(user);
    }));
    for (const id of sources) server.publishes.dropSource(id);
    // A page account with another manager stays, without this person; the sources the person made for
    // it end with the person's place there. The mark takes the person off those already; this finds one
    // only where a mark did not.
    for (const account of server.accounts.managedBy(user)) {
      if (server.accounts.beingDeleted(account.id)) continue;
      const removed = server.accounts.removeManager(account.id, user, user);
      if (removed.ok) this.#sourcesEnded(account.id, removed.value);
    }
    server.triggers.disconnect(user);
    // The tokens of its runs, and the two of a check that is going.
    server.checks.forget(user);
    server.chat.forget(user);
    server.jobs.forget(user);
  }

  /**
   * For a workspace the server made, every job of it that has not begun ends and `remove` is queued
   * once none runs (only a deletion queues a `remove`). A managed account whose workspace was never
   * made has nothing to remove: its create ends here. False while a job that began still runs.
   */
  #remove(mark: DeletionRecord): boolean {
    if (mark.job !== null) return true;
    const accounts = this.#server.accounts;
    if (mark.workspace !== 'provisioned') {
      accounts.deletionJob(mark.user, NO_WORKSPACE);
      return true;
    }
    const provisioning = this.#server.provisioning;
    const made = this.#workspaceMade(mark);
    if (!provisioning) {
      accounts.deletionJob(mark.user, made ? NO_PROVISIONER : NO_WORKSPACE);
      return true;
    }
    const queued = provisioning.queueRemove(mark.handle, made);
    if (queued === 'busy') return false;
    accounts.deletionJob(mark.user, queued ?? NO_WORKSPACE);
    if (queued) this.#options.log(`account.remove @${mark.user} queued ${queued}`);
    return true;
  }

  /**
   * Whether the server made a workspace for the account: a create the provisioner accepted, or a runner
   * that was ever heard from (a workspace made by hand, without the provisioner).
   */
  #workspaceMade(mark: DeletionRecord): boolean {
    const db = this.#server.db;
    const accepted = db.prepare("SELECT 1 FROM workspace_jobs WHERE handle = ? AND type = 'create' AND (step IS NOT NULL OR ready_at IS NOT NULL OR state = 'done')").get(mark.handle);
    return Boolean(accepted) || this.#server.runnersSeen.lastSeen(mark.user) !== null;
  }

  /**
   * In one transaction, the account and everything in the hub's database that refers to it. Its
   * invitation stays, marked as used by an account that was deleted. Before it, while the shares and
   * lists still say so, its name as the last writer goes from the data of the owners whose tiles it
   * could change, in pieces (AccountFiles.forgetPerson); the disk step looks at every other account's data
   * after. False when the lease was lost meanwhile.
   */
  async #database(mark: DeletionRecord, signal: AbortSignal): Promise<boolean> {
    const server = this.#server;
    const db = server.db;
    const user = mark.user;
    this.#scrubbed(await this.#ctx.accountFiles.forgetPerson({ id: user, handle: mark.handle }, this.#couldWrite(user), false));
    if (signal.aborted) return false;
    // What memory holds of rows that go, read before they go: the library's entries (and their vectors
    // in every process's index), the waiting mails to the account's address.
    const entries = server.library.withdrawAll(user);
    for (const id of entries) server.embed?.forgetEntry(id);
    if (entries.length > 0) server.embed?.libraryChanged();
    // Only the account's own mails, not one to the administrator that shares its address.
    if (mark.mailTo) server.mail?.forgetTo(mark.mailTo, ADMIN_MAIL_KINDS);
    const job = mark.job !== null && mark.job.startsWith('pj_') ? mark.job : '';
    const jobs = (db.prepare('SELECT id FROM workspace_jobs WHERE handle = ? AND id != ?').all(mark.handle, job) as { id: string }[]).map((r) => r.id);
    // Its questions and answers go with its row; those they concern hear of it once they are gone.
    const askedLeft = server.asks.leaving(user);
    // So do the rights to notes it showed or was shown; the copies that only it saw go right after.
    const notesLeft = server.entryShares.leaving(user);
    // What the step deletes is overwritten in the database's file, not only freed.
    secureDelete(db, () => transaction(db, () => {
      // The invitation it accepted is marked (its account deleted), and names it no more;
      // one it made names no maker; one still open for its handle is withdrawn.
      db.prepare('UPDATE invites SET used_by = NULL, handle = NULL WHERE used_by = ?').run(user);
      db.prepare('UPDATE invites SET made_by = NULL WHERE made_by = ?').run(user);
      db.prepare('UPDATE invites SET handle = NULL, withdrawn_at = COALESCE(withdrawn_at, ?) WHERE handle = ?').run(new Date().toISOString(), mark.handle);
      // Columns without a foreign key that name a person who acted for a page account that stays: the
      // page account itself is named instead (its entry, its proposal, its tile).
      db.prepare('UPDATE library_versions SET offered_by = (SELECT e.user_id FROM library_entries e WHERE e.id = library_versions.entry_id) WHERE offered_by = ?').run(user);
      db.prepare("UPDATE gallery_proposals SET made_by = COALESCE(user_id, '') WHERE made_by = ?").run(user);
      // Its proposals to the gallery that were never sent go; one that was sent stays as the record of
      // what the gallery got (the idea's name, version, title and hash, the branch, the pull request and
      // its state), without the account, its handle, its entry, who pressed for it and its files (its
      // project's among them). The handle stays public at the gallery's host, in the commit and the
      // pull request it consented to.
      db.prepare("DELETE FROM gallery_proposals WHERE user_id = ? AND state IN ('waiting', 'declined', 'refused')").run(user);
      db.prepare(
        "UPDATE gallery_proposals SET user_id = NULL, handle = '', entry_id = NULL, made_by = '', files = '[]', project = CASE WHEN project IS NULL THEN NULL ELSE json_set(project, '$.files', json('[]')) END WHERE user_id = ?",
      ).run(user);
      // Where another account's tile names it as who offered it: the server's name stands there instead.
      db.prepare('UPDATE widget_origins SET author_name = ?, author_id = NULL WHERE author_id = ?').run(this.#ctx.config.appName, user);
      // The workspace's other jobs (the remove step ended every one); the `remove` stays until it ends.
      db.prepare('DELETE FROM workspace_jobs WHERE handle = ? AND id != ?').run(mark.handle, job);
      db.prepare('DELETE FROM mail_waiting WHERE lower(recipient) = lower(?) AND kind NOT IN (SELECT value FROM json_each(?))').run(mark.mailTo ?? '', JSON.stringify(ADMIN_MAIL_KINDS));
      // What the logs of others say of sharing with it, by name and handle.
      db.prepare("DELETE FROM share_log WHERE CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END = ?").run(mark.handle);
      // Everything else refers to the account by a foreign key, and goes with its row.
      db.prepare('DELETE FROM users WHERE id = ?').run(user);
    }));
    askedLeft();
    await notesLeft();
    for (const id of jobs) server.provisioning?.forgetJob(id);
    return true;
  }

  /**
   * The owners whose tiles `person` may change: those that share one for editing with them, with a list
   * they are on, or with everyone on this server. The person's own page accounts are not among them: what a
   * manager writes as the page account names the page account.
   */
  #couldWrite(person: string): string[] {
    const rows = this.#server.db
      .prepare(
        `SELECT a.owner_id AS owner FROM audience_lists a JOIN list_members m ON m.list_id = a.list_id WHERE a.access = 'edit' AND m.user_id = ?
         UNION SELECT owner_id AS owner FROM person_shares WHERE access = 'edit' AND person_id = ?
         UNION SELECT owner_id AS owner FROM instance_shares WHERE access = 'edit'`,
      )
      .all(person, person) as { owner: string }[];
    return rows.map((r) => r.owner).filter((owner) => owner !== person);
  }

  /**
   * What the hub's disk holds of the account: its folder (its widgets' data, its chat, snapshots, sites,
   * history, given files and pictures, the board's hand-over, its background), its waiting uploads,
   * publishes on their way, its hold, its host names; its name as the last writer in other accounts'
   * data; and the snapshots' files only it used (collected by the snapshot store's collector, which lets
   * the loop run between its pieces).
   */
  async #disk({ user, handle }: DeletionRecord, signal: AbortSignal): Promise<void> {
    if (!isAccountId(user)) return;
    const server = this.#server;
    const dataDir = this.#ctx.config.dataDir;
    await this.#ctx.accountFiles.forget(user);
    // In pieces, the loop let run between them; also where a share that ended earlier let the person
    // write.
    this.#scrubbed(await this.#ctx.accountFiles.forgetPerson({ id: user, handle }, [], true));
    server.snapshots.forget(user);
    server.sites.store.forget(user);
    await server.hubBoards.history.clear(user);
    server.uploads.forget(user);
    server.publishes.forgetUser(user);
    releaseWorkspace(dataDir, user, null);
    // The running hub reads the file again once it changed (site-hosts.ts).
    removeSiteHostsOf(dataDir, user);
    // Its suspension goes from the record of takedowns: the record keeps nothing of a deleted account.
    try {
      forgetTakedowns(dataDir, [{ kind: 'account', subject: user }]);
    } catch (error) {
      this.#options.log(`takedown.file-failed: ${path.join(dataDir, TAKEDOWNS_FILE)} keeps the suspension of @${user} (${(error as Error).message}). ${TAKEDOWNS_REMEDY}`);
    }
    await fs.promises.rm(path.join(dataDir, 'users', user), { recursive: true, force: true });
    await fs.promises.rm(path.join(dataDir, 'uploads', user), { recursive: true, force: true });
    await fs.promises.rm(path.join(dataDir, 'publish', user), { recursive: true, force: true });
    // The files of the snapshots that only this account's views linked.
    await server.snapshots.collect({ signal });
  }

  /** What this process's memory holds of the account, and its streams. */
  async #forget(user: string): Promise<void> {
    const server = this.#server;
    const ctx = this.#ctx;
    this.#forgotten.add(user);
    ctx.bus.disconnect(user);
    server.pageBus.disconnect(user);
    ctx.sessionStreams.recheck();
    server.triggers.disconnect(user);
    ctx.runtimeErrors.forgetUser(user);
    server.snapshots.forget(user);
    server.sites.store.forget(user);
    server.hubBoards.forgetAccount(user);
    server.chat.forget(user);
    server.checks.forget(user);
    server.logins.workspaceOffline(user);
    server.connects.workspaceOffline(user);
    server.queries.offline(user);
    server.queries.forget(user);
    server.jobs.forget(user);
    server.runnerUploads.forget(user);
    server.pictures.forget(user);
    server.embed?.forget(user);
    server.judge.forget(user);
    server.channels.forget(user);
    server.codes?.forgetPerson(user);
    server.passkeys?.challenges.forgetPerson(user);
    server.publishes.forgetUser(user);
    server.projects.forget(user);
    server.sleep.forget(user);
    server.secretReports.forget(user);
    server.runnersSeen.forget(user);
    server.accountRecords.forget(user);
    for (const forget of this.#alsoForget) forget(user);
    server.busyNow.changed();
    // What a late request of this process wrote after the disk's step (a file arriving when its token
    // ended) goes too: the account's row is gone, so nothing of the folder is anyone's.
    await ctx.accountFiles.forget(user);
    if (isAccountId(user) && !server.accounts.user(user)) {
      const dataDir = this.#ctx.config.dataDir;
      for (const dir of [path.join(dataDir, 'users', user), path.join(dataDir, 'uploads', user), path.join(dataDir, 'publish', user)]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Where the workspace goes. A `remove` that ended well: the volumes' day from the provisioner;
   * one that failed (removals off: `invalid_job`), no provisioner, or none that answered within the
   * wait: the workspace waits for the administrator, with an entry in the administrators' list, a line
   * in the log and one mail to ADMIN_MAIL. False while the `remove` runs or the inventory is awaited.
   */
  #workspace(mark: DeletionRecord): boolean {
    const server = this.#server;
    if (mark.workspace !== 'provisioned' || mark.job === null || mark.job === NO_WORKSPACE) return true;
    if (mark.job === NO_PROVISIONER) {
      this.#waitsForAdministrator(mark, 'no_provisioner');
      return true;
    }
    const row = server.provisioning?.job(mark.job) ?? null;
    if (!row) {
      // The job is gone (the administrator said "Removed" meanwhile, which ends it).
      server.accounts.deletionDays(mark.user, ADMIN_REMOVE_DAYS);
      server.accounts.deletionJob(mark.user, REMOVED);
      return true;
    }
    if (row.state === 'failed') {
      this.#waitsForAdministrator(mark, row.code ?? 'failed');
      server.provisioning?.forgetJob(row.id);
      return true;
    }
    if (row.state !== 'done') {
      if (this.#now() - Date.parse(row.created_at) < this.#times.removeWaitMs) return false;
      // Nobody removed it in time; the job stays, and if it ends well later the entry goes (hub.ts).
      this.#waitsForAdministrator(mark, 'no_provisioner');
      return true;
    }
    const deleteAt = this.#deleteAt(mark.handle, row.updated_at, row.message);
    if (deleteAt === 'wait') return false;
    const days = deleteAt === null ? ADMIN_REMOVE_DAYS : Math.max(1, Math.ceil((deleteAt - Date.parse(row.updated_at)) / 86_400_000));
    if (deleteAt === null) this.#options.log(`account.remove-days @${mark.user}: the provisioner did not say when the volumes go; the mail says ${ADMIN_REMOVE_DAYS} days`);
    server.accounts.deletionDays(mark.user, days);
    // Its place is free from here (the mark used it while the workspace was there).
    server.accounts.deletionJob(mark.user, REMOVED);
    server.provisioning?.forgetJob(row.id);
    return true;
  }

  /**
   * When the provisioner deletes the volumes it kept: from an inventory it sent after the `remove`
   * ended, which names the workspace with its day; awaited for a while, then from what the `remove`'s
   * report said. Null when neither says.
   */
  #deleteAt(handle: string, endedAt: string, message: string | null): number | 'wait' | null {
    const ended = Date.parse(endedAt);
    for (const { reportedAt, inventory } of this.#server.provisioning?.inventories() ?? []) {
      if (Date.parse(reportedAt) < ended) continue;
      const entry = inventory.workspaces.find((w) => w.handle === handle);
      if (entry?.deleteAt && Number.isFinite(Date.parse(entry.deleteAt))) return Date.parse(entry.deleteAt);
    }
    if (this.#now() - ended < this.#times.inventoryWaitMs) return 'wait';
    const said = /deleted on (\d{4}-\d{2}-\d{2}T[0-9:.]+Z)/.exec(message ?? '')?.[1];
    return said && Number.isFinite(Date.parse(said)) ? Date.parse(said) : null;
  }

  /** The administrators' list's entry, its log line and its one mail to ADMIN_MAIL; the person's mail says 7 days. */
  #waitsForAdministrator(mark: DeletionRecord, reason: string): void {
    const server = this.#server;
    const until = new Date(Date.parse(mark.startedAt) + ADMIN_REMOVE_DAYS * 86_400_000).toISOString();
    server.accounts.deletionDays(mark.user, ADMIN_REMOVE_DAYS);
    if (!server.accounts.addWorkspaceRemoval({ handle: mark.handle, deletedAt: mark.startedAt, until, reason })) return;
    server.invitations.changed();
    this.#options.log(`account.workspace-waits @${mark.user} ${reason}: remove it by hand by ${until.slice(0, 10)} (${removeCommand(mark.handle)}), then say so in the administrators' list`);
    const mail = server.mail;
    if (mail?.settings.adminMail) {
      mail.queueText(
        'workspace-removal',
        mail.settings.adminMail,
        adminMail('workspace-removal', { app: this.#ctx.config.appName, handle: mark.handle, until: until.slice(0, 10), command: removeCommand(mark.handle), reason }),
      );
    } else this.#options.log(`mail.no-admin-mail workspace-removal @${mark.user}`);
  }

  /**
   * The one mail after, to a confirmed address, in the person's language; recorded with the step, by
   * the lease's owner only, so that it goes once and not once from each process.
   */
  #mail(mark: DeletionRecord): boolean {
    const server = this.#server;
    const to = mark.mailTo ? parseAddress(mark.mailTo) : null;
    const mail = server.mail;
    const recorded = transaction(server.db, () => {
      if (!server.accounts.deletionStepIf(mark.user, 'workspace', 'mailed', this.#owner)) return false;
      if (!to || !mail || mark.kind !== 'person') return true;
      const workspace = mark.workspace === 'byo' ? 'own' : mark.workspace === 'provisioned' && mark.days !== null ? 'managed' : 'none';
      mail.queueText(
        'account-deleted',
        to,
        accountDeletedMail(mark.language ?? 'en', { app: this.#ctx.config.appName, handle: mark.handle, by: mark.by, workspace, days: String(mark.days ?? ADMIN_REMOVE_DAYS) }),
      );
      return true;
    });
    if (!recorded) {
      this.#options.log(`account.step-lost @${mark.user} mailed: another process holds the deletion`);
      return false;
    }
    if (mark.mailTo && !server.mail) this.#options.log(`mail.not-set-up account-deleted @${mark.user}`);
    return true;
  }

  // --- helpers --------------------------------------------------------------------------------

  #linkHashes(user: string): string[] {
    return (this.#server.db.prepare('SELECT hash FROM public_links WHERE owner_id = ?').all(user) as { hash: string }[]).map((r) => r.hash);
  }
}
