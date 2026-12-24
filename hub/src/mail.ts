// The hub's mail: the relay's settings, the queue, the check at start, when mail counts as down,
// and the notices the rest of the hub sends.
//
// - Mails wait in the hub's database, `mail_waiting`, with no more of a
//   mail than is needed to send it: its kind, the address it goes to (none for a turn), the
//   reference the log names it by, its subject and text (a code mail's code is in them), when it was
//   queued, how many tries it had, and whether the relay may have it. A row is deleted when its mail
//   is sent, given up or dropped. A new hub goes on with the rows where the last one left them; a mail
//   whose end the relay may have had when the hub ended is given up, not sent again. Each is tried at
//   once, after 10 seconds and after 60 seconds (counted from when it was queued), and dropped 5
//   minutes after it was queued.
// - No mail waits for another: each try has a connection of
//   its own, at most 20 at once, and a mail's Date is the moment it was queued. A code asked for that
//   goes to no mailbox (a new password for an address without an account) takes a place in the same
//   way, a "turn": a connection that logs in and ends without a message, and that holds its place
//   as long as a message takes after the login (the hub's measure of its recent ones). So neither
//   when a person's own mail arrives nor its Date says what someone else's address is.
// - Mail counts as down only when the relay cannot be reached or refuses the hub's login: the check
//   that connects and logs in without sending, at start, again when a try fails before its message,
//   and every 5 minutes while mail is down. A relay that refuses a message or a recipient refused
//   that mail, never mail as such: otherwise a few made-up addresses could take mail away from
//   everybody, and, since only an address that has an account gets a code for a new password, mail
//   going down would say which.
// - MAIL_PER_HOUR counts every send a path asks for, also one that goes to no mailbox: a limit that
//   counted only mails that go out would say which addresses have an account. Codes for a new
//   password, which anyone can ask for, have at most a quarter of it, as have open sign-ups' codes and
//   the channels' mails, so that a quarter is always left for everything else.
// - The log names a mail by its kind and the reference of its address (addresses.ts); never an
//   address, a code, a mail's text or the relay's password. What answers a code request (a code, the
//   notice "About your invitation", or a turn) is logged alike as `mail.code ref=… ok` or
//   `… failed: <step> <code>`; a refusal of its message carries no reference, because only a mail
//   can have one. The last check and the last 20 tries are also written to
//   {DATA_DIR}/mail-status.json (mode 600), the same without addresses, for `mail-status`.
//
// The two notices about a workspace that is made come through `mailNotices`, the seam provisioning.ts calls.
// While mail is not set up it only logs that it would have sent one, with the handle it is about.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AccountStore } from './accounts.ts';
import { addressRef, type Address } from './addresses.ts';
import { adminMail, codeMail, noticeMail, toldMail, type NoticeKind } from './mail-texts.ts';
import type { Language } from './shared/types.ts';
import { buildMessage, checkRelay, sendMessage, SMTP_TIMEOUT_MS, SmtpError, type SmtpReply, type SmtpSettings, type SmtpTls } from './smtp.ts';
import { writeFileAtomic } from './files.ts';
import type { Database } from './sqlite-db.ts';

/** Mail is set up: MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE are all set. */
export interface MailSettings {
  /** MAIL_FROM: `Tilee <no-reply@example.org>`. */
  from: { name: string; address: Address };
  host: string;
  port: number;
  tls: SmtpTls;
  user: string;
  /** SMTP_PASSWORD_FILE: read at start and at every connection, never from the environment. */
  passwordFile: string;
  /** MAIL_PER_HOUR: mails per hour in all. */
  perHour: number;
  /** ADMIN_MAIL: where reports to the administrators go; null: no reports. */
  adminMail: Address | null;
}

/** The times of the queue and of mail being down (tests shorten them). */
export interface MailTimes {
  /** When each try is due, counted from when the mail was queued. */
  tries: readonly number[];
  /** A mail not sent by then is dropped. */
  dropMs: number;
  /** How long mail counts as down before the relay is checked again. */
  downMs: number;
  /** How long each step with the relay may take. */
  stepMs: number;
  /** When the hub stops, how long a try whose message the relay may have waits for its answer. */
  closeMs: number;
}

const MAIL_TIMES: MailTimes = { tries: [0, 10_000, 60_000], dropMs: 5 * 60_000, downMs: 5 * 60_000, stepMs: SMTP_TIMEOUT_MS, closeMs: 3000 };

