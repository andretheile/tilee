// A run that something asks for, the runner's side: `bin/board routine run` from a widget's refresh
// script or job reaches the hub with the name of that widget and the kind of asker, which the
// runner takes from the script or job it started (the session the caller is in), never from what
// the script sends. A connect script, a builder's or an assistant's run, and anyone else is refused
// at the socket (`socket.refused`), and nothing of it reaches the hub. What `bin/board routine run`
// answers, by its exit code and its line, for each answer of the hub.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ASK_GAP_MS, NOT_ALLOWED_HOLD_MS, RoutineAskGate, routineRunBody, routineRunRefusal, type Placement, type RunPlace, type ScriptPlace, type SocketAnswer } from '../src/board-socket.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { TEMPLATE_DIR, cleanupTmp, runBoard, untilJson, write } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const builder: RunPlace = { run: 'run_b', mode: 'builder', agent: 'claude', pids: [500], token: 'br_builder' };
const assistant: RunPlace = { run: 'run_a', mode: 'assistant', agent: 'claude', pids: [600], token: 'br_assistant' };
const script = (kind: ScriptPlace['kind'], widget = 'runs'): Placement => ({ kind: 'script', script: { widget, kind, pid: 300 } });

describe('who may ask for a run of a widget’s routine', () => {
  it('a refresh script or a job, and nothing else', () => {
    expect(routineRunRefusal(script('refresh'))).toBeNull();
    expect(routineRunRefusal(script('job'))).toBeNull();
    expect(routineRunRefusal(script('connect'))).toBe('a connect script of runs');
    expect(routineRunRefusal({ kind: 'run', run: builder })).toBe("a builder's run");
    expect(routineRunRefusal({ kind: 'run', run: assistant })).toBe("an assistant's or routine's run");
    expect(routineRunRefusal({ kind: 'refused', reason: 'this process does not belong to a run or a script that is going' })).toBe('this process does not belong to a run or a script that is going');
  });

  it('tells the hub the widget and the kind of the script it placed; of the script’s body only the key and the note', () => {
    const runs = { widget: 'runs', kind: 'refresh' as const, pid: 300 };
    // A script that names another widget, another kind or a routine names nothing.
    expect(JSON.parse(routineRunBody(runs, JSON.stringify({ widget: 'notes', by: 'job', routine: 'r_other', key: 'act-1', note: 'New run' }))!)).toEqual({ widget: 'runs', by: 'refresh', key: 'act-1', note: 'New run' });
    expect(JSON.parse(routineRunBody({ ...runs, kind: 'job' }, '')!)).toEqual({ widget: 'runs', by: 'job' });
    expect(JSON.parse(routineRunBody(runs, '{}')!)).toEqual({ widget: 'runs', by: 'refresh' });
    for (const bad of ['[]', 'null', '"x"', '{"key":5}', '{"note":{}}', 'not json']) expect(routineRunBody(runs, bad), bad).toBeNull();
  });
});

