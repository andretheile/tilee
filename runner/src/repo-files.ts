// The runner's way to change and read files in the repo. It never
// does so with its own rights: every operation goes to the repo's helper (runner/exec/board-repo),
// which a container's work service starts as work (inside memory/, which work cannot enter, the
// quiet service as quiet), and which opens every part of a path without following a link and writes
// a file under a random name before renaming it. Without users (one machine) the helper runs as the
// runner itself, the same way.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainSpawn, pythonCommand, type Spawner } from './exec.ts';

/** runner/exec/board-repo, next to src/ and dist/. */
const HELPER_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'exec', 'board-repo');
/** Where the image installs it; the work and quiet services start it by this full path only. */
export const IMAGE_HELPER = '/opt/board/runner/exec/board-repo';

type EntryType = 'file' | 'dir' | 'link' | 'other';

export type ReadResult =
  | { type: 'file'; data: Buffer; mode: number; uid: number; size: number }
  | { type: 'missing' }
  | { type: 'link'; target: string }
  | { type: 'dir' | 'other' };

type StatResult = { type: 'missing' } | { type: EntryType; mode: number; uid: number; gid: number; size: number; target?: string };

/** An operation the helper refused or could not do; `code` is an errno name (ELOOP: a link on the way). */
class RepoPathError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type Op = Record<string, unknown> & { op: string };
type Result = Record<string, unknown> & { ok: boolean; code?: string; message?: string };

