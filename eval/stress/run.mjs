// One run of the stress scenarios (eval/README.md, "The hub under stress"): the accounts are seeded
// once, as the load benchmark seeds them; then every scenario gets its own copy of that data folder
// and its own hub process, so that one scenario's damage never reaches the next. Everything a run
// started is ended by its process id, and its temporary folder removed, also when it fails or is
// interrupted.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commit, machine, seed } from '../load/run.mjs';
import { World } from './world.mjs';

export const STRESS_FORMAT = 1;

/**
 * @param {object} options the command's options
 * @param {{ name: string, run: (world: World, options: object) => Promise<object> }[]} scenarios in order
 * @param {(line: string) => void} log
 */
export async function runStress(options, scenarios, log) {
  const startedAt = new Date().toISOString();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-stress-'));
  const result = {
    format: STRESS_FORMAT,
    label: options.label,
    date: startedAt.slice(0, 10),
    startedAt,
    endedAt: null,
    commit: commit(),
    machine: machine(),
    options: { ...options },
    seeding: null,
    scenarios: [],
  };
  let world = null;
  const onSignal = () => {
    log('Interrupted: ending the hub and removing the temporary folder …');
    void Promise.resolve(world?.end())
      .catch(() => {})
      .finally(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        process.exit(130);
      });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    log(`Seeding ${options.accounts} accounts …`);
    const seedDir = path.join(dir, 'seed');
    fs.mkdirSync(seedDir);
    const seeded = await seed(seedDir, options.accounts, options.tiles, options.runners, log);
    result.seeding = seeded.seeding;
    // The seeding's own hub log and observer file stay out of the scenarios' copies.
    for (const scenario of scenarios) {
      const scenarioDir = path.join(dir, scenario.name);
      fs.mkdirSync(scenarioDir);
      log('');
      log(`Scenario ${scenario.name}: ${scenario.summary}`);
      const started = performance.now();
      const entry = { name: scenario.name, passed: false, seconds: null, verdicts: [], numbers: {}, stages: [], notes: [], error: null };
      world = new World({ dir: scenarioDir, seed: seeded, options, log });
      try {
        const outcome = await scenario.run(world, options);
        Object.assign(entry, outcome);
        entry.passed = entry.verdicts.length > 0 && entry.verdicts.every((v) => v.ok);
      } catch (error) {
        entry.error = String(error?.stack ?? error).split('\n').slice(0, 6).join('\n').replaceAll(dir, '<tmp>').replaceAll(os.homedir(), '~');
        log(`  failed: ${error?.message ?? error}`);
      } finally {
        await world.end().catch((error) => log(`  ending it: ${error.message}`));
        world = null;
        fs.rmSync(scenarioDir, { recursive: true, force: true });
      }
      entry.seconds = Math.round((performance.now() - started) / 1000);
      for (const v of entry.verdicts) log(`  ${v.ok ? 'holds ' : 'FAILS '} ${v.what} (measured ${JSON.stringify(v.measured)}, bound ${JSON.stringify(v.bound)})`);
      for (const note of entry.notes) log(`  note: ${note}`);
      log(`  ${entry.passed ? 'passed' : 'did not pass'} in ${entry.seconds} s`);
      result.scenarios.push(entry);
    }
    result.endedAt = new Date().toISOString();
    return result;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await world?.end().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
