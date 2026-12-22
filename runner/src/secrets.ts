// Secrets: keys and tokens that a widget's refresh or connect script needs.
//
// - The user enters a value on the board page; it arrives encrypted for the runner's key (made on
//   start, kept in memory only) in a `secret-set` trigger, so the hub relays bytes it cannot read.
// - The runner keeps the values in the home volume, in one file of mode 0600 written atomically
//   (/home/runner/.board/secrets.json), never in the repository, a snapshot or a backup.
// - A script gets exactly the secrets its widget declares, and BOARD_SECRETS_OUT, a file of its own
//   run in which `NAME=value` lines replace declared secrets when the run has ended, whatever its
//   outcome (a sign-in a service renewed during a run that then failed must not be lost). Only whole
//   lines count: a last line without its line end (a script killed while writing it) is left out. A
//   run that never started applies nothing; a connect script's only when it connected (connect.ts).
// - No value is ever logged, reported or sent: the report names secrets and when they were set.
//   What a script prints is redacted before it becomes a status message or a step (redact below),
//   and a widget file that contains a value is left out of the snapshots (containsValue below).
//
// In a workspace container the file belongs to `runner` in its own home, which no other
// user can enter. A script runs as `script`, a job as `job`, and a script or job of a widget that
// names a project as that project's user (project<n>); each gets its values in its environment only,
// and its BOARD_SECRETS_OUT is a file of the runner's (mode 0620) in a folder of the runner's whose
// group is that user's alone (mode 2710): /run/board/script-out (group script),
// /run/board/job-out (group job) or /run/board/project-out/project<n> (group project<n>). The
// user can write its run's file there, and list or read nothing.

import { answer, say, type Sentence } from './said.ts';
import type { TriggerResult } from './hub.ts';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { moveAside, writeFileAtomic } from './atomic.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { CodeError, EcdhKey, SECRET_INFO, type EncryptedCode, type PublicJwk } from './login-crypto.ts';

const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Names a secret may not have, so that it can never replace a login or change how a tool runs. */
const RESERVED_PREFIXES = ['BOARD_', 'CLAUDE_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'CURSOR_', 'GROK_', 'XAI_', 'GEMINI_', 'GOOGLE_', 'AGY_', 'NODE_', 'NPM_', 'GIT_', 'LD_', 'DYLD_'] as const;
const RESERVED_NAMES = ['PATH', 'HOME', 'USER', 'SHELL', 'TMPDIR', 'LANG'] as const;
export const MAX_SECRETS = 50;
/** "a value has at most 8 KB": 8,192 bytes of UTF-8. */
const MAX_VALUE_BYTES = 8 * 1024;
/** The encrypted value with its tag. */
const MAX_SECRET_CIPHERTEXT_BYTES = MAX_VALUE_BYTES + 16;
/** What a script may write to BOARD_SECRETS_OUT: at most 50 lines of at most 8 KB, and a little. */
const MAX_OUT_BYTES = 512 * 1024;
/** Shorter values cannot be told from ordinary text, and are not redacted. */
const MIN_REDACTED_LENGTH = 4;
/** Shorter values are not looked for in widget files, where they would match ordinary text. */
const MIN_SEARCHED_LENGTH = 8;
/** A piece of a value at the edge of a text (cut off by a tail, or by a script stopped mid-line). */
const MIN_PIECE = 4;

/** Why `name` cannot be a secret's name, or null. */
export function secretNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !SECRET_NAME.test(name)) {
    return 'a secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as STRAVA_CLIENT_ID';
  }
  const prefix = RESERVED_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return `a secret name may not start with ${prefix}`;
  if ((RESERVED_NAMES as readonly string[]).includes(name)) return `${name} cannot be a secret's name`;
  return null;
}

/** A value the page sent or a script wrote: the ends trimmed, not empty, at most 8 KB, no NUL. */
export function checkValue(value: string): string | { error: string } {
  const checked = checkedValue(value);
  return typeof checked === 'string' ? checked : { error: checked.text };
}

/** checkValue with the code of why a value is refused. */
function checkedValue(value: string): string | Sentence {
  const trimmed = value.trim();
  if (!trimmed) return say('secret.value_empty');
  if (Buffer.byteLength(trimmed) > MAX_VALUE_BYTES) return say('secret.value_too_large');
  if (trimmed.includes('\0')) return say('secret.value_nul');
  return trimmed;
}

interface SecretEntry {
  name: string;
  updatedAt: string;
}

