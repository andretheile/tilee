// Watches the working folder for changes that matter to the board, and the repository for a moving
// HEAD. It watches only the few directories involved (the folder itself, looks/, widgets/, each widget's
// folder, .git/ and its branch refs), not node_modules or .git/objects, and a cheap stat poll backs
// the watches up wherever file events are lost (some bind mounts, inotify limits).

import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { WIDGET_NAME } from './limits.ts';
import { lookOf } from '@tilee/rules/board-rules';

interface WatcherOptions {
  /** A file that can affect the draft snapshot or a refresh schedule changed. */
  onChange: () => void;
  /** Something in .git/ changed; HEAD may have moved. */
  onGitChange: () => void;
  log: Logger;
  pollMs?: number;
}

function statKey(file: string): string {
  try {
    const s = fs.lstatSync(file);
    return `${s.size}:${s.mtimeMs}:${s.ino}:${s.mode}`;
  } catch {
    return '-';
  }
}

/**
 * A small file of .git for the change key only (its content never leaves the runner): a regular
 * file, opened without following a link and without waiting (a FIFO there cannot hold the runner).
 * Polled every second, so read in place rather than through the repo's helper.
 */
function readText(file: string): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(fd).isFile()) return '';
    const buffer = Buffer.alloc(4096);
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0)).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export class WorkspaceWatcher {
  private readonly dir: string;
  private readonly opts: WatcherOptions;
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private poll: ReturnType<typeof setInterval> | undefined;
  private folderSig = '';
  private gitSig = '';
  /** A file event already reported a change that the stored signature does not include yet. */
  private folderStale = false;
  private gitStale = false;
  private warned = false;

  constructor(dir: string, opts: WatcherOptions) {
    this.dir = dir;
    this.opts = opts;
  }

  start(): void {
    this.folderSig = this.folderSignature();
    this.gitSig = this.gitSignature();
    this.rewatch();
    this.poll = setInterval(() => this.check(), this.opts.pollMs ?? 2000);
    this.poll.unref?.();
  }

  stop(): void {
    if (this.poll) clearInterval(this.poll);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  /** Compares the signatures now; used by the poll and safe to call at any time. */
  check(): void {
    const folder = this.folderSignature();
    if (folder !== this.folderSig) {
      this.folderSig = folder;
      this.rewatch();
      if (!this.folderStale) this.opts.onChange();
    }
    this.folderStale = false;
    const git = this.gitSignature();
    if (git !== this.gitSig) {
      this.gitSig = git;
      if (!this.gitStale) this.opts.onGitChange();
    }
    this.gitStale = false;
  }

  private widgetNames(): string[] {
    try {
      return fs
        .readdirSync(path.join(this.dir, 'widgets'), { withFileTypes: true })
        .filter((d) => d.isDirectory() && WIDGET_NAME.test(d.name))
        .map((d) => d.name)
        .sort();
    } catch {
      return [];
    }
  }

  private lookFiles(): string[] {
    try {
      return fs.readdirSync(path.join(this.dir, 'looks')).map((file) => `looks/${file}`).filter((file) => lookOf(file) !== null).sort();
    } catch {
      return [];
    }
  }

  /** Stat of every file that can change a snapshot or a schedule: top files, looks and widget folders, one level deep. */
  private folderSignature(): string {
    const parts = [statKey(path.join(this.dir, 'board.json')), statKey(path.join(this.dir, 'theme.json'))];
    for (const file of this.lookFiles()) parts.push(`${file}=${statKey(path.join(this.dir, file))}`);
    for (const name of this.widgetNames()) {
      const folder = path.join(this.dir, 'widgets', name);
      let files: string[] = [];
      try {
        files = fs.readdirSync(folder).sort();
      } catch {
        /* removed meanwhile */
      }
      parts.push(`${name}/`);
      for (const file of files) parts.push(`${file}=${statKey(path.join(folder, file))}`);
    }
    return parts.join('|');
  }

  /** HEAD, the branch it names, packed refs and the HEAD reflog: enough to see any commit, reset or checkout. */
  private gitSignature(): string {
    const gitDir = path.join(this.dir, '.git');
    const head = readText(path.join(gitDir, 'HEAD'));
    const ref = /^ref: (refs\/\S+)/.exec(head)?.[1];
    return [
      head.trim(),
      ref && !ref.split('/').includes('..') ? readText(path.join(gitDir, ref)).trim() : '',
      statKey(path.join(gitDir, 'packed-refs')),
      statKey(path.join(gitDir, 'logs', 'HEAD')),
    ].join('|');
  }

  private watch(dir: string, onEvent: (file: string | null) => void): void {
    if (this.watchers.has(dir)) return;
    try {
      const watcher = fs.watch(dir, { persistent: false }, (_event, file) => onEvent(file ? String(file) : null));
      watcher.on('error', () => {
        watcher.close();
        this.watchers.delete(dir);
      });
      this.watchers.set(dir, watcher);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && !this.warned) {
        this.warned = true;
        this.opts.log.warn('watch.unavailable', { dir, error: errorText(error), fallback: 'polling' });
      }
    }
  }

  /** Watches the directories that exist now and drops watches on directories that are gone. */
  private rewatch(): void {
    const wanted = new Set<string>();
    const root = this.dir;
    const widgets = path.join(root, 'widgets');
    const looks = path.join(root, 'looks');
    const gitDir = path.join(root, '.git');
    wanted.add(root);
    wanted.add(widgets);
    wanted.add(looks);
    wanted.add(gitDir);
    wanted.add(path.join(gitDir, 'refs', 'heads'));
    for (const name of this.widgetNames()) wanted.add(path.join(widgets, name));

    for (const [dir, watcher] of this.watchers) {
      if (!wanted.has(dir)) {
        watcher.close();
        this.watchers.delete(dir);
      }
    }
    this.watch(root, (file) => {
      if (file === 'widgets' || file === 'looks') this.changed(root);
      else if (file === null || file === 'board.json' || file === 'theme.json') this.changed();
      else if (file === '.git') this.gitChanged();
    });
    this.watch(widgets, () => this.changed(widgets));
    this.watch(looks, () => this.changed());
    for (const name of this.widgetNames()) this.watch(path.join(widgets, name), () => this.changed());
    this.watch(gitDir, (file) => {
      if (file === null || !file.endsWith('.lock')) this.gitChanged();
    });
    this.watch(path.join(gitDir, 'refs', 'heads'), () => this.gitChanged());
  }

  private changed(dir?: string): void {
    // The next poll takes the new signature without reporting this change a second time.
    this.folderStale = true;
    if (dir !== undefined) this.rewatch(); // a widget folder may have appeared or gone
    this.opts.onChange();
  }

  private gitChanged(): void {
    this.gitStale = true;
    this.opts.onGitChange();
  }
}
