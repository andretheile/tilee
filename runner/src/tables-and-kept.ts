// The runner's side of the tables an assistant may write (assistant-tables.ts) and of the kept
// originals (kept-files.ts), in one place, with the triggers the hub sends for them and the runner's
// own socket paths for bin/board.
//
// Triggers:
//   db-assistant-grants { id, version, grants }  the person's list, at every connection and after every
//                                              change; applied, and what holds reported with
//                                              PUT /api/workspace/assistant-grants
//   db-assistant-table  { id, table }          what the database says of a table, for the person's
//                                              question; answered on POST /api/workspace/assistant-answers/:id
//   kept-list   { id, offset, limit }          a page of the kept originals; answered on
//                                              POST /api/workspace/kept-answers/:id
//   kept-remove { id, refs }                   the person removes some ("<widget>/<name>"); answered on the same path
//   kept-verify { refs? }                      the person asks for the checksums again; answered at
//                                              once, done in the background
//
// Without a file space (no /files) there are no kept originals; without users (development, tests)
// the copy is read as the runner itself, by the same program.

import fs from 'node:fs';
import { AssistantTables } from './assistant-tables.ts';
import type { ScriptPlace } from './board-socket.ts';
import type { Database } from './db.ts';
import type { Exec } from './exec.ts';
import { IMAGE_GIT } from './exec.ts';
import type { TriggerResult } from './hub.ts';
import { IMAGE_KEEP, KEEP_SCRIPT, KeptFiles } from './kept-files.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import type { Allowance } from './usage.ts';

const ID = /^[A-Za-z0-9_-]{1,64}$/;

interface TablesAndKeptOptions {
  database: Database;
  allowance: Allowance | null;
  exec: Exec;
  filesDir: string | null;
  workspaceDir: string;
  hub: { request(method: string, route: string, body?: unknown, timeoutMs?: number): Promise<unknown> };
  log: Logger;
  python?: string;
}

export class TablesAndKept {
  /** Answered on paths of their own (the list: by the report of what holds). */
  static readonly OWN_ANSWER: readonly string[] = ['db-assistant-grants', 'db-assistant-table', 'kept-list', 'kept-remove'];
  /** Only reads or sets something for later: no reason to wake. */
  static readonly QUIET: readonly string[] = ['db-assistant-grants', 'db-assistant-table', 'kept-list'];
  /** A look, whoever asks it, is no reason to say no to `sleep`. */
  static readonly QUERIES: readonly string[] = ['db-assistant-table', 'kept-list'];
  static readonly TRIGGERS: ReadonlySet<string> = new Set(['db-assistant-grants', 'db-assistant-table', 'kept-list', 'kept-remove', 'kept-verify']);

  private readonly opts: TablesAndKeptOptions;
  readonly tables: AssistantTables;
  readonly kept: KeptFiles | null;

  constructor(opts: TablesAndKeptOptions) {
    this.opts = opts;
    const allowance = opts.allowance;
    this.tables = new AssistantTables({ database: opts.database, hub: opts.hub, over: () => allowance?.current.over ?? false, log: opts.log });
    allowance?.onChange(() => this.tables.usageChanged());
    const inImage = opts.exec.git === IMAGE_GIT;
    const python = opts.python ?? process.env.BOARD_PYTHON ?? (fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3');
    this.kept = opts.filesDir
      ? new KeptFiles({
          filesDir: opts.filesDir,
          workspaceDir: opts.workspaceDir,
          python,
          spawner: (user) => opts.exec.spawner(user),
          readCommand: inImage ? IMAGE_KEEP : KEEP_SCRIPT,
          allowance: allowance ? { left: () => allowance.left(), added: (bytes) => allowance.added(bytes), touch: () => allowance.touch(), refusal: () => allowance.refusal() } : null,
          // In the image the folder of kept originals is a mount of its own (scripts/add-workspace makes it).
          mounted: inImage,
          log: opts.log,
        })
      : null;
  }

  start(): void {
    void this.kept?.tidy().catch((error) => this.opts.log.warn('kept.tidy-failed', { error: errorText(error) }));
  }

  /** The runner's socket paths for bin/board. */
  socket(): {
    fileKeep?: (caller: ScriptPlace, sourcePath: string, name: string | undefined, signal: AbortSignal) => Promise<{ status: number; body: unknown }>;
    fileKept?: (offset: number, limit: number) => Promise<{ status: number; body: unknown }>;
  } {
    const kept = this.kept;
    if (!kept) return {};
    return {
      // A project's script or job keeps what its own user reads, never as script or job.
      fileKeep: (caller, sourcePath, name, signal) => kept.keep(caller.as ?? (caller.kind === 'job' ? 'job' : 'script'), caller.widget, sourcePath, name, signal),
      fileKept: (offset, limit) => kept.look(offset, limit),
    };
  }

  async trigger(trigger: { id: string; type: string } & Record<string, unknown>): Promise<TriggerResult> {
    switch (trigger.type) {
      case 'db-assistant-grants':
        return this.tables.received(trigger);
      case 'db-assistant-table':
        return this.tables.describe(trigger);
      case 'kept-list': {
        if (!ID.test(trigger.id)) return { ok: false, message: 'a trigger needs a valid "id"' };
        const offset = Number(trigger.offset ?? 0);
        const limit = Number(trigger.limit ?? 50);
        const body = !this.kept
          ? { error: { code: 'no_file_space', message: 'this workspace has no file space (/files)' } }
          : !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200
            ? { error: { code: 'invalid', message: 'offset is a whole number, limit 1 to 200' } }
            : await this.kept.list(offset, limit);
        return this.answer('kept-answers', trigger.id, body);
      }
      case 'kept-remove': {
        if (!ID.test(trigger.id)) return { ok: false, message: 'a trigger needs a valid "id"' };
        const body = this.kept ? await this.kept.remove(trigger.refs as string[]) : { error: { code: 'no_file_space', message: 'this workspace has no file space (/files)' } };
        return this.answer('kept-answers', trigger.id, body);
      }
      case 'kept-verify': {
        if (!this.kept) return { ok: false, message: 'this workspace has no file space (/files)' };
        const refs = trigger.refs === undefined || trigger.refs === null ? null : (trigger.refs as string[]);
        return this.kept.verify(refs);
      }
      default:
        return { ok: false, message: `unknown trigger type "${trigger.type}"` };
    }
  }

  private async answer(path: string, id: string, body: Record<string, unknown>): Promise<TriggerResult> {
    try {
      await this.opts.hub.request('POST', `/api/workspace/${path}/${encodeURIComponent(id)}`, body);
    } catch (error) {
      this.opts.log.warn('kept.answer-failed', { error: errorText(error) });
    }
    return { ok: !('error' in body), message: '' };
  }
}