interface RepoFilesOptions {
  /** The repo (or the folder the paths are relative to); it is opened as it is, everything below without links. */
  root: string;
  /** How the helper is started: the work (or quiet) service in a container, a plain spawn otherwise. */
  spawner?: Spawner;
  /** The helper: its full path in a container; on one machine `python3 -I -B <script>`. */
  command?: string;
  args?: readonly string[];
  /** Wraps every call, so that the runner's lock for its calls as work (git.ts) covers it. */
  wrap?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export class RepoFiles {
  readonly root: string;
  private readonly spawner: Spawner;
  private readonly command: string;
  private readonly args: readonly string[];
  private readonly wrap: <T>(fn: () => Promise<T>) => Promise<T>;

  constructor(opts: RepoFilesOptions) {
    this.root = opts.root;
    this.spawner = opts.spawner ?? plainSpawn;
    this.command = opts.command ?? pythonCommand();
    this.args = opts.command ? (opts.args ?? []) : ['-I', '-B', HELPER_SCRIPT];
    this.wrap = opts.wrap ?? ((fn) => fn());
  }

  /** A path inside the root, relative to it (an absolute one under the root is taken too). */
  rel(file: string): string {
    const relative = path.isAbsolute(file) ? path.relative(this.root, file) : file;
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new RepoPathError('EINVAL', `${file} is not inside ${this.root}`);
    return relative.split(path.sep).join('/');
  }

  /** Several operations in one start of the helper; each result as the helper gave it. */
  async batch(ops: readonly Op[]): Promise<Result[]> {
    if (ops.length === 0) return [];
    const input = JSON.stringify({ root: this.root, ops });
    const out = await this.wrap(() => this.spawnHelper(input));
    let parsed: { results?: Result[]; error?: string };
    try {
      parsed = JSON.parse(out) as typeof parsed;
    } catch {
      throw new RepoPathError('EIO', `the repo's helper gave no answer (${out.slice(0, 200)})`);
    }
    if (!parsed.results) throw new RepoPathError('EIO', parsed.error ?? 'the repo\'s helper failed');
    return parsed.results;
  }

  private async one(op: Op): Promise<Result> {
    const [result] = await this.batch([op]);
    if (!result) throw new RepoPathError('EIO', 'the repo\'s helper gave no result');
    if (!result.ok) throw new RepoPathError(result.code ?? 'EIO', result.message ?? `${op.op} failed`);
    return result;
  }

  private spawnHelper(input: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = this.spawner(this.command, this.args, { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let err = '';
      child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => (err = (err + chunk).slice(-4000)));
      child.on('error', reject);
      child.on('close', (code: number | null) => {
        const text = Buffer.concat(out).toString('utf8');
        if (code !== 0 && !text.trim()) reject(new RepoPathError('EIO', `the repo's helper failed (exit ${code}): ${err.trim().slice(0, 300)}`));
        else resolve(text);
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(input);
    });
  }

  async read(file: string, max?: number): Promise<ReadResult> {
    const r = await this.one({ op: 'read', path: this.rel(file), ...(max ? { max } : {}) });
    if (r.type === 'file') return { type: 'file', data: Buffer.from(String(r.data ?? ''), 'base64'), mode: Number(r.mode), uid: Number(r.uid), size: Number(r.size) };
    if (r.type === 'link') return { type: 'link', target: String(r.target ?? '') };
    return { type: (r.type as 'missing' | 'dir' | 'other') ?? 'other' } as ReadResult;
  }

  /** The file's content, or null when nothing (or no regular file) is there. */
  async readFile(file: string, max?: number): Promise<Buffer | null> {
    const r = await this.read(file, max).catch((error: unknown) => {
      if (error instanceof RepoPathError && (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELOOP')) return { type: 'missing' as const };
      throw error;
    });
    return r.type === 'file' ? r.data : null;
  }

  async stat(file: string): Promise<StatResult> {
    const r = await this.one({ op: 'stat', path: this.rel(file) });
    if (r.type === 'missing') return { type: 'missing' };
    return { type: r.type as EntryType, mode: Number(r.mode), uid: Number(r.uid), gid: Number(r.gid), size: Number(r.size), ...(typeof r.target === 'string' ? { target: r.target } : {}) };
  }

  async list(folder: string): Promise<Array<{ name: string; type: EntryType }>> {
    const at = folder === '.' || folder === '' || path.resolve(this.root, folder) === path.resolve(this.root) ? '.' : this.rel(folder);
    return ((await this.one({ op: 'list', path: at })).entries as Array<{ name: string; type: EntryType }>) ?? [];
  }

  async write(file: string, data: string | Buffer, mode = 0o664, dirMode?: number): Promise<void> {
    await this.one({ op: 'write', path: this.rel(file), data: Buffer.from(data).toString('base64'), mode, ...(dirMode !== undefined ? { dirMode } : {}) });
  }

  async remove(file: string, opts: { recursive?: boolean } = {}): Promise<void> {
    await this.one({ op: 'remove', path: this.rel(file), recursive: Boolean(opts.recursive) });
  }

  async mkdir(folder: string, mode = 0o2775): Promise<void> {
    await this.one({ op: 'mkdir', path: this.rel(folder), mode });
  }

  async symlink(file: string, target: string): Promise<void> {
    await this.one({ op: 'symlink', path: this.rel(file), target });
  }

  async chmod(file: string, mode: number): Promise<void> {
    await this.one({ op: 'chmod', path: this.rel(file), mode });
  }

  /** Moves `paths` into a new folder <into>/<name> (or <name>-2, ...) that the helper makes; returns that folder. */
  async stray(paths: readonly string[], into: string, name: string, folder?: string | null): Promise<{ folder: string; moved: string[]; failed: Array<{ path: string; code: string }> }> {
    const r = await this.one({ op: 'stray', paths: paths.map((p) => this.rel(p)), into: this.rel(into), name, ...(folder ? { folder } : {}) });
    return { folder: String(r.folder), moved: (r.moved as string[]) ?? [], failed: (r.failed as Array<{ path: string; code: string }>) ?? [] };
  }

  /** Copies the folder `from` (outside the repo) into `to`, leaving out the top-level names in `skipTop`. */
  async copyIn(from: string, to: string, opts: { skipTop?: readonly string[]; groupWritable?: boolean } = {}): Promise<void> {
    await this.one({ op: 'copyin', from, to: to === '.' || to === '' ? '.' : this.rel(to), skipTop: opts.skipTop ?? [], groupWritable: Boolean(opts.groupWritable) });
  }

  /**
   * Makes memory/ a folder of the helper's user (the runner) and `group`, mode 2770 (board_fs.keep_memory):
   * anything else by that name is moved aside, and the runner's folder that was renamed gets its name back.
   */
  async keepMemory(group: number): Promise<MemoryKept> {
    const r = await this.one({ op: 'memory', group });
    const name = (v: unknown) => (typeof v === 'string' ? v : null);
    return { aside: name(r.aside), restored: name(r.restored), made: r.made === true, mode: r.mode === true, others: Array.isArray(r.others) ? r.others.filter((o): o is string => typeof o === 'string') : [] };
  }
}

/** What putting memory/ right did: what it moved aside, the folder it gave the name back, whether it made a new one or set its group or mode. */
export interface MemoryKept {
  aside: string | null;
  restored: string | null;
  made: boolean;
  mode: boolean;
  /** Other folders of the runner's notes, left as they are when there were several. */
  others: string[];
}