interface NamedValue {
  name: string;
  value: string;
}

// ------------------------------------------------------------------------------- redaction

/** The forms in which a script may print a value: as it is, inside JSON, inside a URL. */
function formsOf(secrets: readonly NamedValue[], min: number): Array<{ form: string; name: string }> {
  const forms: Array<{ form: string; name: string }> = [];
  for (const { name, value } of secrets) {
    if (value.length < min) continue;
    for (const form of new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)])) forms.push({ form, name });
  }
  return forms.sort((a, b) => b.form.length - a.form.length);
}

/** The prefix function of `s` at its last position: the longest proper prefix that is also a suffix. */
function borderAtEnd(s: string): number {
  const pi = new Int32Array(s.length);
  for (let i = 1; i < s.length; i++) {
    let k = pi[i - 1]!;
    while (k > 0 && s[i] !== s[k]) k = pi[k - 1]!;
    if (s[i] === s[k]) k += 1;
    pi[i] = k;
  }
  return s.length ? pi[s.length - 1]! : 0;
}

const SEPARATOR = '￿';

/**
 * `text` with every value of `secrets` (at least 4 characters) replaced by `[secret NAME]`, also in
 * its JSON-escaped and URL-encoded forms, and with a piece of a value at the start or the end of the
 * text replaced too: a tail of a script's output can begin inside a value, and a script stopped at
 * its time limit can end inside one.
 */
export function redact(text: string, secrets: readonly NamedValue[]): string {
  if (!text) return text;
  const forms = formsOf(secrets, MIN_REDACTED_LENGTH);
  if (!forms.length) return text;
  let out = text.replaceAll(SEPARATOR, '�');
  for (const { form, name } of forms) out = out.split(form).join(`[secret ${name}]`);
  for (const { form, name } of forms) {
    const marker = `[secret ${name}]`;
    // The longest start of `out` that is an end of the value, and the longest end that is a start.
    const head = out.slice(0, form.length - 1);
    const atStart = borderAtEnd(`${head}${SEPARATOR}${form}`);
    if (atStart >= MIN_PIECE && !head.startsWith(marker)) out = `${marker}${out.slice(atStart)}`;
    const tail = out.slice(-(form.length - 1));
    const atEnd = borderAtEnd(`${form}${SEPARATOR}${tail}`);
    if (atEnd >= MIN_PIECE && !out.endsWith(marker)) out = `${out.slice(0, out.length - atEnd)}${marker}`;
  }
  return out;
}

/**
 * How many characters at the end of `text` could be the start of a value, in one of its forms. Text
 * that reaches the hub in several deliveries keeps them back for the next one: redacted delivery by
 * delivery, a value spread over three would leave its middle in the one between.
 */
export function startOfValueAtEnd(text: string, secrets: readonly NamedValue[]): number {
  let longest = 0;
  for (const { form } of formsOf(secrets, MIN_REDACTED_LENGTH)) {
    const tail = text.slice(-(form.length - 1)).replaceAll(SEPARATOR, '�');
    longest = Math.max(longest, borderAtEnd(`${form}${SEPARATOR}${tail}`));
  }
  return longest;
}

/** The name of a secret whose value (at least 8 characters) appears in `text`, or null. */
export function containsValue(text: string, secrets: readonly NamedValue[]): string | null {
  for (const { form, name } of formsOf(secrets, MIN_SEARCHED_LENGTH)) if (text.includes(form)) return name;
  return null;
}

/**
 * Every secret whose value (at least 8 characters), in one of its forms, appears in `text`, with
 * where it first does, earliest first (in a prepared offer each is a fault with its line).
 */
function valuesIn(text: string, secrets: readonly NamedValue[]): Array<{ name: string; at: number }> {
  const found = new Map<string, number>();
  for (const { form, name } of formsOf(secrets, MIN_SEARCHED_LENGTH)) {
    const at = text.indexOf(form);
    if (at >= 0 && at < (found.get(name) ?? Infinity)) found.set(name, at);
  }
  return [...found].map(([name, at]) => ({ name, at })).sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
}

/**
 * `text` with every form of every value of at least 8 characters replaced by `[secret NAME]`: the
 * values containsValue finds, and nothing at the edges (a file is whole, unlike a script's tail).
 */
function redactValues(text: string, secrets: readonly NamedValue[]): string {
  let out = text;
  for (const { form, name } of formsOf(secrets, MIN_SEARCHED_LENGTH)) out = out.split(form).join(`[secret ${name}]`);
  return out;
}