describe('a script that asks in a loop is answered by the runner', () => {
  const json = (status: number, body: unknown): SocketAnswer => ({ status, contentType: 'application/json', body: Buffer.from(JSON.stringify(body)) });
  const code = (answer: SocketAnswer | null) => (answer ? (JSON.parse(answer.body.toString('utf8')) as { error: { code: string } }).error.code : null);

  it('one request of a script on its way at a time; an answer that names a time holds until then, a "may not" a minute, anything else nothing', () => {
    let now = Date.parse('2026-11-29T10:00:00Z');
    const gate = new RoutineAskGate(() => now);
    const a = RoutineAskGate.key({ widget: 'runs', kind: 'refresh', pid: 300 });
    const b = RoutineAskGate.key({ widget: 'runs', kind: 'job', pid: 400 });
    expect(gate.enter(a)).toBeNull();
    // While it is on its way, the same script is answered busy at once; another script is not held.
    expect(code(gate.enter(a))).toBe('routine_running');
    expect(gate.enter(b)).toBeNull();
    const limit = json(429, { error: { code: 'event_limit', limit: 'event_gap', opensAt: '2026-11-29T10:07:00.000Z', message: 'm' } });
    gate.left(a, limit);
    now += 6 * 60_000;
    expect(gate.enter(a)).toBe(limit);
    now += 60_000;
    expect(gate.enter(a)).toBeNull();
    gate.left(a, json(409, { error: { code: 'routine_running', opensAt: '2026-11-29T10:08:00.000Z', message: 'm' } }));
    expect(code(gate.enter(a))).toBe('routine_running');
    now += 60_000;
    expect(gate.enter(a)).toBeNull();
    const refused = json(403, { error: { code: 'not_allowed', message: 'm' } });
    gate.left(a, refused);
    now += NOT_ALLOWED_HOLD_MS - 1;
    expect(gate.enter(a)).toBe(refused);
    now += 1;
    expect(gate.enter(a)).toBeNull();
    gate.left(a, json(202, { started: true }));
    gate.left(b, json(202, { started: true }));
  });

  it('whatever the answer, the next request reaches the hub 10 seconds later at the earliest; a refusal is repeated meanwhile, a start or a key seen is "not now"', () => {
    let now = Date.parse('2026-11-29T10:00:00Z');
    const gate = new RoutineAskGate(() => now);
    const key = RoutineAskGate.key({ widget: 'w', kind: 'refresh', pid: 1 });
    const unreachable = json(502, { error: { code: 'hub_unreachable', message: 'm' } });
    for (const answer of [json(400, { error: { code: 'invalid_body', message: 'm' } }), json(503, { error: { code: 'unavailable', message: 'm' } }), unreachable]) {
      expect(gate.enter(key)).toBeNull();
      gate.left(key, answer);
      now += ASK_GAP_MS - 1;
      expect(gate.enter(key)).toBe(answer);
      now += 1;
    }
    // A start or a key seen: repeating it would tell a request with another key that it started, or
    // was done, when nothing was; so "not now" until the 10 seconds are over.
    for (const answer of [json(202, { started: true, run: 'run_1' }), json(200, { started: false, done: true, at: 'x', run: 'run_1' })]) {
      expect(gate.enter(key)).toBeNull();
      gate.left(key, answer);
      const lately = gate.enter(key)!;
      expect(lately.status).toBe(409);
      expect(JSON.parse(lately.body.toString('utf8')).error).toMatchObject({ code: 'asked_lately', opensAt: new Date(now + ASK_GAP_MS).toISOString() });
      now += ASK_GAP_MS;
    }
    expect(gate.enter(key)).toBeNull();
    // A time a day ahead at most; a time sooner than the 10 seconds holds the 10 seconds.
    gate.left(key, json(429, { error: { code: 'event_limit', opensAt: '2999-01-01T00:00:00.000Z' } }));
    now += 24 * 60 * 60_000;
    expect(gate.enter(key)).toBeNull();
    gate.left(key, json(409, { error: { code: 'routine_running', opensAt: new Date(now + 1000).toISOString() } }));
    now += 5000;
    expect(code(gate.enter(key))).toBe('routine_running');
    now += 5000;
    expect(gate.enter(key)).toBeNull();
  });
});

// ------------------------------------------------------------------------------- end to end

