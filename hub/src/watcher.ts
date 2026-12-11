// Watches a workspace and reports what changed, as events.

import fs from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { errorMessage } from './files.ts';
import { loadWorkspace, type WorkspaceSnapshot } from './workspace.ts';

interface WatchCallbacks {
  /** board.json, theme.json, a manifest, the set of widgets or the problems changed. */
  board(): void;
  /** A widget's index.html changed. */
  widget(name: string, revision: string): void;
}

interface SnapshotDiff {
  board: boolean;
  widgets: { name: string; revision: string }[];
}

function boardKey(snapshot: WorkspaceSnapshot): string {
  const manifests = Object.fromEntries(Object.entries(snapshot.widgets).map(([name, w]) => [name, w.manifest]));
  return JSON.stringify({
    board: snapshot.board,
    theme: snapshot.theme,
    manifests,
    dirs: snapshot.widgetDirs,
    problems: snapshot.problems,
  });
}

export function diffSnapshots(previous: WorkspaceSnapshot, next: WorkspaceSnapshot): SnapshotDiff {
  const widgets: SnapshotDiff['widgets'] = [];
  for (const [name, widget] of Object.entries(next.widgets)) {
    const before = previous.widgets[name];
    if (before && before.revision !== widget.revision) widgets.push({ name, revision: widget.revision });
  }
  return { board: boardKey(previous) !== boardKey(next), widgets };
}

/** Ignore dot-directories (.git, .board, editor temp files) and node_modules anywhere below the root. */
function ignoredBelow(root: string): (candidate: string) => boolean {
  return (candidate) => {
    const rel = path.relative(root, candidate);
    if (!rel || rel.startsWith('..')) return false;
    return rel.split(path.sep).some((part) => part.startsWith('.') || part === 'node_modules');
  };
}

export class WorkspaceWatcher {
  readonly #dir: string;
  readonly #callbacks: WatchCallbacks;
  readonly #debounceMs: number;
  #watcher: FSWatcher | null = null;
  #debounce: NodeJS.Timeout | null = null;
  #poll: NodeJS.Timeout | null = null;
  #last: WorkspaceSnapshot | null = null;
  #reloading: Promise<void> | null = null;
  #again = false;
  #closed = false;
  #sweep: NodeJS.Timeout | null = null;
  #lastReload = 0;
  readonly #sweepMs: number;

  constructor(dir: string, callbacks: WatchCallbacks, options: { debounceMs?: number; sweepMs?: number } = {}) {
    this.#dir = dir;
    this.#callbacks = callbacks;
    this.#debounceMs = options.debounceMs ?? 80;
    this.#sweepMs = options.sweepMs ?? 1000;
  }

  async start(): Promise<void> {
    this.#last = await loadWorkspace(this.#dir);
    this.#lastReload = Date.now();
    if (fs.existsSync(this.#dir)) await this.#watch();
    else this.#waitForDirectory();
    // File events can be lost (macOS drops FSEvents while watchers are added or removed, and
    // container bind mounts often deliver none). Re-reading the small workspace once a second when
    // nothing else did keeps the board current within about a second either way.
    this.#sweep = setInterval(() => {
      if (Date.now() - this.#lastReload >= this.#sweepMs) void this.#reload();
    }, this.#sweepMs);
    this.#sweep.unref();
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#debounce) clearTimeout(this.#debounce);
    if (this.#poll) clearInterval(this.#poll);
    if (this.#sweep) clearInterval(this.#sweep);
    await this.#watcher?.close();
    await this.#reloading;
    this.#watcher = null;
  }

  /** The workspace does not exist yet (for example before `pnpm dev:init`): check once a second. */
  #waitForDirectory(): void {
    this.#poll = setInterval(() => {
      if (this.#closed || !fs.existsSync(this.#dir)) return;
      if (this.#poll) clearInterval(this.#poll);
      this.#poll = null;
      void this.#watch().then(() => this.#schedule());
    }, 1000);
    this.#poll.unref();
  }

  async #watch(): Promise<void> {
    let root = this.#dir;
    try {
      root = fs.realpathSync(this.#dir);
    } catch {
      // Keep the configured path.
    }
    const watcher = watch(root, { ignoreInitial: true, ignored: ignoredBelow(root), depth: 3 });
    this.#watcher = watcher;
    watcher.on('all', () => this.#schedule());
    watcher.on('error', (error) => console.error(`workspace watcher: ${errorMessage(error)}`));
    await new Promise<void>((resolve) => watcher.once('ready', () => resolve()));
  }

  #schedule(): void {
    if (this.#closed) return;
    if (this.#debounce) clearTimeout(this.#debounce);
    this.#debounce = setTimeout(() => {
      this.#debounce = null;
      void this.#reload();
    }, this.#debounceMs);
  }

  async #reload(): Promise<void> {
    if (this.#reloading) {
      this.#again = true;
      return this.#reloading;
    }
    this.#reloading = (async () => {
      do {
        this.#again = false;
        const next = await loadWorkspace(this.#dir);
        this.#lastReload = Date.now();
        if (this.#closed) return;
        const previous = this.#last;
        this.#last = next;
        if (!previous) continue;
        const diff = diffSnapshots(previous, next);
        for (const { name, revision } of diff.widgets) this.#callbacks.widget(name, revision);
        if (diff.board) this.#callbacks.board();
      } while (this.#again && !this.#closed);
    })().finally(() => {
      this.#reloading = null;
    });
    return this.#reloading;
  }
}