// ------------------------------------------------------------------------------- the store

interface StoredSecret {
  value: string;
  updatedAt: string;
}

interface StoreFile {
  version: 1;
  secrets: Record<string, StoredSecret>;
}

/** What a script's run gets, and what happens after it. */
export interface SecretRun {
  /** The declared secrets that are set, and BOARD_SECRETS_OUT. */
  env: Record<string, string>;
  /** Declared secrets that are not set. */
  missing: string[];
  /** Redacts every value this run could know: those it got, those it wrote, and all stored ones. */
  redact(text: string): string;
  /**
   * Reads what the run has written to BOARD_SECRETS_OUT so far, so that redact knows those values
   * too; applies nothing. For a run whose messages are made before finish.
   */
  collect(): Promise<void>;
  /**
   * After the run: with `apply`, the run's whole `NAME=value` lines replace declared secrets. The out
   * file is removed either way. Resolves with the names that changed.
   */
  finish(apply: boolean): Promise<string[]>;
}

export class SecretStore {
  readonly file: string;
  /** The key the page encrypts values for, made on start, in memory only. */
  private readonly key = EcdhKey.generate();
  private readonly log: Logger;
  private secrets = new Map<string, StoredSecret>();
  private serial: Promise<unknown> = Promise.resolve();
  private readonly listeners: Array<(names: string[]) => void> = [];
  private readonly enteredListeners: Array<(name: string) => void> = [];

  /** Where BOARD_SECRETS_OUT files are made for a script of `script`; a private folder per run without it. */
  private readonly outDir: string | null;

  constructor(file: string, log: Logger, outDir?: string) {
    this.file = file;
    this.log = log;
    this.outDir = outDir ?? null;
  }

  get publicKey(): PublicJwk {
    return this.key.publicJwk;
  }

  /** Called after every change, with the names that changed. */
  onChange(fn: (names: string[]) => void): void {
    this.listeners.push(fn);
  }

  /**
   * Called with the name of each value the person entered on the page, once it is stored, also when it
   * is the one stored before. Never for a value a script wrote to BOARD_SECRETS_OUT: the tiles run
   * again after this (RefreshScheduler.secretEntered), and a script would start itself without end.
   */
  onEntered(fn: (name: string) => void): void {
    this.enteredListeners.push(fn);
  }

