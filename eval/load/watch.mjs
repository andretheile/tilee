// Watches a hub from outside, the same for every server, in a thread of its own, so that a busy benchmark
// does not see its own lateness as the hub's. Once a second it says
//
// - how long the hub took for a question that needs nothing (`GET /api/health`, asked every 50 ms, whether
//   or not the one before is answered): what everybody waits when the hub is held up;
// - the memory and the processor time of its process and of the programs it started, and its open files,
//   from /proc. Only Linux has it: elsewhere they are null;
// - what the hub says of itself to monitoring programs (docs/running-a-server.md, "Metrics for Prometheus").

import fs from 'node:fs';
import http from 'node:http';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const ASK_EVERY_MS = 50;
/** Connections of its own: while one waits, the next still asks. */
const CONNECTIONS = 4;
/** A tick of the processor's time in /proc/<pid>/stat, and a page of memory (proc_pid_stat(5)). */
const TICK_MS = 10;
const PAGE_BYTES = 4096;

/**
 * @typedef {{ at: number, waits: number[], rss: number | null, cpuMs: number | null, openFiles: number | null, own: Record<string, number> | null }} Line
 *   `own` has the hub's numbers by their name with its labels, as they stand in its answer
 */

export class Watch {
  /** @param {{ pid: number, port: number, metricsPort: number }} hub */
  constructor(hub) {
    /** @type {Line[]} */
    this.lines = [];
    this.worker = new Worker(fileURLToPath(import.meta.url), { workerData: hub });
    this.worker.on('message', (line) => this.lines.push(line));
    this.worker.unref();
  }

  async stop() {
    await this.worker.terminate();
  }
}

/** The memory, the processor's time and the open files of the process and of those it started. */
export function processNow(pid) {
  const sum = { rss: 0, cpuMs: 0, openFiles: 0 };
  try {
    const started = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ').filter(Boolean);
    for (const one of [pid, ...started]) {
      // The fields after the name, which may hold spaces.
      const fields = fs.readFileSync(`/proc/${one}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ').map(Number);
      sum.cpuMs += (fields[11] + fields[12]) * TICK_MS;
      sum.rss += fields[21] * PAGE_BYTES;
      sum.openFiles += fs.readdirSync(`/proc/${one}/fd`).length;
    }
    return sum;
  } catch {
    return { rss: null, cpuMs: null, openFiles: null };
  }
}

/** The samples of an answer for Prometheus, by name and labels. */
export function readNumbers(text) {
  const numbers = {};
  for (const line of text.split('\n')) {
    const at = line.lastIndexOf(' ');
    if (at > 0 && !line.startsWith('#')) numbers[line.slice(0, at)] = Number(line.slice(at + 1));
  }
  return numbers;
}

function watch({ pid, port, metricsPort }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: CONNECTIONS });
  const ask = (at, path) =>
    new Promise((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port: at, path, agent }, (answer) => {
        const parts = [];
        answer.on('data', (part) => parts.push(part));
        answer.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
        answer.on('error', reject);
      });
      request.on('error', reject);
    });
  let waits = [];
  setInterval(() => {
    const asked = performance.now();
    // A hub that is not there, as while it starts again, is no hub that lets one wait.
    ask(port, '/api/health').then(() => waits.push(Math.round((performance.now() - asked) * 100) / 100), () => {});
  }, ASK_EVERY_MS);
  const say = async () => {
    const line = { at: Date.now(), waits, ...processNow(pid), own: null };
    waits = [];
    line.own = await ask(metricsPort, '/metrics').then(readNumbers, () => null);
    parentPort.postMessage(line);
  };
  void say();
  setInterval(say, 1000);
}

if (!isMainThread && workerData?.metricsPort) watch(workerData);
