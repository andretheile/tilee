// One table across result files: per label, the share of tasks passed per job (and how often the
// builder offered the library first), the median time of a run, and the tasks that failed (with how
// often). Files with the same label count together.

import fs from 'node:fs';
import path from 'node:path';

export const RESULT_FORMAT = 1;

/** Reads a result file; throws with the file's name when it is not one. */
export function readResult(file) {
  let result;
  try {
    result = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${path.basename(file)}: not JSON: ${error.message}`);
  }
  if (result?.format !== RESULT_FORMAT || typeof result.label !== 'string' || !Array.isArray(result.results)) {
    throw new Error(`${path.basename(file)}: not a result file of format ${RESULT_FORMAT}`);
  }
  return result;
}

function median(numbers) {
  if (numbers.length === 0) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const share = (passed, all) => (all === 0 ? '–' : `${passed}/${all} (${Math.round((100 * passed) / all)} %)`);
const seconds = (ms) => (ms === null ? '–' : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The rows of the table, one per label, in the order the labels first appear. */
export function summarize(results) {
  const byLabel = new Map();
  for (const result of results) {
    const row = byLabel.get(result.label) ?? { label: result.label, files: 0, dates: new Set(), agents: new Set(), models: new Set(), runs: [], notRun: 0 };
    row.files += 1;
    if (result.date) row.dates.add(result.date);
    if (result.agent) row.agents.add(result.agent);
    for (const r of result.results) {
      if (r.run?.model) row.models.add(r.run.model);
      // A task whose board could not be set up, a message the hub did not start, or a hub that went
      // away says nothing of the agent.
      if (r.notRun) row.notRun += 1;
      else row.runs.push(r);
    }
    byLabel.set(result.label, row);
  }
  return [...byLabel.values()].map((row) => {
    const job = (name) => row.runs.filter((r) => r.job === name);
    const failedCounts = new Map();
    for (const r of row.runs) if (!r.passed) failedCounts.set(r.task, (failedCounts.get(r.task) ?? 0) + 1);
    return {
      label: row.label,
      files: row.files,
      dates: [...row.dates].sort(),
      agents: [...row.agents],
      models: [...row.models],
      builder: { passed: job('builder').filter((r) => r.passed).length, all: job('builder').length, offered: job('builder').filter((r) => r.offered?.length > 0).length },
      assistant: { passed: job('assistant').filter((r) => r.passed).length, all: job('assistant').length },
      medianMs: median(row.runs.filter((r) => typeof r.ms === 'number').map((r) => r.ms)),
      notRun: row.notRun,
      failed: [...failedCounts].sort((a, b) => a[0].localeCompare(b[0])).map(([task, n]) => ({ task, n })),
    };
  });
}

/** The table as Markdown. */
export function renderTable(rows) {
  const lines = [
    '| Label | Agent, model | Builder | Assistant | Median time | Failed tasks |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    const who = [row.agents.join(', '), row.models.join(', ')].filter(Boolean).join(': ') || '–';
    let failed = row.failed.length === 0 ? 'none' : row.failed.map((f) => (f.n > 1 ? `${f.task} (${f.n}×)` : f.task)).join(', ');
    if (row.notRun > 0) failed += `; ${row.notRun} not run`;
    const builder = share(row.builder.passed, row.builder.all) + (row.builder.offered > 0 ? `, ${row.builder.offered}× gallery first` : '');
    lines.push(`| ${cell(row.label)} | ${cell(who)} | ${builder} | ${share(row.assistant.passed, row.assistant.all)} | ${seconds(row.medianMs)} | ${cell(failed)} |`);
  }
  return `${lines.join('\n')}\n`;
}

/** The whole of RESULTS.md: the table, and which files and days it was made from. */
export function resultsDocument(rows, files) {
  const sources = files.map((f) => `\`${path.basename(f)}\``).join(', ');
  return [
    '# Results',
    '',
    'Made by `node eval/bench.mjs table` from ' + (files.length > 0 ? sources : 'no result files') + '. A share is of task runs (each repetition counts; "gallery first" counts the builder runs that offered the library before building; runs that did not start, because the board could not be set up or the hub refused the message, are left out and counted as not run); the median time is of all runs of the label, from the message to the end of the run (both runs, where the builder offered the library first). A few repetitions are anecdotes, not measurements.',
    '',
    renderTable(rows),
  ].join('\n');
}
