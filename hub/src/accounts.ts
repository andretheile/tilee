// Accounts in server mode: who there is, how they come and go, and what they sign in with. The rules and
// the tables ({DATA_DIR}/hub.sqlite) are in crates/storage/src/directory; this asks them, and makes what
// is secret. A code, a session's id and a workspace's token get there only as their SHA-256, a password
// only as its scrypt hash. The admin CLI opens the same file from another process.

import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { newAccountId } from './account-ids.ts';
import { newIdentityId, type NewIdentity } from './identity-store.ts';
import { native } from './native.ts';
import { hashPassword, hashSecret, loadOrCreateSecret, randomSecret } from './secrets.ts';
import { checkDisplayName } from './shared/names.ts';
import {
  isLanguage,
  type AccountCame,
  type AccountUser,
  type AdminAccount,
  type Invitation,
  type Language,
  type Places,
  type Registration,
  type SleepState,
  type UserWorkspaceMode,
  type WorkspaceSetup,
} from './shared/types.ts';
import { Database, outcomeOf, type Asked } from './sqlite-db.ts';

export const RESET_TTL_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const TOKEN_PREFIX = 'bw_';
const TOKEN_PATTERN = /^bw_[A-Za-z0-9_-]{43}$/;

// The deployer reads these two of an image's hub/dist/accounts.js (tools/deploy/deploy, image_schema).
export const { oldest: LOWEST_SCHEMA_VERSION, newest: SCHEMA_VERSION } = native.tableVersions('hub');

export function hubDbPath(dataDir: string): string {
  return path.join(dataDir, 'hub.sqlite');
}

/**
 * The database, made or brought to this hub's version; one that this hub does not read is refused, and
 * stays as it is. `pages`: whether this server has pages (PAGES), without which no tile is shown on one.
 */
export function openHubDb(dataDir: string, settings: { pages: boolean } = { pages: false }): Database {
  return new Database(native.Sqlite.hub(dataDir, JSON.stringify({ ...settings, secret: loadOrCreateSecret(dataDir).toString('hex') })));
}

/** A person signs in; a page account stands for a thing and never signs in. */
type AccountKind = 'person' | 'page';

/**
 * What one change of an account's workspace mode did. `back`: the board came (back) to the hub, `taken`
 * from a workspace that had taken the hub's board over, or `waited` when the hand-over still waited, so
 * that the board and its history are the hub's as they were. The caller then awaits `boardCameToHub`
 * (hub-board.ts).
 */
export interface WorkspaceMove {
  from: UserWorkspaceMode;
  to: UserWorkspaceMode;
  back: BoardBack | null;
}

type BoardBack = 'taken' | 'waited';

export interface UserRecord {
  /** What everything that is kept for the account names it by; for the hub alone. */
  id: string;
  /** Its name in addresses, `anna` for `@anna`: what people, workspaces and agents know it by. */
  handle: string;
  name: string;
  createdAt: string;
  kind: AccountKind;
  workspaceMode: UserWorkspaceMode;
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

interface UserListing extends UserRecord {
  hasToken: boolean;
  lastSeen: string | null;
}

/** An account as the administrators' list has it from the database. */
interface AccountDetails extends UserRecord, Pick<AdminAccount, 'managers' | 'address' | 'lastSeen'> {
  came: AccountCame;
  sleep: SleepState | null;
  runnerSeen: string | null;
  state: 'served' | 'suspended' | 'deleting';
  builder: boolean;
}

/** What an account chose, and what an administrator chose for it. */
interface Choices {
  language: string | null;
  timezone: string | null;
  terms: { hash: string; at: string } | null;
  hasPassword: boolean;
  builder: boolean;
}

export type HandleProblem = 'invalid' | 'reserved' | 'taken';

/** A person's account to be made; `password` is its hash. The caller has checked the name. */
interface NewPerson {
  handle: string;
  name: string;
  password: string;
  language?: Language | null;
  timezone?: string | null;
  /** The proven address of the new account, stored with it as confirmed. */
  address?: NewAddress;
  /** The hash of the terms the person accepted; null or left out on a server without terms. */
  terms?: string | null;
  /** The sign-in through a provider the account is made with (and without a password). */
  identity?: NewIdentity;
}

interface NewAddress {
  /** Lower case, domain in ASCII: what is looked up. */
  lookup: string;
  /** As typed, domain in lower case: what mails go to. */
  display: string;
}

/** An account's confirmed address. */
interface StoredAddress extends NewAddress {
  verifiedAt: string;
}

/** What a new password did: how many passkeys and identities it ended, and the board's move back to the hub, if any. */
interface PasswordSet {
  user: UserRecord;
  move: WorkspaceMove | null;
  passkeysRemoved: number;
  identitiesRemoved: number;
}

/** The workspace that the server makes for an invited person; `hub`, their board is on the hub. */
type InvitedWorkspace =
  | 'hub'
  | {
      /** MAX_WORKSPACES; left out, nobody counts them. */
      places?: number;
      /** Make the account's onboarding record with it. */
      onboarding?: boolean;
      /** With PROVISIONER_SOCKET set: the id of the `create` job, queued with the account (provisioning.ts). */
      job?: string;
    };

type AcceptResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: 'invalid_invite' | 'handle_mismatch' | 'no_places_left' | 'address_taken' | 'identity_taken' | HandleProblem };

