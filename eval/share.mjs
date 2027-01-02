#!/usr/bin/env node
// Several people on one model (eval/README.md, "Several people on one model"):
//
//   node eval/share.mjs --server <llama-server> --model <file.gguf> [--card <Vulkan0|none>] [--context <tokens>]
//                       [--way <name>]... [--scene <name>]... [--small <factor>] [--out <file.json>]
//
// It starts llama.cpp's server itself, as `tilee-ai` does, once for each way, on 127.0.0.1 and a free port, and ends it
// again. In each scene somebody has a tile built while three people chat, and it says how long each of them waited. The
// line before the model is this program's own, as the hub's would be. No hub and no account has a part in it.

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

/**
 * How questions come to the model. `places`: how many answers it writes at once. `aside`: how many of these places are for
 * people who chat alone. `chatsFirst`: who chats goes before the steps of a build that wait. `ifItFits`: two are asked at
 * the same time only where the model has room for both.
 */
const WAYS = {
  // One after the other, in the order in which they came.
  today: { places: 1, aside: 0, chatsFirst: false },
  first: { places: 1, aside: 0, chatsFirst: true },
  aside: { places: 2, aside: 1, chatsFirst: true },
  'aside-512': { places: 2, aside: 1, chatsFirst: true, batch: 512, ifItFits: true },
  'aside-2': { places: 3, aside: 2, chatsFirst: true },
};

/** What the steps of a build write, in tokens: most call a tool, one writes the whole tile, one changes much of it. */
const STEPS = [250, 350, 3000, 250, 300, 1200, 250];
/** What an agent is told before anything is asked of it, and what a tool gives back. */
const TOLD = 15_000;
const RESULT = 700;
/** What somebody who chats gets, and how long they read it before they ask again. */
const ANSWER = 220;
const READS_MS = 15_000;

const SCENES = {
  // One build, and three people who chat.
  family: { builds: [{ at: 0, steps: STEPS, told: TOLD }], chats: [5, 12, 19] },
  // Two builds at the same time.
  busy: { builds: [{ at: 0, steps: STEPS, told: TOLD }, { at: 2, steps: STEPS, told: TOLD }], chats: [30, 37, 44] },
  // A build that fills nearly all that the model reads at once, and a long chat beside it: together they do not fit.
  full: { builds: [{ at: 0, steps: [300, 3000, 300], told: -6000 }], chats: [5], history: 6000 },
};

const WORDS = `garden water plan week child school bread lamp river music ticket window table green yellow morning evening
train letter paper doctor soup bicycle cousin winter summer market cheese apple shoe door street button picture number
list colour date budget meter recipe team match score coach player match rain cloud storm island bridge engine paint`.split(/\s+/);

/** Text of about so many tokens, always the same for the same `seed`. */
function text(tokens, seed) {
  let state = seed * 7919 + 17;
  const next = (most) => (state = (state * 1_103_515_245 + 12_345) % 2_147_483_648) % most;
  const words = [];
  // A word is a token here, and a full stop another one.
  for (let n = 0; n < tokens; n++) words.push(n % 11 === 10 ? '.' : WORDS[next(WORDS.length)]);
  return words.join(' ').replaceAll(' .', '.');
}

/** How many tokens a conversation is, as far as it is made of the text above. */
const wordsIn = (messages) => messages.reduce((sum, { content }) => sum + content.split(/\s+/).length, 0);

/** Who waits for the model, and who has it. */
class Waiting {
  constructor({ places, aside, chatsFirst, ifItFits }, context) {
    Object.assign(this, { free: places - aside, aside, chatsFirst, line: [], room: ifItFits ? context : Infinity, used: 0 });
  }

  ends(wasAside, tokens) {
    if (wasAside) this.aside++;
    else this.free++;
    this.used -= tokens;
    this.calls();
  }

  calls() {
    for (;;) {
      const chat = this.line.findIndex((one) => one.chats);
      const at = chat >= 0 && (this.aside > 0 || this.chatsFirst) ? chat : 0;
      const one = this.line[at];
      if (!one) return;
      if (this.used > 0 && this.used + one.tokens > this.room) return;
      const isAside = one.chats && this.aside > 0;
      if (isAside) this.aside--;
      else if (this.free > 0) this.free--;
      else return;
      this.used += one.tokens;
      this.line.splice(at, 1);
      one.goes(isAside);
    }
  }