/** At most this many connections to the relay at once. */
const MAIL_CONNECTIONS = 20;

/** The steps before a message: a failure there is about the relay, not about one mail. */
const BEFORE_MESSAGE = new Set(['connect', 'greeting', 'ehlo', 'starttls', 'tls', 'auth']);

/**
 * What a send was asked for. The three kinds a stranger or a workspace can drive have at most a quarter
 * of MAIL_PER_HOUR each (never less than one): codes for a new password, the codes of open sign-ups
 * and what the accounts' channels send by mail. So a quarter of the hour is always left for the rest:
 * an invited person's code, an address code, the notices (with halves, two of them could take it all).
 */
export type SendPurpose = 'reset' | 'open' | 'told' | 'other';

/** What the hub has to say to a person or to the administrators, from provisioning.ts. */
export type Notice =
  | {
      /** To ADMIN_MAIL: a workspace could not be made, and will not be tried again by itself. */
      kind: 'workspace-failed';
      handle: string;
      subject: string;
      text: string;
    }
  | {
      /** To ADMIN_MAIL: a sleeping workspace could not be woken. */
      kind: 'workspace-wake-failed';
      handle: string;
      subject: string;
      text: string;
    }
  | {
      /** To the account's address: its workspace is there after all. */
      kind: 'workspace-ready';
      handle: string;
      subject: string;
      text: string;
    };

/** "Tilee: the workspace of @ann could not be made", and its text. */
export function workspaceFailedNotice(appName: string, handle: string, code: string, message: string): Notice {
  return { kind: 'workspace-failed', handle, ...adminMail('workspace-failed', { app: appName, handle, jobCode: code, jobMessage: message }) };
}

/** "Tilee: the workspace of @ann could not be woken", as a failed create is told. */
export function wakeFailedNotice(appName: string, handle: string, code: string, message: string): Notice {
  return { kind: 'workspace-wake-failed', handle, ...adminMail('workspace-wake-failed', { app: appName, handle, jobCode: code, jobMessage: message }) };
}

/** "Your Tilee board is ready", in English; it goes out in the account's language. */
export function workspaceReadyNotice(appName: string, handle: string, publicOrigin: string): Notice {
  return { kind: 'workspace-ready', handle, ...noticeMail('workspace-ready', 'en', { app: appName, origin: publicOrigin }) };
}

/** One line of `mail-status`. */
interface MailSend {
  at: string;
  kind: string;
  ref: string;
  try: number;
  ok: boolean;
  /** The relay's reply code (`250`, `535 5.7.8`), or the step and Node's error code. */
  result: string;
}

/** {DATA_DIR}/mail-status.json. */
interface MailStatus {
  check: { at: string; ok: boolean; result: string } | null;
  downUntil: string | null;
  sends: MailSend[];
}

export const MAIL_STATUS_FILE = 'mail-status.json';
const SENDS_KEPT = 20;

interface Queued {
  /** Its row in `mail_waiting`. */
  id: number;
  kind: string;
  /** Answers a code request: logged alike whether it is a message or a turn. */
  code: boolean;
  /** Null for a turn: a login and nothing more. */
  to: string | null;
  ref: string;
  subject: string;
  text: string;
  queuedAt: number;
  tries: number;
  running: boolean;
  /** The relay may have the message: its end has gone, and its answer has not come. */
  delivering: boolean;
  /** Ends the try that runs now (the hub stops). */
  abort: (() => void) | null;
}

/** A row of `mail_waiting` (accounts.ts). */
interface WaitingRow {
  id: number;
  kind: string;
  code: number;
  recipient: string | null;
  ref: string;
  subject: string;
  body: string;
  queued_at: number;
  tries: number;
  delivering: number;
}

interface MailHubOptions {
  settings: MailSettings;
  /** The hub's database: what waits to be sent is kept in it. */
  db: Database;
  appName: string;
  publicOrigin: string;
  /** The key of the references in the log (addresses.ts, addressKey). */
  refKey: Buffer;
  log: (line: string) => void;
  now?: () => number;
  times?: Partial<MailTimes>;
  /** Further authorities to trust: the tests' stand-in relay. */
  ca?: string | Buffer | (string | Buffer)[];
  /** Where `mail-status` is written; null writes nothing. */
  statusFile: string | null;
}

