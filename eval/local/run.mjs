#!/usr/bin/env node
// Tilee with a model on this computer, by the benchmark's tasks (README.md):
//
//   node eval/local/run.mjs [--reps <n>] [--model-url <address>] [--model <name>] [--out <folder>] [--no-build]
//                           [--no-look] [-- <options of bench.mjs run>...]
//
// Every repetition has a hub, an account and a workspace of its own, which are gone after it.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Hub } from '../lib/hub.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HERE = path.join(ROOT, 'eval/local');
const TOKEN = path.join(HERE, 'workspace-token');
/** The tasks, unless --tasks among the benchmark's own options says others. */
const TASKS = 'eval/daily/tasks';
const HUB = 'http://localhost:4410';
const ACCOUNT = 'evaltester';
/** Tilee offers no model that reads less at once. */
const LEAST_CONTEXT = 32_768;

const log = (line) => console.log(line);
const image = (name) => `tilee-eval-${name}:local`;

/** The model as its server names it: the one asked for, or the only one that is there. */
export function modelName(asked, served) {
  const names = served.map((one) => one.id);
  if (asked && !names.includes(asked)) throw new Error(`the model's server has no model "${asked}", but ${names.join(', ') || 'none'}`);
  const name = asked ?? (names.length === 1 ? names[0] : null);
  if (!name) throw new Error(`say with --model which model it is: ${names.join(', ') || 'the server names none'}`);
  // The hub takes no other (MODEL_NAME).
  if (!/^[\w.:-]+(\/[\w.:-]+){0,2}$/.test(name)) throw new Error(`"${name}" is no name that Tilee can give to a model: start llama.cpp's server with --alias <a short name>`);
  return name;
}

/** How much the model reads at once, by what llama.cpp's server says of itself. */
export function contextOf(props) {
  const context = props?.default_generation_settings?.n_ctx;
  if (!Number.isInteger(context)) throw new Error("the model's server does not say how large its context is (GET /props): this is made for llama.cpp's server");
  if (context < LEAST_CONTEXT) throw new Error(`the model's server has a context of ${context} tokens, and Tilee needs ${LEAST_CONTEXT} at least: start it with --ctx-size 131072`);
  return context;
}

/** Runs a program in the repository; what it said, unless that goes to the terminal (`shown`). */
function run(program, args, { shown = false, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: shown ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
    let [out, wrong] = ['', ''];
    child.stdout?.on('data', (data) => (out += data));
    child.stderr?.on('data', (data) => (wrong += data));
    child.on('error', reject);
    child.on('close', (code, signal) => (code === 0 ? resolve(out) : reject(new Error(`${program} ${args.slice(0, 6).join(' ')} … ended with ${code ?? signal}${wrong ? `: ${wrong.trim().slice(-2000)}` : ''}`))));
  });
}

const FILES = ['-p', 'tilee-eval', '-f', 'compose.workspace.yaml', '-f', 'eval/local/compose.yaml'];
/** The model is the hub's (MODEL_URL, MODEL_NAME, MODEL_CONTEXT), as it is on a server that has one. */
const compose = (args, model = {}) => run('docker', ['compose', ...FILES, ...args], { env: { BOARD_HUB_URL: 'http://hub:4400', TILEE_WORKSPACE_IMAGE: image('workspace'), ...model } });

/** Asks the model's server from a container, as the hub does: that it answers this computer says nothing of the hub. */
async function ask(address) {
  const args = ['run', '--rm', '--add-host', 'host.docker.internal:host-gateway', '--entrypoint', 'curl', image('workspace'), '-sS', '--fail', '--noproxy', '*', '--max-time', '20', address];
  try {
    return JSON.parse(await run('docker', args));
  } catch (error) {
    throw new Error(`no container reaches the model's server at ${address}. It has to listen for more than this computer's own programs (--host 0.0.0.0), and a firewall has to let containers through.\n${error.message}`);
  }
}

async function build(name, args) {
  log(`Building ${image(name)} …`);
  await run('docker', ['build', '-t', image(name), ...args], { shown: true });
}

/** The workspace as Tilee publishes it: with no agent but OpenCode. */
function buildWorkspace() {
  const without = ['CLAUDE', 'CODEX', 'GROK', 'ANTIGRAVITY', 'COPILOT'].map((agent) => `WITH_${agent}=0`);
  return build('workspace', ['-f', 'docker/workspace.Dockerfile', ...[...without, 'WITH_OPENCODE=1'].flatMap((given) => ['--build-arg', given]), '.']);
}

/** All of it that runs, and all that it kept. */
async function clear() {
  // Compose reads the file even to take away what was made with it.
  if (!fs.existsSync(TOKEN)) fs.writeFileSync(TOKEN, '', { mode: 0o600 });
  await compose(['down', '--volumes', '--remove-orphans']);
  fs.rmSync(TOKEN, { force: true });
}

