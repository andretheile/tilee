#!/usr/bin/env node
// The benchmark's command (eval/README.md):
//
//   node eval/bench.mjs run --test-account <handle> --label <label> [--agent <name>] [--model <m>]
//                           [--effort <level>] [--task <id>]... [--job builder|assistant] [--reps <n>]
//   node eval/bench.mjs table [<result file>...]      prints the table and writes eval/RESULTS.md
//   node eval/bench.mjs tasks                         checks and lists the tasks
//
// The hub and the account come from the environment: TILEE_EVAL_HUB (the address the page is
// opened at), TILEE_EVAL_LOGIN and TILEE_EVAL_PASSWORD. The password is sent to the hub once and
// printed or stored nowhere.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Hub } from './lib/hub.mjs';
import { closeSession, openSession, runTask } from './lib/run.mjs';
import { JOBS, loadTasks } from './lib/tasks.mjs';
import { RESULT_FORMAT, readResult, renderTable, resultsDocument, summarize } from './lib/table.mjs';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const TASKS_DIR = path.join(EVAL_DIR, 'tasks');
const RESULTS_DIR = path.join(EVAL_DIR, 'results');
const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'];

const log = (line) => console.log(line);

function usage(message) {
  if (message) console.error(`bench: ${message}\n`);
  console.error(`Usage:
  node eval/bench.mjs run --test-account <handle> --label <label> [--agent <name>] [--model <model>]
                          [--effort <level>] [--task <id>]... [--job builder|assistant] [--reps <n>]
                          [--tasks <folder>] [--out <folder>]
  node eval/bench.mjs table [<result file>...] [--out <file>]
  node eval/bench.mjs tasks [--tasks <folder>]

Environment for run: TILEE_EVAL_HUB, TILEE_EVAL_LOGIN, TILEE_EVAL_PASSWORD.`);
  process.exit(2);
}

const WHAT_IT_CHANGES = (handle, origin) => `This changes the board of the account "${handle}" on ${origin}, which must be an account made for it:
  - it restores the board to earlier versions from its history, takes gallery starters onto it,
    places only a task's tiles on it, and writes those tiles' data;
  - it chooses the agent (and with --model or --effort the model and thinking level of the
    builder and the assistant) in the account's settings, and leaves them so;
  - it sets the account's language to each task's language (the agents answer in it), and back
    at the end;
  - it starts new conversations with the builder and the assistant, whose agent changes the board
    and spends the agent's usage.
At the end the board is restored to what it was; every step stays in its history, and the data of
the tiles the tasks took stays with the hub.`;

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

async function chooseAgent(hub, values) {
  const agents = await hub.get('/api/agents');
  const agent = values.agent ?? agents.active;
  if (!agent) throw new Error('no agent is chosen for the chat on this account; name one with --agent');
  const state = agents.agents?.[agent];
  if (!state) throw new Error(`the workspace reports no agent "${agent}"`);
  if (state.signedIn === false) throw new Error(`${agent} is not signed in on this account; sign it in on the page first`);
  if (agents.active !== agent) await hub.call('PUT', '/api/agents/active', { agent });
  if (values.model !== undefined || values.effort !== undefined) {
    const setting = { model: values.model ?? null, effort: values.effort ?? null };
    await hub.call('PUT', '/api/agents/models', { agent, builder: setting, assistant: setting });
  }
  const models = await hub.get('/api/agents/models');
  return { agent, version: state.version ?? null, settings: models.settings?.[agent] ?? null, internet: models.internet ?? null };
}

