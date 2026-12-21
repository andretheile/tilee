// Accounts in server mode, kept in {DATA_DIR}/hub.sqlite. Invite
// codes, reset codes, session ids and workspace tokens are stored only as SHA-256 hashes, and
// passwords only as scrypt hashes. The admin CLI opens the same file from another process, so
// every multi-step change runs in an IMMEDIATE transaction.
//
// The tables and the steps of the schema are in schema.ts; migrate() brings a database to them.

import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { LOCAL_USER, USER_ID_PATTERN } from './config.ts';
import { identityTaken, insertIdentity, type NewIdentity } from './identity-store.ts';
import { LOWEST_SCHEMA_VERSION, MIGRATIONS, SCHEMA, SCHEMA_VERSION } from './schema.ts';
import { hashPassword, hashSecret, randomSecret } from './secrets.ts';
import { checkDisplayName } from './shared/names.ts';
import {
  isLanguage,
  isReservedHandle,
  isServerHandle,
  type AccountCame,
  type AccountUser,
  type AdminAccount,
  type InvitationState,
  type Language,
  type Places,
  type Registration,
  type SleepState,
  type UserWorkspaceMode,
  type WorkspaceSetup,
} from './shared/types.ts';
import { Database } from './sqlite-db.ts';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Records of ended invitations are deleted this long after they ended. */
export const INVITATION_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
/** The administrators' list shows at most this many ended invitations, newest first. */
const ENDED_INVITATIONS_SHOWN = 50;
export const RESET_TTL_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A session's last use is written at most this often; the cookie is renewed at the same time. */
const SESSION_TOUCH_MS = 60 * 60 * 1000;
export const TOKEN_PREFIX = 'bw_';
const TOKEN_PATTERN = /^bw_[A-Za-z0-9_-]{43}$/;

// The deployer reads these two of an image's hub/dist/accounts.js (tools/deploy/deploy, image_schema).
export { LOWEST_SCHEMA_VERSION, SCHEMA_VERSION };

/** An invitation's id: `iv_` and 12 url-safe characters. */
function newInvitationId(): string {
  return `iv_${randomBytes(9).toString('base64url')}`;
}

const INVITATION_ID_PATTERN = /^iv_[A-Za-z0-9_-]{12}$/;

/** A new person's `builder_off_at`, from the default an administrator set: the time given (`?`) or NULL. */
const NEW_BUILDER_OFF = '(SELECT CASE new_builder_off WHEN 1 THEN ? END FROM hub_settings WHERE id = 1)';

export function hubDbPath(dataDir: string): string {
  return path.join(dataDir, 'hub.sqlite');
}

export function openHubDb(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(hubDbPath(dataDir));
  // secure_delete: what is deleted is overwritten in its page, such as a mail that waited.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = FAST;');
  migrate(db);
  return db;
}

function schemaVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/**
 * Brings the database to SCHEMA_VERSION. A database without tables at version 0 is new: SCHEMA
 * makes it at LOWEST_SCHEMA_VERSION. Each step runs once, in an IMMEDIATE transaction that also sets
 * the new version, so a step either happens completely or not at all, and a second process (the
 * admin CLI) that opens the file at the same moment waits and then finds it done. Running it again
 * on a migrated database does nothing. A database from newer code, and one older than
 * LOWEST_SCHEMA_VERSION, are refused, and nothing in them is changed. `steps` is MIGRATIONS but in
 * the tests of the mechanism, which give made-up steps.
 */
export function migrate(db: DatabaseSync, steps: readonly string[] = MIGRATIONS): void {
  const target = LOWEST_SCHEMA_VERSION + steps.length;
  const found = schemaVersion(db);
  if (found > target) {
    throw new Error(`hub.sqlite has schema version ${found}, newer than this hub (${target}); update the hub`);
  }
  if (found === target) return;
  transaction(db, () => {
    let version = schemaVersion(db);
    if (version === 0 && !hasTables(db)) {
      db.exec(SCHEMA);
      version = LOWEST_SCHEMA_VERSION;
      db.exec(`PRAGMA user_version = ${version}`);
    }
    if (version < LOWEST_SCHEMA_VERSION) {
      throw new Error(`hub.sqlite has schema version ${version}, older than this hub reads (${LOWEST_SCHEMA_VERSION} and later); nothing in it was changed. No version of Tilee reads it: move it out of the data folder, and the hub starts with a new one`);
    }
    for (; version < target; version++) {
      db.exec(steps[version - LOWEST_SCHEMA_VERSION]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }
  });
}

function hasTables(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' LIMIT 1").get() !== undefined;
}

/**
 * What `fn` deletes is overwritten with
 * zeros, also where a whole page is freed (the connection's `secure_delete` is FAST otherwise, which
 * leaves freed pages as they were). For the deletion's own writes; the setting is the connection's,
 * and `fn` runs synchronously, so nothing else of the hub writes meanwhile.
 */
export function secureDelete<T>(db: DatabaseSync, fn: () => T): T {
  const before = (db.prepare('PRAGMA secure_delete').get() as { secure_delete: number }).secure_delete;
  db.exec('PRAGMA secure_delete = ON');
  try {
    return fn();
  } finally {
    db.exec(`PRAGMA secure_delete = ${before === 1 ? 'ON' : before === 2 ? 'FAST' : 'OFF'}`);
  }
}

/** Runs `fn` in an IMMEDIATE transaction, so a second process cannot interleave. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** A person signs in; a page account stands for a thing and never signs in. */
type AccountKind = 'person' | 'page';

/**
 * What one change of an account's workspace mode did: `toHub` when the
 * board came (back) to the hub, with whether a workspace had taken the hub's board over before
 * (`handedOver`; false when the hand-over still waited, so that the board and its history are the
 * hub's as they were). The caller then awaits `boardCameToHub` (hub-board.ts).
 */
/** A hand-over's id in `users.board_handover`. */
const HANDOVER_ID = /^[0-9a-f]{40}$/;
/** The other two values of the column: the board came back and is still to be brought back. */
const BACK_TAKEN = 'back';
const BACK_WAITED = 'back-waited';

export interface WorkspaceMove {
  from: UserWorkspaceMode;
  to: UserWorkspaceMode;
  toHub: { handedOver: boolean } | null;
}

export interface UserRecord {
  id: string;
  name: string;
  createdAt: string;
  kind: AccountKind;
  workspaceMode: UserWorkspaceMode;
}

/** A session, and the page account it acts for, if any. */
interface SessionRecord {
  user: UserRecord;
  /** The page account this session acts for, while its user still manages it. */
  actingAs: UserRecord | null;
  renewed: boolean;
}

type PageAccountResult =
  | { ok: true; account: UserRecord }
  | { ok: false; reason: HandleProblem | 'too_many' | 'not_a_person' | 'accounts_full' }
  | { ok: false; reason: 'too_many_today'; retryAt: string };

/**
 * How many page accounts a person makes in 24 hours from the page, so that nobody retires handles in
 * a loop of making page accounts and deleting them. The admin CLI's are not counted.
 */
export const PAGE_ACCOUNTS_PER_DAY = 5;

/**
 * The refusal `not_owner` (403) of a manager who is not the page account's owner and removes another
 * manager or deletes it.
 */
export const NOT_OWNER_MESSAGE = 'only the owner of this page account, its longest-standing manager, can remove other managers or delete it';

/** A row of adminAccounts' query. */
interface AdminAccountRow {
  id: string;
  name: string;
  created_at: string;
  kind: string;
  workspace_mode: string;
  suspended_at: string | null;
  address: string | null;
  verified_at: string | null;
  invited: number | null;
  made_by: string | null;
  onboarded: number;
  managers: string | null;
  runner_seen: string | null;
  sleep: string | null;
  person_seen: string | null;
  page_seen: string | null;
  deleting: number;
  builder_off_at: string | null;
}

interface UserListing extends UserRecord {
  hasToken: boolean;
  lastSeen: string | null;
}

export type HandleProblem = 'invalid' | 'reserved' | 'taken';

type AcceptResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: 'invalid_invite' | 'handle_mismatch' | 'registration_closed' | 'no_places_left' | 'address_taken' | 'identity_taken' | HandleProblem };

type OpenSignupResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: 'registration_closed' | 'accounts_full' | 'address_taken' | 'identity_taken' | HandleProblem };

/**
 * What an open sign-up is held to: REGISTRATION, MAX_ACCOUNTS (and MAX_PEOPLE), and the proven
 * address. The account it makes is always a board on the hub (`hub`): no open sign-up queues a
 * workspace on the server.
 */
interface OpenSignupRules {
  registration: Registration;
  maxAccounts: number;
  /** MAX_PEOPLE; null or left out: no such limit. */
  maxPeople?: number | null;
  address: { lookup: string; display: string };
  /** The hash of the terms the person accepted, kept with the account; null or left out on a server without terms. */
  terms?: string | null;
  /** The sign-in through a provider the account is made with (and without a password): see AcceptRules. */
  identity?: NewIdentity;
}

/** `AccountStore.accountCounts()`: every account, and the persons among them. */
export interface AccountCounts {
  accounts: number;
  persons: number;
}

/** What a new person's account is held to: MAX_ACCOUNTS, and MAX_PEOPLE where it is set. */
export interface AccountLimits {
  maxAccounts: number;
  maxPeople: number | null;
}

/**
 * How many more persons the server takes now: the smaller of MAX_PEOPLE
 * less the persons (where it is set) and MAX_ACCOUNTS less every account, never below 0.
 */
export function peopleLeft(counts: AccountCounts, limits: AccountLimits): number {
  const byAccounts = limits.maxAccounts - counts.accounts;
  const byPeople = limits.maxPeople === null ? byAccounts : limits.maxPeople - counts.persons;
  return Math.max(0, Math.min(byAccounts, byPeople));
}

/** The limit a new person's account meets now, MAX_ACCOUNTS before MAX_PEOPLE, or null while there is room. */
export function personLimitMet(counts: AccountCounts, limits: AccountLimits): 'MAX_ACCOUNTS' | 'MAX_PEOPLE' | null {
  if (counts.accounts >= limits.maxAccounts) return 'MAX_ACCOUNTS';
  if (limits.maxPeople !== null && counts.persons >= limits.maxPeople) return 'MAX_PEOPLE';
  return null;
}

/** An account's confirmed address. */
interface StoredAddress {
  /** Lower case, domain in ASCII: what is looked up. */
  lookup: string;
  /** As typed, domain in lower case: what mails go to. */
  display: string;
  verifiedAt: string;
}

/**
 * What accepting an invitation is held to. The hub passes all three;
 * left out, there is no limit of places, registration is open, and no onboarding record is made (the
 * tests' accounts, made without these checks).
 */
interface AcceptRules {
  /** MAX_WORKSPACES. */
  total?: number;
  registration?: Registration;
  /** Make the account's onboarding record with it. */
  onboarding?: boolean;
  /**
   * With PROVISIONER_SOCKET set: queues the `create` job of the new account, in
   * the transaction that makes it (provisioning.ts, insertCreateJob).
   */
  queue?: (db: DatabaseSync, handle: string, now: string) => void;
  /**
   * The proven address of the new account, stored with it as confirmed. Refused
   * with `address_taken` when an account has it already.
   */
  address?: { lookup: string; display: string };
  /**
   * What the account is. `provisioned` (the default) on a server that
   * makes workspaces; `hub` where WORKSPACE_MODE is byo: a board on the hub, which uses no place, has no
   * onboarding record and gets no create job, whatever `onboarding` and `queue` say.
   */
  workspaceMode?: 'hub' | 'provisioned';
  /** The hash of the terms the person accepted, kept with the account; null or left out on a server without terms. */
  terms?: string | null;
  /**
   * The sign-in through a provider the account is made with, inserted in the same transaction, so
   * that an account without a password never exists without its way in. Refused with
   * `identity_taken` when an account has it already.
   */
  identity?: NewIdentity;
}

/** An invitation as stored, with the account it made. */
export interface InvitationRecord {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
  endedAt: string | null;
  madeBy: string | null;
  handle: string | null;
  /** The handle of the account it made, once used. */
  usedBy: string | null;
  /** That account, while it exists. */
  account: AccountUser | null;
}