  async with(chats, tokens, does) {
    const isAside = await new Promise((goes) => {
      this.line.push({ chats, tokens, goes });
      this.calls();
    });
    try {
      return await does(isAside);
    } finally {
      this.ends(isAside, tokens);
    }
  }
}

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((ready) => server.once('listening', ready));
  const { port } = server.address();
  await new Promise((closed) => server.close(closed));
  return port;
}

async function start(options, way) {
  const port = await freePort();
  const args = ['--model', options.model, '--host', '127.0.0.1', '--port', String(port), '--ctx-size', String(options.context), '--no-webui', '--no-slots'];
  args.push('--parallel', String(way.places), '--cache-ram', '4096', ...(process.platform === 'win32' ? ['--load-mode', 'none'] : []));
  if (way.places > 1) args.push('--kv-unified');
  if (way.batch) args.push('--batch-size', String(way.batch));
  args.push(...(options.card === 'none' ? ['--device', 'none'] : ['--device', options.card, '--n-gpu-layers', 'all']));
  const log = path.join(os.tmpdir(), `tilee-share-${port}.log`);
  const out = fs.openSync(log, 'w');
  const child = spawn(options.server, args, { stdio: ['ignore', out, out] });
  const ended = new Promise((ends) => child.once('exit', ends));
  const origin = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries++) {
    if (child.exitCode !== null || tries > 2000) throw new Error(`llama-server does not start: see ${log}`);
    const answer = await fetch(`${origin}/health`).catch(() => undefined);
    if (answer?.ok) break;
    await sleep(300);
  }
  const stop = async () => {
    child.kill();
    await ended;
    fs.closeSync(out);
    return fs.readFileSync(log, 'utf8');
  };
  return { origin, stop };
}