async function setup() {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  fs.cpSync(path.join(TEMPLATE_DIR, 'bin'), path.join(ws.dir, 'bin'), { recursive: true });
  signIn(ws.home, 'claude');
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/**
 * A script that runs `bin/board routine run` once per set of arguments, and once more asks the
 * runner's socket itself, naming another widget and another kind; it writes each exit code and its
 * line into result.json in its widget's folder.
 */
const asker = (calls: string[][], raw = true) => `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
const out = [];
for (const args of ${JSON.stringify(calls)}) {
  const r = spawnSync(process.execPath, ['../../bin/board', 'routine', 'run', ...args], { encoding: 'utf8' });
  out.push({ args, status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() });
}
const raw = !${raw} ? null : await new Promise((resolve) => {
  const req = http.request({ socketPath: process.env.BOARD_SOCKET, path: '/runner/routine-run', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
    let body = '';
    res.on('data', (c) => (body += c));
    res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', (e) => resolve('error ' + e.code));
  req.end(JSON.stringify({ widget: 'notes', by: 'job', key: 'claims-notes' }));
});
fs.writeFileSync('result.json.tmp', JSON.stringify({ out, raw }));
fs.renameSync('result.json.tmp', 'result.json');
`;

type Result = { out: { args: string[]; status: number; stdout: string; stderr: string }[]; raw: number | string | null };

async function send(s: Setup, text: string, conversation: 'builder' | 'assistant'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt && run, 20_000, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;

describe('bin/board routine run through the runner', () => {
  it('a refresh script asks for its own widget, whatever it sends, and exits as the hub answers; a timed answer holds its later asking back', async () => {
    const s = await setup();
    const far = '2099-01-01T00:00:00.000Z';
    // The hub's answers, by key, as hub/src/routines-api.ts gives them (they name no title and no routine).
    s.hub.routineRunAnswer = (body) => {
      const key = (body as { key?: string }).key;
      if (key === 'seen') return { status: 200, body: { started: false, done: true, at: '2026-11-29T08:00:00.000Z', run: 'run_first' } };
      if (key === 'gap') {
        return { status: 429, body: { error: { code: 'event_limit', limit: 'event_gap', opensAt: far, message: `this widget's routine ran at its widget's request less than 10 minutes ago; nothing was started or queued; ask again from ${far}` } } };
      }
      if (key === 'busy') return { status: 409, body: { error: { code: 'routine_running', opensAt: far, message: `a routine run is going or waits, or a routine waits for its turn; nothing was started or queued; ask again from ${far}` } } };
      if (key === 'off') return { status: 403, body: { error: { code: 'not_allowed', message: "this widget's routine is not one that its script may start (the user decides that in the routines panel); nothing was started or queued" } } };
      if (key === 'later') return { status: 409, body: { error: { code: 'not_now', opensAt: far, message: `no routine can start in this workspace now; nothing was started or queued; ask again from ${far}` } } };
      return null;
    };
    const widget = (name: string, calls: string[][], raw = false) => {
      write(s.ws.dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, refresh: { command: './refresh.mjs', every: '1h' } }));
      write(s.ws.dir, `widgets/${name}/index.html`, `<!doctype html><p>${name}</p>`);
      write(s.ws.dir, `widgets/${name}/refresh.mjs`, asker(calls, raw), 0o755);
    };
    widget('runs', [['--key', 'act-1', '--note', 'New run:\n12.3 km'], ['--key', 'x'.repeat(81)], ['--note', 'y'.repeat(201)], ['runs'], ['--key', 'act-2']], true);
    widget('seen', [['--key', 'seen'], ['--key', 'another']]);
    widget('gap', [['--key', 'gap'], ['--key', 'after-gap']]);
    widget('busy', [['--key', 'busy'], ['--key', 'again']]);
    widget('off', [['--key', 'off'], ['--key', 'again']]);
    widget('later', [['--key', 'later']]);
    const result = await untilJson<Result>(path.join(s.ws.dir, 'widgets/runs/result.json'), 30_000, 'the asking script');
    const [started, longKey, longNote, named, soon] = result.out;
    expect(started).toMatchObject({ status: 0, stdout: expect.stringMatching(/^Started: this widget's routine runs now \(run run_[0-9a-f]+\); \d of 6 runs today that its widget asked for\.$/) });
    // bin/board's own checks, before it asks anybody.
    expect(longKey).toMatchObject({ status: 2, stderr: 'board: --key is 81 characters; at most 80.' });
    expect(longNote).toMatchObject({ status: 2, stderr: 'board: --note is 201 characters as one line; at most 200.' });
    expect(named).toMatchObject({ status: 2, stderr: expect.stringContaining('routine run names no routine') });
    // Within 10 seconds of the hub's answer the runner answers itself; after
    // a start that is "not now", never the start again, which would tell this key it was started.
    expect(soon).toMatchObject({ status: 4, stderr: expect.stringMatching(/^board: Not now \(asked lately\): this script asked less than 10 seconds ago; nothing was started or queued; ask again from \S+\.$/) });
    expect(result.raw).toBe(409);
    const out = Object.fromEntries(await Promise.all(['seen', 'gap', 'busy', 'off', 'later'].map(async (name) => [name, (await untilJson<Result>(path.join(s.ws.dir, `widgets/${name}/result.json`), 30_000, name)).out] as const)));
    expect(out.seen![0]).toMatchObject({ status: 0, stdout: 'Already done: the key "seen" started a run of this widget\'s routine at 2026-11-29T08:00:00.000Z (run run_first); nothing was started.' });
    expect(out.seen![1]).toMatchObject({ status: 4, stderr: expect.stringContaining('board: Not now (asked lately)') });
    expect(out.gap![0]).toMatchObject({ status: 4, stderr: expect.stringMatching(/^board: Not now \(event_gap\): this widget's routine ran at its widget's request less than 10 minutes ago; nothing was started or queued; ask again from 2099-01-01T00:00:00.000Z \(in \d+ d\)\.$/) });
    // After an answer that names a time, the runner answers itself, the same, until then.
    expect(out.gap![1]).toEqual({ ...out.gap![0], args: ['--key', 'after-gap'] });
    expect(out.busy![0]).toMatchObject({ status: 4, stderr: expect.stringContaining('board: Not now (busy): a routine run is going or waits') });
    expect(out.busy![1]).toMatchObject({ status: 4, stderr: out.busy![0]!.stderr });
    expect(out.off![0]).toMatchObject({ status: 1, stderr: expect.stringContaining("board: Not started (not_allowed): this widget's routine is not one that its script may start") });
    // The one answer for a routine its script may not start names no time: the runner gives it itself
    // for a minute.
    expect(out.off![1]).toMatchObject({ status: 1, stderr: out.off![0]!.stderr });
    expect(out.later![0]).toMatchObject({ status: 4, stderr: expect.stringContaining('board: Not now (unavailable): no routine can start in this workspace now') });
    // What reached the hub: always the widget whose script runs, as a refresh script; the note one line;
    // one request of each script, the others answered by the runner.
    const asks = (w: string) => s.user.routineRunAsks.filter((a) => (a as { widget: string }).widget === w);
    expect(asks('runs')).toEqual([{ widget: 'runs', by: 'refresh', key: 'act-1', note: 'New run: 12.3 km' }]);
    for (const name of ['seen', 'gap', 'busy', 'off', 'later']) expect(asks(name), name).toEqual([{ widget: name, by: 'refresh', key: name }]);
    // Neither a key nor a note is in the log.
    const logged = JSON.stringify(s.log.events);
    expect(logged).not.toContain('act-1');
    expect(logged).not.toContain('12.3 km');
    expect(s.log.events.filter((e) => e.event === 'socket.routine-run').map((e) => e.fields)).toContainEqual({ widget: 'runs', by: 'refresh', status: 202 });
  }, 60_000);

  it('whatever the answer, a script asking in a loop reaches the hub once in 10 seconds, with one log line: a key seen, a note refused, a hub that answers 503', async () => {
    const s = await setup();
    const answers: Record<string, { status: number; body: unknown }> = {
      seen: { status: 200, body: { started: false, done: true, at: '2026-11-29T08:00:00.000Z', run: 'run_1' } },
      long: { status: 400, body: { error: { code: 'invalid_body', message: 'note is one line of at most 200 characters' } } },
      down: { status: 503, body: { error: { code: 'unavailable', message: 'restarting' } } },
    };
    s.hub.routineRunAnswer = (body) => answers[(body as { key?: string }).key ?? ''] ?? null;
    for (const name of Object.keys(answers)) {
      write(s.ws.dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, refresh: { command: './refresh.mjs', every: '1h' } }));
      write(s.ws.dir, `widgets/${name}/index.html`, `<!doctype html><p>${name}</p>`);
      write(
        s.ws.dir,
        `widgets/${name}/refresh.mjs`,
        `#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const one = () => new Promise((resolve) => {
  const req = http.request({ agent, socketPath: process.env.BOARD_SOCKET, path: '/runner/routine-run', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', () => resolve(0));
  req.end(JSON.stringify({ key: ${JSON.stringify(name)} }));
});
const until = Date.now() + 3000;
let n = 0;
while (Date.now() < until) { await one(); n++; }
fs.writeFileSync('result.json.tmp', JSON.stringify({ n }));
fs.renameSync('result.json.tmp', 'result.json');
`,
        0o755,
      );
    }
    for (const name of Object.keys(answers)) {
      const { n } = await untilJson<{ n: number }>(path.join(s.ws.dir, `widgets/${name}/result.json`), 30_000, name);
      expect(n, name).toBeGreaterThan(50);
      expect(s.user.routineRunAsks.filter((a) => (a as { widget: string }).widget === name), name).toHaveLength(1);
      expect(s.log.events.filter((e) => e.event === 'socket.routine-run' && e.fields.widget === name), name).toHaveLength(1);
    }
    expect(s.log.events.filter((e) => e.event === 'socket.routine-run-held').length).toBeLessThanOrEqual(1);
  }, 60_000);

  it('a script that asks in a loop: one request on its way, the hub asked once, a line a minute at most', async () => {
    const s = await setup();
    s.hub.routineRunAnswer = () => ({ status: 429, body: { error: { code: 'event_limit', limit: 'event_gap', opensAt: '2099-01-01T00:00:00.000Z', message: 'not now' } } });
    write(s.ws.dir, 'widgets/loop/widget.json', JSON.stringify({ version: 1, title: 'Loop', refresh: { command: './refresh.mjs', every: '1h' } }));
    write(s.ws.dir, 'widgets/loop/index.html', '<!doctype html><p>loop</p>');
    write(
      s.ws.dir,
      'widgets/loop/refresh.mjs',
      `#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
const one = () => new Promise((resolve) => {
  const req = http.request({ agent, socketPath: process.env.BOARD_SOCKET, path: '/runner/routine-run', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', () => resolve(0));
  req.end(JSON.stringify({ key: 'k' + Math.random(), note: 'n'.repeat(200) }));
});
const until = Date.now() + 3000;
const codes = {};
while (Date.now() < until) for (const c of await Promise.all([one(), one(), one(), one()])) codes[c] = (codes[c] ?? 0) + 1;
fs.writeFileSync('result.json.tmp', JSON.stringify(codes));
fs.renameSync('result.json.tmp', 'result.json');
`,
      0o755,
    );
    const codes = await untilJson<Record<string, number>>(path.join(s.ws.dir, 'widgets/loop/result.json'), 30_000, 'the looping script');
    const asked = Object.values(codes).reduce((a, b) => a + b, 0);
    expect(asked).toBeGreaterThan(100);
    // Every answer is "not now": the hub's, then the runner's own; a second request while the first is
    // on its way is answered busy at once.
    expect(Object.keys(codes).sort()).toEqual(expect.arrayContaining(['429']));
    for (const code of Object.keys(codes)) expect(['409', '429'], code).toContain(code);
    expect(s.hub.seen.filter((r) => r.path === '/api/workspace/routines/run')).toHaveLength(1);
    expect(s.log.events.filter((e) => e.event === 'socket.routine-run')).toHaveLength(1);
    expect(s.log.events.filter((e) => e.event === 'socket.routine-run-held').length).toBeLessThanOrEqual(1);
  }, 60_000);

  it('a job asks as a job of its widget', async () => {
    const s = await setup();
    write(s.ws.dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './backfill.mjs', title: 'Import' } } }));
    write(s.ws.dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
    write(s.ws.dir, 'widgets/importer/backfill.mjs', asker([['--key', 'import-done', '--note', 'Imported 1,204 runs']]), 0o755);
    await s.hub.waitFor(() => s.user.snapshots.draft?.files['widgets/importer/widget.json'], 10_000, 'the draft with the job');
    const res = await fetch(`${s.hub.url}/mock/jobs/ann/start-anyway`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ widget: 'importer', job: 'backfill' }) });
    expect(res.status).toBe(202);
    const result = await untilJson<Result>(path.join(s.ws.dir, 'widgets/importer/result.json'), 30_000, 'the asking job');
    expect(result.out[0]).toMatchObject({ status: 0, stdout: expect.stringContaining('Started:') });
    // Its raw request, a moment later, is answered by the runner, and names nothing else anyway.
    expect(s.user.routineRunAsks).toEqual([{ widget: 'importer', by: 'job', key: 'import-done', note: 'Imported 1,204 runs' }]);
    expect(result.raw).toBe(409);
  }, 60_000);

  it('a connect script, a builder’s run, an assistant’s run and a caller that is none of them are refused, and nothing reaches the hub', async () => {
    const s = await setup();
    write(s.ws.dir, 'widgets/svc/widget.json', JSON.stringify({ version: 1, title: 'Service', connect: { command: './connect.mjs', title: 'Connect' } }));
    write(s.ws.dir, 'widgets/svc/index.html', '<!doctype html><p>svc</p>');
    write(s.ws.dir, 'widgets/svc/connect.mjs', asker([['--key', 'from-connect']]), 0o755);
    await s.hub.waitFor(() => s.user.snapshots.draft?.files['widgets/svc/widget.json'], 10_000, 'the draft with the connect script');
    s.hub.sendTrigger('ann', { type: 'connect-start', connect: 'cn_routine_run_1', widget: 'svc' });
    const connected = await untilJson<Result>(path.join(s.ws.dir, 'widgets/svc/result.json'), 30_000, 'the connect script');
    expect(connected.out[0]).toMatchObject({ status: 1, stderr: expect.stringContaining("Only a widget's refresh script or job asks for a run of that widget's routine, and this request came from a connect script of svc.") });
    expect(connected.raw).toBe(403);

    for (const conversation of ['builder', 'assistant'] as const) {
      const run = await send(s, 'Start it [fake:board routine run --key from-a-run]', conversation);
      await ended(s, run);
      expect(endOf(s, run).text).toContain('bin/board routine run --key from-a-run: exit 1: board: Not started (not_a_widget_script)');
    }
    const outsider = await runBoard(s.ws.dir, ['routine', 'run', '--key', 'outsider'], { BOARD_SOCKET: s.runner.socketPath });
    expect(outsider.status).toBe(1);
    expect(outsider.stderr).toContain('Not started (not_a_widget_script): Only a widget\'s refresh script or job asks for a run of that widget\'s routine, and this request came from a process the runner did not place (this process does not belong to a run or a script that is going).');
    expect(s.user.routineRunAsks).toEqual([]);
    expect(s.hub.seen.filter((r) => r.path === '/api/workspace/routines/run')).toEqual([]);
    const reasons = s.log.events.filter((e) => e.event === 'socket.refused' && e.fields.path === '/runner/routine-run').map((e) => e.fields.reason);
    expect(reasons).toEqual(expect.arrayContaining(['routine run: a connect script of svc', "routine run: a builder's run", "routine run: an assistant's or routine's run", expect.stringMatching(/^routine run: this process does not belong/)]));
  }, 90_000);

  it('says so on a local board, where there is no runner, and when the runner cannot be reached', async () => {
    const s = await setup();
    const gone = await runBoard(s.ws.dir, ['routine', 'run'], { BOARD_SOCKET: path.join(s.ws.dir, 'no-such.sock') });
    expect(gone.status).toBe(3);
    expect(gone.stderr).toContain('Nothing was started; ask again later.');
    // No socket at all (a local board, or bin/board outside a workspace): nothing to ask.
    if (!fs.existsSync('/run/board/runner/board.sock')) {
      const local = await runBoard(s.ws.dir, ['routine', 'run', '--key', 'k'], { BOARD_SOCKET: '' });
      expect(local.status).toBe(1);
      expect(local.stderr).toContain("routine run works only on a hosted board, in a widget's refresh script or job");
    }
  }, 30_000);
});