type CreateInvitationResult =
  | { ok: true; code: string; invitation: InvitationRecord }
  | { ok: false; reason: 'no_places_left' | 'registration_closed' | HandleProblem };

interface InviteRow {
  id: string;
  handle: string | null;
  note: string | null;
  made_by: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  used_by: string | null;
  withdrawn_at: string | null;
  account_name: string | null;
}

const INVITE_COLUMNS = 'i.id, i.handle, i.note, i.made_by, i.created_at, i.expires_at, i.used_at, i.used_by, i.withdrawn_at, u.name AS account_name';

/** Whether an invite is open: not used, not withdrawn, not run out (`?` is now). */
const OPEN_INVITE = 'i.used_at IS NULL AND i.withdrawn_at IS NULL AND i.expires_at > ?';

interface UserRow {
  id: string;
  name: string;
  password: string;
  created_at: string;
  kind: string;
  workspace_mode: string;
}

interface DeletionRow {
  user_id: string;
  kind: string;
  workspace: string;
  by_whom: string;
  started_at: string;
  step: string;
  step_at: string;
  mail_to: string | null;
  language: string | null;
  job: string | null;
  days: number | null;
}

function deletionRecord(row: DeletionRow): DeletionRecord {
  return {
    user: row.user_id,
    kind: kindOf(row.kind),
    workspace: workspaceModeOf(row.workspace),
    by: row.by_whom === 'admin' ? 'admin' : 'person',
    startedAt: row.started_at,
    step: row.step,
    stepAt: row.step_at,
    mailTo: row.mail_to,
    language: isLanguage(row.language) ? row.language : null,
    job: row.job,
    days: row.days,
  };
}

const kindOf = (value: string): AccountKind => (value === 'page' ? 'page' : 'person');
const workspaceModeOf = (value: string): UserWorkspaceMode => (value === 'hub' || value === 'byo' ? value : 'provisioned');

/**
 * SQL that holds for the account `alias` (a row of `users`) while it is not suspended: neither by its
 * own mark nor, for a page account, by having no manager left who is not, so that a suspended person's
 * page accounts do not stay public.
 */
export function notSuspended(alias: string): string {
  // An account marked as being deleted is for everyone what a suspended
  // one is, and so is a manager that is being deleted for its page accounts.
  const going = (a: string) => `NOT EXISTS (SELECT 1 FROM account_deletions dd WHERE dd.user_id = ${a}.id)`;
  return `(${alias}.suspended_at IS NULL AND ${going(alias)} AND (${alias}.kind != 'page' OR EXISTS (SELECT 1 FROM page_managers sm JOIN users sp ON sp.id = sm.manager_id WHERE sm.account_id = ${alias}.id AND sp.suspended_at IS NULL AND ${going('sp')})))`;
}

/** A retired handle is kept this long, and no new account takes it meanwhile. */
export const RETIRED_KEEP_MS = 365 * 24 * 60 * 60 * 1000;

/** The key of the retired handles' HMAC, derived from the hub's secret ({DATA_DIR}/secret). */
export function retiredHandleKey(secret: Buffer): Buffer {
  return createHmac('sha256', secret).update('retired handles v1').digest();
}

/** A retired handle as `retired_handles` keeps it. */
function retiredHash(key: Buffer, handle: string): string {
  return createHmac('sha256', key).update(handle).digest('hex');
}

/** What an account is, at the moment it is marked as being deleted. */
export interface DeletionRecord {
  user: string;
  kind: AccountKind;
  /** The account's workspace mode then: `provisioned` is a workspace the server made. */
  workspace: UserWorkspaceMode;
  by: 'person' | 'admin';
  startedAt: string;
  /** The last step done (deletions.ts, DELETION_STEPS). */
  step: string;
  stepAt: string;
  /** For the mail that tells the person: the confirmed address, as mails go to it, and the language; null without one. */
  mailTo: string | null;
  language: Language | null;
  /**
   * The `remove` job queued for the workspace, once queued; `none` when there is
   * nothing to remove, `no_provisioner` when no provisioner can.
   */
  job: string | null;
  /** The days that mail promises until a workspace the server made is removed, once known. */
  days: number | null;
}

/** A workspace the server made that waits for the administrator to remove it. */
export interface WorkspaceRemoval {
  handle: string;
  deletedAt: string;
  since: string;
  /** The day the person's mail promised (7 days after the deletion where the administrator removes). */
  until: string;
  /** Why it waits: `no_provisioner`, or the code the `remove` ended with (`invalid_job` while removals are off). */
  reason: string;
}

/**
 * A page account with other managers that a person being deleted is taken off when the deletion
 * begins; `sources` are those the person made for it, which end.
 */
export interface TakenOff {
  account: string;
  sources: { id: string; name: string }[];
}

type DeletionRefusal = { ok: false; reason: 'not_found' | 'acting_as_page' | 'deleting' } | { ok: false; reason: 'last_manager'; pageAccounts: string[] };

export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase();
}