type OpenSignupResult = { ok: true; user: UserRecord } | { ok: false; reason: 'accounts_full' | 'address_taken' | 'identity_taken' | HandleProblem };

/** `AccountStore.accountCounts()`: every account, and the persons among them. */
interface AccountCounts {
  accounts: number;
  persons: number;
}

/** What a new person's account is held to: MAX_ACCOUNTS, and MAX_PEOPLE where it is set. */
interface AccountLimits {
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

type CreateInvitationResult = { ok: true; code: string; invitation: Invitation } | { ok: false; reason: 'no_places_left' | 'registration_closed' | HandleProblem };

/** What an account is, at the moment it is marked as being deleted. */
export interface DeletionRecord {
  user: string;
  /** Its handle, which its workspace has on its machine and a mail names it by, also once its row is gone. */
  handle: string;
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

/** A source that ended as whoever made it manages the account no longer. */
interface EndedSource {
  id: string;
  name: string;
}

/** A page account with other managers that a person being deleted is taken off when the deletion begins. */
interface TakenOff {
  account: string;
  sources: EndedSource[];
}

type DeletionRefusal = { ok: false; reason: 'not_found' | 'deleting' } | { ok: false; reason: 'last_manager'; pageAccounts: string[] };

/** A retired handle's HMAC, and when it was retired. */
interface RetiredHandle {
  hash: string;
  retiredAt: string;
}

export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase();
}

/** The language of an account, or null for one that this hub does not have. */
const languageOf = (value: string | null | undefined): Language | null => (isLanguage(value) ? value : null);

export class AccountStore {
  readonly #db: Database;
  readonly #now: () => number;
  readonly #newId: (handle: string, draw: number) => string;
  #unknownUserHash: Promise<string> | null = null;
  /** `accountCounts()` as last taken, and what the database was then (`accountCountsNow`). */
  #counted: { version: string; counts: AccountCounts } | null = null;

  /**
   * `newId` draws a new account's number, again (`draw` counts from 0) while the one drawn is taken; the
   * tests give each handle a number of its own.
   */
  constructor(db: Database, now: () => number = Date.now, newId: (handle: string, draw: number) => string = newAccountId) {
    this.#db = db;
    this.#now = now;
    this.#newId = newId;
  }

  #ask<T>(question: object | 'forgetEnded' | 'version', now = this.#now()): T {
    return this.#db.ask<T>(question, now);
  }

  /** Asks for something that may be refused. */
  #may<T, Refused extends { reason: string }>(question: object, now = this.#now()): Asked<T, Refused> {
    return outcomeOf<T, Refused>(this.#ask(question, now));
  }