/** Reads the relay's password: the file's text, without one line end at its end. */
export function readPasswordFile(file: string): string {
  const text = fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  if (!text) throw new Error(`${file} is empty`);
  return text;
}

/** The SMTP client's settings for a hub's mail settings. */
export function smtpSettings(settings: MailSettings, publicOrigin: string, options: { ca?: MailHubOptions['ca']; timeoutMs?: number } = {}): SmtpSettings {
  return {
    host: settings.host,
    port: settings.port,
    tls: settings.tls,
    user: settings.user,
    password: () => readPasswordFile(settings.passwordFile),
    clientName: new URL(publicOrigin).hostname,
    ...(options.ca ? { ca: options.ca } : {}),
    timeoutMs: options.timeoutMs,
  };
}

/** What a log line and `mail-status` say about a try: the reply code, or the step and the error's code. */
function resultOf(outcome: SmtpReply | unknown): string {
  if (outcome instanceof SmtpError) return outcome.short;
  const reply = outcome as SmtpReply;
  if (typeof reply?.code === 'number') return `${reply.code}${reply.enhanced ? ` ${reply.enhanced}` : ''}`;
  return 'error';
}

/** A message id's random part. */
function messageId(): string {
  return randomBytes(12).toString('base64url');
}

export class MailHub {
  readonly settings: MailSettings;
  readonly #options: MailHubOptions;
  readonly #now: () => number;
  readonly #times: MailTimes;
  readonly #smtp: SmtpSettings;
  readonly #queue: Queued[] = [];
  /** When each send asked for in the last hour was asked for, and those for a new password. */
  readonly #hour: number[] = [];
  readonly #resetHour: number[] = [];
  readonly #openHour: number[] = [];
  readonly #toldHour: number[] = [];
  #running = 0;
  #downUntil: number | null = null;
  #checking: Promise<boolean> | null = null;
  #timer: NodeJS.Timeout | undefined;
  #recheck: NodeJS.Timeout | undefined;
  readonly #holds = new Set<NodeJS.Timeout>();
  /** How long the relay took, lately, from the login to the end of a message (real milliseconds). */
  #messageMs: number | null = null;
  #closed = false;
  /** Set once close() has waited for the tries that ran: nothing is written after that. */
  #ended = false;
  #status: MailStatus = { check: null, downUntil: null, sends: [] };
  /** Resolves when nothing is being sent and nothing is due (tests wait for it). */
  #idle: (() => void)[] = [];
  /** Resolves once no try runs (close waits for it). */
  #tryEnds: (() => void)[] = [];
  readonly #db: Database;

  /** Mails and turns waiting to be sent, and those being sent (`hub admin load`). */
  get waiting(): number {
    return this.#queue.length;
  }

  constructor(options: MailHubOptions) {
    this.#options = options;
    this.settings = options.settings;
    this.#now = options.now ?? Date.now;
    this.#times = { ...MAIL_TIMES, ...options.times };
    this.#smtp = smtpSettings(options.settings, options.publicOrigin, { ca: options.ca, timeoutMs: this.#times.stepMs });
    this.#db = options.db;
    this.#resume();
  }