export class AccountStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  /** The key of the retired handles' HMAC; null in tests that make no deletion. */
  readonly #retiredKey: Buffer | null;
  #unknownUserHash: Promise<string> | null = null;
  /** What removes a folder an account to be made would take over (set by the hub and the admin CLI). */
  #beforeMade: ((user: string) => void) | null = null;

  /**
   * `retiredKey` (retiredHandleKey of the hub's secret) is given by the hub and the admin CLI, so that a
   * retired handle is taken for every way an account is made.
   */
  constructor(db: DatabaseSync, now: () => number = Date.now, retiredKey: Buffer | null = null) {
    this.#db = db;
    this.#now = now;
    this.#retiredKey = retiredKey;
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now() + offsetMs).toISOString();
  }

  /**
   * `fn` runs for every account about to be made, after every check said yes and before its row is
   * written, and removes what is in its folders.
   */
  beforeMade(fn: (user: string) => void): void {
    this.#beforeMade = fn;
  }

  /** A moment and its end `ttlMs` later, from one reading of the clock: the end is exactly `ttlMs` after it. */
  #isoSpan(ttlMs: number): [string, string] {
    const now = this.#now();
    return [new Date(now).toISOString(), new Date(now + ttlMs).toISOString()];
  }

  /**
   * A real hash of a random password, made once. Checking a password for an unknown handle against
   * it takes as long as for a real account, so the answer time does not reveal which handles exist.
   */
  unknownUserHash(): Promise<string> {
    this.#unknownUserHash ??= hashPassword(randomSecret());
    return this.#unknownUserHash;
  }

  // --- users -------------------------------------------------------------------------------

  /**
   * Why a handle cannot be used for a new account, or null when it can. The names that pass for the
   * server or its operator are reserved too, and the fixed handle of an open invitation counts as
   * taken, except for that invitation itself (`exceptInvite`, its code). `allowServerHandles`: the tests'
   * accounts, which may have those names.
   */
  handleProblem(handle: string, options: { exceptInvite?: string | null; allowServerHandles?: boolean; takeListed?: boolean } = {}): HandleProblem | null {
    if (!USER_ID_PATTERN.test(handle)) return 'invalid';
    // Paths of the shell, and short handles; an account that has one keeps it.
    if (handle === LOCAL_USER || isReservedHandle(handle)) return 'reserved';
    if (!options.allowServerHandles && isServerHandle(handle)) return 'reserved';
    if (this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(handle)) return 'taken';
    // A retired handle is taken for 12 months, and so is one whose deletion
    // is not done or whose workspace still waits for the administrator: a new account must
    // never meet what the old one left on the machine.
    if (this.handleRetired(handle)) return 'taken';
    if (this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(handle)) return 'taken';
    if (this.#db.prepare('SELECT 1 FROM workspace_removals WHERE handle = ?').get(handle)) return 'taken';
    // A workspace that a provisioner still reports on its machine keeps its handle taken, also after
    // the 12 months, so that no new account's `create` meets its volumes. But not for the
    // administrator's explicit word (the admin CLI's --take-listed: the workspace is this person's,
    // the hub's database older than it), nor for an invitation made for exactly this handle, which was
    // made with that word or before the workspace was reported.
    const except = options.exceptInvite ? hashSecret(options.exceptInvite) : '';
    const ownInvite = except !== '' && Boolean(this.#db.prepare(`SELECT 1 FROM invites i WHERE i.hash = ? AND i.handle = ? AND ${OPEN_INVITE}`).get(except, handle, this.#iso()));
    if (!options.takeListed && !ownInvite && this.inventoryNames(handle) !== null) return 'taken';
    const held = this.#db.prepare(`SELECT 1 FROM invites i WHERE i.handle = ? AND i.hash != ? AND ${OPEN_INVITE}`).get(handle, except, this.#iso());
    return held ? 'taken' : null;
  }

  /** Whether a person has a password; one made through a provider has none (`''`). */
  hasPassword(id: string): boolean {
    return (this.#db.prepare("SELECT password != '' AS has FROM users WHERE id = ? AND kind = 'person'").get(id) as { has: number } | undefined)?.has === 1;
  }

  /**
   * Whether the hub starts builder runs for this person: false only for a person an administrator
   * switched the builder off for. A page account has no switch of its own (true): what counts there
   * is the person who acts for it.
   */
  hasBuilder(id: string): boolean {
    return (this.#db.prepare("SELECT builder_off_at FROM users WHERE id = ? AND kind = 'person'").get(id) as { builder_off_at: string | null } | undefined)?.builder_off_at == null;
  }

  /** Switches a person's builder off (since now) or on again. A page account has no switch. */
  setBuilderOff(id: string, off: boolean): 'changed' | 'unchanged' | 'not_found' | 'not_a_person' {
    return transaction(this.#db, () => {
      const user = this.user(id);
      if (!user) return 'not_found';
      if (user.kind !== 'person') return 'not_a_person';
      const changed = off
        ? this.#db.prepare('UPDATE users SET builder_off_at = ? WHERE id = ? AND builder_off_at IS NULL').run(this.#iso(), id).changes
        : this.#db.prepare('UPDATE users SET builder_off_at = NULL WHERE id = ? AND builder_off_at IS NOT NULL').run(id).changes;
      return changed > 0 ? 'changed' : 'unchanged';
    });
  }

  /** Whether a new person starts without the builder (hub_settings, set by an administrator). */
  newAccountsWithoutBuilder(): boolean {
    return (this.#db.prepare('SELECT new_builder_off FROM hub_settings WHERE id = 1').get() as { new_builder_off: number } | undefined)?.new_builder_off === 1;
  }

  setNewAccountsWithoutBuilder(off: boolean): void {
    this.#db.prepare('UPDATE hub_settings SET new_builder_off = ? WHERE id = 1').run(off ? 1 : 0);
  }

  /**
   * The user with its password hash, for signing in. A page account has no
   * password and can never sign in, so it is not found here.
   */
  userWithPassword(id: string): (UserRecord & { password: string }) | null {
    const user = this.#row(id);
    if (!user || user.kind !== 'person') return null;
    return { id: user.id, name: user.name, password: user.password, createdAt: user.created_at, kind: 'person', workspaceMode: workspaceModeOf(user.workspace_mode) };
  }

  #row(id: string): UserRow | null {
    if (!USER_ID_PATTERN.test(id)) return null;
    return (this.#db.prepare('SELECT id, name, password, created_at, kind, workspace_mode FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
  }

  user(id: string): UserRecord | null {
    const row = this.#row(id);
    return row ? { id: row.id, name: row.name, createdAt: row.created_at, kind: kindOf(row.kind), workspaceMode: workspaceModeOf(row.workspace_mode) } : null;
  }

  /** A person, never a page account: who may sign in, manage page accounts and be on lists. */
  person(id: string): UserRecord | null {
    const user = this.user(id);
    return user?.kind === 'person' ? user : null;
  }

  /**
   * The one count of accounts: how many exist on this server, persons and page accounts
   * (MAX_ACCOUNTS), and how many of them are persons (MAX_PEOPLE). Whatever leaves an account out of
   * the one leaves it out of the other: an account that is being deleted is in neither (its place is
   * free from the moment it is marked).
   */
  accountCounts(): AccountCounts {
    return this.#db
      .prepare(
        "SELECT COUNT(*) AS accounts, COUNT(CASE WHEN kind != 'page' THEN 1 END) AS persons FROM users u WHERE NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)",
      )
      .get() as unknown as AccountCounts;
  }

  /** How many accounts exist on this server, persons and page accounts (MAX_ACCOUNTS). */
  accountCount(): number {
    return this.accountCounts().accounts;
  }

  /**
   * The one way an account's workspace mode changes: everything that moves an account between a
   * board on the hub, a workspace of its own and a managed one comes here, and nothing else writes
   * the mode. Leaving the hub marks the hub's board for the hand-over; coming (back) to the hub
   * clears the mark and reports whether a workspace had taken the board over, so that the caller
   * awaits `boardCameToHub`. Between a workspace of its own and a managed one the mark stays as it
   * is. Null for an account that does not exist.
   */
  moveWorkspace(id: string, to: UserWorkspaceMode): WorkspaceMove | null {
    return transaction(this.#db, () => this.#move(id, to));
  }

  /** `moveWorkspace` for tests and the admin CLI's setup: the same one way. */
  setWorkspaceMode(id: string, mode: UserWorkspaceMode): WorkspaceMove | null {
    return this.moveWorkspace(id, mode);
  }

  /** `moveWorkspace` inside the caller's transaction. */
  #move(id: string, to: UserWorkspaceMode): WorkspaceMove | null {
    const row = this.#db.prepare('SELECT workspace_mode, board_handover FROM users WHERE id = ?').get(id) as { workspace_mode: string; board_handover: string | null } | undefined;
    if (!row) return null;
    const from = workspaceModeOf(row.workspace_mode);
    if (from === to) return { from, to, toHub: null };
    if (to === 'hub') {
      // That the board came back and is still to be brought back is kept here, in the same step,
      // until boardCameToHub has done it (`boardBrought`).
      const handedOver = !HANDOVER_ID.test(row.board_handover ?? '') && row.board_handover !== BACK_WAITED;
      this.#db.prepare("UPDATE users SET workspace_mode = 'hub', board_handover = ? WHERE id = ?").run(handedOver ? BACK_TAKEN : BACK_WAITED, id);
      return { from, to, toHub: { handedOver } };
    }
    this.#db.prepare('UPDATE users SET workspace_mode = ? WHERE id = ?').run(to, id);
    if (from === 'hub') this.markBoardHandover(id);
    return { from, to, toHub: null };
  }

  /** Display names for a set of user ids; unknown ids are left out. */
  names(ids: Iterable<string>): Map<string, string> {
    const out = new Map<string, string>();
    const statement = this.#db.prepare('SELECT name FROM users WHERE id = ?');
    for (const id of new Set(ids)) {
      const row = statement.get(id) as { name: string } | undefined;
      if (row) out.set(id, row.name);
    }
    return out;
  }

  /** The user's IANA time zone, or null while it is not set. */
  timezone(id: string): string | null {
    const row = this.#db.prepare('SELECT timezone FROM users WHERE id = ?').get(id) as { timezone: string | null } | undefined;
    return row?.timezone ?? null;
  }

  /** The account's language, or null while the person has not chosen one. */
  language(id: string): Language | null {
    const row = this.#db.prepare('SELECT language FROM users WHERE id = ?').get(id) as { language: string | null } | undefined;
    return isLanguage(row?.language) ? row.language : null;
  }

  /** `ifNone`: only while the account has none, in the one statement, so a choice made meanwhile stays. */
  setLanguage(id: string, language: Language, ifNone = false): void {
    this.#db.prepare(`UPDATE users SET language = ? WHERE id = ?${ifNone ? ' AND language IS NULL' : ''}`).run(language, id);
  }

  /**
   * The person's newest acceptance of the terms of use, the hash of the
   * text they accepted and when; null for a page account and for a person who never accepted any.
   */
  termsAccepted(person: string): { hash: string; at: string } | null {
    const row = this.#db.prepare("SELECT terms_hash, terms_accepted_at FROM users WHERE id = ? AND kind != 'page'").get(person) as { terms_hash: string | null; terms_accepted_at: string | null } | undefined;
    return row?.terms_hash && row.terms_accepted_at ? { hash: row.terms_hash, at: row.terms_accepted_at } : null;
  }

  /** The person accepts the text whose hash is `hash`, now; false for an account that is not a person's. */
  acceptTerms(person: string, hash: string): boolean {
    return this.#db.prepare("UPDATE users SET terms_hash = ?, terms_accepted_at = ? WHERE id = ? AND kind != 'page'").run(hash, this.#iso(), person).changes > 0;
  }

  /**
   * For the administrators' list: the persons who have not accepted the text whose hash is `hash`,
   * how many, and the first `limit` of them by handle; suspended persons are left out, and so are those
   * being deleted (`notSuspended`).
   */
  personsWithoutTerms(hash: string, limit: number): { count: number; people: AccountUser[] } {
    const where = `u.kind != 'page' AND u.terms_hash IS NOT ? AND ${notSuspended('u')}`;
    const { n } = this.#db.prepare(`SELECT COUNT(*) AS n FROM users u WHERE ${where}`).get(hash) as { n: number };
    const people = this.#db.prepare(`SELECT u.id, u.name FROM users u WHERE ${where} ORDER BY u.id LIMIT ?`).all(hash, limit) as unknown as AccountUser[];
    return { count: n, people: people.map((p) => ({ id: p.id, name: p.name })) };
  }

  /** Sets the time zone; the caller has checked the name. Returns false when nothing changed. */
  setTimezone(id: string, timezone: string): boolean {
    return this.#db.prepare('UPDATE users SET timezone = ? WHERE id = ? AND timezone IS NOT ?').run(timezone, id, timezone).changes > 0;
  }

  users(): UserListing[] {
    const rows = this.#db
      .prepare(
        `SELECT u.id, u.name, u.created_at, u.kind, u.workspace_mode, t.user_id IS NOT NULL AS has_token, s.last_seen_at
         FROM users u
         LEFT JOIN workspace_tokens t ON t.user_id = u.id
         LEFT JOIN workspace_state s ON s.user_id = u.id
         ORDER BY u.id`,
      )
      .all() as { id: string; name: string; created_at: string; kind: string; workspace_mode: string; has_token: number; last_seen_at: string | null }[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      kind: kindOf(r.kind),
      workspaceMode: workspaceModeOf(r.workspace_mode),
      hasToken: r.has_token === 1,
      lastSeen: r.last_seen_at,
    }));
  }

  /**
   * Every account for the administrators' list "Accounts", newest first, in one query: its address,
   * how it came, its managers, its workspace and runner, its last session and its state. `sleep`:
   * whether the hub knows the workspaces' sleep (a provisioner); `admins`: ADMINS; `setup` and
   * `agentConnected`: where making an account's workspace stands, and whether an AI was ever connected
   * (onboarding.ts), asked only for an account with a workspace.
   */
  adminAccounts(options: { sleep: boolean; admins: readonly string[]; setup: (handle: string) => WorkspaceSetup; agentConnected: (handle: string) => boolean }): AdminAccount[] {
    const rows = this.#db
      .prepare(
        `SELECT u.id, u.name, u.created_at, u.kind, u.workspace_mode, u.suspended_at, u.builder_off_at,
                a.display AS address, a.verified_at,
                inv.n AS invited, inv.made_by, o.user_id IS NOT NULL AS onboarded,
                pm.managers, ws.last_seen_at AS runner_seen, sl.state AS sleep,
                s.seen AS person_seen, sp.seen AS page_seen, d.user_id IS NOT NULL AS deleting
         FROM users u
         LEFT JOIN account_addresses a ON a.user_id = u.id
         LEFT JOIN (SELECT used_by, COUNT(*) AS n, MAX(made_by) AS made_by FROM invites WHERE used_by IS NOT NULL AND used_at IS NOT NULL GROUP BY used_by) inv ON inv.used_by = u.id
         LEFT JOIN onboarding o ON o.user_id = u.id
         LEFT JOIN (SELECT account_id, json_group_array(manager_id) AS managers
                    FROM (SELECT account_id, manager_id FROM page_managers ORDER BY account_id, added_at, rowid) GROUP BY account_id) pm ON pm.account_id = u.id
         LEFT JOIN workspace_state ws ON ws.user_id = u.id
         LEFT JOIN workspace_sleep sl ON sl.user_id = u.id
         LEFT JOIN (SELECT user_id, MAX(last_used_at) AS seen FROM sessions GROUP BY user_id) s ON s.user_id = u.id
         LEFT JOIN (SELECT acting_as, MAX(last_used_at) AS seen FROM sessions WHERE acting_as IS NOT NULL GROUP BY acting_as) sp ON sp.acting_as = u.id
         LEFT JOIN account_deletions d ON d.user_id = u.id
         ORDER BY u.created_at DESC, u.id`,
      )
      .all() as unknown as AdminAccountRow[];
    return rows.map((r) => {
      const kind = kindOf(r.kind);
      const mode = workspaceModeOf(r.workspace_mode);
      const came: AccountCame =
        kind === 'page' ? { how: 'page' } : r.invited ? { how: 'invitation', by: r.made_by, recorded: true } : r.onboarded ? { how: 'invitation', by: null, recorded: false } : { how: 'registration' };
      return {
        handle: r.id,
        name: r.name,
        kind,
        managers: kind === 'page' && r.managers ? (JSON.parse(r.managers) as string[]) : [],
        address: r.address !== null && r.verified_at !== null ? { display: r.address, confirmedAt: r.verified_at } : null,
        came,
        createdAt: r.created_at,
        workspace: {
          mode,
          sleep: options.sleep && mode === 'provisioned' && r.sleep ? (r.sleep as SleepState) : null,
          runnerSeen: r.runner_seen,
          setup: mode === 'hub' ? null : options.setup(r.id),
          agentConnected: mode === 'hub' ? null : options.agentConnected(r.id),
        },
        lastSeen: kind === 'page' ? r.page_seen : r.person_seen,
        state: r.deleting ? 'deleting' : r.suspended_at !== null ? 'suspended' : 'active',
        admin: kind === 'person' && options.admins.includes(r.id),
        ...(kind === 'person' ? { builder: r.builder_off_at === null } : {}),
      };
    });
  }

  /**
   * How many tiles of these accounts are shared with others: with a list or a person, with everyone on the
   * server, on a page or by a public link (each tile once).
   */
  sharedTileCount(owners: readonly string[]): number {
    if (owners.length === 0) return 0;
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT owner_id, widget FROM audience_lists UNION SELECT owner_id, widget FROM person_shares
           UNION SELECT owner_id, widget FROM instance_shares
           UNION SELECT owner_id, widget FROM page_shares UNION SELECT owner_id, widget FROM public_links
         ) WHERE owner_id IN (SELECT value FROM json_each(?))`,
      )
      .get(JSON.stringify(owners)) as { n: number };
    return row.n;
  }

  // --- invites -----------------------------------------------

  /**
   * A one-time invite code, valid for 7 days, without the checks of an invitation (places, REGISTRATION):
   * for the tests' accounts. The hub and the admin CLI make invitations with createInvitation. A fixed
   * handle must be free and valid.
   */
  createInvite(handle: string | null): string {
    if (handle !== null) {
      const problem = this.handleProblem(handle, { allowServerHandles: true });
      if (problem) throw new Error(handleProblemMessage(handle, problem));
    }
    return this.#insertInvite(handle, null, null).code;
  }

  #insertInvite(handle: string | null, note: string | null, madeBy: string | null): { code: string; id: string } {
    const code = randomSecret();
    const id = newInvitationId();
    this.#db
      .prepare('INSERT INTO invites (id, hash, handle, note, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, hashSecret(code), handle, note, madeBy, ...this.#isoSpan(INVITE_TTL_MS));
    return { code, id };
  }

  /**
   * Makes an invitation, from the page (`madeBy`, the administrator) or the
   * admin CLI (null): refused while REGISTRATION is closed, for a fixed handle that cannot be had,
   * and when no place is left. The code is returned once and only its hash is kept. The caller has
   * checked the note.
   */
  createInvitation(options: { handle: string | null; note: string | null; madeBy: string | null; total: number; registration: Registration; takeListed?: boolean }): CreateInvitationResult {
    return transaction(this.#db, () => {
      if (options.registration === 'closed') return { ok: false, reason: 'registration_closed' };
      if (options.handle !== null) {
        const problem = this.handleProblem(options.handle, { takeListed: options.takeListed === true });
        if (problem) return { ok: false, reason: problem };
      }
      if (this.places(options.total).left < 1) return { ok: false, reason: 'no_places_left' };
      const { code, id } = this.#insertInvite(options.handle, options.note, options.madeBy);
      return { ok: true, code, invitation: this.invitation(id)! };
    });
  }

  /**
   * The places of the server. A place is used by every managed
   * (`provisioned`) account that has a workspace token, was made by an invitation, or has a
   * managed create job, until the account is deleted; it is held by every open invitation.
   * Hub-native (`hub`) and bring-your-own (`byo`) accounts do not take a managed workspace slot.
   */
  places(total: number): Places {
    const now = this.#iso();
    // A workspace that waits to be removed uses its place until it is removed, also where the
    // provisioner's removals are off and its container goes on running. That is a mark whose workspace
    // the server made, from its `remove` step (`job` set) until that `remove` ended well (`removed`),
    // and the administrators' entry until an administrator says "Removed". One place per handle.
    const used = (
      this.#db
        .prepare(
          `SELECT COUNT(*) AS n FROM (
             SELECT u.id AS handle FROM users u
             WHERE u.workspace_mode = 'provisioned'
               AND (
                 EXISTS (SELECT 1 FROM workspace_tokens t WHERE t.user_id = u.id)
                 OR EXISTS (SELECT 1 FROM onboarding o WHERE o.user_id = u.id)
                 OR EXISTS (SELECT 1 FROM invites i WHERE i.used_by = u.id AND i.used_at IS NOT NULL)
                 OR EXISTS (SELECT 1 FROM workspace_jobs j WHERE j.handle = u.id AND j.type = 'create' AND j.state != 'failed')
               )
             UNION
             SELECT d.user_id FROM account_deletions d WHERE d.workspace = 'provisioned' AND d.job IS NOT NULL AND d.job NOT IN ('none', 'removed')
             UNION
             SELECT r.handle FROM workspace_removals r
           )`,
        )
        .get() as { n: number }
    ).n;
    const held = (this.#db.prepare(`SELECT COUNT(*) AS n FROM invites i WHERE ${OPEN_INVITE}`).get(now) as { n: number }).n;
    return { total, used, held, left: Math.max(0, total - used - held) };
  }

  #record(row: InviteRow): InvitationRecord {
    const now = this.#iso();
    const state: InvitationState =
      row.used_at !== null ? 'used' : row.withdrawn_at !== null ? 'withdrawn' : row.expires_at <= now ? 'expired' : 'open';
    return {
      id: row.id,
      note: row.note,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      state,
      endedAt: state === 'used' ? row.used_at : state === 'withdrawn' ? row.withdrawn_at : state === 'expired' ? row.expires_at : null,
      madeBy: row.made_by,
      handle: row.handle,
      usedBy: row.used_at !== null ? row.used_by : null,
      account: row.used_at !== null && row.used_by !== null && row.account_name !== null ? { id: row.used_by, name: row.account_name } : null,
    };
  }

  /** One invitation by its id, or null. */
  invitation(id: string): InvitationRecord | null {
    if (!INVITATION_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare(`SELECT ${INVITE_COLUMNS} FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE i.id = ?`).get(id) as InviteRow | undefined;
    return row ? this.#record(row) : null;
  }

  /**
   * The administrators' list: every open invitation, oldest first, then at most
   * 50 ended ones, newest first. Records that ended more than 90 days ago are deleted first.
   */
  invitations(): InvitationRecord[] {
    this.pruneInvitations();
    const now = this.#iso();
    const open = this.#db
      .prepare(`SELECT ${INVITE_COLUMNS} FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE ${OPEN_INVITE} ORDER BY i.created_at, i.id`)
      .all(now) as unknown as InviteRow[];
    const ended = this.#db
      .prepare(
        `SELECT ${INVITE_COLUMNS} FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE NOT (${OPEN_INVITE})
         ORDER BY COALESCE(i.used_at, i.withdrawn_at, i.expires_at) DESC, i.id LIMIT ?`,
      )
      .all(now, ENDED_INVITATIONS_SHOWN) as unknown as InviteRow[];
    return [...open, ...ended].map((row) => this.#record(row));
  }

  /** Withdraws an open invitation: its link stops working at once and its place is free. */
  withdrawInvitation(id: string): InvitationRecord | 'unknown' | 'ended' {
    return transaction(this.#db, () => {
      const invitation = this.invitation(id);
      if (!invitation) return 'unknown';
      if (invitation.state !== 'open') return 'ended';
      this.#db.prepare('UPDATE invites SET withdrawn_at = ? WHERE id = ? AND used_at IS NULL AND withdrawn_at IS NULL').run(this.#iso(), id);
      return this.invitation(id)!;
    });
  }

  /** When the next open invitation runs out, or null when none is open. */
  nextExpiry(): string | null {
    const row = this.#db.prepare(`SELECT MIN(i.expires_at) AS at FROM invites i WHERE ${OPEN_INVITE}`).get(this.#iso()) as { at: string | null };
    return row.at;
  }

  /** How many invitations ran out after `from` and up to now, without being used or withdrawn. */
  expiredSince(from: string): number {
    const row = this.#db
      .prepare('SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ? AND expires_at <= ?')
      .get(from, this.#iso()) as { n: number };
    return row.n;
  }

  /** Deletes the records of invitations that ended more than 90 days ago. */
  pruneInvitations(): void {
    this.#db.prepare('DELETE FROM invites WHERE COALESCE(used_at, withdrawn_at, expires_at) <= ?').run(this.#iso(-INVITATION_KEEP_MS));
  }

  /** The invite behind a code, or null when it is unknown, used, withdrawn or expired. */
  invite(code: string): { id: string; handle: string | null } | null {
    const row = this.#db
      .prepare('SELECT id, handle FROM invites WHERE hash = ? AND used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ?')
      .get(hashSecret(code), this.#iso()) as { id: string; handle: string | null } | undefined;
    return row ? { id: row.id, handle: row.handle } : null;
  }

  /**
   * Creates the account and uses up the invite, both or neither.
   * Refused while REGISTRATION is closed, and for lack of places only when MAX_WORKSPACES was
   * lowered below what is used: the open invitation held the place it uses now. With
   * `rules.onboarding`, the account gets its onboarding record in the same transaction. The caller
   * has checked the name.
   */
  acceptInvite(code: string, account: { id: string; name: string; password: string; language?: Language | null; timezone?: string | null }, rules: AcceptRules = {}): AcceptResult {
    assertDisplayName(account.name);
    return transaction(this.#db, () => {
      const invite = this.invite(code);
      if (!invite) return { ok: false, reason: 'invalid_invite' };
      if (rules.registration === 'closed') return { ok: false, reason: 'registration_closed' };
      if (invite.handle !== null && invite.handle !== account.id) return { ok: false, reason: 'handle_mismatch' };
      // The invitation's own fixed handle is its own; the hub's paths always pass
      // `registration`, and without it these are the tests' accounts.
      const problem = this.handleProblem(account.id, { exceptInvite: code, allowServerHandles: rules.registration === undefined });
      if (problem) return { ok: false, reason: problem };
      const mode = rules.workspaceMode ?? 'provisioned';
      if (mode === 'provisioned' && rules.total !== undefined && this.places(rules.total).used + 1 > rules.total) return { ok: false, reason: 'no_places_left' };
      if (rules.address && this.#db.prepare('SELECT 1 FROM account_addresses WHERE address = ?').get(rules.address.lookup)) return { ok: false, reason: 'address_taken' };
      if (rules.identity && identityTaken(this.#db, rules.identity)) return { ok: false, reason: 'identity_taken' };
      const now = this.#iso();
      this.#beforeMade?.(account.id);
      const terms = rules.terms ?? null;
      this.#db
        .prepare(`INSERT INTO users (id, name, password, created_at, language, timezone, workspace_mode, terms_hash, terms_accepted_at, builder_off_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${NEW_BUILDER_OFF})`)
        .run(account.id, account.name, account.password, now, account.language ?? null, account.timezone ?? null, mode, terms, terms === null ? null : now, now);
      if (rules.address) {
        this.#db.prepare('INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)').run(account.id, rules.address.lookup, rules.address.display, now);
      }
      if (rules.identity) insertIdentity(this.#db, { ...rules.identity, userId: account.id }, now);
      this.#db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE hash = ?').run(now, account.id, hashSecret(code));
      if (mode === 'provisioned') {
        if (rules.onboarding) this.#db.prepare("INSERT INTO onboarding (user_id, state, created_at) VALUES (?, 'agent', ?)").run(account.id, now);
        rules.queue?.(this.#db, account.id, now);
      }
      return { ok: true, user: { id: account.id, name: account.name, createdAt: now, kind: 'person', workspaceMode: mode } };
    });
  }

  /**
   * Creates an account by open registration (REGISTRATION=open), a board on the
   * hub (`hub`), within MAX_ACCOUNTS, which counts every account, persons and page accounts, and within
   * MAX_PEOPLE where it is set, which counts persons only.
   */
  createOpenAccount(
    account: { id: string; name: string; password: string; language?: Language | null; timezone?: string | null },
    rules: OpenSignupRules,
  ): OpenSignupResult {
    assertDisplayName(account.name);
    return transaction(this.#db, () => {
      if (rules.registration !== 'open') return { ok: false, reason: 'registration_closed' };
      const problem = this.handleProblem(account.id);
      if (problem) return { ok: false, reason: problem };
      if (personLimitMet(this.accountCounts(), { maxAccounts: rules.maxAccounts, maxPeople: rules.maxPeople ?? null })) return { ok: false, reason: 'accounts_full' };
      if (this.#db.prepare('SELECT 1 FROM account_addresses WHERE address = ?').get(rules.address.lookup)) {
        return { ok: false, reason: 'address_taken' };
      }
      if (rules.identity && identityTaken(this.#db, rules.identity)) return { ok: false, reason: 'identity_taken' };
      const now = this.#iso();
      this.#beforeMade?.(account.id);
      const terms = rules.terms ?? null;
      this.#db
        .prepare(`INSERT INTO users (id, name, password, created_at, language, timezone, workspace_mode, terms_hash, terms_accepted_at, builder_off_at) VALUES (?, ?, ?, ?, ?, ?, 'hub', ?, ?, ${NEW_BUILDER_OFF})`)
        .run(account.id, account.name, account.password, now, account.language ?? null, account.timezone ?? null, terms, terms === null ? null : now, now);
      this.#db
        .prepare('INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)')
        .run(account.id, rules.address.lookup, rules.address.display, now);
      if (rules.identity) insertIdentity(this.#db, { ...rules.identity, userId: account.id }, now);
      return { ok: true, user: { id: account.id, name: account.name, createdAt: now, kind: 'person', workspaceMode: 'hub' } };
    });
  }

  /**
   * Upgrades a Hub-native (`hub`) account to a managed (`provisioned`) workspace when a slot is free
   * (hybrid mode). Runs atomically in one transaction with the create job.
   */
  requestManagedWorkspace(
    userId: string,
    options: { total: number; queue: (db: DatabaseSync, handle: string, now: string) => void; ttlMs: number; now?: number },
  ): { ok: true } | { ok: false; reason: 'not_found' | 'not_hub' | 'no_places_left' } {
    return transaction(this.#db, () => {
      const user = this.user(userId);
      if (!user || user.kind !== 'person') return { ok: false, reason: 'not_found' };
      if (user.workspaceMode !== 'hub') return { ok: false, reason: 'not_hub' };
      if (this.places(options.total).left < 1) return { ok: false, reason: 'no_places_left' };
      const at = options.now ?? this.#now();
      const [now, ends] = [new Date(at).toISOString(), new Date(at + options.ttlMs).toISOString()];
      // The board the hub holds is the new workspace's to take (#move marks it).
      this.#move(userId, 'provisioned');
      // The request, until its workspace is ready or it ends.
      this.#db
        .prepare('INSERT INTO managed_requests (user_id, requested_at, ends_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET requested_at = excluded.requested_at, ends_at = excluded.ends_at')
        .run(userId, now, ends);
      options.queue(this.#db, userId, now);
      return { ok: true };
    });
  }

  /** The person's request for a managed workspace, while it waits, or null. */
  managedRequest(userId: string): { requestedAt: string; endsAt: string } | null {
    const row = this.#db.prepare('SELECT requested_at, ends_at FROM managed_requests WHERE user_id = ?').get(userId) as { requested_at: string; ends_at: string } | undefined;
    return row ? { requestedAt: row.requested_at, endsAt: row.ends_at } : null;
  }

  /** Every request whose time is over, oldest first. */
  endedManagedRequests(now = this.#now()): string[] {
    return (this.#db.prepare('SELECT user_id FROM managed_requests WHERE ends_at <= ? ORDER BY ends_at').all(new Date(now).toISOString()) as { user_id: string }[]).map((r) => r.user_id);
  }

  /** When the next request ends that has not ended yet, or null. */
  nextManagedRequestEnd(now = this.#now()): string | null {
    return (this.#db.prepare('SELECT MIN(ends_at) AS at FROM managed_requests WHERE ends_at > ?').get(new Date(now).toISOString()) as { at: string | null }).at;
  }

  /** The request's workspace is ready: the request is over, and the account is managed like any other. */
  fulfilManagedRequest(userId: string): boolean {
    return this.#db.prepare('DELETE FROM managed_requests WHERE user_id = ?').run(userId).changes > 0;
  }

  /**
   * The request ends without a workspace (its time is over, or its create failed for good): the
   * account is a board on the hub again, in the same step. False when there was none.
   */
  endManagedRequest(userId: string): WorkspaceMove | null {
    return transaction(this.#db, () => {
      if (this.#db.prepare('DELETE FROM managed_requests WHERE user_id = ?').run(userId).changes === 0) return null;
      // Back on the hub, the mark cleared; the caller awaits boardCameToHub.
      const mode = this.user(userId)?.workspaceMode;
      return (mode === 'provisioned' ? this.#move(userId, 'hub') : null) ?? { from: mode ?? 'hub', to: mode ?? 'hub', toHub: null };
    });
  }

  // --- addresses ----------------------------------------------

  /** The account's confirmed address, or null. */
  address(userId: string): StoredAddress | null {
    const row = this.#db.prepare('SELECT address, display, verified_at FROM account_addresses WHERE user_id = ?').get(userId) as
      | { address: string; display: string; verified_at: string }
      | undefined;
    return row ? { lookup: row.address, display: row.display, verifiedAt: row.verified_at } : null;
  }

  /** The person whose confirmed address this is (its lower-case form), or null. */
  userByAddress(lookup: string): string | null {
    const row = this.#db
      .prepare("SELECT a.user_id FROM account_addresses a JOIN users u ON u.id = a.user_id AND u.kind = 'person' WHERE a.address = ?")
      .get(lookup) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  /** Whether some account has an address (`GET /api/signin/options`). */
  hasAddresses(): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM account_addresses LIMIT 1').get());
  }

  /** `accountCounts()` as last taken, and the database's state then (`accountCountsNow`). */
  #accountsCounted: { version: number; changes: number; counts: AccountCounts } | null = null;

  /**
   * `accountCounts()`, taken again only when the database changed since they were last taken (the
   * sign-in options are anyone's and asked at every load of a page without a session). A write of
   * this connection changes `total_changes()`; another connection's commit, of another process of
   * the hub or the admin CLI, changes `data_version`. So the numbers are never older than the
   * database, and a stream of requests between two writes counts once.
   */
  accountCountsNow(): AccountCounts {
    const state = this.#db.prepare('SELECT data_version AS version, total_changes() AS changes FROM pragma_data_version').get() as { version: number; changes: number };
    const kept = this.#accountsCounted;
    if (kept && kept.version === state.version && kept.changes === state.changes) return kept.counts;
    const counts = this.accountCounts();
    this.#accountsCounted = { version: state.version, changes: state.changes, counts };
    return counts;
  }

  /**
   * Stores a proven address as the person's confirmed one, in place of an earlier one.
   * Refused when another account has it, and for a page account, which never has one.
   */
  setAddress(userId: string, address: { lookup: string; display: string }): { ok: true; previous: StoredAddress | null } | { ok: false; reason: 'address_taken' | 'not_a_person' } {
    return transaction(this.#db, () => {
      if (!this.person(userId)) return { ok: false, reason: 'not_a_person' };
      const owner = this.#db.prepare('SELECT user_id FROM account_addresses WHERE address = ?').get(address.lookup) as { user_id: string } | undefined;
      if (owner && owner.user_id !== userId) return { ok: false, reason: 'address_taken' };
      const previous = this.address(userId);
      this.#db
        .prepare(
          `INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET address = excluded.address, display = excluded.display, verified_at = excluded.verified_at`,
        )
        .run(userId, address.lookup, address.display, this.#iso());
      return { ok: true, previous };
    });
  }

  /** The admin CLI's `remove-address`. Returns whether there was one. */
  removeAddress(userId: string): boolean {
    return this.#db.prepare('DELETE FROM account_addresses WHERE user_id = ?').run(userId).changes > 0;
  }

  /**
   * Ends every session of the account, for a reason that is to lock out whoever held one (a new
   * password, a reset, the account's deletion), and with them every device a session allowed
   * notifications on (devices.ts): a browser someone allowed with a stolen session gets nothing more.
   * The devices' waiting messages go with them, and so does the account's `device` row in
   * channel_links, as when the last device is removed. Inside the caller's transaction. A suspension
   * ends the sessions alone: nothing is sent to a suspended account's devices, and lifting it gives
   * the person back what they had.
   */
  #endSessions(userId: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    this.#db.prepare('DELETE FROM devices WHERE user_id = ?').run(userId);
    this.#db.prepare("DELETE FROM channel_links WHERE user_id = ? AND channel = 'device'").run(userId);
    this.#db.prepare('DELETE FROM device_waits WHERE user_id = ?').run(userId);
  }

  /**
   * Ends every app the person let in (apps with access, oauth-store.ts): the grants, whose tokens go
   * with them, and the codes not yet redeemed. Inside the caller's transaction.
   */
  #endAppGrants(userId: string): void {
    this.#db.prepare('DELETE FROM oauth_grants WHERE user_id = ?').run(userId);
    this.#db.prepare('DELETE FROM oauth_codes WHERE user_id = ?').run(userId);
  }

  /**
   * The admin CLI's `sign-out-everyone`, after the hub's data was restored from an older backup, which
   * brings back what was ended since: for every account, what a new password ends of its ways in
   * except the password itself, its passkeys and identities and the workspace token the person made.
   * Every session with the devices they allowed (#endSessions), every link for a new password not yet
   * used, every app's access (#endAppGrants) and every connector's token. The workspaces' tokens stay,
   * with which runners connect, and so does everything a person shares. How many of each ended.
   */
  endAllSessions(): { sessions: number; devices: number; resets: number; apps: number; connectors: number } {
    return transaction(this.#db, () => {
      const ended = (sql: string) => Number(this.#db.prepare(sql).run().changes);
      const sessions = ended('DELETE FROM sessions');
      const devices = ended('DELETE FROM devices');
      ended("DELETE FROM channel_links WHERE channel = 'device'");
      ended('DELETE FROM device_waits');
      const resets = ended('DELETE FROM password_resets');
      const apps = ended('DELETE FROM oauth_grants');
      ended('DELETE FROM oauth_codes');
      const connectors = ended('UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE hash IS NOT NULL');
      return { sessions, devices, resets, apps, connectors };
    });
  }

  /**
   * Sets a new password and signs the person out everywhere, as a reset link does; earlier reset
   * links stop working, and the account's passkeys and identities are removed. Null for an account
   * that is not a person.
   */
  setPassword(userId: string, passwordHash: string): { user: UserRecord; move: WorkspaceMove | null; passkeysRemoved: number; identitiesRemoved: number } | null {
    return transaction(this.#db, () => {
      if (!this.person(userId)) return null;
      this.#db.prepare('UPDATE users SET password = ? WHERE id = ?').run(passwordHash, userId);
      this.#endSessions(userId);
      this.#db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
      // A new password ends the workspace token the person made; the board comes back to the hub,
      // and the caller awaits boardCameToHub.
      const move = this.#endOwnToken(userId);
      // And the tokens of its connectors; each keeps its tiles' yes, and gets a new token in its settings.
      this.#db.prepare('UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE user_id = ?').run(userId);
      // And every app the person let in (apps with access): its grant, its tokens with it, and its codes.
      this.#endAppGrants(userId);
      // A reset ends the passkeys and the identities with the sessions.
      const passkeysRemoved = Number(this.#db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId).changes);
      const identitiesRemoved = Number(this.#db.prepare('DELETE FROM account_identities WHERE user_id = ?').run(userId).changes);
      const user = this.user(userId);
      return user ? { user, move, passkeysRemoved, identitiesRemoved } : null;
    });
  }

  // --- password resets ---------------------------------------------------------------------

  /** A one-time code to set a new password, valid for 24 hours. Earlier codes for the user stop working. */
  createPasswordReset(userId: string): string {
    const user = this.user(userId);
    if (!user) throw new Error(`there is no user "${userId}"`);
    if (user.kind !== 'person') throw new Error(`"${userId}" is a page account: it has no password, and its managers sign in as themselves`);
    const code = randomSecret();
    transaction(this.#db, () => {
      this.#db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
      this.#db
        .prepare('INSERT INTO password_resets (hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(hashSecret(code), userId, ...this.#isoSpan(RESET_TTL_MS));
    });
    return code;
  }

  passwordReset(code: string): { userId: string } | null {
    const row = this.#db
      .prepare('SELECT user_id FROM password_resets WHERE hash = ? AND used_at IS NULL AND expires_at > ?')
      .get(hashSecret(code), this.#iso()) as { user_id: string } | undefined;
    return row ? { userId: row.user_id } : null;
  }

  /** Sets the new password, uses up the code, signs the user out everywhere and removes their passkeys and identities. Null for a bad code. */
  completePasswordReset(code: string, passwordHash: string): { user: UserRecord; move: WorkspaceMove | null; passkeysRemoved: number; identitiesRemoved: number } | null {
    return transaction(this.#db, () => {
      const reset = this.passwordReset(code);
      if (!reset) return null;
      this.#db.prepare('UPDATE password_resets SET used_at = ? WHERE hash = ?').run(this.#iso(), hashSecret(code));
      this.#db.prepare('UPDATE users SET password = ? WHERE id = ?').run(passwordHash, reset.userId);
      this.#endSessions(reset.userId);
      const move = this.#endOwnToken(reset.userId);
      this.#db.prepare('UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE user_id = ?').run(reset.userId);
      this.#endAppGrants(reset.userId);
      // A reset ends the passkeys and the identities with the sessions.
      const passkeysRemoved = Number(this.#db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(reset.userId).changes);
      const identitiesRemoved = Number(this.#db.prepare('DELETE FROM account_identities WHERE user_id = ?').run(reset.userId).changes);
      const user = this.user(reset.userId);
      return user ? { user, move, passkeysRemoved, identitiesRemoved } : null;
    });
  }

  // --- sessions ----------------------------------------------------------------------------

  createSession(userId: string): string {
    // A page account never signs in: its managers act for it. Nor does a
    // suspended account.
    if (!this.person(userId) || this.suspended(userId)) throw new Error(`"${userId}" cannot sign in`);
    const id = randomSecret();
    const now = this.#iso();
    this.#db.prepare('INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)').run(hashSecret(id), userId, now, now);
    return id;
  }

  /**
   * The user of a session that was used in the last 30 days. Records the use (at most hourly);
   * `renewed` tells the caller to send the cookie again so the browser keeps it as long.
   */
  session(id: string): SessionRecord | null {
    if (!id || id.length > 128) return null;
    const hash = hashSecret(id);
    const row = this.#db
      .prepare(
        `SELECT u.id, u.name, u.created_at, u.kind, u.workspace_mode, u.suspended_at, s.last_used_at, s.acting_as,
           EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) AS deleting
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.hash = ?`,
      )
      .get(hash) as { id: string; name: string; created_at: string; kind: string; workspace_mode: string; suspended_at: string | null; last_used_at: string; acting_as: string | null; deleting: number } | undefined;
    // A session of a page account cannot exist; if one did, it would count for nothing. Nor does one of
    // a suspended account, which suspending ended already, or of one
    // that is being deleted, whose mark ended them.
    if (!row || row.kind !== 'person' || row.suspended_at !== null || row.deleting === 1) return null;
    const lastUsed = Date.parse(row.last_used_at);
    const now = this.#now();
    if (!(lastUsed + SESSION_TTL_MS > now)) {
      this.#db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash);
      return null;
    }
    const renewed = now - lastUsed >= SESSION_TOUCH_MS;
    if (renewed) this.#db.prepare('UPDATE sessions SET last_used_at = ? WHERE hash = ?').run(this.#iso(), hash);
    // Acting for a page account lasts only while the user manages it: checked on every request.
    let actingAs: UserRecord | null = null;
    if (row.acting_as !== null) {
      actingAs = this.manages(row.id, row.acting_as) && !this.suspended(row.acting_as) ? this.user(row.acting_as) : null;
      if (!actingAs) this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE hash = ?').run(hash);
    }
    return { user: { id: row.id, name: row.name, createdAt: row.created_at, kind: 'person', workspaceMode: workspaceModeOf(row.workspace_mode) }, actingAs, renewed };
  }

  /**
   * Who the session stored under `hash` acts for right now, without recording a use: the person and
   * the account (the person, or the page account it acts for while the person still manages it).
   * Null when the session ended or expired. The hub's event streams ask this (session-streams.ts),
   * and every write asks it again at the moment it writes.
   */
  sessionActs(hash: string): { person: string; account: string } | null {
    const row = this.#db
      .prepare(
        `SELECT u.id, u.kind, u.suspended_at, s.last_used_at, s.acting_as, EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) AS deleting
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ?`,
      )
      .get(hash) as { id: string; kind: string; suspended_at: string | null; last_used_at: string; acting_as: string | null; deleting: number } | undefined;
    if (!row || row.kind !== 'person' || row.suspended_at !== null || row.deleting === 1) return null;
    if (!(Date.parse(row.last_used_at) + SESSION_TTL_MS > this.#now())) return null;
    const account = row.acting_as !== null && this.manages(row.id, row.acting_as) && !this.suspended(row.acting_as) ? row.acting_as : row.id;
    return { person: row.id, account };
  }

  /** Makes the session act for `account` (a page account the user manages), or for the user again. */
  setActingAs(sessionId: string, account: string | null): void {
    this.#db.prepare('UPDATE sessions SET acting_as = ? WHERE hash = ?').run(account, hashSecret(sessionId));
  }

  // --- page accounts -------------------------------------------------

  /** True when `user` is a person who manages the page account `account`. */
  manages(user: string, account: string): boolean {
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page'
           JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
           WHERE m.account_id = ? AND m.manager_id = ?`,
        )
        .get(account, user),
    );
  }

  /** The page accounts `user` manages, by name. */
  managedBy(user: string): UserRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT a.id, a.name, a.created_at, a.workspace_mode FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page'
         WHERE m.manager_id = ? ORDER BY a.name COLLATE NOCASE, a.id`,
      )
      .all(user) as { id: string; name: string; created_at: string; workspace_mode: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, kind: 'page', workspaceMode: workspaceModeOf(r.workspace_mode) }));
  }

  /** The managers of a page account, the longest-standing first (its owner). */
  managers(account: string): UserRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT p.id, p.name, p.created_at, p.workspace_mode FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
         WHERE m.account_id = ? ORDER BY m.added_at, m.rowid`,
      )
      .all(account) as { id: string; name: string; created_at: string; workspace_mode: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, kind: 'person', workspaceMode: workspaceModeOf(r.workspace_mode) }));
  }

  /**
   * Creates a page account with `manager` as its first manager, when the handle is free and the
   * manager has fewer than `max` page accounts. It has no password: nobody can sign in to it.
   */
  createPageAccount(handle: string, name: string, manager: string, max: number, maxAccounts?: number, options: { perDay?: number; takeListed?: boolean } = {}): PageAccountResult {
    assertDisplayName(name);
    return transaction(this.#db, () => {
      const problem = this.handleProblem(handle, { takeListed: options.takeListed === true });
      if (problem) return { ok: false, reason: problem };
      if (!this.person(manager)) return { ok: false, reason: 'not_a_person' };
      if (this.managedBy(manager).length >= max) return { ok: false, reason: 'too_many' };
      // From the page, at most `perDay` in 24 hours, counted here so that a restart does not begin
      // it again.
      if (options.perDay !== undefined) {
        const since = this.#iso(-24 * 60 * 60 * 1000);
        this.#db.prepare('DELETE FROM page_accounts_made WHERE person_id = ? AND made_at <= ?').run(manager, since);
        const made = this.#db.prepare('SELECT made_at FROM page_accounts_made WHERE person_id = ? ORDER BY made_at').all(manager) as { made_at: string }[];
        if (made.length >= options.perDay) {
          const retryAt = new Date(Date.parse(made[made.length - options.perDay]!.made_at) + 24 * 60 * 60 * 1000).toISOString();
          return { ok: false, reason: 'too_many_today', retryAt };
        }
      }
      // MAX_ACCOUNTS counts page accounts too.
      if (maxAccounts !== undefined && this.accountCount() >= maxAccounts) return { ok: false, reason: 'accounts_full' };
      const now = this.#iso();
      this.#beforeMade?.(handle);
      this.#db.prepare("INSERT INTO users (id, name, password, created_at, kind) VALUES (?, ?, '', ?, 'page')").run(handle, name, now);
      // Its maker is its first manager, and so its owner while they manage it.
      this.#db.prepare('INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)').run(handle, manager, now);
      if (options.perDay !== undefined) this.#db.prepare('INSERT INTO page_accounts_made (person_id, made_at) VALUES (?, ?)').run(manager, now);
      return { ok: true, account: { id: handle, name, createdAt: now, kind: 'page', workspaceMode: 'provisioned' } };
    });
  }

  /**
   * Adds a manager to a page account. Any manager may; one who managed it before counts from now,
   * behind every manager there now.
   */
  addManager(account: string, manager: string, max: number): 'added' | 'already' | 'unknown_user' | 'too_many' {
    return transaction(this.#db, () => {
      if (!this.person(manager)) return 'unknown_user';
      if (this.manages(manager, account)) return 'already';
      if (this.managedBy(manager).length >= max) return 'too_many';
      this.#db.prepare('INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)').run(account, manager, this.#iso());
      return 'added';
    });
  }

  /**
   * A page account's owner is its longest-standing manager, the one whose managing began first (the
   * person who made it, for as long as they manage it); a tie goes to the earlier row. A manager
   * being deleted is none (they are taken off when the deletion begins); a suspended one stays the
   * owner. Null for an account with no manager.
   */
  ownerOf(account: string): string | null {
    const row = this.#db
      .prepare(
        `SELECT m.manager_id FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
         WHERE m.account_id = ? AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.id)
         ORDER BY m.added_at, m.rowid LIMIT 1`,
      )
      .get(account) as { manager_id: string } | undefined;
    return row?.manager_id ?? null;
  }

  /**
   * Removes a manager. The last one stays: a page account always has someone who can act for it.
   * `ended` hears, in the same transaction once the manager is removed, which sources that manager
   * made for the account: they end with it. `by`, the person who asks: any manager may leave, but only
   * the owner may remove another (`not_owner`); without `by` (a deletion's own step) nobody is asked.
   */
  removeManager(
    account: string,
    manager: string,
    ended?: (sources: { id: string; name: string }[]) => void,
    by?: string,
  ): 'removed' | 'not_found' | 'last' | 'not_owner' {
    return transaction(this.#db, () => {
      if (!this.manages(manager, account)) return 'not_found';
      if (by !== undefined && by !== manager && this.ownerOf(account) !== by) return 'not_owner';
      // Only a manager who is not being deleted counts, or the account would be left with nobody to
      // manage or delete it.
      if (this.#otherManagers(account, manager) < 1) return 'last';
      const sources = this.#takeOff(account, manager);
      // `ended` hears which sources ended (to drop what they have on their way, and to say so).
      ended?.(sources);
      return 'removed';
    });
  }

  /**
   * Takes `manager` off `account`, inside the caller's transaction: their place among its managers,
   * their sessions' acting for it, and the sources they made for it,
   * which end in the same step by whatever path the manager goes. Returns those sources.
   */
  #takeOff(account: string, manager: string): { id: string; name: string }[] {
    this.#db.prepare('DELETE FROM page_managers WHERE account_id = ? AND manager_id = ?').run(account, manager);
    // Sessions of that manager stop acting for the account at once.
    this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE user_id = ? AND acting_as = ?').run(manager, account);
    const sources = this.#db.prepare('SELECT id, name FROM publish_sources WHERE user_id = ? AND created_by = ? ORDER BY created_at, id').all(account, manager) as { id: string; name: string }[];
    this.#db.prepare('DELETE FROM publish_sources WHERE user_id = ? AND created_by = ?').run(account, manager);
    return sources.map((s) => ({ id: s.id, name: s.name }));
  }

  /** Managers of `account` other than `manager` who are persons and not being deleted. */
  #otherManagers(account: string, manager: string): number {
    return (
      this.#db
        .prepare(
          `SELECT COUNT(*) AS n FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
           WHERE m.account_id = ? AND m.manager_id != ? AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.id)`,
        )
        .get(account, manager) as { n: number }
    ).n;
  }

  /** Renames an account (a page account's name is set by its managers). The caller has checked the name. */
  rename(id: string, name: string): void {
    assertDisplayName(name);
    this.#db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
  }

  deleteSession(id: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE hash = ?').run(hashSecret(id));
  }

  /**
   * Forgets expired sessions and reset codes, and invitations that ended more than 90 days ago: an
   * invitation that ran out stays listed for its administrators until then.
   */
  prune(): void {
    const now = this.#iso();
    this.#db.prepare('DELETE FROM sessions WHERE last_used_at <= ?').run(new Date(this.#now() - SESSION_TTL_MS).toISOString());
    this.pruneInvitations();
    this.#db.prepare('DELETE FROM password_resets WHERE expires_at <= ? OR used_at IS NOT NULL').run(now);
    // A retired handle is free again after 12 months.
    this.#db.prepare('DELETE FROM retired_handles WHERE retired_at <= ?').run(this.#iso(-RETIRED_KEEP_MS));
  }

  // --- the board between the hub and a workspace ----------------------

  /** The id of the hand-over that waits for the account's workspace, or null. */
  boardHandover(userId: string): string | null {
    const row = this.#db.prepare('SELECT board_handover FROM users WHERE id = ?').get(userId) as { board_handover: string | null } | undefined;
    return row && HANDOVER_ID.test(row.board_handover ?? '') ? row.board_handover : null;
  }

  /**
   * The board came back to the hub and is not brought back yet: `taken` when
   * a workspace had taken it over (the published view becomes the board), `waited` when the hand-over
   * still waited (the draft becomes the published view again); null when nothing waits.
   */
  boardBack(userId: string): 'taken' | 'waited' | null {
    const row = this.#db.prepare('SELECT board_handover FROM users WHERE id = ?').get(userId) as { board_handover: string | null } | undefined;
    return row?.board_handover === BACK_TAKEN ? 'taken' : row?.board_handover === BACK_WAITED ? 'waited' : null;
  }

  /** Every account whose board waits to be brought back, for the hub's start. */
  boardsBack(): { user: string; back: 'taken' | 'waited' }[] {
    const rows = this.#db.prepare('SELECT id, board_handover FROM users WHERE board_handover IN (?, ?)').all(BACK_TAKEN, BACK_WAITED) as { id: string; board_handover: string }[];
    return rows.map((r) => ({ user: r.id, back: r.board_handover === BACK_TAKEN ? 'taken' : 'waited' }));
  }

  /** The accounts whose board on the hub waits to get folders (schema step 55), for the hub's start. */
  foldersDue(): string[] {
    return (this.#db.prepare('SELECT user_id FROM board_folders_due ORDER BY user_id').all() as { user_id: string }[]).map((r) => r.user_id);
  }

  /** The account's board has folders, or is no board on the hub: it is due no more. */
  foldersDone(userId: string): void {
    this.#db.prepare('DELETE FROM board_folders_due WHERE user_id = ?').run(userId);
  }

  /** The board is brought back (boardCameToHub did it): nothing waits any more, if it is still that. */
  boardBrought(userId: string, back: 'taken' | 'waited'): void {
    this.#db.prepare("UPDATE users SET board_handover = NULL WHERE id = ? AND board_handover = ? AND workspace_mode = 'hub'").run(userId, back === 'taken' ? BACK_TAKEN : BACK_WAITED);
  }

  /**
   * The board the hub holds is to be handed over to the account's workspace, which is coming.
   * A mark that is set stays as it is (a new token of the same workspace hands over the same board); a
   * board that was still to be brought back is handed over as the hub holds it.
   */
  markBoardHandover(userId: string): void {
    this.#db
      .prepare('UPDATE users SET board_handover = ? WHERE id = ? AND (board_handover IS NULL OR board_handover IN (?, ?))')
      .run(randomBytes(20).toString('hex'), userId, BACK_TAKEN, BACK_WAITED);
  }

  /** The hand-over `id` is done (or there was nothing to hand over): the mark goes. False when it was another's or none. */
  boardHandedOver(userId: string, id: string): boolean {
    return this.#db.prepare('UPDATE users SET board_handover = NULL WHERE id = ? AND board_handover = ?').run(userId, id).changes > 0;
  }

  // --- workspace tokens --------------------------------------------------------------------

  /** Whether the user has a workspace token, when it was made, and whether the person made it. */
  workspaceTokenInfo(userId: string): { hasToken: boolean; createdAt: string | null; own: boolean; firstUsedAt: string | null } {
    const row = this.#db.prepare('SELECT created_at, own, first_used_at FROM workspace_tokens WHERE user_id = ?').get(userId) as
      | { created_at: string; own: number; first_used_at: string | null }
      | undefined;
    return row ? { hasToken: true, createdAt: row.created_at, own: row.own === 1, firstUsedAt: row.first_used_at } : { hasToken: false, createdAt: null, own: false, firstUsedAt: null };
  }

  /**
   * A new workspace token for the user; the previous one stops working at once. `own`: the person made
   * it on the page; a token of the provisioner or the admin CLI is not.
   */
  createWorkspaceToken(userId: string, options: { own?: boolean } = {}): string {
    if (!this.user(userId)) throw new Error(`there is no user "${userId}"`);
    const token = `${TOKEN_PREFIX}${randomSecret()}`;
    this.#db
      .prepare(
        `INSERT INTO workspace_tokens (user_id, hash, created_at, own, first_used_at) VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT (user_id) DO UPDATE SET hash = excluded.hash, created_at = excluded.created_at, own = excluded.own, first_used_at = NULL`,
      )
      .run(userId, hashSecret(token), this.#iso(), options.own ? 1 : 0);
    return token;
  }

  /**
   * Ends the token the person made, and the account is a board on the hub again.
   * Runs inside the caller's transaction. Returns whether there was one.
   */
  #endOwnToken(userId: string): WorkspaceMove | null {
    if (this.#db.prepare('DELETE FROM workspace_tokens WHERE user_id = ? AND own = 1').run(userId).changes === 0) return null;
    return this.user(userId)?.workspaceMode === 'byo' ? this.#move(userId, 'hub') : null;
  }

  /**
   * The first use of a token the person made, noted once. True only for the one
   * request that noted it, across processes: that request tells the person.
   */
  noteFirstUse(userId: string, tokenHash: string): boolean {
    return this.#db.prepare('UPDATE workspace_tokens SET first_used_at = ? WHERE user_id = ? AND hash = ? AND own = 1 AND first_used_at IS NULL').run(this.#iso(), userId, tokenHash).changes > 0;
  }

  /**
   * Revokes the user's workspace token without creating a new one. Returns false when the user had
   * none. A connected runner notices within seconds (see TOKEN_CHECK_MS).
   */
  revokeWorkspaceToken(userId: string): boolean {
    if (!this.user(userId)) throw new Error(`there is no user "${userId}"`);
    return this.#db.prepare('DELETE FROM workspace_tokens WHERE user_id = ?').run(userId).changes > 0;
  }

  /**
   * Revokes the user's workspace token only while it is the one stored under `tokenHash` (a create
   * that fails for good revokes the token it made, and not one the administrator made since). Returns
   * whether it did.
   */
  revokeWorkspaceTokenIf(userId: string, tokenHash: string): boolean {
    return this.#db.prepare('DELETE FROM workspace_tokens WHERE user_id = ? AND hash = ?').run(userId, tokenHash).changes > 0;
  }

  /**
   * True while `tokenHash` is the user's current workspace token, for runners that stay connected; false
   * while the account is suspended.
   */
  hasWorkspaceToken(userId: string, tokenHash: string): boolean {
    return Boolean(
      this.#db.prepare(`SELECT 1 FROM workspace_tokens t JOIN users u ON u.id = t.user_id WHERE t.user_id = ? AND t.hash = ? AND ${notSuspended('u')}`).get(userId, tokenHash),
    );
  }

  /** The user a workspace token acts for, or null; null too while that account is suspended. */
  tokenUser(token: string): string | null {
    return this.tokenLookup(token)?.user ?? null;
  }

  /** The user a workspace token acts for, and whether it is the person's own token not used before. */
  tokenLookup(token: string): { user: string; firstUse: boolean } | null {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = this.#db
      .prepare(`SELECT t.user_id, t.own, t.first_used_at FROM workspace_tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ? AND ${notSuspended('u')}`)
      .get(hashSecret(token)) as { user_id: string; own: number; first_used_at: string | null } | undefined;
    return row ? { user: row.user_id, firstUse: row.own === 1 && row.first_used_at === null } : null;
  }

  // --- suspension -------------------------------------------

  /**
   * Whether the account is suspended: the administrator suspended it, or it is a page account whose
   * managers are all suspended. Unknown accounts are not.
   */
  suspended(userId: string): boolean {
    // An account being deleted is suspended until its mark goes, also once its row is gone, so that
    // nothing a process still holds of it is served meanwhile.
    if (this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(userId)) return true;
    return Boolean(this.#db.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND NOT ${notSuspended('u')}`).get(userId));
  }

  /**
   * Suspends the account (true) or lifts it (false): suspending ends its sessions and every session's
   * acting for it, in the same step; nothing else is deleted. Returns whether anything changed.
   */
  setSuspended(userId: string, suspended: boolean): boolean {
    return transaction(this.#db, () => {
      if (!suspended) return this.#db.prepare('UPDATE users SET suspended_at = NULL WHERE id = ? AND suspended_at IS NOT NULL').run(userId).changes > 0;
      const changed = this.#db.prepare('UPDATE users SET suspended_at = ? WHERE id = ? AND suspended_at IS NULL').run(this.#iso(), userId).changes > 0;
      this.#db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE acting_as = ?').run(userId);
      return changed;
    });
  }

  // --- deleting an account --------------------------------------------

  /** Whether `handle` was retired within the last 12 months. */
  handleRetired(handle: string): boolean {
    if (!this.#retiredKey) return false;
    return Boolean(this.#db.prepare('SELECT 1 FROM retired_handles WHERE hash = ? AND retired_at > ?').get(retiredHash(this.#retiredKey, handle), this.#iso(-RETIRED_KEEP_MS)));
  }

  /**
   * The page accounts whose last manager `person` is: those it manages that have no other
   * manager who is not being deleted.
   */
  lastManagerOf(person: string): string[] {
    const rows = this.#db
      .prepare(
        `SELECT m.account_id FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page'
         WHERE m.manager_id = ?
           AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = a.id)
           AND NOT EXISTS (
             SELECT 1 FROM page_managers o JOIN users p ON p.id = o.manager_id AND p.kind = 'person'
             WHERE o.account_id = m.account_id AND o.manager_id != m.manager_id
               AND NOT EXISTS (SELECT 1 FROM account_deletions d2 WHERE d2.user_id = p.id))
         ORDER BY m.account_id`,
      )
      .all(person) as { account_id: string }[];
    return rows.map((r) => r.account_id);
  }

  /**
   * In one transaction, marks `user` as being deleted and retires its handle; for a person also the
   * page accounts whose last manager it is, only when `pageAccounts` names exactly those (or is `all`:
   * the admin CLI's --with-page-accounts). The person's sessions end, and every session's acting for
   * an account that goes. A page account alone is the deletion its owner asks for where page accounts
   * are made. Nothing is deleted here: deletions.ts carries out the deletion's steps from this mark on.
   *
   * Nothing holds a person's own deletion and nothing is handed to anyone. A page account the
   * person manages with others is taken off in this transaction (an owner being deleted is no owner
   * from the start), whoever deletes them; the next longest-standing manager is its owner then.
   */
  beginDeletion(
    user: string,
    options: { by: 'person' | 'admin'; pageAccounts: readonly string[] | 'all' },
  ): { ok: true; accounts: string[]; takenOff: TakenOff[] } | DeletionRefusal {
    const key = this.#retiredKey;
    if (!key) throw new Error('the account store has no key for retired handles (retiredHandleKey)');
    return secureDelete(this.#db, () => transaction(this.#db, (): { ok: true; accounts: string[]; takenOff: TakenOff[] } | DeletionRefusal => {
      const account = this.user(user);
      if (!account) return { ok: false, reason: 'not_found' };
      if (this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(user)) return { ok: false, reason: 'deleting' };
      const going = [user];
      const takenOff: TakenOff[] = [];
      if (account.kind === 'person') {
        const last = this.lastManagerOf(user);
        const named = options.pageAccounts === 'all' ? last : [...new Set(options.pageAccounts.map(normalizeHandle))].sort();
        if (named.length !== last.length || named.some((handle, i) => handle !== last[i])) return { ok: false, reason: 'last_manager', pageAccounts: last };
        going.push(...last);
        // Off every page account it manages with others, at once.
        for (const other of this.managedBy(user)) {
          if (last.includes(other.id) || this.beingDeleted(other.id)) continue;
          takenOff.push({ account: other.id, sources: this.#takeOff(other.id, user) });
        }
      }
      const now = this.#iso();
      const mark = this.#db.prepare(
        'INSERT INTO account_deletions (user_id, kind, workspace, by_whom, started_at, step, step_at, mail_to, language) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const retire = this.#db.prepare('INSERT INTO retired_handles (hash, retired_at) VALUES (?, ?) ON CONFLICT (hash) DO UPDATE SET retired_at = excluded.retired_at');
      for (const id of going) {
        const one = this.user(id)!;
        const address = one.kind === 'person' ? this.address(id) : null;
        mark.run(id, one.kind, one.workspaceMode, options.by, now, 'marked', now, address?.display ?? null, address ? this.language(id) : null);
        retire.run(retiredHash(key, id), now);
        // Its sessions end, with the devices they allowed, and so does every session's acting for it; a link for a new password too.
        this.#endSessions(id);
        this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE acting_as = ?').run(id);
        this.#db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(id);
        // What others saw or dismissed of its shares names its handle (notices.ts); its own rows go with its row.
        const shares = `share:${id}/`;
        this.#db.prepare('DELETE FROM notice_seen WHERE substr(key, 1, ?) = ?').run(shares.length, shares);
      }
      return { ok: true, accounts: going, takenOff };
    }));
  }

  /** Every account that is being deleted, oldest first. */
  deletions(): DeletionRecord[] {
    return (this.#db.prepare('SELECT * FROM account_deletions ORDER BY started_at, user_id').all() as unknown as DeletionRow[]).map(deletionRecord);
  }

  /** The account's deletion, while it is being deleted; null otherwise. */
  deletion(user: string): DeletionRecord | null {
    const row = this.#db.prepare('SELECT * FROM account_deletions WHERE user_id = ?').get(user) as unknown as DeletionRow | undefined;
    return row ? deletionRecord(row) : null;
  }

  /** Whether the account is being deleted. */
  beingDeleted(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(user));
  }

  /**
   * Whether the account's folders may be written: its row is there and it is not being deleted.
   */
  stands(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM users u WHERE u.id = ? AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)').get(user));
  }

  /** Whether the account's row is there (being deleted or not). */
  exists(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(user));
  }

  /**
   * Whether what the account keeps may be served at an address made for it: it exists and is not
   * suspended. Once a mark has ended, `suspended` knows the handle no more, and a process that
   * missed the forgetting would have served what it kept in memory or as compressed copies.
   */
  servable(user: string): boolean {
    return this.exists(user) && !this.suspended(user);
  }

  /**
   * The one process that carries out a mark holds its lease, so that no two processes of the hub carry
   * out one mark and a slower one never sets the step back.
   * Takes it, or renews this owner's, until `now + ttlMs` (real time, ms); false while another owner's
   * lease has not ended.
   */
  takeDeletionLease(user: string, owner: string, now: number, ttlMs: number): boolean {
    return (
      this.#db
        .prepare('UPDATE account_deletions SET lease_owner = ?, lease_until = ? WHERE user_id = ? AND (lease_owner IS NULL OR lease_owner = ? OR lease_until <= ?)')
        .run(owner, now + ttlMs, user, owner, now).changes > 0
    );
  }

  /** Gives the lease up, when it is still `owner`'s, so that any process may go on at its next look. */
  releaseDeletionLease(user: string, owner: string): void {
    this.#db.prepare('UPDATE account_deletions SET lease_owner = NULL, lease_until = NULL WHERE user_id = ? AND lease_owner = ?').run(user, owner);
  }

  /**
   * The step `to` is done, only when `from` is the step recorded and `owner` holds the lease: whether
   * this call recorded it. No row means another process holds the mark, or went on: this one stops
   * (a step recorded without that condition could go back, from `mailed` to `logout`).
   */
  deletionStepIf(user: string, from: string, to: string, owner: string): boolean {
    return this.#db.prepare('UPDATE account_deletions SET step = ?, step_at = ? WHERE user_id = ? AND step = ? AND lease_owner = ?').run(to, this.#iso(), user, from, owner).changes > 0;
  }

  /** What became of the workspace: the `remove` queued, `none` or `no_provisioner`. */
  deletionJob(user: string, job: string): void {
    this.#db.prepare('UPDATE account_deletions SET job = ? WHERE user_id = ?').run(job, user);
  }

  /** The days the person's mail promises until the workspace is removed. */
  deletionDays(user: string, days: number): void {
    this.#db.prepare('UPDATE account_deletions SET days = ? WHERE user_id = ?').run(days, user);
  }

  /** The deletion is done: the mark goes (its retired handle stays); only by the lease's owner, after `mailed`. */
  endDeletion(user: string, owner: string): boolean {
    return secureDelete(this.#db, () => this.#db.prepare("DELETE FROM account_deletions WHERE user_id = ? AND step = 'mailed' AND lease_owner = ?").run(user, owner).changes > 0);
  }

  /**
   * The deletion's first step: while the deletion is marked or sends its `logout` triggers, the runner that
   * was connected keeps its stream and may answer them (auth.ts), and nothing else; the account is not
   * one the administrator suspended, whose runner was refused already. The user, or null.
   */
  leavingTokenUser(token: string): string | null {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = this.#db
      .prepare(
        `SELECT t.user_id FROM workspace_tokens t JOIN users u ON u.id = t.user_id JOIN account_deletions d ON d.user_id = u.id
         WHERE t.hash = ? AND u.suspended_at IS NULL AND d.step IN ('marked', 'logout')`,
      )
      .get(hashSecret(token)) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  /** hasWorkspaceToken, or the stream of a runner that may still answer the deletion's `logout` triggers. */
  holdsStream(userId: string, tokenHash: string): boolean {
    if (this.hasWorkspaceToken(userId, tokenHash)) return true;
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM workspace_tokens t JOIN users u ON u.id = t.user_id JOIN account_deletions d ON d.user_id = u.id
           WHERE t.user_id = ? AND t.hash = ? AND u.suspended_at IS NULL AND d.step IN ('marked', 'logout')`,
        )
        .get(userId, tokenHash),
    );
  }

  /**
   * The retired handles of the last 12 months, and those `kept` lists that the table lacks
   * taken into it: a copy outside the database (deletions.ts, the file `retired-handles`), so that a
   * database restored from a backup older than a deletion still knows the handle and the start
   * deletes the account it brought back. Returns what the table holds then, for the copy.
   */
  mergeRetired(kept: readonly { hash: string; retiredAt: string }[]): { hash: string; retiredAt: string }[] {
    const since = this.#iso(-RETIRED_KEEP_MS);
    return transaction(this.#db, () => {
      const add = this.#db.prepare('INSERT INTO retired_handles (hash, retired_at) VALUES (?, ?) ON CONFLICT (hash) DO UPDATE SET retired_at = MAX(retired_at, excluded.retired_at)');
      for (const row of kept) if (/^[0-9a-f]{64}$/.test(row.hash) && row.retiredAt > since) add.run(row.hash, row.retiredAt);
      const rows = this.#db.prepare('SELECT hash, retired_at FROM retired_handles WHERE retired_at > ? ORDER BY hash').all(since) as { hash: string; retired_at: string }[];
      return rows.map((r) => ({ hash: r.hash, retiredAt: r.retired_at }));
    });
  }

  /**
   * Accounts whose handle is retired and that are not being deleted: a backup brought them back. The
   * hub's start deletes them again: only an account made before its handle was retired (one made
   * after is a new person's: a line of a file from another server with the same secret, or an old
   * line, deletes nothing), and only by a retirement of the last 12 months.
   */
  restoredAccounts(): string[] {
    const key = this.#retiredKey;
    if (!key) return [];
    const since = this.#iso(-RETIRED_KEEP_MS);
    const retired = this.#db.prepare('SELECT 1 FROM retired_handles WHERE hash = ? AND retired_at > ? AND retired_at > ?');
    const users = this.#db
      .prepare('SELECT u.id, u.created_at FROM users u WHERE NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) ORDER BY u.id')
      .all() as { id: string; created_at: string }[];
    return users.filter((u) => retired.get(retiredHash(key, u.id), since, u.created_at)).map((u) => u.id);
  }

  /**
   * At the start: marks an account a restored backup brought back as being deleted, without a
   * mail (its person asked once already), and with its page accounts that have no other manager.
   */
  markRestored(user: string): string[] {
    const result = this.beginDeletion(user, { by: 'admin', pageAccounts: 'all' });
    if (!result.ok) return [];
    for (const id of result.accounts) this.#db.prepare('UPDATE account_deletions SET mail_to = NULL, language = NULL WHERE user_id = ?').run(id);
    return result.accounts;
  }

  /**
   * The machine whose provisioner's last inventory names a workspace of `handle` (running,
   * stopped, or volumes waiting for their day); null when none does.
   */
  inventoryNames(handle: string): string | null {
    return this.inventoryListing(handle)?.machine ?? null;
  }

  /**
   * Which machine's last inventory names a workspace of
   * `handle`, and when that inventory came; null when none does.
   */
  inventoryListing(handle: string): { machine: string; reportedAt: string | null } | null {
    const row = this.#db
      .prepare(
        `SELECT p.machine, p.reported_at FROM provisioners p, json_each(CASE WHEN p.inventory IS NOT NULL AND json_valid(p.inventory) THEN p.inventory ELSE '{}' END, '$.workspaces') w
         WHERE json_extract(w.value, '$.handle') = ? ORDER BY p.machine LIMIT 1`,
      )
      .get(handle) as { machine: string; reported_at: string | null } | undefined;
    return row ? { machine: row.machine, reportedAt: row.reported_at } : null;
  }

  /**
   * The machine (and its last report) whose inventory is the only reason that `handle` is taken: a
   * workspace of that name is listed, and no account, deletion, entry or invitation holds it. Null
   * otherwise.
   */
  listedOnly(handle: string): { machine: string; reportedAt: string | null } | null {
    if (this.handleProblem(handle) !== 'taken' || this.handleProblem(handle, { takeListed: true }) !== null) return null;
    return this.inventoryListing(handle);
  }

  /** The workspaces that wait for the administrator to remove them, oldest first. */
  workspaceRemovals(): WorkspaceRemoval[] {
    const rows = this.#db.prepare('SELECT handle, deleted_at, since, until, reason FROM workspace_removals ORDER BY since, handle').all() as {
      handle: string;
      deleted_at: string;
      since: string;
      until: string;
      reason: string;
    }[];
    return rows.map((r) => ({ handle: r.handle, deletedAt: r.deleted_at, since: r.since, until: r.until, reason: r.reason }));
  }

  /** The workspace waits for the administrator to remove it. False when it waited already. */
  addWorkspaceRemoval(removal: Omit<WorkspaceRemoval, 'since'>): boolean {
    return (
      this.#db
        .prepare('INSERT INTO workspace_removals (handle, deleted_at, since, until, reason) VALUES (?, ?, ?, ?, ?) ON CONFLICT (handle) DO NOTHING')
        .run(removal.handle, removal.deletedAt, this.#iso(), removal.until, removal.reason).changes > 0
    );
  }

  /** An administrator says the workspace is removed (or the provisioner removed it after all). */
  endWorkspaceRemoval(handle: string): boolean {
    return this.#db.prepare('DELETE FROM workspace_removals WHERE handle = ?').run(handle).changes > 0;
  }

  // --- open sign-ups -----------------------------------------

  /**
   * What the open sign-ups of the last day hold against one more from `client` to `address` (both
   * HMACs): null when it may go, or which limit refuses it, with when it opens.
   */
  openSignupRefusal(client: string, address: string, limits: { perDay: number; perClient: number; againAfterMs: number }, now = this.#now()): { limit: 'day' | 'client' | 'address'; retryAfterMs: number } | null {
    const day = new Date(now - 24 * 60 * 60_000).toISOString();
    this.#db.prepare('DELETE FROM open_signups WHERE at <= ?').run(day);
    const recent = this.#db.prepare('SELECT MAX(at) AS at FROM open_signups WHERE address = ? AND at > ?').get(address, new Date(now - limits.againAfterMs).toISOString()) as { at: string | null };
    if (recent.at) return { limit: 'address', retryAfterMs: Date.parse(recent.at) + limits.againAfterMs - now };
    const opens = (rows: { at: string }[], max: number): number | null => (rows.length >= max ? Date.parse(rows[rows.length - max]!.at) + 24 * 60 * 60_000 - now : null);
    const fromClient = this.#db.prepare('SELECT at FROM open_signups WHERE client = ? ORDER BY at').all(client) as { at: string }[];
    const clientWait = opens(fromClient, limits.perClient);
    if (clientWait !== null) return { limit: 'client', retryAfterMs: clientWait };
    const all = this.#db.prepare('SELECT at FROM open_signups ORDER BY at').all() as { at: string }[];
    const dayWait = opens(all, limits.perDay);
    if (dayWait !== null) return { limit: 'day', retryAfterMs: dayWait };
    return null;
  }

  /** Counts one open sign-up's code request. */
  countOpenSignup(client: string, address: string, now = this.#now()): void {
    this.#db.prepare('INSERT INTO open_signups (at, client, address) VALUES (?, ?, ?)').run(new Date(now).toISOString(), client, address);
  }
}

/** A second check where a name is stored: a name that breaks the rules for names never gets in. */
function assertDisplayName(name: string): void {
  const check = checkDisplayName(name);
  if (!check.ok || check.name !== name) throw new Error(`not a valid display name: ${check.ok ? 'not tidied' : check.message}`);
}

export function handleProblemMessage(handle: string, problem: HandleProblem): string {
  switch (problem) {
    case 'invalid':
      return `"${handle}" is not a valid handle: use 1 to 40 lowercase letters, digits, "_" and "-", starting with a letter or digit`;
    case 'reserved':
      return `"${handle}" is reserved`;
    case 'taken':
      return `the handle "${handle}" is already taken`;
  }
}
