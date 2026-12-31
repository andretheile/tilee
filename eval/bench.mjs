#!/usr/bin/env node
// The benchmark's command (eval/README.md):
//
//   node eval/bench.mjs run --test-account <handle> --label <label> [--agent <name>] [--model <m>]
//                           [--effort <level>] [--task <id>]... [--job builder|assistant]
//                           [--level <n>]... [--reps <n>] [--look]
//   node eval/bench.mjs clean --test-account <handle>   lists the account's tiles and removes them
//   node eval/bench.mjs table [<result file>...]      prints the table and writes eval/RESULTS.md
//   node eval/bench.mjs compare <result file>... [--out <folder>]   a page with the pictures of two labels side by side,
//                           which does not say which is which, and its key
//   node eval/bench.mjs compare --key <file> --answer <line>         what the person who looked at it chose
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
import { closeSession, openSession, pinnedNames, runTask } from './lib/run.mjs';
import { JOBS, LEVELS, loadTasks, resolveTask } from './lib/tasks.mjs';
import { compare, verdicts } from './lib/compare.mjs';
import { RESULT_FORMAT, readResult, renderTable, resultsDocument, summarize } from './lib/table.mjs';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const TASKS_DIR = path.join(EVAL_DIR, 'tasks');
const RESULTS_DIR = path.join(EVAL_DIR, 'results');
const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode', 'server'];

const log = (line) => console.log(line);

function usage(message) {
  if (message) console.error(`bench: ${message}\n`);
  console.error(`Usage:
  node eval/bench.mjs run --test-account <handle> --label <label> [--agent <name>] [--model <model>]
                          [--effort <level>] [--task <id>]... [--job builder|assistant]
                          [--level <n>]... [--reps <n>] [--look] [--tasks <folder>] [--out <folder>]
  node eval/bench.mjs clean --test-account <handle>
  node eval/bench.mjs table [<result file>...] [--tasks <folder>] [--out <file>]
  node eval/bench.mjs compare <result file>... [--tasks <folder>] [--out <folder>]
  node eval/bench.mjs compare --key <file> --answer <line>
  node eval/bench.mjs tasks [--tasks <folder>] [--level <n>]...

Environment for run and clean: TILEE_EVAL_HUB, TILEE_EVAL_LOGIN, TILEE_EVAL_PASSWORD.`);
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
    and spends the agent's usage;
  - after every repetition it restores the task's board, which removes the tiles the run added,
    and deletes the routines the run added.
At the end the board is restored to what it was; every step stays in its history, and the data of
the tiles the tasks took or the runs added stays with the hub.`;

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

/** The levels --level names, or null for all; refuses one that is not a level. */
function levelsOf(values) {
  if (!values.level?.length) return null;
  const levels = values.level.map(Number);
  if (!levels.every((l) => LEVELS.includes(l))) usage(`--level is ${LEVELS.join(', ')}`);
  return levels;
}

/**
 * Signs in as the test account, after the checks that it is one: the handle --test-account names, the
 * environment set, and the account signed in as neither another, an administrator nor a page account.
 */
async function signInTestAccount(values, whatItChanges) {
  const handle = values['test-account'];
  const url = process.env.TILEE_EVAL_HUB;
  if (!handle) {
    usage('it runs only on an account made for it: say which with --test-account <handle> (the account\'s handle)');
  }
  if (!url || !process.env.TILEE_EVAL_LOGIN || !process.env.TILEE_EVAL_PASSWORD) usage('set TILEE_EVAL_HUB, TILEE_EVAL_LOGIN and TILEE_EVAL_PASSWORD');
  const hub = new Hub(url);
  log(whatItChanges(handle, hub.origin));
  log('');
  const me = await hub.signIn(process.env.TILEE_EVAL_LOGIN, process.env.TILEE_EVAL_PASSWORD);
  if (me.user?.handle !== handle) {
    await hub.signOut();
    throw new Error(`signed in as "${me.user?.handle}", not as the test account "${handle}" that --test-account names; nothing was changed`);
  }
  if (me.admin || me.kind === 'page') {
    await hub.signOut();
    throw new Error(`"${handle}" is ${me.admin ? 'an administrator' : 'a page account'}, not an account made for testing; nothing was changed`);
  }
  return hub;
}

async function run(values) {
  if (!values['test-account']) {
    usage('it runs only on an account made for it: say which with --test-account <handle> (the account\'s handle)');
  }
  if (!values.label) usage('--label names the run in the table, e.g. "codex gpt-5 own-pc"');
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
  const levels = levelsOf(values);
  if (levels) tasks = tasks.filter((t) => levels.includes(t.level));
  if (tasks.length === 0) usage('no task to run');
  const date = new Date().toISOString().slice(0, 10);
  const out = values.out ?? RESULTS_DIR;
  fs.mkdirSync(out, { recursive: true });
  const file = resultFile(out, date, values.label);

  const hub = await signInTestAccount(values, WHAT_IT_CHANGES);
  const health = await (await fetch(`${hub.origin}/api/health`)).json().catch(() => ({}));
  const startedAt = new Date().toISOString();
  const results = [];
  let agent = null;
  let session = null;
  let looker = null;
  try {
    agent = await chooseAgent(hub, values);
    log(`Agent: ${agent.agent}${agent.version ? ` ${agent.version}` : ''}; ${tasks.length} task(s) × ${reps}.`);
    // The pictures of the looks go beside the result file, in a folder git ignores.
    if (values.look) looker = await openLooker(hub, `${file.slice(0, -'.json'.length)}-pictures`, log);
    session = await openSession(hub, log);
    tasks: for (const task of tasks) {
      for (let rep = 1; rep <= reps; rep++) {
        log(`${task.id} #${rep} (${task.job}) …`);
        let result;
        try {
          result = await runTask(hub, session, task, rep, log, { look: looker?.look ?? null });
        } catch (error) {
          // The hub went away, say: what ran so far is written, and nothing more is tried.
          results.push({ task: task.id, job: task.job, level: task.level, rep, passed: false, failed: `harness: ${error.message}`, notRun: 'harness', ms: null, run: null, answer: '', checks: [] });
          log(`  stopped: ${error.message}`);
          break tasks;
        }
        results.push(result);
        const time = result.ms === null ? '' : ` in ${(result.ms / 1000).toFixed(1)} s${typeof result.firstWordsMs === 'number' ? ` (first words after ${(result.firstWordsMs / 1000).toFixed(1)} s)` : ''}`;
        log(`  ${result.passed ? 'passed' : `failed: ${result.failed}`}${time}${result.run?.status ? ` (run ${result.run.status}${result.run.error ? `, ${result.run.error.kind}` : ''})` : ''}`);
      }
    }
  } finally {
    if (session) await closeSession(hub, session, log);
    await looker?.close();
    await hub.signOut();
  }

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
    look: Boolean(values.look),
    results,
  };
  fs.writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
  log('');
  log(renderTable(summarize([document], levelsByTask(values))));
  log(`Written: ${path.relative(process.cwd(), file)}`);
}

