// One table across result files: per label, the share of tasks passed per job and per level (and
// how often the builder offered the library first, and looked at its tile), what a person could not read or
// reach on the builder's tiles, the median time of a run and to the first words of an answer, and the tasks
// that failed (with how often). Files with the same label count together. Tasks whose answer has to be looked
// for in the web have a share of their own, as what a search finds changes from day to day.
// A result written before tasks had levels takes each task's level from its task file.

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

const levelShares = (runs) => {
  const levels = [...new Set(runs.map((r) => r.level ?? '?'))].sort();
  return levels.map((level) => {
    const of = runs.filter((r) => (r.level ?? '?') === level);
    return { level, passed: of.filter((r) => r.passed).length, all: of.length };
  });
};

/**
 * The rows of the table, one per label, in the order the labels first appear. `levels` gives a
 * task's level by its id, for results that do not name it.
 */
export function summarize(results, levels = {}) {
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
      else row.runs.push({ ...r, level: r.level ?? levels[r.task] });
    }
    byLabel.set(result.label, row);
  }
  return [...byLabel.values()].map((row) => {
    const searches = (r) => r.needs?.includes('search') ?? false;
    const job = (name) => row.runs.filter((r) => r.job === name && !searches(r));
    const searched = row.runs.filter(searches);
    const failedCounts = new Map();
    for (const r of row.runs) if (!r.passed) failedCounts.set(r.task, (failedCounts.get(r.task) ?? 0) + 1);
    return {
      label: row.label,
      files: row.files,
      dates: [...row.dates].sort(),
      agents: [...row.agents],
      models: [...row.models],
      builder: { passed: job('builder').filter((r) => r.passed).length, all: job('builder').length, offered: job('builder').filter((r) => r.offered?.length > 0).length, looked: job('builder').filter((r) => r.run?.looks > 0).length, levels: levelShares(job('builder')) },
      assistant: { passed: job('assistant').filter((r) => r.passed).length, all: job('assistant').length, levels: levelShares(job('assistant')) },
      search: { passed: searched.filter((r) => r.passed).length, all: searched.length },
      faults: job('builder').flatMap((r) => (r.look?.faults ? [r.look.faults.length] : [])),
      medianMs: median(row.runs.filter((r) => typeof r.ms === 'number').map((r) => r.ms)),
      medianFirstWordsMs: median(row.runs.filter((r) => typeof r.firstWordsMs === 'number').map((r) => r.firstWordsMs)),
      notRun: row.notRun,
      failed: [...failedCounts].sort((a, b) => a[0].localeCompare(b[0])).map(([task, n]) => ({ task, n })),
    };
  });
}

/** The shares per level, as "; L1 9/9, L3 4/9". */
const byLevel = (levels) => (levels.length === 0 ? '' : `; ${levels.map((l) => `L${l.level} ${l.passed}/${l.all}`).join(', ')}`);

/** The table as Markdown. */
export function renderTable(rows) {
  const lines = [
    '| Label | Agent, model | Builder | Faults | Assistant | Web search | Median time | First words | Failed tasks |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    const who = [row.agents.join(', '), row.models.join(', ')].filter(Boolean).join(': ') || '–';
    let failed = row.failed.length === 0 ? 'none' : row.failed.map((f) => (f.n > 1 ? `${f.task} (${f.n}×)` : f.task)).join(', ');
    if (row.notRun > 0) failed += `; ${row.notRun} not run`;
    const builder = share(row.builder.passed, row.builder.all) + byLevel(row.builder.levels) + (row.builder.offered > 0 ? `, ${row.builder.offered}× gallery first` : '') + (row.builder.looked > 0 ? `, ${row.builder.looked}× looked` : '');
    const faults = row.faults.length === 0 ? '–' : `${(row.faults.reduce((all, n) => all + n, 0) / row.faults.length).toFixed(1)} a tile, ${row.faults.filter((n) => n === 0).length}/${row.faults.length} without`;
    const assistant = share(row.assistant.passed, row.assistant.all) + byLevel(row.assistant.levels);
    lines.push(`| ${cell(row.label)} | ${cell(who)} | ${builder} | ${faults} | ${assistant} | ${share(row.search.passed, row.search.all)} | ${seconds(row.medianMs)} | ${seconds(row.medianFirstWordsMs)} | ${cell(failed)} |`);
  }
  return `${lines.join('\n')}\n`;
}

/** The whole of RESULTS.md: the table, and which files and days it was made from. */
export function resultsDocument(rows, files) {
  const sources = files.map((f) => `\`${path.basename(f)}\``).join(', ');
  return [
    '# Results',
    '',
    'Made by `node eval/bench.mjs table` from ' + (files.length > 0 ? sources : 'no result files') + '. A share is of task runs (each repetition counts; "L1 9/9" is the share of the tasks of level 1, "L2" and "L3" of the harder ones; "gallery first" counts the builder runs that offered the library before building, "looked" those that asked for a look at a tile with `bin/board see`; the faults are what a person could not read or reach on a tile that was looked at with `--look`, on a phone and on a computer, in light and dark; runs that did not start, because the board could not be set up, a task that needs the internet found none, or the hub refused the message, and runs that the benchmark itself made fail, are left out and counted as not run); "web search" is the share of the tasks whose answer has to be looked for in the web, which are in neither of the other two, as what a search finds changes from day to day; the median time is of all runs of the label, from the message to the end of the run (both runs, where the builder offered the library first; every message, where a task sends several); "first words" is the median time from the (first) message to the first words of its answer, of the runs that answered. A few repetitions are anecdotes, not measurements.',
    '',
    renderTable(rows),
  ].join('\n');
}