  /**
   * What waited when the last hub ended: every mail goes on from its
   * row, with its tries and its time; one whose message the relay may have had is given up now and
   * not sent again.
   */
  #resume(): void {
    const rows = this.#db.prepare('SELECT id, kind, code, recipient, ref, subject, body, queued_at, tries, delivering FROM mail_waiting ORDER BY id').all() as unknown as WaitingRow[];
    for (const row of rows) {
      const mail: Queued = {
        id: row.id,
        kind: row.kind,
        code: row.code === 1,
        to: row.recipient,
        ref: row.ref,
        subject: row.subject,
        text: row.body,
        queuedAt: row.queued_at,
        tries: row.tries,
        running: false,
        delivering: row.delivering === 1,
        abort: null,
      };
      if (mail.delivering) {
        // Its try counts, and it was the last one: whether the relay took it is not known.
        mail.tries += 1;
        this.#queue.push(mail);
        this.#finish(mail, false, new SmtpError('message', 'unknown'), true);
        continue;
      }
      this.#queue.push(mail);
    }
    if (rows.length > 0) {
      this.#writeStatus();
      this.#schedule(0);
    }
  }

  /** The reference a log line names an address by. */
  ref(address: Address | string): string {
    return addressRef(this.#options.refKey, address);
  }

  /** Whether mail counts as down now. */
  get down(): boolean {
    return this.#downUntil !== null;
  }

  /**
   * Whether a path may send now: mail is not down and the hour's allowance is not used up; codes for
   * a new password, open sign-ups' codes and the channels' mails have at most a quarter of it each.
   */
  available(purpose: SendPurpose = 'other'): boolean {
    if (this.down) return false;
    this.#pruneHour();
    if (this.#hour.length >= this.settings.perHour) return false;
    const share = Math.max(1, Math.floor(this.settings.perHour / 4));
    if (purpose === 'open') return this.#openHour.length < share;
    if (purpose === 'told') return this.#toldHour.length < share;
    if (purpose === 'reset') return this.#resetHour.length < share;
    return true;
  }

  /** Counts one send a path asked for, toward MAIL_PER_HOUR, whether a mail goes out or not. */
  count(purpose: SendPurpose = 'other'): void {
    this.#pruneHour();
    this.#hour.push(this.#now());
    if (purpose === 'reset') this.#resetHour.push(this.#now());
    if (purpose === 'open') this.#openHour.push(this.#now());
    if (purpose === 'told') this.#toldHour.push(this.#now());
  }

  #pruneHour(): void {
    const cutoff = this.#now() - 60 * 60_000;
    for (const list of [this.#hour, this.#resetHour, this.#openHour, this.#toldHour]) while (list.length > 0 && list[0]! <= cutoff) list.shift();
  }

  /** The code mail of a purpose, queued; the path has counted it. */
  queueCode(to: Address, language: Language, purpose: 'signup' | 'reset' | 'address', code: string): void {
    this.#enqueue('code', true, to, codeMail(language, purpose, { app: this.#options.appName, code }));
  }

  /** "About your Tilee invitation" (or "About your Tilee account" for open signup) instead of a code; the path has counted it. */
  queueInstead(to: Address, language: Language, open = false): void {
    this.#enqueue('code', true, to, noticeMail(open ? 'signup-taken' : 'invitation-taken', language, { app: this.#options.appName }));
  }

  /** The place of a code request that sends no mail: a login and nothing more. */
  queueTurn(to: Address): void {
    this.#enqueue('code', true, to, null);
  }

  /** A notice about the account, counted here. */
  queueNotice(kind: NoticeKind, to: Address, language: Language, values: Record<string, string> = {}): void {
    this.count();
    this.#enqueue(kind, false, to, noticeMail(kind, language, { app: this.#options.appName, origin: this.#options.publicOrigin, ...values }));
  }

  /**
   * What the account is told by mail (a routine's result, or what the
   * assistant sends with bin/board tell), in its language, counted here. The log names it `told`.
   */
  queueTold(to: Address, language: Language, about: string | null, text: string): void {
    this.count('told');
    this.#enqueue('told', false, to, toldMail(language, { app: this.#options.appName, about, text }));
  }

  /**
   * A mail a path decided not to send: one line in the log, with the reason and never an address;
   * nothing is kept for later.
   */
  skipped(kind: string, why: string): void {
    this.#log(`mail.skipped ${kind} ${why}`);
  }

  /** A mail in English as it is (the reports to the administrators), counted here. */
  queueText(kind: string, to: Address, mail: { subject: string; text: string }): void {
    this.count();
    this.#enqueue(kind, false, to, mail);
  }

  #enqueue(kind: string, code: boolean, to: Address, mail: { subject: string; text: string } | null): void {
    if (this.#closed) return;
    const queued = { kind, code, to: mail ? to.display : null, ref: this.ref(to), subject: mail?.subject ?? '', text: mail?.text ?? '', queuedAt: this.#now() };
    // Kept in the database until it is sent or given up.
    const row = this.#db
      .prepare('INSERT INTO mail_waiting (kind, code, recipient, ref, subject, body, queued_at, tries, delivering) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)')
      .run(queued.kind, queued.code ? 1 : 0, queued.to, queued.ref, queued.subject, queued.text, queued.queuedAt);
    this.#queue.push({ id: Number(row.lastInsertRowid), ...queued, tries: 0, running: false, delivering: false, abort: null });
    // After the answer has gone: a path that queued a mail answers as fast as one that did not.
    this.#schedule(0);
  }

  /**
   * No mail goes to a deleted account but the one that tells it it is deleted. What waits for its
   * address (as written, any case) goes from the queue and its table, but mails of `exceptKinds`
   * (to the administrator, at the same address); one the relay is being given right now ends as it
   * ends. Returns how many went.
   */
  forgetTo(address: string, exceptKinds: readonly string[] = []): number {
    const lower = address.toLowerCase();
    let dropped = 0;
    for (const mail of [...this.#queue]) {
      if (mail.running || mail.to === null || mail.to.toLowerCase() !== lower || exceptKinds.includes(mail.kind)) continue;
      this.#forget(mail);
      dropped += 1;
    }
    if (dropped > 0) {
      this.#writeStatus();
      this.#schedule(0);
    }
    return dropped;
  }

  /** The mail's row goes: it was sent, given up or dropped. */
  #forget(mail: Queued): void {
    const at = this.#queue.indexOf(mail);
    if (at !== -1) this.#queue.splice(at, 1);
    this.#db.prepare('DELETE FROM mail_waiting WHERE id = ?').run(mail.id);
  }

  /**
   * Connect, start TLS, check the certificate and log in, without sending. Mail
   * counts as down while it fails, and is checked again every 5 minutes then. One check at a time.
   */
  check(): Promise<boolean> {
    this.#checking ??= this.#check().finally(() => {
      this.#checking = null;
    });
    return this.#checking;
  }

  async #check(): Promise<boolean> {
    const at = new Date(this.#now()).toISOString();
    try {
      await checkRelay(this.#smtp);
      this.#status.check = { at, ok: true, result: 'ready' };
      this.#log(`mail.ready ${this.settings.host}:${this.settings.port} ${this.settings.tls}`);
      this.#up();
      return true;
    } catch (error) {
      this.#status.check = { at, ok: false, result: resultOf(error) };
      this.#log(`mail.unreachable ${this.settings.host}:${this.settings.port} ${this.settings.tls}: ${resultOf(error)}`);
      this.#goDown();
      return false;
    } finally {
      this.#writeStatus();
    }
  }

  /** Looks at the queue now (tests call it after moving their clock). */
  tick(): void {
    this.#schedule(0);
  }

  /** Resolves once nothing is being sent and nothing is due. A mail that waits for its next try is not waited for. */
  idle(): Promise<void> {
    const now = this.#now();
    if (this.#running === 0 && !this.#queue.some((mail) => this.#dueAt(mail) <= now)) return Promise.resolve();
    return new Promise((resolve) => this.#idle.push(resolve));
  }

  /** What `mail-status` shows: the last check, until when mail is down, and the last 20 tries. */
  status(): MailStatus {
    return structuredClone({ ...this.#status, downUntil: this.#downUntil === null ? null : new Date(this.#downUntil).toISOString() });
  }

  /**
   * Stops: no try begins any more. A try whose message has not ended yet is ended at once, and its
   * mail waits in its row as before the try; one whose message the relay may have waits up to
   * `closeMs` for the relay's answer, and is ended after that, its row saying that the relay may have
   * it. Resolves once no try runs.
   */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#recheck);
    for (const mail of this.#queue) if (mail.running && !mail.delivering) mail.abort?.();
    const ended = new Promise<void>((resolve) => (this.#running === 0 ? resolve() : this.#tryEnds.push(resolve)));
    const late = setTimeout(() => {
      for (const mail of this.#queue) if (mail.running) mail.abort?.();
    }, this.#times.closeMs);
    await ended;
    clearTimeout(late);
    for (const hold of this.#holds) clearTimeout(hold);
    this.#holds.clear();
    this.#ended = true;
    this.#queue.length = 0;
    for (const resolve of this.#idle.splice(0)) resolve();
  }

  #log(line: string): void {
    this.#options.log(line);
  }

  #schedule(delay: number): void {
    if (this.#closed) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#pump(), Math.max(0, delay));
    this.#timer.unref?.();
  }

  /** When the mail's next try is due. */
  #dueAt(mail: Queued): number {
    return mail.queuedAt + (this.#times.tries[mail.tries] ?? Infinity);
  }

  /** Starts every try that is due, each on its own connection, as long as places are free. */
  #pump(): void {
    if (this.#closed) return;
    const now = this.#now();
    // Dropped 5 minutes after they were queued.
    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const mail = this.#queue[i]!;
      if (!mail.running && now >= mail.queuedAt + this.#times.dropMs) {
        this.#forget(mail);
        this.#log(`mail.dropped ${mail.kind} ref=${mail.ref}: not sent within ${Math.round(this.#times.dropMs / 1000)} seconds`);
      }
    }
    const due = this.#queue.filter((mail) => !mail.running && this.#dueAt(mail) <= now).sort((a, b) => this.#dueAt(a) - this.#dueAt(b) || a.queuedAt - b.queuedAt);
    for (const mail of due) {
      if (this.#running >= MAIL_CONNECTIONS) break;
      void this.#try(mail);
    }
    if (this.#running === 0) for (const resolve of this.#idle.splice(0)) resolve();
    const waiting = this.#queue.filter((mail) => !mail.running);
    if (waiting.length === 0) return;
    // A place frees itself when a try ends, which pumps again; otherwise the next try that falls due.
    const next = Math.min(...waiting.map((mail) => Math.min(this.#dueAt(mail), mail.queuedAt + this.#times.dropMs)));
    if (Number.isFinite(next) && next > now) this.#schedule(next - now);
  }

  /** Waits `ms` real milliseconds, holding a place; ends at once when the hub stops. */
  #hold(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0 || this.#closed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#holds.delete(timer);
        resolve();
      }, ms);
      this.#holds.add(timer);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        this.#holds.delete(timer);
        reject(new SmtpError('message', 'aborted'));
      }, { once: true });
    });
  }

  /** The relay may have the message from now on: said in its row, so that a hub that ends now does not send it again. */
  #delivering(mail: Queued): void {
    mail.delivering = true;
    this.#db.prepare('UPDATE mail_waiting SET delivering = 1 WHERE id = ?').run(mail.id);
  }

  async #try(mail: Queued): Promise<void> {
    mail.running = true;
    mail.tries += 1;
    this.#running += 1;
    const stop = new AbortController();
    mail.abort = () => stop.abort();
    const began = Date.now();
    let loggedIn = 0;
    const hooks = { loggedIn: () => (loggedIn = Date.now()), ending: () => this.#delivering(mail), signal: stop.signal };
    let outcome: SmtpReply | unknown = null;
    let ok = false;
    try {
      if (mail.to === null) {
        await checkRelay(this.#smtp, hooks);
        // As long as a message would have taken after the login, measured on the hub's recent ones.
        await this.#hold(loggedIn + (this.#messageMs ?? loggedIn - began) - Date.now(), stop.signal);
      } else {
        const message = buildMessage({
          from: { name: this.settings.from.name, address: this.settings.from.address.display },
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          // The moment it was queued, never when its try began: no other mail moves it.
          date: new Date(mail.queuedAt),
          id: messageId(),
        });
        outcome = await sendMessage(this.#smtp, { from: this.settings.from.address.display, to: mail.to }, message, hooks);
        const took = Date.now() - loggedIn;
        this.#messageMs = this.#messageMs === null ? took : Math.round(0.7 * this.#messageMs + 0.3 * took);
      }
      ok = true;
    } catch (error) {
      outcome = error;
    }
    this.#running -= 1;
    mail.running = false;
    mail.abort = null;
    if (stop.signal.aborted && !ok) {
      // The hub stopped it: the try did not happen as far as the mail goes. Its row stays as it was,
      // with `delivering` when the relay may have had the message, for the next hub.
      mail.tries -= 1;
    } else {
      this.#finish(mail, ok, outcome);
      this.#writeStatus();
      this.#pump();
    }
    if (this.#running === 0) for (const resolve of this.#tryEnds.splice(0)) resolve();
  }

  /** What became of a try: logged, recorded, and the mail's row deleted or kept for its next try. `last` gives it up whatever the outcome. */
  #finish(mail: Queued, ok: boolean, outcome: SmtpReply | unknown, last = false): void {
    const at = new Date(this.#now()).toISOString();
    const result = resultOf(outcome);
    const step = outcome instanceof SmtpError ? outcome.stage : null;
    const beforeMessage = step !== null && BEFORE_MESSAGE.has(step);
    // A 5xx to RCPT TO refused that address for good; every other failure is tried again.
    const refused = step === 'rcpt' && ((outcome as SmtpError).reply?.code ?? 0) >= 500;
    last ||= ok || refused || mail.tries >= this.#times.tries.length;
    if (last) this.#forget(mail);
    else {
      // Tried again later; the hub knows the try's end, so it is not in doubt.
      mail.delivering = false;
      this.#db.prepare('UPDATE mail_waiting SET tries = ?, delivering = 0 WHERE id = ?').run(mail.tries, mail.id);
    }
    const end = ok ? '' : refused ? ', recipient refused' : last ? ', given up' : '';
    if (mail.code) {
      // A message and a turn alike: ok, or a failure before the message, with the reference; a
      // refusal of the message, which only a message can have, without it.
      if (ok || beforeMessage) {
        this.#record({ at, kind: 'code', ref: mail.ref, try: mail.tries, ok, result: ok ? 'ok' : result });
        this.#log(ok ? `mail.code ref=${mail.ref} ok` : `mail.code ref=${mail.ref} failed: ${result} try=${mail.tries}${end}`);
      } else {
        this.#record({ at, kind: 'code', ref: '', try: mail.tries, ok, result });
        this.#log(`mail.refused code reply=${result} try=${mail.tries}${end}`);
      }
    } else {
      this.#record({ at, kind: mail.kind, ref: mail.ref, try: mail.tries, ok, result });
      this.#log(ok ? `mail.sent ${mail.kind} ref=${mail.ref} reply=${result}` : `mail.failed ${mail.kind} ref=${mail.ref} reply=${result} try=${mail.tries}${end}`);
    }
    if (ok) this.#up();
    // A try that failed before its message makes the hub check the relay; only that check
    // decides whether mail is down.
    else if (beforeMessage) void this.check();
  }

  #record(send: MailSend): void {
    this.#status.sends.unshift(send);
    this.#status.sends.length = Math.min(this.#status.sends.length, SENDS_KEPT);
  }

  /** Mail counts as down until a check passes; the relay is checked again every 5 minutes. */
  #goDown(): void {
    const first = this.#downUntil === null;
    this.#downUntil = this.#now() + this.#times.downMs;
    if (first) this.#log(`mail.down until a check of the relay passes, checked every ${this.#times.downMs / 1000} seconds`);
    clearTimeout(this.#recheck);
    if (this.#closed) return;
    this.#recheck = setTimeout(() => void this.check(), this.#times.downMs);
    this.#recheck.unref?.();
  }

  #up(): void {
    if (this.#downUntil === null) return;
    this.#downUntil = null;
    clearTimeout(this.#recheck);
  }

  #writeStatus(): void {
    const file = this.#options.statusFile;
    if (!file || this.#ended) return;
    try {
      writeFileAtomic(file, `${JSON.stringify(this.status(), null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      this.#log(`mail.status not written: ${(error as NodeJS.ErrnoException).code ?? 'error'}`);
    }
  }
}

/** {DATA_DIR}/mail-status.json, as the hub last wrote it, or null. */
export function readMailStatus(dataDir: string): MailStatus | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, MAIL_STATUS_FILE), 'utf8')) as MailStatus;
  } catch {
    return null;
  }
}

/**
 * Sends a notice about a workspace that is made, or, while mail is not set up, only logs that it
 * would have. The one function the hub calls for each of them. A report goes to ADMIN_MAIL in
 * English; "Your board is ready" goes to the account's address in the account's language. Without
 * ADMIN_MAIL, or without an address, the log says so, with the handle only.
 */
export function mailNotices(log: (line: string) => void, mail: MailHub | null = null, accounts: AccountStore | null = null): (notice: Notice) => void {
  return (notice) => {
    if (!mail || !accounts) {
      log(`mail.not-set-up ${notice.kind} @${notice.handle}`);
      return;
    }
    if (notice.kind === 'workspace-failed' || notice.kind === 'workspace-wake-failed') {
      if (mail.settings.adminMail) mail.queueText(notice.kind, mail.settings.adminMail, notice);
      else log(`mail.no-admin-mail ${notice.kind} @${notice.handle}`);
      return;
    }
    const account = accounts.byHandle(notice.handle);
    const address = account && accounts.address(account.id);
    if (!address) {
      log(`mail.no-address ${notice.kind} @${notice.handle}`);
      return;
    }
    // A suspended account gets no mail.
    if (accounts.suspended(account.id)) return;
    mail.queueNotice('workspace-ready', address, accounts.language(account.id) ?? 'en');
  };
}