/** A browser for --look, started once; null with the reason said when it does not start. */
async function openLooker(hub, folder, log) {
  const { startLooker } = await import('./lib/look.mjs');
  const looker = await startLooker(hub, folder);
  if (looker.notStarted) log(`The browser did not start, so nothing is looked at: ${looker.notStarted}`);
  else log(`Looking at the builder's tiles in a browser; pictures go to ${path.relative(process.cwd(), folder)}/.`);
  return looker;
}

/** Each task's level by its id, from the task files: for results written before tasks had levels. */
function levelsByTask(values) {
  return Object.fromEntries(loadTasks(values.tasks ?? TASKS_DIR).map((t) => [t.id, t.level]));
}

const WHAT_CLEAN_CHANGES = (handle, origin) => `This removes every tile of the account "${handle}" on ${origin}, which must be an account made for it.`;

/**
 * Every tile the account has, listed, and removed as the page removes one: from a board that lives
 * on the hub its folder and tile (DELETE /api/widgets/<name>); from a workspace's board, where the
 * page cannot delete a folder, its tile taken off the board (the folder stays, the run says so).
 * The account's routines are deleted too.
 */
async function clean(values) {
  const hub = await signInTestAccount(values, WHAT_CLEAN_CHANGES);
  try {
    const board = await hub.get('/api/board');
    const names = Object.keys(board.widgets ?? {}).sort();
    const placed = pinnedNames(board.board?.pinned);
    log(names.length === 0 ? 'The account has no tiles.' : `The account has ${names.length} tile(s):`);
    for (const name of names) log(`  ${name}${placed.has(name) ? '' : ' (not on the board)'}  ${board.widgets[name].manifest?.title ?? ''}`);
    const routines = await hub.get('/api/routines').then((r) => r.routines).catch(() => []);
    for (const routine of routines) {
      await hub.call('DELETE', `/api/routines/${encodeURIComponent(routine.id)}`);
      log(`Deleted the routine "${routine.title}".`);
    }
    if (names.length === 0) return;
    if ((await hub.get('/api/me')).workspaceMode === 'hub') {
      for (const name of names) {
        await hub.call('DELETE', `/api/widgets/${encodeURIComponent(name)}`);
        log(`Deleted ${name}.`);
      }
      return;
    }
    if (placed.size > 0) {
      await hub.openEvents();
      try {
        await hub.triggered('PUT', '/api/layout', { pinned: [] }, 'taking the tiles off the board');
      } finally {
        hub.closeEvents();
      }
      log('Took every tile off the board.');
    }
    log(`The folders of ${names.join(', ')} stay in the workspace: on a workspace's board the page cannot delete a tile's folder (only its builder can, or a person in the workspace). An agent reads them; for a clean start, use a new account.`);
  } finally {
    await hub.signOut();
  }
}

