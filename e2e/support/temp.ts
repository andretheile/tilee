// What a worker's tests leave behind when one fails, or runs out of time before its own clean-up:
// the hubs it started and its temporary folders. At the worker's end (browser.ts) what is still
// there is stopped and removed; what a test cleaned up itself is taken off the list.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const leftovers = new Set<() => unknown>();

/** `undo` runs at the worker's end unless the function returned is called first. */
export function untilWorkerEnd(undo: () => unknown): () => void {
  leftovers.add(undo);
  return () => leftovers.delete(undo);
}

/** A new temporary folder, removed at the worker's end at the latest. */
export function tempFolder(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  untilWorkerEnd(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Undoes what is left, the latest first: a hub stops before its folder goes. */
export async function workerEnd(): Promise<void> {
  for (const undo of [...leftovers].reverse()) {
    leftovers.delete(undo);
    await undo();
  }
}
