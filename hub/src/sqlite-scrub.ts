// Another account's data file that a
// deletion changed (its name as the last writer went, DataStore.forgetWriter) is written anew without
// the freed space of its earlier rows, where the deleted name still stood, and its write-ahead log is
// emptied: `VACUUM` with `secure_delete` on, then `wal_checkpoint(TRUNCATE)`, both with a busy timeout
// of 0, so that a reader or a writer of another connection makes it `busy` (tried again later) instead
// of waiting.
//
// A VACUUM takes about half a second for 64 MB, which the hub's main loop must not wait for, so it runs
// in a thread of its own that opens only that file and ends with the answer. It is not one of the hub's
// workers (workers.ts): those hold no database handle, and a VACUUM is no task of a person's that the pool
// should weigh against theirs.
//
// A VACUUM holds the file's write lock for its whole length,
// and a write of the hub to that file waits for it on the main loop (205 MB: 1.3 seconds). So only a
// file of at most SCRUB_VACUUM_MAX_BYTES is written anew; a larger one has its log emptied only
// (`large: <bytes>`). Every connection to an account's data file has `secure_delete` on
// (store.ts), so that what a deletion's UPDATE frees is overwritten anyway.

import fs from 'node:fs';
import { Worker } from 'node:worker_threads';

/**
 * What a scrub came to: done, held by another connection (try again), the file is gone, its log emptied
 * but the file too large to be written anew (its bytes), or it failed.
 */
export type ScrubAnswer = 'done' | 'busy' | 'gone' | `large: ${number}` | `failed: ${string}`;

/**
 * The largest data file that is written anew (VACUUM). Measured with a write of the hub waiting meanwhile.
 */
export const SCRUB_VACUUM_MAX_BYTES = 8 * 1024 * 1024;

/** At most this long; then the thread is ended and the file left as it was (SQLite rolls the VACUUM back). */
const SCRUB_TIMEOUT_MS = 10 * 60_000;

/** The thread's code (CommonJS, given as text so that it runs the same from the sources and from dist). */
const SCRUB_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
let db = null;
let answer = 'done';
try {
  if (!fs.existsSync(workerData.file)) answer = 'gone';
  else {
    db = new DatabaseSync(workerData.file);
    db.exec('PRAGMA busy_timeout = 0');
    db.exec('PRAGMA secure_delete = ON');
    if (workerData.vacuum) db.exec('VACUUM');
    const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    answer = result.busy === 0 ? 'done' : 'busy';
  }
} catch (error) {
  const text = String((error && error.message) || error);
  answer = /locked|busy/i.test(text) ? 'busy' : 'failed: ' + text.slice(0, 200);
} finally {
  try {
    if (db) db.close();
  } catch {}
}
parentPort.postMessage(answer);
`;

/**
 * Scrubs one SQLite file in a thread of its own; `running` holds the thread while it runs, so that a
 * closing store can end it. A file larger than `maxBytes` has its log emptied only.
 */
export function scrubFile(file: string, running: Set<Worker>, maxBytes = SCRUB_VACUUM_MAX_BYTES): Promise<ScrubAnswer> {
  let bytes: number;
  try {
    // The file's size: what a VACUUM writes anew (the log holds newer copies of some of its pages).
    bytes = fs.statSync(file).size;
  } catch {
    return Promise.resolve('gone');
  }
  const vacuum = bytes <= maxBytes;
  return new Promise<ScrubAnswer>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(SCRUB_SOURCE, { eval: true, workerData: { file, vacuum }, execArgv: ['--disable-warning=ExperimentalWarning'], stdout: true, stderr: true });
    } catch (error) {
      resolve(`failed: ${(error as Error).message.slice(0, 200)}`);
      return;
    }
    running.add(worker);
    // Nothing of the thread's output is the hub's: it answers by its message.
    worker.stdout.resume();
    worker.stderr.resume();
    let answered = false;
    const end = (answer: ScrubAnswer) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      running.delete(worker);
      resolve(answer);
    };
    const timer = setTimeout(() => {
      end('failed: it took longer than 10 minutes');
      void worker.terminate();
    }, SCRUB_TIMEOUT_MS);
    timer.unref();
    worker.once('message', (answer: ScrubAnswer) => end(answer === 'done' && !vacuum ? `large: ${bytes}` : answer));
    worker.once('error', (error: Error) => end(`failed: ${String(error.message).slice(0, 200)}`));
    worker.once('exit', () => end('failed: the thread ended without an answer'));
  });
}
