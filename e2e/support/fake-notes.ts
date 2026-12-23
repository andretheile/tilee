// An assistant's notes in a fake workspace, for the browser tests: the files are kept in memory, and
// the runner's own code (runner/src/notes.ts) answers for them, so that the page is tested against
// what a real workspace says and not against a copy of it.

import { createLogger } from '../../runner/src/log.ts';
import { Notes } from '../../runner/src/notes.ts';
import type { RepoFiles } from '../../runner/src/repo-files.ts';
import { MARKS_FILE } from '../../rules/note-pages.ts';

type Op = { op: string; path: string };

export class FakeNotes {
  /** Every file by its path in the workspace, such as `memory/tiles/coach/emil.md`. */
  readonly files: Map<string, string>;
  /** While an assistant works, nothing of its notes is written. */
  working = false;
  readonly #notes: Notes;

  constructor(files: Record<string, string>, answer: (route: string, body: unknown) => Promise<unknown>) {
    this.files = new Map(Object.entries(files));
    const repo = {
      batch: async (ops: Op[]) => ops.map((op) => this.#run(op)),
      write: async (path: string, text: string) => void this.files.set(path, text),
      remove: async (path: string) => void this.#run({ op: 'remove', path }),
    };
    this.#notes = new Notes({
      files: repo as unknown as RepoFiles,
      betweenRuns: async (write) => (this.working ? 'working' : write()),
      today: () => new Date().toISOString().slice(0, 10),
      hub: { request: (_method, route, body) => answer(route, body) },
      log: createLogger(() => {}),
    });
  }

  takes(type: string): boolean {
    return Object.hasOwn(this.#notes.kinds, type);
  }

  async answer(trigger: { id: string; type: string }): Promise<void> {
    await this.#notes.trigger(trigger as Parameters<Notes['trigger']>[0]);
  }

  #run({ op, path }: Op): Record<string, unknown> & { ok: boolean } {
    const below = [...this.files.keys()].filter((file) => file.startsWith(`${path}/`)).sort();
    if (op === 'remove') {
      for (const file of [path, ...below]) this.files.delete(file);
      return { ok: true };
    }
    const rel = below.map((file) => file.slice(path.length + 1));
    if (op === 'list') {
      const names = [...new Set(rel.map((file) => file.split('/')[0]!))];
      return { ok: true, entries: names.map((name) => ({ name, type: rel.includes(name) ? 'file' : 'dir' })) };
    }
    const text = (file: string) => /\.(md|txt)$/.test(file);
    const marks = this.files.get(`${path}/${MARKS_FILE}`);
    return {
      ok: true,
      files: rel.filter(text).map((file) => ({ path: file, data: Buffer.from(this.files.get(`${path}/${file}`)!).toString('base64') })),
      left: rel.filter((file) => !text(file) && file !== MARKS_FILE).map((file) => ({ path: file, why: 'kind' })),
      more: 0,
      marks: marks === undefined ? null : Buffer.from(marks).toString('base64'),
    };
  }
}