  /** Asks with a number for a new account, and again with another one while an account has it. */
  #make<Refused extends { reason: string }>(handle: string, question: (id: string) => object): Asked<UserRecord, Refused> {
    for (let draw = 0; ; draw++) {
      const made = this.#may<UserRecord, Refused>(question(this.#newId(handle, draw)));
      if (made.ok || made.reason !== 'id_taken') return made;
    }
  }

  /**
   * A real hash of a random password, made once. Checking a password for an unknown handle against
   * it takes as long as for a real account, so the answer time does not reveal which handles exist.
   */
  unknownUserHash(): Promise<string> {
    this.#unknownUserHash ??= hashPassword(randomSecret());
    return this.#unknownUserHash;
  }

  /** Forgets what is kept only for a time: sessions, invitations, reset codes and retired handles. */
  prune(): void {
    this.#ask('forgetEnded');
  }

  // --- users -------------------------------------------------------------------------------

  user(id: string): UserRecord | null {
    return this.#ask({ accounts: { account: { id } } });
  }

  /** The account with this handle, or null. */
  byHandle(handle: string): UserRecord | null {
    return this.#ask({ accounts: { called: { handle } } });
  }

  /** A person, never a page account: who may sign in, manage page accounts and be on lists. */
  person(id: string): UserRecord | null {
    const user = this.user(id);
    return user?.kind === 'person' ? user : null;
  }

  /** `deleted`: its row is gone, and its deletion is not done. A page account without a manager who is served is suspended. */
  #state(id: string): 'unknown' | 'served' | 'suspended' | 'deleting' | 'deleted' {
    return this.#ask({ accounts: { state: { id } } });
  }

  /**
   * Whether the account is suspended, or treated so: one being deleted is until its mark goes, also once
   * its row is gone, so that nothing a process still holds of it is served meanwhile. Unknown accounts are not.
   */
  suspended(id: string): boolean {
    const state = this.#state(id);
    return state !== 'served' && state !== 'unknown';
  }

  /** Whether the account is being deleted. */
  beingDeleted(id: string): boolean {
    const state = this.#state(id);
    return state === 'deleting' || state === 'deleted';
  }

  /** Whether the account's folders may be written: its row is there and it is not being deleted. */
  stands(id: string): boolean {
    const state = this.#state(id);
    return state === 'served' || state === 'suspended';
  }

  /** Whether the account's row is there (being deleted or not). */
  exists(id: string): boolean {
    const state = this.#state(id);
    return state !== 'unknown' && state !== 'deleted';
  }

  /** Whether what the account keeps may be served at an address made for it: it exists and is not suspended. */
  servable(id: string): boolean {
    return this.#state(id) === 'served';
  }

  /**
   * Suspends the account (true) or lifts it (false): suspending ends its sessions and every session's
   * acting for it, in the same step; nothing else is deleted. Returns whether anything changed.
   */
  setSuspended(account: string, suspended: boolean): boolean {
    return this.#ask({ accounts: { suspend: { account, suspended } } });
  }

  #choices(account: string): Choices | null {
    return this.#ask({ accounts: { choices: { account } } });
  }

  /** Whether a person has a password; one made through a provider has none. */
  hasPassword(id: string): boolean {
    return this.#choices(id)?.hasPassword ?? false;
  }

  /**
   * Whether the hub starts builder runs for this person: false only for a person an administrator
   * switched the builder off for. A page account has no switch of its own (true): what counts there
   * is the person who acts for it.
   */
  hasBuilder(id: string): boolean {
    return this.#choices(id)?.builder ?? true;
  }

  /** Switches a person's builder off or on again. A page account has no switch. */
  setBuilderOff(person: string, off: boolean): 'changed' | 'unchanged' | 'not_found' | 'not_a_person' {
    const set = this.#may<boolean, { reason: 'not_found' | 'not_a_person' }>({ accounts: { setBuilder: { person, on: !off } } });
    return set.ok ? (set.value ? 'changed' : 'unchanged') : set.reason;
  }

  /** Whether a new person starts without the builder, as an administrator set it. */
  newAccountsWithoutBuilder(): boolean {
    return !this.#ask<boolean>({ accounts: 'builderForNew' });
  }

  setNewAccountsWithoutBuilder(off: boolean): void {
    this.#ask({ accounts: { setBuilderForNew: { on: !off } } });
  }

  /** The user's IANA time zone, or null while it is not set. */
  timezone(id: string): string | null {
    return this.#choices(id)?.timezone ?? null;
  }

  /** Sets the time zone; the caller has checked the name. Returns false when nothing changed. */
  setTimezone(account: string, timezone: string): boolean {
    return this.#ask({ accounts: { setTimezone: { account, timezone } } });
  }

  /** The account's language, or null while the person has not chosen one. */
  language(id: string): Language | null {
    return languageOf(this.#choices(id)?.language);
  }

  /** `ifNone`: only while the account has none, in the one step, so a choice made meanwhile stays. */
  setLanguage(account: string, language: Language, ifNone = false): void {
    this.#ask({ accounts: { setLanguage: { account, language, first: ifNone } } });
  }

  /**
   * The person's newest acceptance of the terms of use, the hash of the
   * text they accepted and when; null for a page account and for a person who never accepted any.
   */
  termsAccepted(person: string): { hash: string; at: string } | null {
    return this.#choices(person)?.terms ?? null;
  }

  /** The person accepts the text whose hash is `terms`, now; false for an account that is not a person's. */
  acceptTerms(person: string, terms: string): boolean {
    return this.#ask({ accounts: { acceptTerms: { person, terms } } });
  }

  /** Renames an account (a page account's name is set by its managers). The caller has checked the name. */
  rename(account: string, name: string): void {
    assertDisplayName(name);
    this.#ask({ accounts: { rename: { account, name } } });
  }

  /**
   * The one count of accounts: how many exist on this server, persons and page accounts
   * (MAX_ACCOUNTS), and how many of them are persons (MAX_PEOPLE), without those being deleted.
   */
  accountCounts(): AccountCounts {
    return this.#ask({ accounts: 'count' });
  }

  /**
   * `accountCounts()`, taken again only when the database changed since they were last taken (the
   * sign-in options are anyone's and asked at every load of a page without a session). So the numbers
   * are never older than the database, and a stream of requests between two writes counts once.
   */
  accountCountsNow(): AccountCounts {
    const version = this.#ask<number[]>('version').join();
    if (this.#counted?.version !== version) this.#counted = { version, counts: this.accountCounts() };
    return this.#counted.counts;
  }

  users(): UserListing[] {
    return this.#ask({ overview: 'accounts' });
  }

  /**
   * Every account for the administrators' list "Accounts", newest first: its address, how it came, its
   * managers, its workspace and runner, its last session and its state. `sleep`:
   * whether the hub knows the workspaces' sleep (a provisioner); `admins`: ADMINS; `setup` and
   * `agentConnected`: where making an account's workspace stands, and whether an AI was ever connected
   * (onboarding.ts), asked only for an account with a workspace.
   */
  adminAccounts(options: { sleep: boolean; admins: readonly string[]; setup: (user: string) => WorkspaceSetup; agentConnected: (user: string) => boolean }): AdminAccount[] {
    return this.#ask<AccountDetails[]>({ overview: 'details' }).map((account) => {
      const { id, handle, name, kind, managers, address, came, createdAt, workspaceMode: mode, sleep, runnerSeen, lastSeen, state, builder } = account;
      return {
        handle,
        name,
        kind,
        managers,
        address,
        came,
        createdAt,
        workspace: {
          mode,
          sleep: options.sleep && mode === 'provisioned' ? sleep : null,
          runnerSeen,
          setup: mode === 'hub' ? null : options.setup(id),
          agentConnected: mode === 'hub' ? null : options.agentConnected(id),
        },
        lastSeen,
        state: state === 'served' ? 'active' : state,
        admin: kind === 'person' && options.admins.includes(handle),
        ...(kind === 'person' ? { builder } : {}),
      };
    });
  }

  /**
   * For the administrators' list: the persons who have not accepted the text whose hash is `terms`,
   * how many, and the first `first` of them by handle; suspended persons are left out, and so are those
   * being deleted.
   */
  personsWithoutTerms(terms: string, first: number): { count: number; people: AccountUser[] } {
    return this.#ask({ overview: { withoutTerms: { terms, first } } });
  }

  // --- handles -----------------------------------------------------------------------------

  /**
   * Why a handle cannot be used for a new account, or null when it can. The fixed handle of an open
   * invitation counts as taken, except for that invitation itself (`exceptInvite`, its code). A workspace
   * that a provisioner still reports keeps its handle taken too, but not for the administrator's
   * explicit word (`takeListed`, the admin CLI's --take-listed: the workspace is this person's, the hub's
   * database older than it), nor for an invitation made for exactly this handle.
   */
  handleProblem(handle: string, options: { exceptInvite?: string | null; takeListed?: boolean } = {}): HandleProblem | null {
    const invite = options.exceptInvite ? hashSecret(options.exceptInvite) : null;
    return this.#ask<{ reason: HandleProblem } | null>({ handles: { problem: { handle, invite, listed: options.takeListed ?? false } } })?.reason ?? null;
  }

  /** Whether `handle` was retired within the last 12 months. */
  handleRetired(handle: string): boolean {
    return this.#ask({ handles: { isRetired: { handle } } });
  }

  /**
   * Which machine's last inventory names a workspace of `handle` (running, stopped, or volumes waiting
   * for their day), and when that inventory came; null when none does.
   */
  inventoryListing(handle: string): { machine: string; reportedAt: string | null } | null {
    return this.#ask({ handles: { listed: { handle } } });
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

  // --- invitations -------------------------------------------------------------------------

  /**
   * Makes an invitation, from the page (`madeBy`, the administrator) or the
   * admin CLI (null): refused while REGISTRATION is closed, for a fixed handle that cannot be had,
   * and when no place is left. The code is returned once and only its hash is kept. The caller has
   * checked the note.
   */
  createInvitation(options: { handle: string | null; note: string | null; madeBy: string | null; total: number; registration: Registration; takeListed?: boolean }): CreateInvitationResult {
    if (options.registration === 'closed') return { ok: false, reason: 'registration_closed' };
    const { handle, note, madeBy, total: places, takeListed: listed = false } = options;
    const code = randomSecret();
    const made = this.#may<Invitation, { reason: 'no_places_left' | HandleProblem }>({
      joining: { invite: { id: `iv_${randomBytes(9).toString('base64url')}`, code: hashSecret(code), handle, note, madeBy, places, listed } },
    });
    return made.ok ? { ok: true, code, invitation: made.value } : made;
  }

  /**
   * The places of the server. A place is used by every managed
   * (`provisioned`) account that has a workspace token, was made by an invitation, or has a
   * managed create job, until its workspace is removed; it is held by every open invitation.
   */
  places(total: number): Places {
    return this.#ask({ workspaces: { places: { total } } });
  }

  /**
   * The administrators' list: every open invitation, oldest first, then the last ended ones, newest first.
   */
  invitations(): Invitation[] {
    return this.#ask({ joining: 'invitations' });
  }

  /** Withdraws an open invitation: its link stops working at once and its place is free. */
  withdrawInvitation(id: string): Asked<Invitation, { reason: 'not_found' | 'ended' }> {
    return this.#may({ joining: { withdraw: { id } } });
  }

  /** When the next open invitation runs out, or null when none is open. */
  nextExpiry(): string | null {
    return this.#ask({ joining: 'nextEnd' });
  }

  /** Whether an invitation ran out after `since` and up to now, without being used or withdrawn. */
  anyExpired(since: string): boolean {
    return this.#ask({ joining: { anyRanOut: { since } } });
  }

  /** The invitation behind a code, or null when it is unknown, used, withdrawn or expired. */
  invite(code: string): { id: string; handle: string | null } | null {
    return this.#ask({ joining: { open: { code: hashSecret(code) } } });
  }

  #person(id: string, person: NewPerson): object {
    const { handle, name, password, language = null, timezone = null, terms = null, address = null, identity } = person;
    assertDisplayName(name);
    return { id, handle, name, password, language, timezone, terms, address, identity: identity ? { id: newIdentityId(), ...identity } : null };
  }

  /**
   * Creates the account and uses up the invitation, both or neither. Refused for lack of places only
   * when MAX_WORKSPACES was lowered below what is used: the open invitation held the place it uses now.
   * The caller has checked the name, and that REGISTRATION is not closed.
   */
  acceptInvite(code: string, person: NewPerson, workspace: InvitedWorkspace = {}): AcceptResult {
    const { places = null, onboarding = false, job = null } = workspace === 'hub' ? {} : workspace;
    const made = this.#make<Exclude<AcceptResult, { ok: true }>>(person.handle, (id) => ({
      joining: { accept: { code: hashSecret(code), person: this.#person(id, person), workspace: workspace === 'hub' ? null : { places, onboarding, job } } },
    }));
    return made.ok ? { ok: true, user: made.value } : made;
  }

  /**
   * Creates an account by open registration (REGISTRATION=open, which the caller has checked), a board on
   * the hub, within MAX_ACCOUNTS, which counts every account, persons and page accounts, and within
   * MAX_PEOPLE where it is set, which counts persons only.
   */
  createOpenAccount(person: NewPerson, limits: AccountLimits): OpenSignupResult {
    const made = this.#make<Exclude<OpenSignupResult, { ok: true }>>(person.handle, (id) => ({
      joining: { register: { person: this.#person(id, person), accounts: limits.maxAccounts, persons: limits.maxPeople } },
    }));
    return made.ok ? { ok: true, user: made.value } : made;
  }

  /**
   * What the open sign-ups of the last day hold against one more from `client` to `address` (both
   * HMACs): null when it may go, or which limit refuses it, with when it opens.
   */
  openSignupRefusal(client: string, address: string, limits: { perDay: number; perClient: number; againAfterMs: number }, now = this.#now()): { limit: 'day' | 'client' | 'address'; retryAfterMs: number } | null {
    return this.#ask({ joining: { heldBack: { client, address, limits } } }, now);
  }

  /** Counts one open sign-up's code request. */
  countOpenSignup(client: string, address: string, now = this.#now()): void {
    this.#ask({ joining: { signUp: { client, address } } }, now);
  }

  // --- addresses and passwords ------------------------------------

  /** The account's confirmed address, or null. */
  address(account: string): StoredAddress | null {
    return this.#ask({ waysIn: { address: { account } } });
  }

  /** The person whose confirmed address this is (its lower-case form), or null. */
  userByAddress(lookup: string): string | null {
    return this.#ask({ waysIn: { personAt: { address: lookup } } });
  }

  /** Whether some account has an address (`GET /api/signin/options`). */
  hasAddresses(): boolean {
    return this.#ask({ waysIn: 'anyAddress' });
  }

  /**
   * Stores a proven address as the person's confirmed one, in place of an earlier one (`value`).
   * Refused when another account has it, and for a page account, which never has one.
   */
  setAddress(person: string, { lookup, display }: NewAddress): Asked<StoredAddress | null, { reason: 'address_taken' | 'not_a_person' }> {
    return this.#may({ waysIn: { setAddress: { person, address: { lookup, display } } } });
  }

  /** The admin CLI's `remove-address`. Returns whether there was one. */
  removeAddress(account: string): boolean {
    return this.#ask({ waysIn: { removeAddress: { account } } });
  }

  /**
   * The user with its password hash, for signing in. A page account has no
   * password and can never sign in, so it is not found here.
   */
  userWithPassword(id: string): (UserRecord & { password: string }) | null {
    const user = this.person(id);
    const password = this.#ask<string | null>({ waysIn: { password: { person: id } } });
    return user && password !== null ? { ...user, password } : null;
  }

  /**
   * Sets a new password and ends every other way into the account, as a reset link does: its sessions
   * with the devices they allowed, its passkeys and identities, the tokens of its connectors, the apps it
   * let in, and the workspace token the person made; with that one the board comes back to the hub, and
   * the caller awaits boardCameToHub (`move`). Null for an account that is not a person.
   */
  setPassword(person: string, password: string): PasswordSet | null {
    return this.#ask({ waysIn: { setPassword: { person, password } } });
  }

  /** A one-time code to set a new password, valid for 24 hours. Earlier codes for the user stop working. */
  createPasswordReset(person: string): string {
    const code = randomSecret();
    if (this.#ask({ waysIn: { startReset: { person, code: hashSecret(code) } } })) return code;
    const user = this.user(person);
    throw new Error(user ? `"${user.handle}" is a page account: it has no password, and its managers sign in as themselves` : `there is no user "${person}"`);
  }

  /** The person a code for a new password is for, or null for a bad one. */
  passwordReset(code: string): string | null {
    return this.#ask({ waysIn: { reset: { code: hashSecret(code) } } });
  }

  /** Sets the new password as `setPassword` does, and uses up the code. Null for a bad code. */
  completePasswordReset(code: string, password: string): PasswordSet | null {
    return this.#ask({ waysIn: { finishReset: { code: hashSecret(code), password } } });
  }

  /**
   * The admin CLI's `sign-out-everyone`, after the hub's data was restored from an older backup, which
   * brings back what was ended since: for every account, what a new password ends of its ways in
   * except the password itself, its passkeys and identities and the workspace token the person made.
   * The workspaces' tokens stay, with which runners connect, and so does everything a person shares.
   * How many of each ended.
   */
  endAllSessions(): { sessions: number; devices: number; resets: number; apps: number; connectors: number } {
    return this.#ask({ waysIn: 'signOutEveryone' });
  }

  // --- sessions ----------------------------------------------------------------------------

  /** Signs a person in; not a page account, whose managers act for it, nor one that is suspended. */
  createSession(person: string): string {
    const session = randomSecret();
    if (!this.#ask({ signIn: { start: { person, session: hashSecret(session) } } })) throw new Error(`"${person}" cannot sign in`);
    return session;
  }

  /**
   * Whom a session signs in that was used in the last 30 days, and which page account it acts for, while
   * the person manages that. Records the use (at most hourly); `renewed` tells the caller to send the
   * cookie again so the browser keeps it as long.
   */
  session(id: string): { person: UserRecord; actingAs: UserRecord | null; renewed: boolean } | null {
    return this.#ask({ signIn: { signedIn: { session: hashSecret(id) } } });
  }

  /**
   * Who the session stored under `hash` acts for right now, without recording a use: the person and
   * the account (the person, or the page account it acts for while the person still manages it).
   * Null when the session ended or expired. The hub's event streams ask this (session-streams.ts),
   * and every write asks it again at the moment it writes.
   */
  sessionActs(hash: string): { person: string; account: string } | null {
    return this.#ask({ signIn: { acts: { session: hash } } });
  }

  /** Makes the session act for `account` (a page account the user manages), or for the user again. */
  setActingAs(sessionId: string, account: string | null): void {
    this.#ask({ signIn: { actAs: { session: hashSecret(sessionId), account } } });
  }

  deleteSession(id: string): void {
    this.#ask({ signIn: { end: { session: hashSecret(id) } } });
  }

  // --- page accounts -------------------------------------------------

  /** True when `person` is a person who manages the page account `account`. */
  manages(person: string, account: string): boolean {
    return this.#ask({ pageAccounts: { manages: { person, account } } });
  }

  /** The page accounts `person` manages, by name. */
  managedBy(person: string): UserRecord[] {
    return this.#ask({ pageAccounts: { managedBy: { person } } });
  }

  /** The managers of a page account, the longest-standing first (its owner). */
  managers(account: string): UserRecord[] {
    return this.#ask({ pageAccounts: { managers: { account } } });
  }

  /**
   * A page account's owner is its longest-standing manager, the one whose managing began first (the
   * person who made it, for as long as they manage it). A manager being deleted is none; a suspended
   * one stays the owner. Null for an account with no manager.
   */
  ownerOf(account: string): string | null {
    return this.#ask({ pageAccounts: { owner: { account } } });
  }

  /** The page accounts whose last manager `person` is, by handle: nobody else manages them who is not being deleted. */
  lastManagerOf(person: string): UserRecord[] {
    return this.#ask({ pageAccounts: { onlyManagedBy: { person } } });
  }

  /**
   * Creates a page account with `person` as its first manager, when the handle is free and the person
   * manages fewer than `max`. It has no password: nobody can sign in to it. From the page, at most
   * `perDay` in 24 hours and within MAX_ACCOUNTS (`maxAccounts`), which counts page accounts too.
   */
  createPageAccount(handle: string, name: string, person: string, max: number, maxAccounts?: number, options: { perDay?: number; takeListed?: boolean } = {}): PageAccountResult {
    assertDisplayName(name);
    const limits = { managed: max, inADay: options.perDay ?? null, accounts: maxAccounts ?? null };
    const made = this.#make<Exclude<PageAccountResult, { ok: true }>>(handle, (id) => ({
      pageAccounts: { create: { id, handle, name, person, limits, listed: options.takeListed ?? false } },
    }));
    return made.ok ? { ok: true, account: made.value } : made;
  }

  /**
   * Adds a manager to a page account. Any manager may; one who managed it before counts from now,
   * behind every manager there now.
   */
  addManager(account: string, person: string, max: number): 'added' | 'already' | 'not_a_person' | 'too_many' {
    const added = this.#may<boolean, { reason: 'not_a_person' | 'too_many' }>({ pageAccounts: { add: { account, person, most: max } } });
    return added.ok ? (added.value ? 'added' : 'already') : added.reason;
  }

  /**
   * Removes a manager. The last one stays: a page account always has someone who can act for it. `by`,
   * who asks: any manager may leave, but only the owner may remove another. `value`: the sources that
   * manager made for the account, which end with it.
   */
  removeManager(account: string, person: string, by: string): Asked<EndedSource[], { reason: 'not_found' | 'last' | 'not_owner' }> {
    return this.#may({ pageAccounts: { remove: { account, person, asker: by } } });
  }

  // --- the board between the hub and a workspace ----------------------

  /**
   * The one way an account's workspace mode changes, between a board on the hub, a workspace of its own
   * and a managed one. Leaving the hub marks the hub's board for the hand-over; coming (back) to the hub
   * clears the mark, and the caller awaits `boardCameToHub`. Null for an account that does not exist.
   */
  moveWorkspace(account: string, to: UserWorkspaceMode): WorkspaceMove | null {
    return this.#ask({ workspaces: { move: { account, to } } });
  }

  #board(account: string): { handover: string | null; back: BoardBack | null } {
    return this.#ask({ workspaces: { board: { account } } });
  }

  /** The id of the hand-over that waits for the account's workspace, or null. */
  boardHandover(account: string): string | null {
    return this.#board(account).handover;
  }

  /** The hand-over `handover` is done (or there was nothing to hand over): the mark goes. False when it was another's or none. */
  boardHandedOver(account: string, handover: string): boolean {
    return this.#ask({ workspaces: { handedOver: { account, handover } } });
  }

  /**
   * The board came back to the hub and is not brought back yet: `taken` when
   * a workspace had taken it over (the published view becomes the board), `waited` when the hand-over
   * still waited (the draft becomes the published view again); null when nothing waits.
   */
  boardBack(account: string): BoardBack | null {
    return this.#board(account).back;
  }

  /** Every account whose board waits to be brought back, for the hub's start. */
  boardsBack(): { user: string; back: BoardBack }[] {
    return this.#ask({ workspaces: 'boardsBack' });
  }

  /** The board is brought back (boardCameToHub did it): nothing waits any more, if it is still that. */
  boardBrought(account: string, how: BoardBack): void {
    this.#ask({ workspaces: { broughtBack: { account, how } } });
  }

  // --- managed workspaces that a person asks for ---------------------------------

  /**
   * Upgrades a Hub-native (`hub`) account to a managed (`provisioned`) workspace when a slot is free
   * (hybrid mode), and queues its create job (`job`, its id) with it. The request ends after `ttlMs`.
   */
  requestManagedWorkspace(person: string, options: { places: number; job: string; ttlMs: number }, now = this.#now()): Asked<null, { reason: 'not_found' | 'not_hub' | 'no_places_left' }> {
    const { places, job, ttlMs } = options;
    return this.#may({ workspaces: { request: { person, places, job, ends: new Date(now + ttlMs).toISOString() } } }, now);
  }

  /** The person's request for a managed workspace, while it waits, or null. */
  managedRequest(person: string): { requestedAt: string; endsAt: string } | null {
    return this.#ask({ workspaces: { requested: { person } } });
  }

  /** Every request whose time is over, oldest first. */
  endedManagedRequests(now = this.#now()): string[] {
    return this.#ask({ workspaces: 'requestsOver' }, now);
  }

  /** When the next request ends that has not ended yet, or null. */
  nextManagedRequestEnd(now = this.#now()): string | null {
    return this.#ask({ workspaces: 'nextRequestEnd' }, now);
  }

  /** The request's workspace is ready: the request is over, and the account is managed like any other. */
  fulfilManagedRequest(person: string): boolean {
    return this.#ask({ workspaces: { finishRequest: { person } } });
  }

  /**
   * The request ends without a workspace (its time is over, or its create failed for good): the
   * account is a board on the hub again, in the same step, and the caller awaits boardCameToHub. Null
   * when there was none.
   */
  endManagedRequest(person: string): WorkspaceMove | null {
    return this.#ask({ workspaces: { giveUpRequest: { person } } });
  }

  // --- workspace tokens --------------------------------------------------------------------

  /** When the user's workspace token was made, whether the person made it, and when it was first used; null without one. */
  workspaceToken(account: string): { createdAt: string; own: boolean; firstUsedAt: string | null } | null {
    return this.#ask({ workspaces: { token: { account } } });
  }

  /**
   * A new workspace token for the user; the previous one stops working at once. `own`: the person made
   * it on the page; a token of the provisioner or the admin CLI is not.
   */
  createWorkspaceToken(account: string, options: { own?: boolean } = {}): string {
    const token = `${TOKEN_PREFIX}${randomSecret()}`;
    if (!this.#ask({ workspaces: { setToken: { account, token: hashSecret(token), own: options.own ?? false } } })) throw new Error(`there is no user "${account}"`);
    return token;
  }

  /**
   * Revokes the user's workspace token without creating a new one. Returns false when the user had
   * none. A connected runner notices within seconds (see TOKEN_CHECK_MS). `tokenHash`: only while it is
   * the one stored under it (a create that fails for good revokes the token it made, and not one the
   * administrator made since).
   */
  revokeWorkspaceToken(account: string, tokenHash: string | null = null): boolean {
    return this.#ask({ workspaces: { endToken: { account, token: tokenHash } } });
  }

  /**
   * The account whose workspace has this token; null while it is suspended. `firstUse` is true once for a
   * token that the person made, for the one request that uses it first, which tells the person.
   * `answering`: also a workspace that may only answer now, at the first step of the account's deletion,
   * while that is marked or sends its `logout` triggers.
   */
  tokenAccount(token: string, answering = false): { account: string; firstUse: boolean } | null {
    return TOKEN_PATTERN.test(token) ? this.#ask({ signIn: { token: { token: hashSecret(token), answering } } }) : null;
  }

  /** Whether `tokenHash` still is the account's workspace token, for runners that stay connected; `answering` as for tokenAccount. */
  holdsToken(account: string, tokenHash: string, answering = false): boolean {
    return this.#ask({ signIn: { holds: { account, token: tokenHash, answering } } });
  }

  // --- deleting an account --------------------------------------------

  /**
   * In one step, marks `account` as being deleted and retires its handle; for a person also the
   * page accounts whose last manager it is, only when `pageAccounts` names exactly those (or is `all`:
   * the admin CLI's --with-page-accounts). The person's sessions end, and every session's acting for
   * an account that goes; a page account the person manages with others is taken off. Nothing is deleted
   * here: deletions.ts carries out the deletion's steps from this mark on.
   */
  beginDeletion(account: string, options: { by: 'person' | 'admin'; pageAccounts: readonly string[] | 'all' }): { ok: true; accounts: string[]; takenOff: TakenOff[] } | DeletionRefusal {
    const pages = options.pageAccounts === 'all' ? 'all' : { these: options.pageAccounts.map(normalizeHandle) };
    const begun = this.#may<{ accounts: string[]; takenOff: TakenOff[] }, DeletionRefusal>({ deleting: { begin: { account, by: options.by, with: pages } } });
    return begun.ok ? { ok: true, ...begun.value } : begun;
  }

  /** Every account that is being deleted, oldest first. */
  deletions(): DeletionRecord[] {
    return this.#ask<DeletionRecord[]>({ deleting: 'all' });
  }

  /** The account's deletion, while it is being deleted; null otherwise. */
  deletion(account: string): DeletionRecord | null {
    return this.#ask({ deleting: { one: { account } } });
  }

  /**
   * The one process that carries out a mark holds its lease, so that no two processes of the hub carry
   * out one mark and a slower one never sets the step back.
   * Takes it, or renews this owner's, until `now + ttlMs` (real time, ms); false while another owner's
   * lease has not ended.
   */
  takeDeletionLease(account: string, owner: string, now: number, ttlMs: number): boolean {
    return this.#ask({ deleting: { lease: { account, owner, until: new Date(now + ttlMs).toISOString() } } }, now);
  }

  /** Gives the lease up, when it is still `owner`'s, so that any process may go on at its next look. */
  releaseDeletionLease(account: string, owner: string): void {
    this.#ask({ deleting: { release: { account, owner } } });
  }

  /**
   * The step `done` is done, only when `after` is the step recorded and `owner` holds the lease: whether
   * this call recorded it. If not, another process holds the mark, or went on: this one stops
   * (a step recorded without that condition could go back, from `mailed` to `logout`).
   */
  deletionStepIf(account: string, after: string, done: string, owner: string): boolean {
    return this.#ask({ deleting: { step: { account, after, done, owner } } });
  }

  /** What became of the workspace: the `remove` queued, `none` or `no_provisioner`. */
  deletionJob(account: string, job: string): void {
    this.#ask({ deleting: { setJob: { account, job } } });
  }

  /** The days the person's mail promises until the workspace is removed. */
  deletionDays(account: string, days: number): void {
    this.#ask({ deleting: { setDays: { account, days } } });
  }

  /** The deletion is done: the mark goes (its retired handle stays); only by the lease's owner, after `mailed`. */
  endDeletion(account: string, owner: string): boolean {
    return this.#ask({ deleting: { end: { account, owner } } });
  }

  /**
   * The retired handles of the last 12 months, and those `kept` lists that the table lacks
   * taken into it: a copy outside the database (deletions.ts, the file `retired-handles`), so that a
   * database restored from a backup older than a deletion still knows the handle and the start
   * deletes the account it brought back. Returns what the table holds then, for the copy.
   */
  mergeRetired(kept: readonly RetiredHandle[]): RetiredHandle[] {
    return this.#ask({ deleting: { keepRetired: { retired: kept } } });
  }

  /**
   * At the start: marks as being deleted again what a restored backup brought back, the accounts with a
   * handle that was retired after they were made, with their page accounts that have no other manager,
   * and without a mail (the person asked once already). Of each, the ids that go, its own first.
   */
  deleteRestored(): string[][] {
    return this.#ask({ deleting: 'deleteAgain' });
  }

  /** The workspaces that wait for the administrator to remove them, oldest first. */
  workspaceRemovals(): WorkspaceRemoval[] {
    return this.#ask({ workspaces: 'removals' });
  }

  /** The workspace waits for the administrator to remove it. False when it waited already. */
  addWorkspaceRemoval(removal: Omit<WorkspaceRemoval, 'since'>): boolean {
    return this.#ask({ workspaces: { addRemoval: removal } });
  }

  /** An administrator says the workspace is removed (or the provisioner removed it after all). */
  endWorkspaceRemoval(handle: string): boolean {
    return this.#ask({ workspaces: { endRemoval: { handle } } });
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
