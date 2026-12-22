// Mail for every agent, the workspace's side: one mailbox the person connects (IMAP over TLS, port
// 993, read only), kept by the runner and read for an assistant or routine run through the runner's
// socket. The values never leave the runner, but for one call of the mail helper.
//
// - The connection arrives in a `mail-set` trigger: the server's name in the clear (the hub keeps it
//   for the page), the user name and password encrypted for the runner's key (the key of the
//   secrets, login-crypto.ts, info "board-mail", the server's name as the additional data), so the
//   hub relays bytes it cannot read. `mail-test` tries it once, `mail-delete` forgets it.
// - The runner keeps it in one file of mode 0600, written atomically, apart from the tiles' secrets
//   (/home/runner/.board/mail.json): no tile's script and no secret's name reaches it. The export
//   of a workspace leaves it out (scripts/export-workspace, scripts/archive-tool.py).
// - The runner never speaks IMAP and never parses a message: the helper (runner/exec/board-mail)
//   does, as the user `imap`, which holds nothing and whose only way out is TCP to port 993 of a
//   public address (runner/exec/board-start, table board-imap). The runner looks the server's name
//   up itself, refuses it unless every address it has is public (never loopback, a private or
//   reserved range, or the container's own networks), and hands the helper the address it checked,
//   with the connection, on its standard input, for that one call. What comes back is read bounded
//   in bytes and time, checked field by field, and cleaned of control and hidden characters: it is
//   text a stranger wrote.
// - One attachment may be taken out of a mail (`save`): the helper hands over its bytes and still
//   writes no file. The runner looks at what they are (file-kind.ts), whatever name and type the mail
//   gives them, and the writer of uploads puts them where a file attached in the chat goes, under the
//   same name rule and allowance. Nothing in the mailbox changes, and nothing here reads the file.
// - Who may read: the commands of an assistant or routine run, which run as `quiet` and reach no
//   network, so that mail cannot leave through a command; never a builder run, a tile's script or
//   job, or a CLI's own process. And not in a run whose web level lets the agent's own web tool
//   open pages (`sites`, `open`): an address could carry a mail's text out.
// - After the server refused the user name or password, nothing is tried again but a "Test" the
//   person asks for, until they enter the connection anew: a provider locks an account that keeps
//   trying. "Test" itself is held to one a minute, and the agents' calls to so many in ten minutes.
// - What the runner holds (the server's name, since when, whether refused; never the user name or
//   the password) goes to the hub when the runner connects and after every change
//   (PUT /api/workspace/mailbox), and the hub's row follows it: so the page asks for the password
//   anew after a refusal at an agent's call, and shows what this runner holds after a new token.
// - The log names the command, its outcome and counts; never an address, a subject, a sender, a
//   body, a file's name, a folder's name or anything of the connection but the server's name.

import { ASCII_CONTROL } from '@tilee/rules/text';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { moveAside, writeFileAtomic } from './atomic.ts';
import { fileURLToPath } from 'node:url';
import { jsonAnswer, type Peer, type Placement, type SocketAnswer } from './board-socket.ts';
import { plainSpawn, pythonCommand, type ExecChild, type Spawner, type UserIds } from './exec.ts';
import type { TriggerResult } from './hub.ts';
import { errorText, type Logger } from './log.ts';
import { fileKind, nameOfKind } from './file-kind.ts';
import { CodeError, MAIL_INFO, type EncryptedCode } from './login-crypto.ts';
import { closedRanges, publicAddress } from './project-proxy.ts';
import { answer, say, type Sentence } from './said.ts';
import { MAIL_SERVER_PATTERN, MAILBOX_CIPHERTEXT_MAX_BYTES } from '@tilee/rules/mail';
import { safeUploadName, type Uploads } from './uploads.ts';

/** The image's mail helper, which the service of `imap` starts by this path and no other. */
export const IMAGE_MAIL_HELPER = '/opt/board/runner/exec/board-mail';
/** The helper in this tree, which a runner without separate users starts as itself (tests only). */
const TREE_MAIL_HELPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'exec', 'board-mail');
export const MAIL_PORT = 993;

const USER_MAX = 320;
const PASSWORD_MAX_BYTES = 1024;
/**
 * Control characters, and the marks that turn the direction of text or hide characters, left out of
 * what the mail helper gives. Not one of rules/text.ts's classes: it keeps a tab and a line feed (a
 * mail's text has lines), and also lets the line and paragraph separators (U+2028, U+2029), U+00AD
 * and U+180E through, which HIDDEN_IN_NAME leaves out; why those pass is not known.
 */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]/g;

