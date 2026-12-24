#!/usr/bin/env node
// The load benchmark's command (eval/README.md, "The hub under load"):
//
//   node eval/load.mjs run [--server new|old] [--accounts <n>] [--runners <n>] [--pages <n>] [--seconds <s>] [--label <label>]
//                          [--stage <name>]... [--rate <actions>] [--tiles <n>] [--run-seconds <s>]
//                          [--ramp-ceiling <factor>] [--out <folder>]
//   node eval/load.mjs table [<result file>...] [--out <file>]   prints the table and writes eval/LOAD.md
//
// It starts and loads a hub of its own, on 127.0.0.1, with a data folder in the temporary folder,
// and ends and removes both afterwards. It takes no address of another hub.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { SERVERS, missing } from './load/hub-process.mjs';
import { STAGES, runLoad } from './load/run.mjs';
import { loadDocument, readLoadResult, renderLoadTable } from './load/table.mjs';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.join(EVAL_DIR, 'load', 'results');

function usage(message) {
  if (message) console.error(`load: ${message}\n`);
  console.error(`Usage:
  node eval/load.mjs run [--server new|old] [--accounts <n>] [--runners <n>] [--pages <n>] [--seconds <s>] [--label <label>]
                         [--stage <name>]... [--rate <actions>] [--tiles <n>] [--run-seconds <s>]
                         [--ramp-ceiling <factor>] [--out <folder>]
  node eval/load.mjs table [<result file>...] [--out <file>]

Stages, in this order: ${STAGES.join(', ')}. It starts a hub of its own on 127.0.0.1 and
removes it afterwards; it never loads another hub. --server says which: new is the one in Rust
(target/release/tilee-hub), old the one in TypeScript (hub/dist).`);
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

async function run(values) {
  const server = values.server ?? 'new';
  if (!SERVERS.includes(server)) usage(`--server is ${SERVERS.join(' or ')}`);
  const build = missing(server);
  if (build) usage(`that server is not built: ${build}`);
  const accounts = Math.round(count(values, 'accounts', 1000, 10, 100_000));
  const options = {
    server,
    accounts,
    runners: Math.round(count(values, 'runners', 100, 0, accounts)),
    pages: Math.round(count(values, 'pages', 100, 0, accounts)),
    seconds: count(values, 'seconds', 60, 1, 3600),
    tiles: Math.round(count(values, 'tiles', 4, 1, 12)),
    rate: count(values, 'rate', 0.1, 0.001, 100),
    runMs: count(values, 'run-seconds', 12, 0.1, 600) * 1000,
    rampCeiling: Math.round(count(values, 'ramp-ceiling', 512, 2, 4096)),
    stages: values.stage?.length ? values.stage : STAGES,
    label: values.label ?? `${server}, ${accounts} accounts`,
  };
  const unknown = options.stages.filter((s) => !STAGES.includes(s));
  if (unknown.length > 0) usage(`no stage ${unknown.join(', ')}; the stages are ${STAGES.join(', ')}`);
  const log = (line) => console.log(line);
  log(`A hub of its own on 127.0.0.1: ${options.accounts} accounts, ${options.runners} runners, ${options.pages} pages, ${options.seconds} s a stage.`);
  const result = await runLoad(options, log);
  const out = values.out ?? RESULTS_DIR;
  fs.mkdirSync(out, { recursive: true });
  const file = resultFile(out, result.date, options.label);
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  log('');
  log(renderLoadTable([result]));
  log(`Written: ${path.relative(process.cwd(), file)}`);
}

function table(values, files) {
  const list = files.length > 0 ? files : fs.existsSync(RESULTS_DIR) ? fs.readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(RESULTS_DIR, f)) : [];
  const results = list.map(readLoadResult);
  process.stdout.write(renderLoadTable(results));
  const out = values.out ?? path.join(EVAL_DIR, 'LOAD.md');
  fs.writeFileSync(out, loadDocument(results, list));
  console.log(`\nWritten: ${path.relative(process.cwd(), out)}`);
}

const options = {
  accounts: { type: 'string' },
  runners: { type: 'string' },
  pages: { type: 'string' },
  seconds: { type: 'string' },
  tiles: { type: 'string' },
  rate: { type: 'string' },
  'run-seconds': { type: 'string' },
  'ramp-ceiling': { type: 'string' },
  stage: { type: 'string', multiple: true },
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
  if (command === 'run') await run(parsed.values);
  else if (command === 'table') table(parsed.values, rest);
  else usage(`unknown command "${command}"`);
} catch (error) {
  console.error(`load: ${error.stack ?? error.message}`);
  process.exit(1);
}
