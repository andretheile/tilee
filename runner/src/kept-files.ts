// Originals that stay as they are: /files/kept/, from the runner's side. runner/exec/board-keep does
// the work, in two halves that never share a process:
//
//   - the copy is read as the CALLER: the script's or the job's own user, through that user's exec
//     service, by the image's board-keep by its full path. It makes itself undumpable,
//     walks the path without following a link, refuses anything but a regular file before opening it,
//     opens it without blocking, writes its bytes into a pipe and says how many. So a script can hand
//     over only what it could read itself: nothing of the runner's (its token, the secrets) is ever
//     reachable through this, however the script changes its folders meanwhile;
//   - the pipe ends in board-keep's other half, run as the runner, which writes the bytes into a new
//     file of its own in /files/kept/.incoming/ (a folder only it can enter), hashes them, says how far
//     it got, and gives the file its name in the widget's folder /files/kept/<widget>/ only when told
//     to, after checking by its descriptor that it is the file it wrote. The runner tells it to only
//     when the reader ended well, said it sent exactly as many bytes as came, and no more came than
//     allowed.
//
// In a workspace's container /files/kept is a mount of its own, which nobody in the container can
// rename, remove or replace; board-keep refuses to work on a folder there that is not such a mount.
// Neither half runs on the runner's own thread: both are child processes with a time limit,
// a copy that makes no progress for 20 seconds is ended (a reader a script stopped holds nothing up),
// and so is one whose pipe is still open 5 seconds after the reader ended (something else holds it:
// the reader's end is its process's, not its pipes'). One keeping goes at a time per workspace, by turns between widgets; a second is told to try again
// (bin/board does that by itself). A file may be kept when its real size (not its blocks: a sparse file is copied whole) is
// within what is left of the allowance at that moment and at most 500 MB. A caller that goes away
// stops its copy. The checksum is computed once, while the copy is made, and again only when the
// person asks (`kept-verify`), in the background; a look at the list reads the ledger and never a
// file's bytes. Looks and keepings are limited in how often they may come.

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { ExecChild, Spawner } from './exec.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';

/** runner/exec/board-keep, next to src/ and dist/: the runner's own half. */

/** Who reads a file to keep: the caller's own user (a project's, for its scripts and jobs). */
type KeepingUser = 'script' | 'job' | `project${number}`;

export const KEEP_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'exec', 'board-keep');
/** Where the image installs it: the caller's service starts the reading half by this full path. */
export const IMAGE_KEEP = '/opt/board/runner/exec/board-keep';
/** A kept name: one part of a path, no leading dot, no slash or control character, at most 180 (board-keep's NAME). */
const KEPT_NAME_PATTERN = /^[^./\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]{0,179}$/;
/** The most one kept file may have. */
export const KEEP_MAX_BYTES = 500 * 1024 * 1024;
/** How long one keeping may take, the copy included. */
const KEEP_TIME_MS = 10 * 60_000;
/** A copy that makes no progress for this long is ended. */
const KEEP_STALL_MS = 20_000;
/** Once the reader has ended, the rest of its copy must have come within this; a pipe something else holds open ends it. */
const KEEP_END_GRACE_MS = 5_000;
/** A widget's name: the folder of its kept files. */
const KEPT_WIDGET_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** "<widget>/<name>": a kept file, as the page and removal name it. */
const KEPT_REF_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}\/[^./\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]{0,179}$/;
/** At most this many keepings an hour per widget: those that kept a file, or at least read one. */
const KEEPS_PER_HOUR = 600;
/** At most this many keepings of one widget that failed before anything was read, a minute; they touch no other widget. */
const FAILED_PER_MINUTE = 60;
/** A widget told to wait counts as waiting for its turn until this long after it last asked (bin/board asks every second). */
const ASKING_MS = 10_000;
/** At most this many looks at the list a minute from the workspace (bin/board file kept). */
const LOOKS_PER_MINUTE = 30;
/** How long a look, a removal and a check of every checksum may take. */
const LOOK_TIME_MS = 30_000;
const REMOVE_TIME_MS = 60_000;
const VERIFY_TIME_MS = 60 * 60_000;
const ANSWER_MAX = 256 * 1024;

interface KeepAnswer {
  status: number;
  body: Record<string, unknown>;
}