  /** Reads the file. One that cannot be read is moved aside, never overwritten, and the store starts empty. */
  async load(): Promise<void> {
    let text: string;
    try {
      const stat = await fs.lstat(this.file);
      if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'NOTFILE' });
      if ((stat.mode & 0o077) !== 0) {
        await fs.chmod(this.file, 0o600);
        this.log.warn('secrets.mode-fixed', { file: this.file, mode: '0600' });
      }
      text = await fs.readFile(this.file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      this.log.error('secrets.unreadable', { file: this.file, error: code ?? errorText(error) });
      return;
    }
    try {
      const parsed = JSON.parse(text) as StoreFile;
      if (!parsed || parsed.version !== 1 || !parsed.secrets || typeof parsed.secrets !== 'object') throw new Error('not a secrets file');
      const next = new Map<string, StoredSecret>();
      for (const [name, s] of Object.entries(parsed.secrets)) {
        if (secretNameProblem(name) || !s || typeof s.value !== 'string' || typeof s.updatedAt !== 'string') continue;
        next.set(name, { value: s.value, updatedAt: s.updatedAt });
      }
      this.secrets = next;
      this.log.info('secrets.loaded', { count: next.size });
    } catch {
      const aside = moveAside(this.file);
      this.log.error('secrets.unreadable', { file: this.file, movedTo: aside, reason: 'not valid JSON in the expected shape; the secrets have to be entered again' });
    }
  }

  /** Names and when each was set, sorted; never a value. */
  list(): SecretEntry[] {
    return [...this.secrets].map(([name, s]) => ({ name, updatedAt: s.updatedAt })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  has(name: string): boolean {
    return this.secrets.has(name);
  }

  /** Every stored value with its name, for redaction. */
  values(): NamedValue[] {
    return [...this.secrets].map(([name, s]) => ({ name, value: s.value }));
  }

  /** `text` with every stored value replaced by its name. */
  redact(text: string): string {
    return redact(text, this.values());
  }

  /** How much of the end of `text` could be the start of a stored value (see startOfValueAtEnd). */
  startAtEnd(text: string): number {
    return startOfValueAtEnd(text, this.values());
  }

  /** The name of a secret whose value appears in `text` (a widget file), or null. */
  foundIn(text: string): string | null {
    return containsValue(text, this.values());
  }

  /** Every secret whose value appears in `text` (a prepared offer's file), with where (valuesIn). */
  valuesIn(text: string): Array<{ name: string; at: number }> {
    return valuesIn(text, this.values());
  }

  /** `text` with the values valuesIn finds replaced by their names. */
  redactValues(text: string): string {
    return redactValues(text, this.values());
  }

  /**
   * What the page encrypted for this key under another scheme's `info` (the mail connection's), as
   * text. Throws CodeError when it cannot be read.
   */
  openText(info: string, aad: string, encrypted: EncryptedCode, maxCiphertextBytes: number): string {
    return this.key.openText(info, aad, encrypted, maxCiphertextBytes);
  }

  /** `secret-set`: decrypts the value (the name is the additional data) and stores it. */
  async setEncrypted(name: unknown, encrypted: EncryptedCode): Promise<TriggerResult> {
    const problem = secretNameProblem(name);
    if (problem) return { ok: false, message: `"${String(name).slice(0, 64)}": ${problem}.` };
    let value: string;
    try {
      const checked = checkedValue(this.key.openText(SECRET_INFO, name as string, encrypted, MAX_SECRET_CIPHERTEXT_BYTES));
      if (typeof checked !== 'string') return answer(false, say('secret.not_stored', { name: name as string, reason: checked }));
      value = checked;
    } catch (error) {
      if (!(error instanceof CodeError)) throw error;
      return answer(false, say('secret.not_decrypted', { name: name as string }));
    }
    const stored = await this.write([[name as string, value]], 'page');
    if (stored.ok) this.call(this.enteredListeners, name as string);
    return stored;
  }

  /** `secret-delete`. Deleting a secret that is not set succeeds. */
  async remove(name: unknown): Promise<TriggerResult> {
    const problem = secretNameProblem(name);
    if (problem) return { ok: false, message: `"${String(name).slice(0, 64)}": ${problem}.` };
    return this.serialized(async () => {
      if (!this.secrets.has(name as string)) return answer(true, say('secret.not_set', { name: name as string }));
      const next = new Map(this.secrets);
      next.delete(name as string);
      await this.persist(next);
      this.log.info('secrets.deleted', { name: name as string });
      this.call(this.listeners, [name as string]);
      return { ok: true, message: '' };
    });
  }

  /** Stores several values at once, within the limit of 50 secrets. */
  private write(entries: Array<[string, string]>, by: 'page' | 'script'): Promise<TriggerResult> {
    return this.serialized(async () => {
      const next = new Map(this.secrets);
      const at = new Date().toISOString();
      const changed: string[] = [];
      for (const [name, value] of entries) {
        if (!next.has(name) && next.size >= MAX_SECRETS) {
          return answer(false, say('secret.too_many', { n: MAX_SECRETS }));
        }
        if (next.get(name)?.value === value) continue;
        next.set(name, { value, updatedAt: at });
        changed.push(name);
      }
      if (changed.length) await this.persist(next);
      this.log.info('secrets.set', { names: changed.join(',') || undefined, by, unchanged: changed.length ? undefined : true });
      if (changed.length) this.call(this.listeners, changed);
      return { ok: true, message: '' };
    });
  }

  private call<T>(listeners: ReadonlyArray<(value: T) => void>, value: T): void {
    for (const fn of listeners) {
      try {
        fn(value);
      } catch (error) {
        this.log.warn('secrets.listener-failed', { error: errorText(error) });
      }
    }
  }

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.serial.then(fn, fn);
    this.serial = run.catch(() => {});
    return run;
  }

  /** Writes the file in one step: a new file of mode 0600 next to it, renamed over it. */
  private async persist(next: Map<string, StoredSecret>): Promise<void> {
    const body: StoreFile = { version: 1, secrets: Object.fromEntries([...next].sort(([a], [b]) => (a < b ? -1 : 1))) };
    writeFileAtomic(this.file, `${JSON.stringify(body, null, 2)}\n`, { dirMode: 0o700, fsync: true });
    this.secrets = next;
  }

  /**
   * For one run of a refresh or connect script or a job that declares `declared`: its environment,
   * and what happens to what it writes to BOARD_SECRETS_OUT. `what` names the run in the log (ids
   * only). `outDirOfRun` is the folder for that file when it is not the store's own: a job's, or
   * that of a project's user; null for a private folder of the runner's (a run as the runner itself).
   */
  async beginRun(declared: readonly string[], what: Record<string, string>, outDirOfRun?: string | null): Promise<SecretRun> {
    const env: Record<string, string> = {};
    const missing: string[] = [];
    const given: NamedValue[] = [];
    for (const name of declared) {
      const s = this.secrets.get(name);
      if (s) {
        env[name] = s.value;
        given.push({ name, value: s.value });
      } else missing.push(name);
    }
    // A fresh folder of the runner's own (mode 0700) with an empty file in it, outside the
    // repository and the home volume, so that nothing it holds outlives the run. For a script of
    // another user: a file with a name nobody can guess in a folder that nobody but the
    // runner can list, which the script's group may write and not read.
    let outDir: string | null = null;
    let outFile: string;
    // A job's or a project's file is in a folder of its own user's group.
    const shared = outDirOfRun === undefined ? this.outDir : outDirOfRun;
    if (shared) {
      outFile = path.join(shared, `out-${randomBytes(16).toString('hex')}`);
      await fs.writeFile(outFile, '', { mode: 0o620, flag: 'wx' });
      await fs.chmod(outFile, 0o620);
    } else {
      outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'board-secrets-'));
      outFile = path.join(outDir, 'out');
      await fs.writeFile(outFile, '', { mode: 0o600, flag: 'wx' });
    }
    env.BOARD_SECRETS_OUT = outFile;
    const written: NamedValue[] = [];
    const allowed = new Set(declared);
    /** The run's file read: every value it wrote is remembered for redaction, also one cut off. */
    const read = async () => {
      const { lines, cut } = await readOut(outFile);
      const updates = new Map<string, string>();
      let ignored = 0;
      written.length = 0;
      for (const line of lines) {
        const eq = line.indexOf('=');
        const name = eq > 0 ? line.slice(0, eq) : '';
        const checked = checkValue(eq > 0 ? line.slice(eq + 1) : '');
        if (eq > 0 && typeof checked === 'string') written.push({ name: name || '?', value: checked });
        if (!allowed.has(name) || typeof checked !== 'string') {
          ignored += 1;
          continue;
        }
        updates.set(name, checked);
      }
      const eq = cut ? cut.indexOf('=') : -1;
      if (cut && eq > 0 && cut.slice(eq + 1).trim()) written.push({ name: cut.slice(0, eq), value: cut.slice(eq + 1).trim() });
      return { updates, ignored, cut: cut !== null };
    };
    return {
      env,
      missing,
      redact: (text) => redact(text, [...given, ...written, ...this.values()]),
      collect: async () => {
        try {
          await read();
        } catch {
          // finish says why the file could not be read.
        }
      },
      finish: async (apply) => {
        try {
          if (!apply) return [];
          const { updates, ignored, cut } = await read();
          if (ignored) this.log.warn('secrets.out-ignored', { ...what, lines: ignored, reason: 'only NAME=value lines for secrets the widget declares are applied' });
          if (cut) this.log.warn('secrets.out-ignored', { ...what, lines: 1, reason: 'the last line has no line end: the script ended while writing it' });
          if (!updates.size) return [];
          const changed = [...updates].filter(([name, value]) => this.secrets.get(name)?.value !== value).map(([name]) => name);
          const result = await this.write([...updates], 'script');
          if (!result.ok) {
            this.log.warn('secrets.out-refused', { ...what, reason: result.message });
            return [];
          }
          return changed;
        } catch (error) {
          this.log.warn('secrets.out-unreadable', { ...what, error: (error as NodeJS.ErrnoException).code ?? 'unreadable' });
          return [];
        } finally {
          await fs.rm(outDir ?? outFile, { recursive: true, force: true }).catch(() => {});
        }
      },
    };
  }
}

/**
 * The whole lines of a run's BOARD_SECRETS_OUT (a regular file, never followed through a link, at
 * most 512 KB), and what follows the last line end, if anything: a line the script did not finish.
 */
async function readOut(file: string): Promise<{ lines: string[]; cut: string | null }> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_OUT_BYTES) throw Object.assign(new Error('too large'), { code: 'TOOLARGE' });
    const text = (await handle.readFile()).toString('utf8');
    const parts = text.split('\n');
    const last = parts.pop() ?? '';
    return { lines: parts.map((l) => l.replace(/\r$/, '')).filter((l) => l.trim()), cut: last.trim() ? last : null };
  } finally {
    await handle?.close();
  }
}
