#!/usr/bin/env node
// The stress scenarios' command (eval/README.md, "The hub under stress"):
//
//   node eval/stress.mjs list                       the scenarios, and how long each takes at the defaults
//   node eval/stress.mjs run [--server new|old] [--scenario <name>]... [--accounts <n>] [--runners <n>] [--pages <n>]
//                            [--seconds <s>] [--minutes <m>] [--label <label>] [--out <folder>]
//                            [--rate <actions>] [--run-seconds <s>] [--tiles <n>]
//   node eval/stress.mjs table [<result file>...] [--out <file>]   prints the table and writes eval/STRESS.md
//
// Like the load benchmark, it starts a hub of its own for every scenario, on 127.0.0.1, with a data
// folder in the temporary folder, and ends and removes both afterwards. It takes no address of
// another hub. It exits 0 when every scenario passed, 1 when a verdict failed, 2 on wrong usage.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { SERVERS, missing } from './load/hub-process.mjs';
import { runStress } from './stress/run.mjs';
import { ONLY_WHEN_NAMED, SCENARIOS } from './stress/scenarios/index.mjs';
import { readStressResult, renderStressTable, stressDocument } from './stress/table.mjs';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.join(EVAL_DIR, 'stress', 'results');

/** The sizes of the load benchmark, and its pace of activity. */
const DEFAULTS = { accounts: 1000, runners: 100, pages: 100, seconds: 60, minutes: 30, tiles: 4, rate: 0.1, runSeconds: 12 };

function usage(message) {
  if (message) console.error(`stress: ${message}\n`);
  console.error(`Usage:
  node eval/stress.mjs list
  node eval/stress.mjs run [--server new|old] [--scenario <name>]... [--accounts <n>] [--runners <n>] [--pages <n>]
                           [--seconds <s>] [--minutes <m>] [--label <label>] [--out <folder>]
                           [--rate <actions>] [--run-seconds <s>] [--tiles <n>]
  node eval/stress.mjs table [<result file>...] [--out <file>]

Scenarios: ${SCENARIOS.map((s) => s.name).join(', ')} (${[...ONLY_WHEN_NAMED].join(', ')} only when named).
It starts a hub of its own for every scenario on 127.0.0.1 and removes it afterwards; it never loads
another hub. --server says which: new is the one in Rust (target/release/tilee-hub), old the one in
TypeScript (hub/dist).`);
  process.exit(2);
}

function count(values, name, fallback, min, max) {
  const raw = values[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) usage(`--${name} is a number from ${min} to ${max}`);
  return n;
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'run';
}

/** A file name of its own in `dir`: <date>-<label>.json, with -2, -3 … when that is taken. */
function resultFile(dir, date, label) {
  const base = `${date}-${slug(label)}`;
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${base}${n > 1 ? `-${n}` : ''}.json`);
    if (!fs.existsSync(file)) return file;
  }
}

function optionsOf(values) {
  const accounts = Math.round(count(values, 'accounts', DEFAULTS.accounts, 10, 100_000));
  return {
    accounts,
    runners: Math.round(count(values, 'runners', DEFAULTS.runners, 1, accounts)),
    pages: Math.round(count(values, 'pages', DEFAULTS.pages, 1, accounts)),
    seconds: count(values, 'seconds', DEFAULTS.seconds, 1, 3600),
    minutes: count(values, 'minutes', DEFAULTS.minutes, 1, 24 * 60),
    tiles: Math.round(count(values, 'tiles', DEFAULTS.tiles, 1, 12)),
    rate: count(values, 'rate', DEFAULTS.rate, 0.001, 100),
    runMs: count(values, 'run-seconds', DEFAULTS.runSeconds, 0.1, 600) * 1000,
  };
}

function list() {
  const o = optionsOf({});
  for (const s of SCENARIOS) {
    const minutes = s.minutes(o);
    const when = ONLY_WHEN_NAMED.has(s.name) ? ' (only when named)' : '';
    console.log(`${s.name.padEnd(13)} ~${minutes < 10 ? minutes.toFixed(1) : Math.round(minutes)} min${when}  ${s.summary}`);
  }
  console.log(`\nAt the defaults: ${o.accounts} accounts, ${o.runners} runners, ${o.pages} pages, ${o.seconds} s a stage, soak ${o.minutes} min; seeding the accounts comes first.`);
}

async function run(values) {
  const server = values.server ?? 'new';
  if (!SERVERS.includes(server)) usage(`--server is ${SERVERS.join(' or ')}`);
  const build = missing(server);
  if (build) usage(`that server is not built: ${build}`);
  const names = values.scenario ?? [];
  const unknown = names.filter((n) => !SCENARIOS.some((s) => s.name === n));
  if (unknown.length > 0) usage(`no scenario ${unknown.join(', ')}; the scenarios are ${SCENARIOS.map((s) => s.name).join(', ')}`);
  const scenarios = names.length > 0 ? SCENARIOS.filter((s) => names.includes(s.name)) : SCENARIOS.filter((s) => !ONLY_WHEN_NAMED.has(s.name));
  const options = { server, ...optionsOf(values), label: values.label ?? `${server}, ${optionsOf(values).accounts} accounts`, scenarios: scenarios.map((s) => s.name) };
  const log = (line) => console.log(line);
  log(`A hub of its own for each scenario, on 127.0.0.1: ${options.accounts} accounts, ${options.runners} runners, ${options.pages} pages, ${options.seconds} s a stage.`);
  const result = await runStress(options, scenarios, log);
  const out = values.out ?? RESULTS_DIR;
  fs.mkdirSync(out, { recursive: true });
  const file = resultFile(out, result.date, options.label);
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  log('');
  log(renderStressTable([result]));
  log(`Written: ${path.relative(process.cwd(), file)}`);
  return result.scenarios.every((s) => s.passed) ? 0 : 1;
}

function table(values, files) {
  const list = files.length > 0 ? files : fs.existsSync(RESULTS_DIR) ? fs.readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(RESULTS_DIR, f)) : [];
  const results = list.map(readStressResult);
  process.stdout.write(renderStressTable(results));
  const out = values.out ?? path.join(EVAL_DIR, 'STRESS.md');
  fs.writeFileSync(out, stressDocument(results, list));
  console.log(`\nWritten: ${path.relative(process.cwd(), out)}`);
}

const options = {
  scenario: { type: 'string', multiple: true },
  accounts: { type: 'string' },
  runners: { type: 'string' },
  pages: { type: 'string' },
  seconds: { type: 'string' },
  minutes: { type: 'string' },
  tiles: { type: 'string' },
  rate: { type: 'string' },
  'run-seconds': { type: 'string' },
  label: { type: 'string' },
  out: { type: 'string' },
  server: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

let parsed;
try {
  parsed = parseArgs({ options, allowPositionals: true });
} catch (error) {
  usage(error.message);
}
const [command, ...rest] = parsed.positionals;
if (parsed.values.help || !command) usage();
try {
  if (command === 'list') list();
  // Ended here: a keep-alive connection of the stand-ins' would hold the process a while longer.
  else if (command === 'run') process.exit(await run(parsed.values));
  else if (command === 'table') table(parsed.values, rest);
  else usage(`unknown command "${command}"`);
} catch (error) {
  console.error(`stress: ${error.stack ?? error.message}`);
  process.exitCode = 1;
}
