// A program that a test runs beside itself: its lines, and its end.

import { execFile, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

/** Gathers the lines that a program writes, on its output and its errors. */
export function linesOf(child: ChildProcess): string[] {
  const lines: string[] = [];
  for (const stream of [child.stdout, child.stderr]) if (stream) createInterface({ input: stream }).on('line', (line) => lines.push(line));
  return lines;
}

export function endOf(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once('exit', (code) => resolve(code)));
}

/** What a program did not do. */
export class Failed extends Error {
  /** Somebody ended it. */
  readonly wasEnded: boolean;

  constructor(message: string, wasEnded: boolean) {
    super(message);
    this.wasEnded = wasEnded;
  }
}

/** Runs a program to its end; what it wrote. It fails with what the program said was wrong. */
export function run(program: string, args: readonly string[], options: { cwd?: string; env?: Record<string, string>; uid?: number; gid?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { maxBuffer: 64 * 1024 * 1024, ...options }, (error, out, wrong) => (error ? reject(new Failed(`${args.at(-1)}: ${wrong || error.message}`, error.signal === 'SIGKILL')) : resolve(out)));
  });
}