/** Asks for exactly so many tokens, and says when what came. */
async function ask(origin, messages, tokens) {
  const began = performance.now();
  const body = { messages, stream: true, stream_options: { include_usage: true }, max_tokens: tokens, ignore_eos: true, reasoning_effort: 'low', temperature: 0.7 };
  const answer = await fetch(`${origin}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!answer.ok) throw new Error(`status ${answer.status}: ${(await answer.text()).slice(0, 300)}`);
  let [rest, said, first, last, gap, usage, timings] = ['', '', undefined, undefined, 0, undefined, undefined];
  for await (const piece of answer.body.pipeThrough(new TextDecoderStream())) {
    rest += piece;
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: {')) continue;
      const event = JSON.parse(line.slice(6));
      if (event.error) throw new Error(`broke off: ${JSON.stringify(event.error).slice(0, 300)}`);
      usage = event.usage ?? usage;
      timings = event.timings ?? timings;
      const delta = event.choices?.[0]?.delta ?? {};
      const more = delta.content || delta.reasoning_content || '';
      if (!more) continue;
      said += delta.content || '';
      const now = performance.now();
      first ??= now;
      if (last !== undefined) gap = Math.max(gap, now - last);
      last = now;
    }
  }
  if (first === undefined) throw new Error('no word came');
  const ms = (from, to) => Math.round(to - from);
  return { said, first: ms(began, first), all: ms(began, performance.now()), gap: Math.round(gap), read: usage?.prompt_tokens, wrote: usage?.completion_tokens, speed: timings?.predicted_per_second };
}

async function play(origin, way, scene, { context, small }) {
  const size = (tokens) => Math.max(8, Math.round(tokens * small));
  const waiting = new Waiting(way, context);
  const [began, events] = [performance.now(), []];
  const since = () => Math.round(performance.now() - began);
  let building = scene.builds.length;

  const builds = scene.builds.map(async ({ at, steps, told }, number) => {
    await sleep(at * 1000);
    const from = since();
    const before = told < 0 ? context - size(-told) : size(told);
    const messages = [{ role: 'system', content: text(before, number + 1) }, { role: 'user', content: 'Build a tile for this.' }];
    for (const [step, tokens] of steps.entries()) {
      const asked = since();
      const { said, ...got } = await waiting.with(false, wordsIn(messages) + size(tokens), async () => ({ waited: since() - asked, ...(await ask(origin, messages, size(tokens))) }));
      events.push({ who: `build ${number + 1}`, step, asked, ...got });
      messages.push({ role: 'assistant', content: said || '.' }, { role: 'user', content: `The tool says: ${text(size(RESULT), 100 * number + step)}` });
    }
    building--;
    return since() - from;
  });

  const chats = scene.chats.map(async (at, number) => {
    await sleep(at * 1000);
    const messages = [{ role: 'system', content: `You talk with a person in a private chat. ${text(250, 50)}` }];
    if (scene.history) messages.push({ role: 'user', content: text(size(scene.history), 60 + number) }, { role: 'assistant', content: 'Yes.' });
    for (let question = 0; building > 0; question++) {
      messages.push({ role: 'user', content: `Question ${question + 1}: ${text(25, 1000 * number + question)}?` });
      const asked = since();
      const { said, ...got } = await waiting.with(true, wordsIn(messages) + size(ANSWER), async (isAside) => ({ isAside, waited: since() - asked, ...(await ask(origin, messages, size(ANSWER))) }));
      events.push({ who: `person ${number + 1}`, step: question, asked, ...got });
      messages.push({ role: 'assistant', content: said || '.' });
      await sleep(READS_MS * small);
    }
  });
  const took = await Promise.all(builds);
  await Promise.all(chats);
  return { builds: took, events };
}

const middle = (numbers) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];
const seconds = (ms) => (Number.isFinite(ms) ? (ms / 1000).toFixed(1) : '–');

function sums({ builds, events }) {
  const chats = events.filter((event) => event.who.startsWith('person'));
  const firsts = chats.map((event) => event.waited + event.first);
  return {
    builds: builds.map(seconds).join(', '),
    questions: chats.length,
    'first word: half within': seconds(middle(firsts)),
    'first word: longest': seconds(Math.max(...firsts)),
    'whole answer: half within': seconds(middle(chats.map((event) => event.waited + event.all))),
    'longest pause within an answer': seconds(Math.max(...chats.map((event) => event.gap))),
  };
}

const { values } = parseArgs({
  options: {
    server: { type: 'string' },
    model: { type: 'string' },
    card: { type: 'string', default: 'Vulkan0' },
    context: { type: 'string', default: '49152' },
    way: { type: 'string', multiple: true, default: Object.keys(WAYS) },
    scene: { type: 'string', multiple: true, default: Object.keys(SCENES) },
    small: { type: 'string', default: '1' },
    out: { type: 'string', default: 'share.json' },
  },
});
const unknown = [...values.way.filter((name) => !WAYS[name]), ...values.scene.filter((name) => !SCENES[name])];
if (!values.server || !values.model || unknown.length) {
  console.error(`share: name --server and --model. Ways: ${Object.keys(WAYS).join(', ')}. Scenes: ${Object.keys(SCENES).join(', ')}.${unknown.length ? ` There is no ${unknown.join(', ')}.` : ''}`);
  process.exit(2);
}
const options = { ...values, context: Number(values.context), small: Number(values.small) };
const cards = execFileSync(options.server, ['--list-devices'], { encoding: 'utf8' }).split('\n').filter((line) => / MiB free\)/.test(line)).map((line) => line.trim());
const result = { at: new Date().toISOString(), model: path.basename(options.model), context: options.context, small: options.small, cards, runs: [] };
console.log(cards.join('\n'));
for (const name of options.way) {
  const { origin, stop } = await start(options, WAYS[name]);
  const free = options.card === 'none' ? undefined : execFileSync(options.server, ['--list-devices'], { encoding: 'utf8' }).split('\n').find((line) => line.includes(`${options.card}:`))?.trim();
  const run = { way: name, free, memory: [], scenes: [] };
  result.runs.push(run);
  const keep = () => fs.writeFileSync(options.out, JSON.stringify(result, null, 1));
  try {
    await ask(origin, [{ role: 'user', content: 'Hello' }], 16);
    for (const scene of options.scene) {
      const played = await play(origin, WAYS[name], SCENES[scene], options).catch((error) => ({ failed: String(error), builds: [], events: [] }));
      run.scenes.push({ scene, ...played });
      // A computer may go off in the middle of this.
      keep();
      console.log(`${name}, ${scene}:`, played.failed ?? sums(played));
    }
  } finally {
    const log = await stop();
    const memory = log.split('\n').filter((line) => /buffer size|KV cache is full|failed to find free space|n_ctx_slot/.test(line));
    run.memory = [...new Set(memory)].slice(0, 60);
    keep();
  }
}
console.log(`Everything is in ${options.out}.`);
