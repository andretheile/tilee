// `bin/board library search` through the real runner: the stand-in agent CLI runs it as a command
// of a builder run, the runner's socket passes it on with the builder's run token, and the mock hub
// answers from the user's published widgets. An assistant run's search is refused by the socket
// itself, so nothing of it reaches the hub, and the workspace token cannot search at all.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, runBoard, write } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

async function setup() {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  fs.cpSync(path.join(TEMPLATE_DIR, 'bin'), path.join(ws.dir, 'bin'), { recursive: true });
  write(ws.dir, 'widgets/weather/widget.json', JSON.stringify({ version: 1, title: 'Weather', description: 'Forecast with rain and wind' }));
  write(ws.dir, 'widgets/weather/index.html', '<!doctype html><p>weather</p>');
  commitAll(ws.dir, ws.env, 'Add a weather widget');
  signIn(ws.home, 'claude');
  const { runner } = await startAgentRunner(ws, hub, token, cleanups, {});
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.snapshots.published?.files['widgets/weather/widget.json'], 10_000, 'runner ready, weather published');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  return { hub, ws, runner, user, cookie, token };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function send(s: Setup, text: string, conversation: 'builder' | 'assistant'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt && run, 20_000, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;

describe('bin/board library search', () => {
  it('a builder run searches the user\'s own widgets with its own rights; an assistant run cannot', async () => {
    const s = await setup();
    const searches = () => s.hub.seen.filter((r) => r.path === '/api/widgets/search').length;
    const built = await send(s, 'Make a weather widget [fake:board library search weather forecast]', 'builder');
    await ended(s, built);
    expect(endOf(s, built).text).toContain('bin/board library search weather forecast: exit 0: One widget of the user\'s fit "weather forecast"');
    expect(searches()).toBe(1);
    const nothing = await send(s, 'Make a clock [fake:board library search alarm clock]', 'builder');
    await ended(s, nothing);
    expect(endOf(s, nothing).text).toContain('bin/board library search alarm clock: exit 0: No widget of the user\'s and no entry of the library fits "alarm clock"');
    // The assistant's: bin/board says so itself; and a command that asks the socket directly is
    // refused there, without the hub hearing of it.
    write(s.ws.dir, 'ask.mjs', `import http from 'node:http';
const req = http.request({ socketPath: process.env.BOARD_SOCKET, path: '/api/widgets/search', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
  let body = '';
  res.on('data', (c) => (body += c));
  res.on('end', () => console.log('search', res.statusCode, JSON.parse(body || '{}').error?.code ?? 'ok'));
});
req.end(JSON.stringify({ q: 'weather' }));
`);
    write(s.ws.dir, 'ask.sh', `#!/bin/sh\n${JSON.stringify(process.execPath)} ask.mjs\n`, 0o755);
    const asked = await send(s, 'Is there a weather widget? [fake:board library search weather] [fake:run ask.sh]', 'assistant');
    await ended(s, asked);
    expect(endOf(s, asked).text).toContain('bin/board library search weather: exit 1: board: This is an assistant run');
    expect(endOf(s, asked).text).toContain('search 403 token_not_allowed');
    expect(searches()).toBe(1 + 1);
  }, 90_000);

  it('the workspace token may not search, and a local board says there is no search', async () => {
    const s = await setup();
    const byToken = await fetch(`${s.hub.url}/api/widgets/search`, { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ q: 'weather' }) });
    expect(byToken.status).toBe(403);
    const local = new MockHub({ mode: 'local' });
    await local.listen();
    cleanups.push(() => local.close());
    const r = await runBoard(s.ws.dir, ['library', 'search', 'weather'], { BOARD_SOCKET: '', BOARD_HUB_URL: local.url, BOARD_TOKEN: '' });
    expect(r.stdout).toContain('This board is local: there is no search here');
    expect(r.status).toBe(0);
    const usage = await runBoard(s.ws.dir, ['library', 'find', 'x'], { BOARD_SOCKET: '', BOARD_HUB_URL: local.url });
    expect(usage.status).toBe(2);
  }, 60_000);
});
