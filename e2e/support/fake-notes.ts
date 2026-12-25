// An assistant's notes in a fake workspace, for the browser tests and the hub's: the files are kept in memory, and the
// workspace's own code answers for them (crates/workspace/src/memory/owner.rs, through crates/trial/src/question.rs), so
// that the page is tested against what a real workspace says and not against a copy of it.

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { built } from '../api/support/trial.ts';

const KINDS = ['notes-list', 'notes-page', 'notes-entries', 'notes-change'];

export class FakeNotes {
  /** Every file by its path in the workspace, such as `memory/tiles/coach/emil.md`. */
  readonly files: Map<string, string>;
  /** While an assistant works, nothing of its notes is written. */
  working = false;
  readonly #tell: (route: string, body: unknown) => Promise<unknown>;
  #answers: { program: ChildProcess; lines: Interface } | null = null;
  /** The question before, as each finds the files as that one left them. */
  #before: Promise<unknown> = Promise.resolve();

  constructor(files: Record<string, string>, tell: (route: string, body: unknown) => Promise<unknown>) {
    this.files = new Map(Object.entries(files));
    this.#tell = tell;
  }

  takes(type: string): boolean {
    return KINDS.includes(type);
  }

  async answer(trigger: { id: string; type: string }): Promise<void> {
    const answered = this.#before.then(() => this.#ask(trigger));
    this.#before = answered.catch(() => {});
    await this.#tell(`/api/workspace/notes-answers/${encodeURIComponent(trigger.id)}`, await answered);
  }

  async #ask(asked: { type: string }): Promise<unknown> {
    const { program, lines } = (this.#answers ??= this.#start());
    const line = new Promise<string>((resolve, reject) => {
      const over = () => reject(new Error('tilee-trial has ended'));
      lines.once('close', over);
      lines.once('line', (text) => {
        lines.off('close', over);
        resolve(text);
      });
    });
    const question = { files: Object.fromEntries(this.files), isWorking: this.working, asked, today: new Date().toISOString().slice(0, 10) };
    program.stdin!.write(`${JSON.stringify({ notes: question })}\n`);
    const { answer, files } = JSON.parse(await line) as { answer: unknown; files: Record<string, string> };
    this.files.clear();
    for (const [path, text] of Object.entries(files)) this.files.set(path, text);
    return answer;
  }

  /** It remembers what a change took away, so one program answers all of them. It ends with this process. */
  #start(): { program: ChildProcess; lines: Interface } {
    const program = spawn(built('tilee-trial'), { stdio: ['pipe', 'pipe', 'inherit'] });
    program.unref();
    for (const pipe of [program.stdin!, program.stdout!]) (pipe as unknown as { unref(): void }).unref();
    return { program, lines: createInterface({ input: program.stdout! }) };
  }
}