/** The bounds of a call. */
export interface MailBounds {
  /** What the helper may take in all (it says so to the server's every wait too). */
  seconds: number;
  /** What the runner reads of the helper's answer. */
  answerBytes: number;
  /** The same two for `save`, which moves a file: its size at most, besides the line before it; and the time. */
  fileBytes: number;
  saveSeconds: number;
  /** A name lookup's wait. */
  lookupMs: number;
  /** The agents' calls in `windowMs`. */
  calls: number;
  windowMs: number;
  /** From one "Test" to the next. */
  testGapMs: number;
}

export const MAIL_BOUNDS: MailBounds = { seconds: 30, answerBytes: 1024 * 1024, fileBytes: 10 * 1024 * 1024, saveSeconds: 60, lookupMs: 5000, calls: 30, windowMs: 10 * 60_000, testGapMs: 60_000 };
/** What the helper gives at most, and the runner keeps. */
export const LIST_MAX = 50;
const FIELD_CHARS = 300;
const TEXT_CHARS = 20_000;
const ATTACHMENTS_MAX = 20;
const FOLDERS_MAX = 200;
const FOLDER = /^[\x20-\x7e]{1,200}$/;
const MAIL_ID = /^[0-9]{1,10}-[0-9]{1,10}$/;
const DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

const OPS = ['folders', 'list', 'search', 'read', 'save'] as const;
type Op = (typeof OPS)[number];

interface StoredConnection {
  server: string;
  user: string;
  password: string;
  setAt: string;
  /** When the server last refused the user name or password; null when it did not. */
  refusedAt: string | null;
}

interface MailFile {
  version: 1;
  connection: StoredConnection;
}

/** What the runner says of the connection: never the user name or the password. */
export interface MailView {
  server: string;
  setAt: string;
  refused: boolean;
}

/** Why a caller may not read mail: a code and a sentence for the agent. */
interface Refusal {
  status: number;
  code: string;
  message: string;
}

/**
 * Who may read mail. Only the commands of an assistant or routine run, which run as `quiet` and
 * reach no network (`ids`, in a container); without separate users every command has the network,
 * so nobody may, unless `withoutUsers` (tests on one machine). And only at a web level that keeps
 * the agent's own web tools from opening pages.
 */
export function mailRefusal(peer: Peer, placement: Exclude<Placement, { kind: 'refused' }>, ids: UserIds | null, withoutUsers = false): Refusal | null {
  if (placement.kind === 'script') {
    const what = placement.script.kind === 'job' ? 'job' : 'script';
    return { status: 403, code: 'not_for_scripts', message: `A tile's ${what} does not read mail; the assistant does, in a chat or a routine.` };
  }
  const run = placement.run;
  if (run.mode === 'builder') return { status: 403, code: 'not_for_builder', message: 'A builder run does not read mail; the assistant does, in a chat or a routine.' };
  if (ids === null && !withoutUsers) {
    return { status: 403, code: 'mail_not_here', message: "This workspace runs without separate users, so a run's commands have the network; mail is not read here." };
  }
  if (ids !== null && peer.uid !== ids.quiet) {
    return { status: 403, code: 'not_a_command', message: "Mail is read only from the run's commands, which have no network; call bin/board mail as a command." };
  }
  if (run.web !== 'off' && run.web !== 'search') {
    return {
      status: 403,
      code: 'web_open',
      message:
        "This run may open web pages (the person's internet setting for it is \"sites\" or \"open\"), and a page's address could carry a mail's text out, so mail is not read in it. The person can set it to \"off\" or \"search\" in Settings, Models and internet.",
    };
  }
  return null;
}

/** A text from the helper on one line, without control or hidden characters, at most `max` characters. */
function line(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  return value.replace(/[\r\n\t]+/g, ' ').replace(HIDDEN, '').trim().slice(0, max);
}

/** A message's text from the helper: its lines kept, without control or hidden characters, at most `max` characters. */
function textOf(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  return value.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(HIDDEN, '').slice(0, max);
}

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);

