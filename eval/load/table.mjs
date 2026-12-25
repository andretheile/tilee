// The load benchmark's tables across result files: per run its machine, seeding and start, one row
// per stage (how long the hub let others wait, its memory and processor, the requests and their failures),
// where the ramp gave way, and the requests per kind of the active stage.

import fs from 'node:fs';
import path from 'node:path';
import { RESULT_FORMAT } from './run.mjs';

/** Reads a result file; throws with the file's name when it is not one. */
export function readLoadResult(file) {
  let result;
  try {
    result = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${path.basename(file)}: not JSON: ${error.message}`);
  }
  if (result?.format !== RESULT_FORMAT || typeof result.label !== 'string' || !Array.isArray(result.stages)) {
    throw new Error(`${path.basename(file)}: not a load result of format ${RESULT_FORMAT}`);
  }
  return result;
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const mb = (bytes) => (typeof bytes === 'number' ? `${Math.round(bytes / 1e6)}` : '–');
const ms = (n) => (typeof n === 'number' ? `${n < 10 ? n.toFixed(1) : Math.round(n)}` : '–');
const median = (list) => {
  if (!list?.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** The failures of a stage, by status and code, over every kind. */
function failuresOf(stage) {
  const all = new Map();
  for (const kind of Object.values(stage.requests ?? {})) for (const [failure, n] of Object.entries(kind.failures ?? {})) all.set(failure, (all.get(failure) ?? 0) + n);
  return [...all].sort((a, b) => b[1] - a[1]).map(([failure, n]) => `${n}× ${failure}`).join(', ');
}

/** The request to the hub with the longest 99th of 100 in a stage (a chat run, a wake and a provisioner's job last by design). */
function slowest(stage) {
  let worst = null;
  for (const [kind, k] of Object.entries(stage.requests ?? {})) {
    if (!/^(page|runner)\./.test(kind) || k.p99 === null) continue;
    if (worst === null || k.p99 > worst[1]) worst = [kind, k.p99];
  }
  return worst ? `${worst[0]} ${ms(worst[1])} ms` : '–';
}

function stageRow(result, stage) {
  const wait = stage.wait ? `${ms(stage.wait.median)} / ${ms(stage.wait.p99)} / ${ms(stage.wait.max)}` : '–';
  const memory = stage.memory ? `${mb(stage.memory.rssStart)} → ${mb(stage.memory.rssEnd)} (${mb(stage.memory.rssMax)})` : '–';
  const rate = stage.seconds ? (stage.totals.count / stage.seconds).toFixed(1) : '–';
  const failed = stage.totals.failed ? `${stage.totals.failed} (${failuresOf(stage)})` : '0';
  return `| ${cell(result.label)} | ${cell(stage.name)} | ${wait} | ${memory} | ${stage.cpu ?? '–'} | ${perRequest(stage) ?? '–'} | ${stage.totals.count} (${rate}/s) | ${cell(failed)} | ${cell(slowest(stage))} |`;
}

/** The processor's time a request cost the hub, in milliseconds of one core, with all else it did in the stage; null for a stage of few. */
function perRequest(stage) {
  if (!stage?.cpu || stage.totals.count < 100) return null;
  return Math.round((stage.cpu * stage.seconds * 1e5) / stage.totals.count) / 100;
}

/** The table as Markdown: the runs, then one row per stage. */
export function renderLoadTable(results) {
  const lines = [];
  lines.push('| Run | Machine | Accounts, runners, pages | Seeding | Start (median of 3) | Ramp gave way |', '| --- | --- | --- | --- | --- | --- |');
  for (const r of results) {
    const m = r.machine;
    const machine = `${m.cpu}, ${m.cores} cores, ${Math.round(m.memoryBytes / 2 ** 30)} GB, ${m.os}, Node ${m.node}`;
    const seeding = r.seeding ? `${((r.seeding.peopleMs + r.seeding.boardsMs) / 1000).toFixed(0)} s, data ${mb(r.seeding.dataFolderBytes)} MB (hub.sqlite ${mb(r.seeding.hubSqliteBytes)} MB)` : '–';
    const start = r.start?.accounts ? `${ms(median(r.start.accounts.ms))} ms (10 accounts: ${ms(median(r.start.small?.ms))} ms)` : '–';
    const ramp = r.ramp ? (r.ramp.gaveWay ? `×${r.ramp.gaveWay.factor}: ${r.ramp.gaveWay.why.join('; ')}` : `held to ×${r.ramp.ceiling}`) : '–';
    lines.push(`| ${cell(r.label)} | ${cell(machine)} | ${r.options.accounts}, ${r.options.runners}, ${r.options.pages} | ${cell(seeding)} | ${cell(start)} | ${cell(ramp)} |`);
  }
  lines.push('', '| Run | Stage | Wait ms: median / 99th / longest | Memory MB: start → end (most) | Processor (cores) | Processor ms a request | Requests | Failed | Slowest kind (99th) |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results) for (const stage of r.stages) lines.push(stageRow(r, stage));
  return `${lines.join('\n')}\n`;
}

/** The requests per kind of one stage, as Markdown. */
export function renderKinds(stage) {
  const lines = ['| Kind | Count | Median ms | 95th | 99th | Longest | Failures |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const [kind, k] of Object.entries(stage.requests ?? {})) {
    const failures = Object.entries(k.failures ?? {}).map(([f, n]) => `${n}× ${f}`).join(', ') || '–';
    lines.push(`| ${kind} | ${k.count} | ${ms(k.median)} | ${ms(k.p95)} | ${ms(k.p99)} | ${ms(k.max)} | ${cell(failures)} |`);
  }
  return `${lines.join('\n')}\n`;
}

/** The whole of LOAD.md. */
export function loadDocument(results, files) {
  const sources = files.map((f) => `\`${path.basename(f)}\``).join(', ');
  const parts = [
    '# The hub under load',
    '',
    `Made by \`node eval/load.mjs table\` from ${files.length > 0 ? sources : 'no result files'}. Each run started a hub of its own on one machine, seeded it with made-up accounts and went through the stages in order (eval/README.md, "The hub under load"). The wait is how long the hub took for a question that needs nothing, asked every 50 ms; its memory and its processor's time are those of its process and of the programs it started, and the processor column says how many cores that was on average. Numbers compare only between runs on the same machine.`,
    '',
    renderLoadTable(results),
  ];
  for (const r of results) {
    const active = r.stages.find((s) => s.name === 'active');
    if (!active) continue;
    parts.push(`## ${r.label}: requests of the active stage`, '', renderKinds(active));
  }
  return parts.join('\n');
}