async function run(values) {
  const handle = values['test-account'];
  const url = process.env.TILEE_EVAL_HUB;
  if (!handle) {
    usage('it runs only on an account made for it: say which with --test-account <handle> (the account\'s handle)');
  }
  if (!values.label) usage('--label names the run in the table, e.g. "codex gpt-5 own-pc"');
  if (!url || !process.env.TILEE_EVAL_LOGIN || !process.env.TILEE_EVAL_PASSWORD) usage('set TILEE_EVAL_HUB, TILEE_EVAL_LOGIN and TILEE_EVAL_PASSWORD');
  if (values.agent !== undefined && !AGENTS.includes(values.agent)) usage(`--agent is one of ${AGENTS.join(', ')}`);
  if (values.job !== undefined && !JOBS.includes(values.job)) usage(`--job is ${JOBS.join(' or ')}`);
  const reps = Number(values.reps ?? 1);
  if (!Number.isInteger(reps) || reps < 1 || reps > 20) usage('--reps is a whole number from 1 to 20');

  let tasks = loadTasks(values.tasks ?? TASKS_DIR);
  if (values.task?.length) {
    const unknown = values.task.filter((id) => !tasks.some((t) => t.id === id));
    if (unknown.length > 0) usage(`no task ${unknown.join(', ')}`);
    tasks = tasks.filter((t) => values.task.includes(t.id));
  }
  if (values.job) tasks = tasks.filter((t) => t.job === values.job);
  if (tasks.length === 0) usage('no task to run');

  const hub = new Hub(url);
  log(WHAT_IT_CHANGES(handle, hub.origin));
  log('');
  const me = await hub.signIn(process.env.TILEE_EVAL_LOGIN, process.env.TILEE_EVAL_PASSWORD);
  if (me.user?.id !== handle) {
    await hub.signOut();
    throw new Error(`signed in as "${me.user?.id}", not as the test account "${handle}" that --test-account names; nothing was changed`);
  }
  if (me.admin || me.kind === 'page') {
    await hub.signOut();
    throw new Error(`"${handle}" is ${me.admin ? 'an administrator' : 'a page account'}, not an account made for testing; nothing was changed`);
  }
  const health = await (await fetch(`${hub.origin}/api/health`)).json().catch(() => ({}));
  const startedAt = new Date().toISOString();
  const results = [];
  let agent = null;
  let session = null;
  try {
    agent = await chooseAgent(hub, values);
    log(`Agent: ${agent.agent}${agent.version ? ` ${agent.version}` : ''}; ${tasks.length} task(s) × ${reps}.`);
    session = await openSession(hub, log);
    tasks: for (const task of tasks) {
      for (let rep = 1; rep <= reps; rep++) {
        log(`${task.id} #${rep} (${task.job}) …`);
        let result;
        try {
          result = await runTask(hub, session, task, rep, log);
        } catch (error) {
          // The hub went away, say: what ran so far is written, and nothing more is tried.
          results.push({ task: task.id, job: task.job, rep, passed: false, failed: `harness: ${error.message}`, notRun: 'harness', ms: null, run: null, answer: '', checks: [] });
          log(`  stopped: ${error.message}`);
          break tasks;
        }
        results.push(result);
        const time = result.ms === null ? '' : ` in ${(result.ms / 1000).toFixed(1)} s`;
        log(`  ${result.passed ? 'passed' : `failed: ${result.failed}`}${time}${result.run?.status ? ` (run ${result.run.status}${result.run.error ? `, ${result.run.error.kind}` : ''})` : ''}`);
      }
    }
  } finally {
    if (session) await closeSession(hub, session, log);
    await hub.signOut();
  }

  const date = startedAt.slice(0, 10);
  const out = values.out ?? RESULTS_DIR;
  fs.mkdirSync(out, { recursive: true });
  const file = resultFile(out, date, values.label);
  const document = {
    format: RESULT_FORMAT,
    label: values.label,
    date,
    startedAt,
    endedAt: new Date().toISOString(),
    hub: { revision: health.revision ?? null },
    agent: agent?.agent ?? null,
    agentVersion: agent?.version ?? null,
    asked: { model: values.model ?? null, effort: values.effort ?? null },
    settings: agent?.settings ?? null,
    internet: agent?.internet ?? null,
    timeZone: session?.timeZone ?? null,
    reps,
    results,
  };
  fs.writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
  log('');
  log(renderTable(summarize([document])));
  log(`Written: ${path.relative(process.cwd(), file)}`);
}

function table(values, files) {
  const list = files.length > 0 ? files : fs.existsSync(RESULTS_DIR) ? fs.readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(RESULTS_DIR, f)) : [];
  const rows = summarize(list.map(readResult));
  const text = resultsDocument(rows, list);
  process.stdout.write(renderTable(rows));
  const out = values.out ?? path.join(EVAL_DIR, 'RESULTS.md');
  fs.writeFileSync(out, text);
  console.log(`\nWritten: ${path.relative(process.cwd(), out)}`);
}

function listTasks(values) {
  for (const task of loadTasks(values.tasks ?? TASKS_DIR)) {
    console.log(`${task.id.padEnd(24)} ${task.job.padEnd(9)} ${String(task.limitSeconds).padStart(4)} s  ${task.about ?? ''}`);
  }
}

const options = {
  'test-account': { type: 'string' },
  label: { type: 'string' },
  agent: { type: 'string' },
  model: { type: 'string' },
  effort: { type: 'string' },
  task: { type: 'string', multiple: true },
  job: { type: 'string' },
  reps: { type: 'string' },
  tasks: { type: 'string' },
  out: { type: 'string' },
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
  else if (command === 'tasks') listTasks(parsed.values);
  else usage(`unknown command "${command}"`);
} catch (error) {
  console.error(`bench: ${error.message}`);
  process.exit(1);
}