/** A new hub with the model and the one account; its password, which is written nowhere. */
async function newHub(model) {
  fs.writeFileSync(TOKEN, '', { mode: 0o600 });
  await compose(['up', '--detach', '--wait', 'hub'], model);
  const admin = async (...args) => (await compose(['exec', '-T', 'hub', 'tilee-hub', 'admin', ...args], model)).trim();
  const code = (await admin('invite')).split('/').at(-1);
  const password = randomBytes(24).toString('base64url');
  const accepted = await fetch(`${HUB}/api/invites/${code}/accept`, { method: 'POST', headers: { 'content-type': 'application/json', origin: HUB }, body: JSON.stringify({ handle: ACCOUNT, name: 'Eval', password }) });
  if (accepted.status !== 201) throw new Error(`the hub made no account: ${accepted.status} ${await accepted.text()}`);
  fs.writeFileSync(TOKEN, `${await admin('workspace-token', ACCOUNT)}\n`);
  return password;
}

/** Waits until the workspace has said that OpenCode is there; its version. The board shows from then on. */
async function ready(password) {
  const hub = new Hub(HUB);
  await hub.signIn(ACCOUNT, password);
  try {
    // What the page shows a new account in place of its board: nobody is here to go through it.
    await hub.call('PUT', '/api/onboarding', { skip: true }).catch((error) => {
      if (error.code !== 'onboarding_done') throw error;
    });
    for (let left = 90; left > 0; left -= 1) {
      const state = (await hub.get('/api/agents')).agents?.server;
      if (state?.signedIn && state.version) return state.version;
      await sleep(2000);
    }
  } finally {
    await hub.signOut();
  }
  throw new Error('the workspace did not come up within three minutes');
}

/** One repetition. What its workspace logged is kept beside the results. */
async function repetition(rep, model, out, options) {
  const password = await newHub(model);
  try {
    await compose(['up', '--detach', 'workspace'], model);
    const version = await ready(password);
    const label = `OpenCode ${version}, ${model.MODEL_NAME}`;
    log(`\n=== ${label}, repetition ${rep} ===\n`);
    const args = ['eval/bench.mjs', 'run', '--test-account', ACCOUNT, '--label', label, '--agent', 'server', '--model', model.MODEL_NAME, '--tasks', TASKS, '--out', out, ...options];
    await run(process.execPath, args, { shown: true, env: { TILEE_EVAL_HUB: HUB, TILEE_EVAL_LOGIN: ACCOUNT, TILEE_EVAL_PASSWORD: password } });
  } finally {
    const said = await compose(['logs', '--no-color', 'workspace'], model).catch((error) => error.message);
    fs.writeFileSync(path.join(out, `workspace-${rep}.log`), said);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      reps: { type: 'string', default: '3' },
      'model-url': { type: 'string', default: 'http://host.docker.internal:8080' },
      model: { type: 'string' },
      out: { type: 'string', default: path.join('eval/results', `local-${new Date().toISOString().slice(0, 16).replace(':', '')}`) },
      build: { type: 'boolean', default: true },
      look: { type: 'boolean', default: true },
    },
  });
  const reps = Number(values.reps);
  if (!Number.isInteger(reps) || reps < 1) throw new Error('--reps is a whole number from 1');
  const url = values['model-url'].replace(/(\/v1)?\/*$/, '');

  if (values.build) await buildWorkspace();
  const name = modelName(values.model, (await ask(`${url}/v1/models`)).data ?? []);
  const props = await ask(`${url}/props`);
  const model = { MODEL_URL: url, MODEL_NAME: name, MODEL_CONTEXT: String(contextOf(props)) };
  const revision = (await run('git', ['rev-parse', 'HEAD'])).trim();
  const setup = `Model ${name} (${path.win32.basename(props.model_path ?? 'its file is not known')}), llama.cpp ${props.build_info ?? 'of an unknown version'}, a context of ${model.MODEL_CONTEXT} tokens, Tilee ${revision}`;
  log(setup);
  if (values.build) await build('hub', ['-f', 'docker/hub.Dockerfile', '--build-arg', `REVISION=${revision}`, '.']);

  const out = path.resolve(ROOT, values.out);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'setup.txt'), `${setup}\n`);
  const [failed, stopped] = [[], { by: null }];
  // Ctrl-C reaches the benchmark too, which ends. Then this ends as well, after it has taken away what it made.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => (stopped.by = signal));
  for (let rep = 1; rep <= reps && !stopped.by; rep += 1) {
    try {
      await clear();
      await repetition(rep, model, out, [...(values.look ? ['--look'] : []), ...positionals]);
    } catch (error) {
      log(`Repetition ${rep}: ${error.message}`);
      failed.push(rep);
    }
  }
  await clear();
  const results = fs.readdirSync(out).filter((file) => file.endsWith('.json')).map((file) => path.join(out, file));
  if (results.length > 0) await run(process.execPath, ['eval/bench.mjs', 'table', '--out', path.join(out, 'RESULTS.md'), ...results], { shown: true });
  if (failed.length > 0) log(`Not done: repetition ${failed.join(', ')}. The reason is above, and what the workspace said is in ${path.relative(ROOT, out)}.`);
  process.exitCode = failed.length > 0 || stopped.by ? 1 : 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`eval/local: ${error.message}`);
    process.exitCode = 1;
  });
}
