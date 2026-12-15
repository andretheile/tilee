// Loaded into the hub's own process by the load benchmark (`node --import <this> hub/dist/main.js`),
// so that every stage gets the main loop's delay of that stage alone: the hub's own report
// (load.json) looks back over 10 minutes, longer than a stage. It changes nothing in the hub: it
// measures the same thing the hub measures, a timer due every 10 ms and how late it fires, and once
// a second appends one line to the file TILEE_LOAD_OBSERVE names: the second's latenesses, the
// process's memory and its processor time (all threads, the workers included).

import fs from 'node:fs';
import { performance } from 'node:perf_hooks';

const file = process.env.TILEE_LOAD_OBSERVE;
const SAMPLE_MS = 10;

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
  setInterval(() => {
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    const line = { at: Date.now(), lag: samples, rss: memory.rss, heap: memory.heapUsed, external: memory.external, buffers: memory.arrayBuffers, cpuUser: cpu.user, cpuSystem: cpu.system };
    samples = [];
    fs.appendFile(file, `${JSON.stringify(line)}\n`, () => {});
  }, 1000).unref();
}
