// The hub of the real-Docker test of workspace networks and updates (workspaces-docker.test.ts), as a program in
// a container that the scripts attach to every workspace network as `hub`: the runner's paths on TCP
// 4400 for the workspaces the scripts make (runner/test/mock-hub.ts), and on TCP 4499 what the test
// and the stand-in admin CLI in the same container ask (the test writes that CLI as hub/dist/admin.js):
//
//   POST /control/token/<handle>             -> { token }  a new workspace token; the earlier one stops working
//   GET  /control/state/<handle>             -> { online, connections, agentReports }
//   PUT  /control/busy/<handle> { reasons }  sets what `busy <handle>` says
//   GET  /control/busy/<handle>              -> { reasons }
//   GET  /control/agents/<handle>            -> { lines }  as the hub's `agents <handle>` prints them
//   PUT  /control/sleep/<handle> { state }   what `workspaces` says of it: asleep, awake, …
//   GET  /control/workspaces                 -> { lines }  as the hub's `workspaces` prints them
//   POST /control/wake/<handle>              -> { answer } the hub's `wake <handle>`: waits, at most 90
//                                               seconds, until its runner is connected (the test starts
//                                               its container, as the provisioner would)
//   GET  /control/wakes                      -> { handles } the wakes asked for, in order
//
//   node /work/e2e/scripts/support/stand-in-workspace-hub.ts

import http from 'node:http';
import { MockHub } from '../../../runner/test/mock-hub.ts';

const mock = new MockHub({ host: '0.0.0.0', port: 4400, log: () => {} });
await mock.listen();
const busy = new Map<string, string[]>();
/** The state of each workspace that sleeps or slept, and the wakes asked for. */
const sleeping = new Map<string, string>();
const wakes: string[] = [];
const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'copilot'];

const reply = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (req.url === '/control/workspaces') {
    // As hub/src/admin-commands.ts prints `workspaces`.
    const lines = [...sleeping].sort(([a], [b]) => (a < b ? -1 : 1)).map(([handle, state]) => `${handle.padEnd(20)} ${state.padEnd(15)} since 2026-11-28 12:00:00Z  never woken; 0 wakes in the last day`);
    return reply(res, 200, { lines });
  }
  if (req.url === '/control/wakes') return reply(res, 200, { handles: wakes });
  const m = /^\/control\/(token|state|busy|agents|sleep|wake)\/([a-z0-9][a-z0-9_-]{0,39})$/.exec(req.url ?? '');
  if (!m) return reply(res, 404, {});
  const [, what, handle] = m as unknown as [string, string, string];
  if (what === 'token' && req.method === 'POST') return reply(res, 200, { token: mock.issueToken(handle) });
  const user = mock.user(handle);
  if (what === 'state') return reply(res, 200, { online: mock.online(handle), connections: user.connections, agentReports: user.agentReports });
  if (what === 'busy' && req.method === 'PUT') {
    busy.set(handle, (JSON.parse(text) as { reasons: string[] }).reasons);
    return reply(res, 200, { ok: true });
  }
  if (what === 'busy') return reply(res, 200, { reasons: busy.get(handle) ?? [] });
  if (what === 'sleep' && req.method === 'PUT') {
    sleeping.set(handle, (JSON.parse(text) as { state: string }).state);
    return reply(res, 200, { ok: true });
  }
  if (what === 'wake' && req.method === 'POST') {
    wakes.push(handle);
    if ((sleeping.get(handle) ?? 'awake') === 'awake') return reply(res, 200, { answer: 'awake' });
    for (let i = 0; i < 900 && !mock.online(handle); i++) await new Promise((r) => setTimeout(r, 100));
    if (!mock.online(handle)) return reply(res, 200, { answer: 'not awake: its runner did not connect within 90 seconds' });
    sleeping.set(handle, 'awake');
    return reply(res, 200, { answer: 'awake' });
  }
  if (what === 'agents') {
    // As hub/src/busy.ts's agentLines.
    const lines = [`reported ${user.agentsReportedAt ?? 'never'}`];
    for (const agent of AGENTS) {
      const state = user.agents?.[agent];
      if (!state) continue;
      lines.push(`${agent} ${!state.installed ? 'not-installed' : state.signedIn === true ? 'signed-in' : state.signedIn === false ? 'signed-out' : 'unknown'}`);
    }
    return reply(res, 200, { lines });
  }
  return reply(res, 404, {});
});
// The test asks every few milliseconds; a long keep-alive makes a closed connection rare.
server.keepAliveTimeout = 60_000;
server.listen(4499, '0.0.0.0');
console.log(`${new Date().toISOString()} stand-in hub listening`);

process.on('SIGTERM', () => process.exit(0));