function table(values, files) {
  const list = files.length > 0 ? files : fs.existsSync(RESULTS_DIR) ? fs.readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(RESULTS_DIR, f)) : [];
  const rows = summarize(list.map(readResult), levelsByTask(values));
  const text = resultsDocument(rows, list);
  process.stdout.write(renderTable(rows));
  const out = values.out ?? path.join(EVAL_DIR, 'RESULTS.md');
  fs.writeFileSync(out, text);
  console.log(`\nWritten: ${path.relative(process.cwd(), out)}`);
}

/** Two labels' pictures for a person to choose from, or, with the key, what they chose. */
function comparePictures(values, files) {
  if (values.key) {
    const { better, same, open, chance, pairs } = verdicts(JSON.parse(fs.readFileSync(values.key, 'utf8')), values.answer ?? '');
    for (const { task, rep, better: label } of pairs) log(`${`${task} #${rep}`.padEnd(28)} ${label ?? (label === null ? 'no difference' : 'not answered')}`);
    log(`\nBetter: ${Object.entries(better).map(([label, n]) => `${label} ${n}×`).join(', ')}; no difference ${same}×${open ? `; not answered ${open}×` : ''}.`);
    log(`If neither were better, a lead like this or a greater one would come up in ${Math.round(100 * chance)} of 100 comparisons.`);
    return;
  }
  if (files.length < 2) usage('compare needs the result files of two labels');
  const results = files.map((file) => ({ file, result: readResult(file) }));
  const asked = loadTasks(values.tasks ?? TASKS_DIR).map((task) => [task.id, resolveTask(task, results[0].result.date).messages.join(' … ')]);
  const { page, key, left } = compare(results, Object.fromEntries(asked));
  const folder = values.out ?? path.dirname(files[0]);
  fs.mkdirSync(folder, { recursive: true });
  const written = [[`compare-${key.id}.html`, page], [`compare-${key.id}.key.json`, `${JSON.stringify(key, null, 2)}\n`]].map(([name, text]) => {
    fs.writeFileSync(path.join(folder, name), text);
    return path.relative(process.cwd(), path.join(folder, name));
  });
  log(`${key.pairs.length} pairs${left ? `; ${left} left out, as one of the two has no tile to show` : ''}.`);
  log(`Written: ${written[0]}, for the person who chooses, and ${written[1]}, which stays with you.`);
}

function listTasks(values) {
  const levels = levelsOf(values);
  for (const task of loadTasks(values.tasks ?? TASKS_DIR)) {
    if (levels && !levels.includes(task.level)) continue;
    const needs = task.needs?.length ? `  [needs ${task.needs.join(', ')}]` : '';
    const messages = task.messages ? `  [${task.messages.length} messages]` : '';
    console.log(`${task.id.padEnd(24)} L${task.level} ${task.job.padEnd(9)} ${String(task.limitSeconds).padStart(4)} s  ${task.about ?? ''}${messages}${needs}`);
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
  level: { type: 'string', multiple: true },
  reps: { type: 'string' },
  look: { type: 'boolean' },
  tasks: { type: 'string' },
  out: { type: 'string' },
  key: { type: 'string' },
  answer: { type: 'string' },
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
  else if (command === 'clean') await clean(parsed.values);
  else if (command === 'table') table(parsed.values, rest);
  else if (command === 'compare') comparePictures(parsed.values, rest);
  else if (command === 'tasks') listTasks(parsed.values);
  else usage(`unknown command "${command}"`);
} catch (error) {
  console.error(`bench: ${error.message}`);
  process.exit(1);
}
