#!/usr/local/bin/node
// OpenCode 1.19 and OpenCode 2 in the place where a workspace has its OpenCode (README.md). Both hear of the
// model from here, so nobody signs in. The first is passed on as it is. The second has other options, rules and
// lines than the runner knows (crates/runner/src/agents/opencode.rs), so they are put into its words and back.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** What the first calls its tools and rules, by the name that the second gives them. */
const ACTIONS = { shell: 'bash', subagent: 'task' };
/** Rules of the first that the second knows nothing of. It has nothing that ends a call made three times. */
const GONE = ['doom_loop'];

/**
 * Who searches the web where the rules allow it: Exa, which all three harnesses know and which asks for no key. By itself the
 * first offers a local model no search, and the second takes one of several by chance.
 */
export const SEARCH = 'exa';

/** The rules of the first as those of the second. In both the last that fits decides. */
export function permissions(rules) {
  const action = (name) => Object.keys(ACTIONS).find((its) => ACTIONS[its] === name) ?? name;
  return Object.entries(rules).filter(([name]) => !GONE.includes(name)).map(([name, effect]) => ({ action: action(name), resource: '*', effect }));
}

/** The settings with the model, as each of the two reads them. */
export function config(version, model, rules) {
  const limit = { context: model.context, output: model.output };
  if (version === 1) {
    const local = { npm: '@ai-sdk/openai-compatible', name: 'Local', options: { baseURL: model.url, apiKey: 'none' }, models: { [model.name]: { name: model.name, limit, tool_call: true, reasoning: true } } };
    return { provider: { local } };
  }
  const itself = { modelID: model.name, name: model.name, limit, capabilities: { tools: true, input: ['text'], output: ['text'] } };
  return {
    shell: '/opt/board/shim/bash',
    update: 'disable',
    share: 'disabled',
    snapshots: false,
    automations: false,
    // The first has its list of steps from the beginning, the second only when asked for it.
    experimental: { todo: true },
    permissions: permissions(rules),
    websearch: { provider: SEARCH },
    providers: { local: { name: 'Local', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: model.url, apiKey: 'none' }, models: { [model.name]: itself } } },
  };
}

/** A line of the second as the first writes it. */
export function line(event) {
  const { part, error } = event;
  if (event.type === 'tool_use') return { ...event, part: { ...part, callID: part.callID ?? part.id, tool: ACTIONS[part.tool] ?? part.tool } };
  if (event.type === 'error' && !error?.data) return { ...event, error: { name: error?.type ?? 'unknown', data: { message: error?.message ?? 'no reason given' } } };
  return event;
}

/**
 * The options of a run with a title, where it begins a conversation. Without one both ask the model for it first, which reads
 * the whole message for that, the manual among it: half a minute on a card at home, and nobody sees the title.
 */
export function titled(args) {
  return args[0] !== 'run' || args.includes('--session') || args.includes('--title') ? args : [...args, '--title', 'Tilee'];
}

/** The options of a run of the first, as the second takes them. */
export function options(args) {
  const { values } = parseArgs({ args, options: { format: { type: 'string' }, dir: { type: 'string' }, session: { type: 'string' }, model: { type: 'string' }, variant: { type: 'string' }, title: { type: 'string' } } });
  const model = values.model && `${values.model}${values.variant ? `#${values.variant}` : ''}`;
  // A server of its own, which ends with the run: one that stayed would be outside of it, and get no command through.
  const its = ['run', '--standalone', '--format', 'json', ...(values.session ? ['--session', values.session] : []), ...(model ? ['--model', model] : []), ...(values.title ? ['--title', values.title] : [])];
  return { args: its, folder: values.dir };
}

function main(args) {
  const said = (name) => JSON.parse(fs.readFileSync(`/opt/harness/${name}`, 'utf8'));
  const [version, model] = [said('version'), said('model.json')];
  if (args.join(' ') === 'auth list') return console.log('└  1 credentials');
  const program = '/opt/harness/opencode';
  const isRun = args[0] === 'run';
  const its = isRun && version === 2 ? options(titled(args).slice(1)) : { args: titled(args) };
  const settings = config(version, model, JSON.parse(process.env.OPENCODE_PERMISSION ?? '{}'));
  const env = { ...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(settings) };
  if (version === 1) Object.assign(env, { OPENCODE_ENABLE_EXA: '1', OPENCODE_WEBSEARCH_PROVIDER: SEARCH });
  if (version === 2) {
    // It writes where its settings are, and its sessions are not those of the first.
    const home = `${process.env.HOME}/.local/share/opencode-2`;
    Object.assign(env, { OPENCODE_DISABLE_FREE_MODELS: 'true', OPENCODE_DISABLE_FILEWATCHER: 'true', XDG_CONFIG_HOME: `${home}/config`, XDG_DATA_HOME: home });
  }
  if (version === 1 || !isRun) process.execve(program, ['opencode', ...its.args], env);
  const child = spawn(program, its.args, { cwd: its.folder, env, stdio: ['inherit', 'pipe', 'inherit'] });
  createInterface({ input: child.stdout }).on('line', (said) => {
    let event;
    try {
      event = JSON.parse(said);
    } catch {
      return;
    }
    process.stdout.write(`${JSON.stringify(line(event))}\n`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('error', (error) => {
    console.error(`${program}: ${error.message}`);
    process.exitCode = 127;
  });
  child.on('close', (code) => {
    process.exitCode = code ?? 1;
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