/** A summary of a message as the helper gave it, checked and cleaned; null when it is not one. */
function summaryOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const m = value as Record<string, unknown>;
  const id = typeof m.id === 'string' && MAIL_ID.test(m.id) ? m.id : null;
  const from = line(m.from, FIELD_CHARS);
  const subject = line(m.subject, FIELD_CHARS);
  const date = line(m.date, FIELD_CHARS);
  const bytes = count(m.bytes);
  if (id === null || from === null || subject === null || date === null || bytes === null || typeof m.unread !== 'boolean') return null;
  return { id, date, from, subject, unread: m.unread, bytes };
}

/** The helper's answer to `op`, checked field by field and cleaned; null when it is not that. */
export function cleanAnswer(op: Op, raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || (raw as { ok?: unknown }).ok !== true || (raw as { op?: unknown }).op !== op) return null;
  const a = raw as Record<string, unknown>;
  if (op === 'folders') {
    if (!Array.isArray(a.folders) || a.folders.length > FOLDERS_MAX) return null;
    const folders = a.folders.map((f) => line(f, 200));
    if (folders.some((f) => f === null || !FOLDER.test(f))) return null;
    return { folders };
  }
  if (op === 'list' || op === 'search') {
    const folder = line(a.folder, 200);
    const found = count(a.found);
    if (folder === null || found === null || !Array.isArray(a.messages) || a.messages.length > LIST_MAX) return null;
    const messages = a.messages.map(summaryOf);
    if (messages.some((m) => m === null)) return null;
    return { folder, found, messages };
  }
  if (op === 'save') {
    const name = line(a.name, FIELD_CHARS);
    const type = line(a.type, 100);
    const bytes = count(a.bytes);
    return name === null || type === null || bytes === null ? null : { name, type, bytes };
  }
  const summary = summaryOf(a);
  const folder = line(a.folder, 200);
  const to = line(a.to, FIELD_CHARS);
  const cc = line(a.cc, FIELD_CHARS);
  const text = textOf(a.text, TEXT_CHARS);
  if (summary === null || folder === null || to === null || cc === null || text === null || typeof a.cut !== 'boolean' || !Array.isArray(a.attachments) || a.attachments.length > ATTACHMENTS_MAX) return null;
  const attachments = a.attachments.map((x) => {
    const att = x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
    const name = line(att.name, 100);
    const type = line(att.type, 100);
    const bytes = count(att.bytes);
    return name === null || type === null || bytes === null ? null : { name, type, bytes };
  });
  if (attachments.some((x) => x === null)) return null;
  return { ...summary, folder, to, cc, text, cut: a.cut, attachments };
}

/** What bin/board asks, checked: the helper's request without the connection, or why not. */
export function mailQuestion(body: string): { op: Op; fields: Record<string, unknown> } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { error: 'the body is a JSON object' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'the body is a JSON object' };
  const q = parsed as Record<string, unknown>;
  if (!(OPS as readonly string[]).includes(String(q.op))) return { error: `"op" is one of ${OPS.join(', ')}` };
  const op = q.op as Op;
  const allowed: Record<Op, readonly string[]> = { folders: [], list: ['folder', 'since', 'unread', 'limit'], search: ['folder', 'since', 'limit', 'words'], read: ['folder', 'id'], save: ['folder', 'id', 'number'] };
  const extra = Object.keys(q).filter((k) => k !== 'op' && !allowed[op].includes(k));
  if (extra.length) return { error: `${op} takes no "${extra[0]!.slice(0, 40)}"` };
  const fields: Record<string, unknown> = {};
  if (q.folder !== undefined) {
    if (typeof q.folder !== 'string' || !FOLDER.test(q.folder) || q.folder.trim() !== q.folder) return { error: 'a folder is its name as bin/board mail folders lists it' };
    fields.folder = q.folder;
  }
  if (q.since !== undefined) {
    const m = typeof q.since === 'string' ? DAY.exec(q.since) : null;
    const day = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
    if (!m || !day || day.toISOString().slice(0, 10) !== q.since) return { error: '--since is a day, YYYY-MM-DD' };
    fields.since = q.since;
  }
  if (q.unread !== undefined) {
    if (typeof q.unread !== 'boolean') return { error: '"unread" is true or false' };
    fields.unread = q.unread;
  }
  if (q.limit !== undefined) {
    if (typeof q.limit !== 'number' || !Number.isInteger(q.limit) || q.limit < 1 || q.limit > LIST_MAX) return { error: `--limit is 1 to ${LIST_MAX}` };
    fields.limit = q.limit;
  }
  if (op === 'search') {
    if (typeof q.words !== 'string' || !q.words.trim() || q.words.length > 200 || ASCII_CONTROL.test(q.words) || q.words.replace(HIDDEN, '') !== q.words) return { error: 'the words are one line of at most 200 characters' };
    fields.words = q.words.trim();
  }
  if (op === 'read' || op === 'save') {
    if (typeof q.id !== 'string' || !MAIL_ID.test(q.id)) return { error: 'an id is as bin/board mail list shows it, such as 4711-12' };
    fields.id = q.id;
  }
  if (op === 'save') {
    if (typeof q.number !== 'number' || !Number.isInteger(q.number) || q.number < 1 || q.number > ATTACHMENTS_MAX) return { error: `the number of an attachment is 1 to ${ATTACHMENTS_MAX}, as bin/board mail read shows it` };
    fields.number = q.number;
  }
  return { op, fields };
}