interface KeptFilesOptions {
  /** The file space (/files). */
  filesDir: string;
  /** The workspace's repository (/workspace): a file there may be kept too, but for .git and memory/. */
  workspaceDir: string;
  python: string;
  /** The caller's own exec service; without users (development, tests) the runner's plain spawn. */
  spawner: (user: KeepingUser) => Spawner;
  /** board-keep as the caller's service starts it (the image's full path in a container). */
  readCommand: string;
  /** board-keep as the runner starts it. */
  script?: string;
  /** What is left of the allowance now, and that a kept file was written; null without an allowance. */
  allowance: { left(): number; added(bytes: number): void; touch(): void; refusal(): string | null } | null;
  log: Logger;
  now?: () => number;
  /** In a workspace's container: /files/kept must be a mount of its own, or nothing is kept. */
  mounted?: boolean;
  /** Tests make these short. */
  keepTimeMs?: number;
  stallMs?: number;
  endGraceMs?: number;
  /** Tests make these small. */
  keepsPerHour?: number;
  failedPerMinute?: number;
}

const STATUS: Record<string, number> = {
  invalid: 400,
  invalid_path: 400,
  invalid_name: 400,
  not_a_file: 400,
  path_not_allowed: 403,
  symlink_refused: 403,
  unreadable: 403,
  not_found: 404,
  already_kept: 409,
  too_many: 409,
  over_allowance: 409,
  changed: 409,
  kept_unavailable: 409,
  no_kept_folder: 409,
  no_file_space: 409,
  too_large: 413,
  busy: 429,
  too_often: 429,
  timeout: 504,
};

const refusal = (code: string, message: string, extra: Record<string, unknown> = {}): KeepAnswer => ({ status: STATUS[code] ?? 500, body: { error: { code, message: message.slice(0, 400), ...extra } } });

/** Lines of JSON from a stream, one at a time; null at its end. */
function lines(stream: Readable): () => Promise<Record<string, unknown> | null> {
  let buffer = '';
  let ended = false;
  const ready: Array<Record<string, unknown> | null> = [];
  const waiting: Array<(line: Record<string, unknown> | null) => void> = [];
  const push = (line: Record<string, unknown> | null) => {
    const w = waiting.shift();
    if (w) w(line);
    else ready.push(line);
  };
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > ANSWER_MAX) buffer = buffer.slice(-ANSWER_MAX);
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try {
        const parsed = JSON.parse(line) as unknown;
        push(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null);
      } catch {
        // not a line of ours
      }
    }
  });
  const end = () => {
    if (ended) return;
    ended = true;
    push(null);
  };
  stream.on('end', end);
  stream.on('close', end);
  stream.on('error', end);
  return () => (ready.length ? Promise.resolve(ready.shift()!) : ended ? Promise.resolve(null) : new Promise((resolve) => waiting.push(resolve)));
}

function closed(child: ChildProcess | ExecChild): Promise<number | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (code: unknown) => {
      if (done) return;
      done = true;
      resolve(typeof code === 'number' ? code : null);
    };
    child.once('close', finish);
    child.once('error', () => finish(null));
  });
}

/** The end of the program itself, not of its pipes: a process of the caller's may hold those open. */
function exited(child: ChildProcess | ExecChild): Promise<number | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (code: unknown) => {
      if (done) return;
      done = true;
      resolve(typeof code === 'number' ? code : null);
    };
    child.once('exit', finish);
    child.once('close', finish);
    child.once('error', () => finish(null));
  });
}

/** The end of a stream, or `ms`, whichever comes first. */
function ended(stream: Readable | null, ms: number): Promise<void> {
  if (!stream || stream.destroyed || stream.readableEnded) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    stream.once('end', done);
    stream.once('close', done);
    stream.once('error', done);
  });
}

/** Ends a child that leads its own process group (detached), and everything in it. */
function end(child: ChildProcess | ExecChild): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone already
    }
  }
}

export class KeptFiles {
  private readonly opts: KeptFilesOptions;
  private readonly now: () => number;
  private keeping = false;
  /** Whether the copy that goes now has read anything (the taker said how far it got, or that it has all). */
  private copied = false;
  /** Per widget: when it kept (or at least read) a file, and when a keeping of it failed before anything was read. */
  private readonly kept = new Map<string, number[]>();
  private readonly failed = new Map<string, number[]>();
  /**
   * Turns: each widget that was told to wait, with when it FIRST
   * asked (its place in the line) and when it last did (one that stopped asking leaves the line).
   */
  private readonly waiting = new Map<string, { first: number; last: number }>();
  private looks: number[] = [];
  private verifying: Promise<void> | null = null;
  private lastCheck: { at: string; checked: number; changed: number; missing: number } | null = null;

