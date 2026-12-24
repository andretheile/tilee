// The stress scenarios' table across result files: per run and scenario, passed or the verdicts that
// failed, in words, and the scenario's few key numbers.

import fs from 'node:fs';
import path from 'node:path';
import { STRESS_FORMAT } from './run.mjs';
import { SCENARIOS } from './scenarios/index.mjs';

/** Reads a result file; throws with the file's name when it is not one. */
export function readStressResult(file) {
  let result;
  try {
    result = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${path.basename(file)}: not JSON: ${error.message}`);
  }
  if (result?.format !== STRESS_FORMAT || typeof result.label !== 'string' || !Array.isArray(result.scenarios)) {
    throw new Error(`${path.basename(file)}: not a stress result of format ${STRESS_FORMAT}`);
  }
  return result;
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** A scenario's outcome in words: passed, the verdicts that failed, or the error it ended with. */
export function outcomeOf(entry) {
  if (entry.error) return `did not finish: ${entry.error.split('\n')[0]}`;
  if (entry.passed) return 'passed';
  const failed = entry.verdicts.filter((v) => !v.ok).map((v) => `${v.what} (measured ${JSON.stringify(v.measured)})`);
  return failed.length > 0 ? `failed: ${failed.join('; ')}` : 'no verdicts';
}

/** The key numbers of a scenario, as its module words them. */
export function keyOf(entry) {
  const scenario = SCENARIOS.find((s) => s.name === entry.name);
  try {
    return scenario?.key?.(entry) ?? '';
  } catch {
    return '';
  }
}

/** The table as Markdown: the runs, then one row per run and scenario. */
export function renderStressTable(results) {
  const lines = ['| Run | Server | Machine | Accounts, runners, pages | Commit |', '| --- | --- | --- | --- | --- |'];
  for (const r of results) {
    const m = r.machine;
    const machine = `${m.cpu}, ${m.cores} cores, ${Math.round(m.memoryBytes / 2 ** 30)} GB, ${m.os}, Node ${m.node}`;
    lines.push(`| ${cell(r.label)} | ${r.server} | ${cell(machine)} | ${r.options.accounts}, ${r.options.runners}, ${r.options.pages} | ${(r.commit?.sha ?? '–').slice(0, 8)}${r.commit?.hubChanged ? ' (hub changed)' : ''} |`);
  }
  lines.push('', '| Run | Scenario | Outcome | Key numbers | Seconds |', '| --- | --- | --- | --- | --- |');
  for (const r of results) for (const entry of r.scenarios) lines.push(`| ${cell(r.label)} | ${entry.name} | ${cell(outcomeOf(entry))} | ${cell(keyOf(entry))} | ${entry.seconds ?? '–'} |`);
  return `${lines.join('\n')}\n`;
}

/** The whole of STRESS.md. */
export function stressDocument(results, files) {
  const sources = files.map((f) => `\`${path.basename(f)}\``).join(', ');
  return [
    '# The hub under stress',
    '',
    `Made by \`node eval/stress.mjs table\` from ${files.length > 0 ? sources : 'no result files'}. Each scenario ran in a hub of its own, started from its own copy of the run's seeded accounts, on one machine (eval/README.md, "The hub under stress"). A scenario passed when every verdict held; the verdicts' bounds are named in each scenario's file. Times compare only between runs on the same machine.`,
    '',
    renderStressTable(results),
  ].join('\n');
}