/** The helper's error codes, with what an agent is told. */
const FAILED: Readonly<Record<string, { status: number; message: string }>> = {
  connect: { status: 502, message: 'The mail server could not be reached.' },
  timeout: { status: 504, message: 'The mail server did not answer in time.' },
  certificate: { status: 502, message: "The mail server's certificate is not valid for its name, so nothing was sent to it." },
  tls: { status: 502, message: 'The mail server did not speak TLS as expected.' },
  unavailable: { status: 503, message: 'The mail server is not available right now.' },
  protocol: { status: 502, message: 'The mail server answered in a way this workspace does not read.' },
  too_large: { status: 502, message: 'The mail server sent more than this workspace reads at once.' },
  no_folder: { status: 404, message: 'There is no folder of that name; bin/board mail folders lists them.' },
  no_message: { status: 404, message: 'There is no mail with this id in that folder.' },
  changed: { status: 409, message: 'The folder changed since that list, and its ids are new: list it again.' },
  no_attachment: { status: 404, message: 'This mail has no attachment of that number; bin/board mail read numbers them.' },
  damaged: { status: 422, message: 'The attachment did not arrive whole: its encoding is broken. Nothing was saved. The person can ask the sender for it again.' },
  file_too_large: { status: 413, message: 'The attachment is larger than the 10 MB taken from a mail. Nothing was saved. The person can attach it in the chat (up to 25 MB).' },
  mail_too_large: { status: 413, message: 'The mail is so large that this attachment is not whole in the part that is read. Nothing was saved. The person can attach the file in the chat (up to 25 MB).' },
  input: { status: 400, message: 'The runner could not put this question to the mail helper.' },
  helper: { status: 500, message: 'The mail helper could not be started.' },
  lookup: { status: 502, message: "The mail server's name could not be looked up." },
  not_public: { status: 403, message: "The mail server's name leads to an address that is not public (this machine, a private or reserved network), so it is not reached." },
};

/** The same, for the person, as the answer of "Test". */
function failedSentence(code: string): Sentence {
  switch (code) {
    case 'auth':
      return say('mail.failed.auth');
    case 'certificate':
      return say('mail.failed.certificate');
    case 'timeout':
      return say('mail.failed.timeout');
    case 'lookup':
      return say('mail.failed.lookup');
    case 'not_public':
      return say('mail.failed.not_public');
    case 'unavailable':
      return say('mail.failed.unavailable');
    case 'connect':
    case 'tls':
      return say('mail.failed.connect');
    default:
      return say('mail.failed.protocol');
  }
}

export interface MailOptions {
  /** The file of the connection (/home/runner/.board/mail.json). */
  file: string;
  /** Decrypts what the page encrypted for the runner's key (SecretStore.openText). */
  open: (info: string, aad: string, encrypted: EncryptedCode, maxCiphertextBytes: number) => string;
  /** The ids of the image's users; null without separate users. */
  ids: UserIds | null;
  /** The service of `imap`, which starts the image's helper; null without separate users. */
  spawner: Spawner | null;
  /** Tests on one machine: without separate users the runner starts the helper as itself, and assistant runs may read. */
  withoutUsers?: boolean;
  python?: string;
  /** Tests only, from the runner's own environment: a server reached at this address and port, which need not be public. */
  testHosts?: ReadonlyMap<string, { address: string; port: number }>;
  /** Tests only: the authority the helper trusts instead of the system's. */
  ca?: string;
  /** A name's addresses; the runner's own lookup without it. */
  lookup?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  /** The ranges refused besides the reserved ones (tests name the machine's networks). */
  closed?: () => net.BlockList;
  bounds?: Partial<MailBounds>;
  log: Logger;
  now?: () => number;
  /** The writer of attached files, which a file taken from a mail goes to; none is taken without it. */
  files?: () => Pick<Uploads, 'noneWhy' | 'keep'>;
  /** What the runner holds changed (connected, removed, refused or cleared): the runner reports it to the hub. */
  onChange?: () => void;
}

