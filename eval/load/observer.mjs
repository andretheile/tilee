// Loaded into the hub's own process by the load benchmark (`node --import <this> hub/dist/main.js`),
// so that every stage gets the main loop's delay of that stage alone: the hub's own report
// (load.json) looks back over 10 minutes, longer than a stage. It changes nothing in the hub: it
// measures the same thing the hub measures, a timer due every 10 ms and how late it fires, and once
// a second appends one line to the file TILEE_LOAD_OBSERVE names: the second's latenesses, the
// process's memory and its processor time (all threads, the workers included), and the number of
// active resources Node lists for it (those that keep it running: a server, timers, requests).
// The web front, the program the hub starts, counts into the memory (`rss`) and the processor time;
// `front` is its share of the memory. Only Linux says it: elsewhere the numbers are the hub's process alone.
// A hub started with --expose-gc also gets, once a minute (every TILEE_LOAD_GC_SECONDS seconds when
// that is set), its heap right after a full collection (`heapAfterGc`), the measure of a leak that
// the heap's ups and downs between collections hide.

import fs from 'node:fs';
import { performance } from 'node:perf_hooks';

const file = process.env.TILEE_LOAD_OBSERVE;
const SAMPLE_MS = 10;
const GC_EVERY_LINES = Number(process.env.TILEE_LOAD_GC_SECONDS) || 60;

/** The programs the hub started: their resident bytes and their processor time in microseconds. */
function started() {
  const sum = { rss: 0, user: 0, system: 0 };
  try {
    for (const pid of fs.readFileSync(`/proc/self/task/${process.pid}/children`, 'utf8').split(' ').filter(Boolean)) {
      // The fields after the name, which may hold spaces (proc_pid_stat(5)); a tick is 10 ms, a page 4 KB.
      const fields = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ').map(Number);
      sum.user += fields[11] * 10_000;
      sum.system += fields[12] * 10_000;
      sum.rss += fields[21] * 4096;
    }
  } catch {
    // Not Linux, or it ended just now.
  }
  return sum;
}

if (file) {
  let samples = [];
  let expected = performance.now() + SAMPLE_MS;
  const tick = () => {
    const now = performance.now();
    samples.push(Math.round(Math.max(0, now - expected) * 100) / 100);
    expected = now + SAMPLE_MS;
    setTimeout(tick, SAMPLE_MS).unref();
  };
  setTimeout(tick, SAMPLE_MS).unref();
  let lines = 0;
  setInterval(() => {
    let heapAfterGc;
    if (typeof globalThis.gc === 'function' && ++lines % GC_EVERY_LINES === 0) {
      globalThis.gc();
      heapAfterGc = process.memoryUsage().heapUsed;
    }
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    const front = started();
    const handles = process.getActiveResourcesInfo().length;
    const line = { at: Date.now(), lag: samples, rss: memory.rss + front.rss, front: front.rss, heap: memory.heapUsed, external: memory.external, buffers: memory.arrayBuffers, cpuUser: cpu.user + front.user, cpuSystem: cpu.system + front.system, handles, heapAfterGc };
    samples = [];
    fs.appendFile(file, `${JSON.stringify(line)}\n`, () => {});
  }, 1000).unref();
}