  constructor(opts: KeptFilesOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  private get script(): string {
    return this.opts.script ?? KEEP_SCRIPT;
  }

  /** Runs board-keep's `mode` as the runner, with a time limit; its answer, or null when it gave none. */
  private async helper(mode: string, request: Record<string, unknown>, ms: number): Promise<Record<string, unknown> | null> {
    const child = spawn(this.opts.python, ['-I', '-B', this.script, mode, JSON.stringify(request)], { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const next = lines(child.stdout!);
    let err = '';
    child.stderr!.setEncoding('utf8').on('data', (c: string) => (err = (err + c).slice(-2000)));
    const timer = setTimeout(() => end(child), ms);
    try {
      const [answer] = await Promise.all([next(), closed(child)]);
      if (!answer && err.trim()) this.opts.log.warn('kept.helper-failed', { mode, error: err.trim().slice(0, 300) });
      return answer;
    } finally {
      clearTimeout(timer);
    }
  }

  /** What every request to board-keep's runner half carries: the file space, and whether its kept folder must be a mount. */
  private get where(): { files: string; mounted: boolean } {
    return { files: this.opts.filesDir, mounted: this.opts.mounted === true };
  }

  /**
   * At the runner's start: empties what a copy that was cut off left in /files/kept/.incoming/, and
   * records a kept file the ledger does not know (its size and SHA-256 as found), so that the person
   * sees it on the page and may remove it.
   */
  async tidy(): Promise<void> {
    const answer = await this.helper('clean', this.where, VERIFY_TIME_MS).catch(() => null);
    if (answer && Number(answer.cleaned) > 0) this.opts.log.info('kept.tidied', { files: Number(answer.cleaned) });
    if (answer && Number(answer.recorded) > 0) this.opts.log.warn('kept.recorded', { files: Number(answer.recorded), reason: 'kept files the ledger did not know, recorded as found' });
  }

  /**
   * `bin/board file keep <path> [--name <name>]` from a script (`script`) or a job (`job`) of `widget`:
   * the copy is read as that user, and kept in the widget's folder. `signal` ends the copy when the
   * caller goes away.
   */
  async keep(user: KeepingUser, widget: string, sourcePath: string, wanted: string | undefined, signal: AbortSignal): Promise<KeepAnswer> {
    if (typeof widget !== 'string' || !KEPT_WIDGET_PATTERN.test(widget)) return refusal('invalid', 'the caller belongs to no widget');
    if (typeof sourcePath !== 'string' || !path.posix.isAbsolute(sourcePath) || sourcePath.includes('\0') || sourcePath.length > 4096) {
      return refusal('invalid_path', 'a file to keep is named by its absolute path');
    }
    const name = wanted ?? path.posix.basename(sourcePath);
    if (!KEPT_NAME_PATTERN.test(name)) return refusal('invalid_name', 'a kept name is one part of a path without a leading dot or control characters, at most 180 characters; choose one with --name');
    const now = this.now();
    // Each widget's own limits: what it kept, or at least read, within the hour, and
    // what failed at once within the minute. Neither touches another widget.
    const perHour = this.opts.keepsPerHour ?? KEEPS_PER_HOUR;
    const failedPerMinute = this.opts.failedPerMinute ?? FAILED_PER_MINUTE;
    const kept = (this.kept.get(widget) ?? []).filter((t) => now - t < 3_600_000);
    const failed = (this.failed.get(widget) ?? []).filter((t) => now - t < 60_000);
    this.kept.set(widget, kept);
    this.failed.set(widget, failed);
    if (kept.length >= perHour) {
      this.waiting.delete(widget);
      return refusal('too_often', `at most ${perHour} files are kept an hour for one widget; ask again later`, { retryAfterMs: 3_600_000 - (now - kept[0]!) });
    }
    if (failed.length >= failedPerMinute) {
      this.waiting.delete(widget);
      return refusal('too_often', `${failedPerMinute} keepings of this widget failed within a minute; ask again in a moment`, { retryAfterMs: 60_000 - (now - failed[0]!) });
    }
    // One keeping at a time, by turns in the order the widgets began to wait: with n
    // widgets asking, each waits for at most n - 1 copies. A widget that stopped asking leaves the line.
    for (const [w, ask] of this.waiting) if (now - ask.last > ASKING_MS) this.waiting.delete(w);
    const mine = this.waiting.get(widget) ?? { first: now, last: now };
    mine.last = now;
    const longer = [...this.waiting.entries()].filter(([w, ask]) => w !== widget && ask.first < mine.first).length;
    if (this.keeping || longer > 0) {
      this.waiting.set(widget, mine);
      const ahead = longer + (this.keeping ? 1 : 0);
      return refusal(
        'busy',
        this.keeping ? 'another file is being kept just now; ask again in a moment' : 'other widgets have waited longer to keep a file; this one\'s turn comes after theirs',
        { retryAfterMs: 1000, ahead },
      );
    }
    this.waiting.delete(widget);
    const over = this.opts.allowance?.refusal();
    if (over) return refusal('over_allowance', over);
    const left = this.opts.allowance ? this.opts.allowance.left() : Number.POSITIVE_INFINITY;
    const max = Math.max(0, Math.floor(Math.min(KEEP_MAX_BYTES, left)));
    this.keeping = true;
    this.copied = false;
    let answer: KeepAnswer;
    try {
      answer = await this.copy(user, widget, sourcePath, name, max, signal);
    } catch (error) {
      this.opts.log.error('kept.failed', { error: errorText(error) });
      answer = refusal('failed', `the file could not be kept: ${errorText(error)}`);
    } finally {
      this.keeping = false;
    }
    // What it costs the widget: a keeping that kept or read something counts toward its hour; one that
    // failed before anything was read, toward its minute of failures.
    (answer.status === 200 || this.copied ? kept : failed).push(this.now());
    return answer;
  }

  private async copy(user: KeepingUser, widget: string, sourcePath: string, name: string, max: number, signal: AbortSignal): Promise<KeepAnswer> {
    const { filesDir, workspaceDir, log } = this.opts;
    const take = spawn(this.opts.python, ['-I', '-B', this.script, 'take', JSON.stringify({ ...this.where, widget, name, max })], {
      cwd: '/',
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      detached: true,
    });
    const takeClosed = closed(take);
    const takeLines = lines(take.stdout!);
    let takeErr = '';
    take.stderr!.setEncoding('utf8').on('data', (c: string) => (takeErr = (takeErr + c).slice(-2000)));
    const control = take.stdio[3] as Writable;
    control.on('error', () => {});
    const roots = [
      { root: filesDir, forbid: ['kept'] },
      { root: workspaceDir, forbid: ['.git', 'memory'] },
    ];
    let reader: ExecChild;
    try {
      reader = this.opts.spawner(user)(this.opts.python, ['-I', '-B', this.opts.readCommand, 'read', JSON.stringify({ path: sourcePath, roots, max })], {
        cwd: '/',
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        stdio: ['ignore', take.stdin!, 'pipe'],
        detached: true,
      });
    } catch (error) {
      end(take);
      throw error;
    } finally {
      // The pipe's writing end is the reader's alone now: the copy ends when the reader does.
      take.stdin!.destroy();
    }
    // The reader's end is its process's, not its pipes': a process of the caller's that got hold of one
    // of them must not keep the runner waiting.
    const readerExited = exited(reader);
    let readerErr = '';
    reader.stderr?.setEncoding('utf8').on('data', (c: string) => (readerErr = (readerErr + c).slice(-4000)));
    let cut: string | null = null;
    const stop = (why: string) => {
      cut ??= why;
      end(reader);
      end(take);
    };
    const limitMs = this.opts.keepTimeMs ?? KEEP_TIME_MS;
    const stallMs = this.opts.stallMs ?? KEEP_STALL_MS;
    const graceMs = this.opts.endGraceMs ?? KEEP_END_GRACE_MS;
    const timer = setTimeout(() => stop('timeout'), limitMs);
    // A copy that makes no progress (a reader stopped, a pipe held open) holds the one keeping no longer than this.
    let stall = setTimeout(() => stop('stalled'), stallMs);
    const progressed = () => {
      clearTimeout(stall);
      stall = setTimeout(() => stop('stalled'), stallMs);
    };
    // Once the reader has ended, the rest must come at once: bytes that keep coming then are not the reader's.
    let settled = false;
    let held: ReturnType<typeof setTimeout> | undefined;
    void readerExited.then(() => {
      if (!settled) held = setTimeout(() => stop('held'), graceMs);
    });
    const onAbort = () => stop('gone');
    signal.addEventListener('abort', onAbort);
    if (signal.aborted) stop('gone');
    const cutRefusal = () =>
      cut === 'timeout'
        ? refusal('timeout', `keeping took longer than ${Math.round(limitMs / 1000)} seconds; nothing was kept`)
        : cut === 'stalled'
          ? refusal('timeout', `the copy made no progress for ${Math.round(stallMs / 1000)} seconds; nothing was kept`)
          : cut === 'held'
            ? refusal('changed', 'the reader had ended, but something else held the copy open; nothing was kept')
            : cut === 'gone'
              ? refusal('failed', 'the caller went away; nothing was kept')
              : null;
    // What the reader said on its error output, once it has ended (waited for a moment only).
    const readerSaid = async () => {
      await ended(reader.stderr, 1000);
      reader.stderr?.destroy();
      return readerErr;
    };
    try {
      let staged = await takeLines();
      while (staged && (typeof staged.got === 'number' || typeof staged.read === 'number')) {
        // Something was read: the keeping costs the widget a keeping of its hour, not a failure.
        if (Number(staged.got ?? staged.read) > 0) this.copied = true;
        if (typeof staged.read === 'number') {
          // Its input has ended: nothing more can come, whatever holds the pipe. What follows is the
          // runner's own work (the file made safe on the disk), which the overall limit bounds alone.
          settled = true;
          clearTimeout(held);
          clearTimeout(stall);
        } else progressed();
        staged = await takeLines();
      }
      settled = true;
      clearTimeout(held);
      clearTimeout(stall);
      if (!staged || staged.staged !== true) {
        stop('refused');
        await Promise.all([readerExited, takeClosed]);
        reader.stderr?.destroy();
        const why = cutRefusal();
        if (why) return why;
        if (staged && staged.ok === false) return refusal(String(staged.code ?? 'failed'), String(staged.message ?? 'not kept'));
        if (takeErr.trim()) log.warn('kept.take-failed', { error: takeErr.trim().slice(0, 300) });
        return refusal('failed', 'the file could not be kept');
      }
      stall = setTimeout(() => stop('stalled'), stallMs);
      const code = await readerExited;
      clearTimeout(stall);
      // The reader says one line, and only one: another line is not the reader's.
      const said = (await readerSaid()).split('\n').filter((l) => l.trim());
      let read: Record<string, unknown> | null = null;
      try {
        read = said.length === 1 ? (JSON.parse(said[0]!) as Record<string, unknown>) : null;
      } catch {
        read = null;
      }
      const bytes = Number(staged.bytes);
      // What came is what the reader read: as many bytes as it says it wrote, with the same SHA-256.
      const same = read?.ok === true && Number(read.bytes) === bytes && typeof read.sha256 === 'string' && read.sha256 === staged.sha256;
      const good = code === 0 && cut === null && same && Number.isSafeInteger(bytes) && bytes <= max;
      control.end(good ? 'keep\n' : 'drop\n');
      const final = await takeLines();
      await takeClosed;
      if (!good) {
        const why = cutRefusal();
        if (why) return why;
        if (read && read.ok === false) return refusal(String(read.code ?? 'failed'), String(read.message ?? 'not kept'));
        if (code === 0 && read?.ok === true && !same) {
          log.warn('kept.bytes-differ', { widget, name, read: Number(read.bytes), came: bytes });
          return Number(read.bytes) === bytes
            ? refusal('changed', `the ${bytes} bytes that came are not the ones the file had (another SHA-256): something else wrote into the copy; nothing was kept`)
            : refusal('changed', `${bytes} bytes came, but the file had ${Number(read.bytes)}: something else wrote into the copy; nothing was kept`);
        }
        if (code === 0 && said.length > 1) {
          log.warn('kept.reader-lines', { widget, name, lines: said.length });
          return refusal('changed', 'the reader\'s report came more than once: something else wrote to it; nothing was kept');
        }
        return refusal('failed', `the file could not be read as ${user}; nothing was kept`);
      }
      if (!final || final.ok !== true) return refusal(String(final?.code ?? 'failed'), String(final?.message ?? 'the copy was not kept'));
      this.opts.allowance?.added(bytes);
      log.info('kept.added', { widget, name, bytes, by: user, sha256: String(final.sha256).slice(0, 12) });
      return {
        status: 200,
        body: { ok: true, file: { widget, name, path: path.posix.join(filesDir, 'kept', widget, name), bytes, sha256: final.sha256, keptAt: final.keptAt } },
      };
    } finally {
      settled = true;
      clearTimeout(timer);
      clearTimeout(stall);
      clearTimeout(held);
      reader.stderr?.destroy();
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** One page of the list: the ledger's view (never a file's bytes), and how the last check of the checksums went. */
  async list(offset: number, limit: number): Promise<Record<string, unknown>> {
    const answer = await this.helper('list', { ...this.where, offset, limit }, LOOK_TIME_MS);
    if (!answer) return { error: { code: 'failed', message: 'the list of kept originals could not be read' } };
    if (answer.ok !== true) return { error: { code: String(answer.code ?? 'failed'), message: String(answer.message ?? '').slice(0, 300) } };
    return {
      files: answer.files,
      total: answer.total,
      bytes: answer.bytes,
      unrecorded: answer.unrecorded,
      verifying: this.verifying !== null,
      ...(this.lastCheck ? { lastCheck: this.lastCheck } : {}),
    };
  }

  /** A look from the workspace (bin/board file kept): limited in how often it may come. */
  async look(offset: number, limit: number): Promise<KeepAnswer> {
    const now = this.now();
    this.looks = this.looks.filter((t) => now - t < 60_000);
    if (this.looks.length >= LOOKS_PER_MINUTE) return refusal('too_often', `at most ${LOOKS_PER_MINUTE} looks a minute; ask again in a moment`, { retryAfterMs: 60_000 - (now - this.looks[0]!) });
    this.looks.push(now);
    const answer = await this.list(offset, limit);
    return 'error' in answer ? refusal(String((answer.error as { code: string }).code), String((answer.error as { message: string }).message)) : { status: 200, body: answer };
  }

  /** The person's removal of kept files ("<widget>/<name>"), from the page only (`kept-remove`). */
  async remove(refs: readonly string[]): Promise<Record<string, unknown>> {
    if (!Array.isArray(refs) || refs.length === 0 || refs.length > 200 || !refs.every((r) => typeof r === 'string' && KEPT_REF_PATTERN.test(r))) {
      return { error: { code: 'invalid', message: 'name 1 to 200 kept files as <widget>/<name>' } };
    }
    const answer = await this.helper('remove', { ...this.where, refs }, REMOVE_TIME_MS);
    if (!answer || answer.ok !== true) return { error: { code: String(answer?.code ?? 'failed'), message: String(answer?.message ?? 'nothing was removed').slice(0, 300) } };
    this.opts.allowance?.touch();
    this.opts.log.info('kept.removed', { files: Array.isArray(answer.removed) ? answer.removed.length : 0 });
    return { removed: answer.removed, failed: answer.failed };
  }

  /** The person asks for the checksums to be computed again (`kept-verify`): in the background, one check at a time. */
  verify(refs: readonly string[] | null): { ok: boolean; message: string } {
    if (this.verifying) return { ok: false, message: 'a check of the kept originals is going already' };
    if (refs !== null && (!Array.isArray(refs) || refs.length > 5000 || !refs.every((r) => typeof r === 'string' && KEPT_REF_PATTERN.test(r)))) {
      return { ok: false, message: 'name kept files as <widget>/<name>, or none for all' };
    }
    this.verifying = (async () => {
      const answer = await this.helper('verify', { ...this.where, refs }, VERIFY_TIME_MS).catch(() => null);
      if (answer?.ok === true) {
        const changed = Array.isArray(answer.changed) ? answer.changed.length : 0;
        const missing = Array.isArray(answer.missing) ? answer.missing.length : 0;
        this.lastCheck = { at: new Date(this.now()).toISOString(), checked: Number(answer.checked) || 0, changed, missing };
        (changed || missing ? this.opts.log.warn : this.opts.log.info).call(this.opts.log, 'kept.checked', { checked: this.lastCheck.checked, changed, missing });
      } else this.opts.log.warn('kept.check-failed', { reason: String(answer?.message ?? 'no answer (or the time limit)').slice(0, 200) });
    })().finally(() => {
      this.verifying = null;
    });
    return { ok: true, message: '' };
  }
}