/** What the helper answered, before it is checked; `file` is what followed its line (`save` alone). */
type HelperAnswer = { ok: true; raw: unknown; file: Buffer | null } | { ok: false; error: string };

/** What a run is told of an attachment that is no kind of file taken (file-kind.ts). */
const NOT_TAKEN = 'By its content this is none of the files taken from a mail: a spreadsheet (.xlsx, .xls, .ods, .csv), a calendar (.ics), a PDF or a picture. Archives, web pages, programs, protected workbooks and those with macros are not taken. Nothing was saved. Tell the person which attachment it is; they can look at it in their mail program.';

export class Mail {
  private readonly opts: MailOptions;
  private readonly bounds: MailBounds;
  private connection: StoredConnection | null = null;
  private serial: Promise<unknown> = Promise.resolve();
  /** A call of the helper is going (one at a time). */
  private busy = false;
  /** When the agents' calls of the window were made. */
  private calls: number[] = [];
  private lastTest = -Infinity;

  constructor(opts: MailOptions) {
    this.opts = opts;
    this.bounds = { ...MAIL_BOUNDS, ...opts.bounds };
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /** Reads the file. One that cannot be read is moved aside, never overwritten, and there is no connection. */
  async load(): Promise<void> {
    let text: string;
    try {
      const stat = await fs.lstat(this.opts.file);
      if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'NOTFILE' });
      if ((stat.mode & 0o077) !== 0) {
        await fs.chmod(this.opts.file, 0o600);
        this.opts.log.warn('mail.mode-fixed', { mode: '0600' });
      }
      text = await fs.readFile(this.opts.file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') this.opts.log.error('mail.unreadable', { error: code ?? errorText(error) });
      return;
    }
    try {
      const parsed = JSON.parse(text) as MailFile;
      const c = parsed?.connection;
      if (parsed?.version !== 1 || !c || typeof c.server !== 'string' || !MAIL_SERVER_PATTERN.test(c.server) || typeof c.user !== 'string' || typeof c.password !== 'string' || typeof c.setAt !== 'string') throw new Error('not a mail file');
      this.connection = { server: c.server, user: c.user, password: c.password, setAt: c.setAt, refusedAt: typeof c.refusedAt === 'string' ? c.refusedAt : null };
      this.opts.log.info('mail.loaded', { server: c.server });
    } catch {
      const aside = moveAside(this.opts.file);
      this.opts.log.error('mail.unreadable', { movedTo: aside, reason: 'not the expected shape; the person connects the mailbox again' });
    }
  }

  view(): MailView | null {
    const c = this.connection;
    return c ? { server: c.server, setAt: c.setAt, refused: c.refusedAt !== null } : null;
  }

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.serial.then(fn, fn);
    this.serial = run.catch(() => {});
    return run;
  }

  /** Writes the file in one step: a new file of mode 0600 next to it, renamed over it; null removes it. */
  private async persist(next: StoredConnection | null): Promise<void> {
    if (next === null) {
      await fs.rm(this.opts.file, { force: true });
      this.connection = null;
      this.opts.onChange?.();
      return;
    }
    writeFileAtomic(this.opts.file, `${JSON.stringify({ version: 1, connection: next } satisfies MailFile)}\n`, { dirMode: 0o700, fsync: true });
    this.connection = next;
    this.opts.onChange?.();
  }

  /**
   * `mail-set`: `server` in the clear, the user name and password as `{"user", "password"}`
   * encrypted for the runner's key with the server's name as the additional data. Replaces the
   * connection, and with it a refusal of the one before.
   */
  set(server: unknown, encrypted: EncryptedCode): Promise<TriggerResult> {
    return this.serialized(async () => {
      if (typeof server !== 'string' || !MAIL_SERVER_PATTERN.test(server)) return answer(false, say('mail.server_name'));
      let parsed: unknown;
      try {
        parsed = JSON.parse(this.opts.open(MAIL_INFO, server, encrypted, MAILBOX_CIPHERTEXT_MAX_BYTES));
      } catch (error) {
        if (error instanceof CodeError) return answer(false, say('mail.not_decrypted'));
        if (error instanceof SyntaxError) return answer(false, say('mail.not_a_connection'));
        throw error;
      }
      const { user, password } = (parsed && typeof parsed === 'object' ? parsed : {}) as { user?: unknown; password?: unknown };
      if (typeof user !== 'string' || !user.trim() || user.length > USER_MAX || ASCII_CONTROL.test(user)) return answer(false, say('mail.user_name'));
      if (typeof password !== 'string' || !password || Buffer.byteLength(password) > PASSWORD_MAX_BYTES || ASCII_CONTROL.test(password)) return answer(false, say('mail.password'));
      // The wait of "Test" goes on: set, test, set, test reaches the provider once a minute at most.
      await this.persist({ server, user: user.trim(), password, setAt: new Date(this.now()).toISOString(), refusedAt: null });
      this.opts.log.info('mail.set', { server });
      return { ok: true, message: '' };
    });
  }

  /** `mail-delete`. Forgetting a connection that is not there succeeds. */
  remove(): Promise<TriggerResult> {
    return this.serialized(async () => {
      const had = this.connection !== null;
      await this.persist(null);
      if (had) this.opts.log.info('mail.removed');
      return { ok: true, message: '' };
    });
  }

  /**
   * `mail-test`: one try of the connection (sign in, open the inbox read-only), at most one a minute,
   * whatever happened between: a new connection does not shorten the wait, as providers lock accounts.
   */
  async test(): Promise<TriggerResult> {
    const c = this.connection;
    if (!c) return answer(false, say('mail.not_connected'));
    const since = this.now() - this.lastTest;
    if (since < this.bounds.testGapMs) return answer(false, say('mail.test_wait', { n: Math.ceil((this.bounds.testGapMs - since) / 1000) }));
    if (this.busy) return answer(false, say('mail.busy'));
    this.lastTest = this.now();
    const started = this.now();
    const result = await this.withConnection(c, 'test', {});
    this.opts.log.info('mail.test', { outcome: result.ok ? 'ok' : result.error, ms: this.now() - started });
    if (!result.ok) {
      // A refused password is not tried again by an agent either, until the person enters it anew.
      if (result.error === 'auth') await this.serialized(() => (this.connection === c ? this.persist({ ...c, refusedAt: new Date(this.now()).toISOString() }) : Promise.resolve()));
      return answer(false, failedSentence(result.error));
    }
    if (c.refusedAt !== null) await this.serialized(() => (this.connection === c ? this.persist({ ...c, refusedAt: null }) : Promise.resolve()));
    return answer(true, say('mail.test_ok', { server: c.server }));
  }

  /** GET /runner/connections: what is connected, and whether this caller may read it; nothing secret. */
  connections(peer: Peer, placement: Exclude<Placement, { kind: 'refused' }>): SocketAnswer {
    const view = this.view();
    const refusal = this.refusalFor(peer, placement);
    const mail = view
      ? { connected: true, server: view.server, setAt: view.setAt, refused: view.refused, here: refusal ? { may: false, why: refusal.message } : { may: true } }
      : { connected: false, here: refusal ? { may: false, why: refusal.message } : { may: true } };
    return jsonAnswer(200, { mail });
  }

  private refusalFor(peer: Peer, placement: Exclude<Placement, { kind: 'refused' }>): Refusal | null {
    const refusal = mailRefusal(peer, placement, this.opts.ids, this.opts.withoutUsers);
    if (refusal) return refusal;
    if (this.opts.ids !== null && this.opts.spawner === null) return { status: 403, code: 'mail_not_here', message: 'This workspace image has no user for the mail helper, so mail is not read here.' };
    return null;
  }

  /** POST /runner/mail from bin/board: the caller placed, the question checked, the helper asked. */
  async ask(peer: Peer, placement: Exclude<Placement, { kind: 'refused' }>, body: string): Promise<SocketAnswer> {
    const run = placement.kind === 'run' ? placement.run.run : undefined;
    const refusal = this.refusalFor(peer, placement);
    if (refusal) {
      this.opts.log.warn('mail.refused', { run, uid: peer.uid, reason: refusal.code });
      return error(refusal.status, refusal.code, refusal.message);
    }
    const question = mailQuestion(body);
    if ('error' in question) return error(400, 'invalid', question.error);
    const c = this.connection;
    if (!c) return error(409, 'not_connected', 'No mailbox is connected. The person connects one on the board page (Settings, Mailbox).');
    if (c.refusedAt !== null) {
      return error(409, 'mail_refused', 'The mail server refused the user name or password, so nothing is tried again until the person enters them anew (Settings, Mailbox). Tell the person.');
    }
    // Where no file can be written, none is fetched.
    const files = question.op === 'save' ? this.opts.files?.() : undefined;
    const none = question.op === 'save' ? (files ? files.noneWhy() : 'this workspace takes no files.') : null;
    if (none !== null) return error(409, 'not_saved', `The attachment was not saved: ${none}`);
    if (this.busy) return error(429, 'busy', 'Another mail command is going; run this one when it has ended.');
    const now = this.now();
    this.calls = this.calls.filter((at) => now - at < this.bounds.windowMs);
    if (this.calls.length >= this.bounds.calls) {
      return error(429, 'limit', `At most ${this.bounds.calls} mail commands in ${Math.round(this.bounds.windowMs / 60_000)} minutes; ask fewer and larger questions.`);
    }
    this.calls.push(now);
    const result = await this.withConnection(c, question.op, question.fields);
    const ms = this.now() - now;
    if (!result.ok) {
      this.opts.log.warn('mail.call', { run, op: question.op, outcome: result.error, ms });
      if (result.error === 'auth') {
        await this.serialized(() => (this.connection === c ? this.persist({ ...c, refusedAt: new Date(this.now()).toISOString() }) : Promise.resolve()));
        return error(409, 'mail_refused', 'The mail server refused the user name or password. Nothing is tried again until the person enters them anew (Settings, Mailbox). Tell the person.');
      }
      const failed = FAILED[result.error] ?? FAILED.protocol!;
      return error(failed.status, result.error, failed.message);
    }
    const cleaned = cleanAnswer(question.op, result.raw);
    // Only `save` has a file behind its answer, and as many bytes as it says.
    if (!cleaned || (question.op === 'save' ? result.file?.length !== cleaned.bytes : result.file !== null)) {
      this.opts.log.warn('mail.call', { run, op: question.op, outcome: 'unreadable', ms });
      return error(502, 'protocol', FAILED.protocol!.message);
    }
    if (files) return this.saved(files, cleaned as { name: string; type: string; bytes: number }, result.file!, run, ms);
    const n = Array.isArray(cleaned.messages) ? cleaned.messages.length : Array.isArray(cleaned.folders) ? cleaned.folders.length : 1;
    this.opts.log.info('mail.call', { run, op: question.op, outcome: 'ok', count: n, found: typeof cleaned.found === 'number' ? cleaned.found : undefined, ms });
    return jsonAnswer(200, { ok: true, op: question.op, ...cleaned });
  }

  /** An attachment the helper handed over: looked at, and written where a file attached in the chat goes. */
  private async saved(files: Pick<Uploads, 'keep'>, a: { name: string; type: string; bytes: number }, file: Buffer, run: string | undefined, ms: number): Promise<SocketAnswer> {
    const kind = fileKind(file, a.name);
    if (!kind) {
      this.opts.log.info('mail.call', { run, op: 'save', outcome: 'kind', ms });
      return error(415, 'kind', NOT_TAKEN);
    }
    const name = nameOfKind(a.name ? safeUploadName(a.name) : '', kind);
    // One file at a time is held here, until it is written.
    this.busy = true;
    try {
      const got = await files.keep(name, file, { run: run ?? '', from: 'mail' });
      this.opts.log.info('mail.call', { run, op: 'save', outcome: 'path' in got ? 'ok' : 'not-written', kind, bytes: a.bytes, ms });
      if ('missing' in got) return error(409, 'not_saved', `The attachment was not saved: ${got.missing}`);
      return jsonAnswer(200, { ok: true, op: 'save', path: got.path, kind, bytes: got.size });
    } finally {
      this.busy = false;
    }
  }

  /** The server's address, looked up once and checked; or why it is not reached. */
  private async address(server: string): Promise<{ address: string; port: number } | { error: 'lookup' | 'not_public' }> {
    const test = this.opts.testHosts?.get(server);
    if (test) return test;
    let found: Array<{ address: string; family: number }>;
    try {
      found = await (this.opts.lookup ?? ((h: string) => this.lookup(h)))(server);
    } catch {
      return { error: 'lookup' };
    }
    const closed = this.opts.closed?.() ?? closedRanges();
    // Every address the name has must be public: a name that also points inside is refused whole.
    if (found.length === 0 || !found.every((a) => publicAddress(a.address, closed))) return { error: 'not_public' };
    return { address: (found.find((a) => a.family === 4) ?? found[0]!).address, port: MAIL_PORT };
  }

  /** c-ares with a time limit, never a thread of libuv's pool. */
  private async lookup(host: string): Promise<Array<{ address: string; family: number }>> {
    const resolver = new dns.Resolver({ timeout: this.bounds.lookupMs, tries: 1 });
    const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
    const found = [
      ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
      ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
    ];
    if (found.length === 0) throw new Error('no address');
    return found;
  }

  /** One call of the helper with the connection; one at a time. */
  private async withConnection(c: StoredConnection, op: Op | 'test', fields: Record<string, unknown>): Promise<HelperAnswer> {
    this.busy = true;
    try {
      const where = await this.address(c.server);
      if ('error' in where) return { ok: false, error: where.error };
      return await this.helper({ op, ...fields, address: where.address, port: where.port, host: c.server, user: c.user, password: c.password, seconds: op === 'save' ? this.bounds.saveSeconds : this.bounds.seconds, ...(this.opts.ca ? { ca: this.opts.ca } : {}) });
    } finally {
      this.busy = false;
    }
  }

  private start(): ExecChild | null {
    const opts = { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, detached: true, stdio: ['pipe', 'pipe', 'ignore'] as ['pipe', 'pipe', 'ignore'] };
    if (this.opts.spawner) return this.opts.spawner(IMAGE_MAIL_HELPER, [], opts);
    if (this.opts.ids === null && this.opts.withoutUsers) return plainSpawn(this.opts.python ?? pythonCommand(true), ['-I', '-B', TREE_MAIL_HELPER], opts);
    return null;
  }

  /**
   * The helper, for one request on its standard input. Its answer is read up to `answerBytes` (and for
   * `save` a file of `fileBytes` more), within the request's `seconds` and a little; what goes past either ends it. What it prints on its error stream is
   * never read: it may hold the server's words.
   */
  private helper(request: Record<string, unknown> & { op: string; seconds: number }): Promise<HelperAnswer> {
    const most = this.bounds.answerBytes + (request.op === 'save' ? this.bounds.fileBytes : 0);
    return new Promise((resolve) => {
      let child: ExecChild | null;
      try {
        child = this.start();
      } catch {
        child = null;
      }
      if (!child) return resolve({ ok: false, error: 'helper' });
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const end = () => {
        try {
          if (child!.pid) process.kill(-child!.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      };
      const finish = (a: HelperAnswer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(a);
      };
      const timer = setTimeout(() => {
        end();
        finish({ ok: false, error: 'timeout' });
      }, (request.seconds + 5) * 1000);
      child.on('error', () => finish({ ok: false, error: 'helper' }));
      child.stdout?.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > most) {
          end();
          finish({ ok: false, error: 'too_large' });
          return;
        }
        chunks.push(chunk);
      });
      child.on('close', () => {
        const all = Buffer.concat(chunks);
        const end = all.indexOf(0x0a);
        let raw: unknown;
        try {
          raw = JSON.parse(all.toString('utf8', 0, end < 0 ? all.length : end));
        } catch {
          return finish({ ok: false, error: 'protocol' });
        }
        const r = raw as { ok?: unknown; error?: unknown };
        if (r && r.ok === true) return finish({ ok: true, raw, file: end < 0 ? null : all.subarray(end + 1) });
        finish({ ok: false, error: typeof r?.error === 'string' && (Object.hasOwn(FAILED, r.error) || r.error === 'auth') ? r.error : 'protocol' });
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(JSON.stringify(request));
    });
  }
}

function error(status: number, code: string, message: string): SocketAnswer {
  return jsonAnswer(status, { error: { code, message } });
}
