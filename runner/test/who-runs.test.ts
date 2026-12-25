// Who runs as whom, as far as it can be tested on one machine without Docker: how the runner's
// socket for bin/board decides who is asking, that a script gets its own widget's data and nothing
// else, that no token reaches an agent or a script, what a second run of a kind does, and the
// pieces the container relies on. The rest (the users, the exec services, the packet filter, the
// migration) is in containers.test.ts, which runs real containers.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { place, scriptMay, type Peer, type RunPlace } from '../src/board-socket.ts';
import { loadConfig } from '../src/config.ts';
import { plainSpawn, readUserIds, type Spawner, type UserIds } from '../src/exec.ts';
import { Git } from '../src/git.ts';
import { SecretStore } from '../src/secrets.ts';
import { groupWritable } from '../src/tooling.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, gitEnv, initRepo, memoryLogger as logger, runBoard, tmpDir, until, untilJson, write, writeWorkspace } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const ids: UserIds = { runner: 1001, cli: { claude: 1002, codex: 1003, grok: 1013, agy: 1005, copilot: 1011, opencode: 1012 }, work: 1006, quiet: 1007, script: 1008, repoGroup: 1100, memoryGroup: 1101 };
const builder: RunPlace = { run: 'run_b', mode: 'builder', agent: 'claude', pids: [500], token: 'br_builder' };
const assistant: RunPlace = { run: 'run_a', mode: 'assistant', agent: 'claude', pids: [600, 610], token: 'br_assistant' };
const codexRun: RunPlace = { run: 'run_c', mode: 'assistant', agent: 'codex', pids: [700], token: 'br_codex' };
const peer = (uid: number, chain: number[], sid = chain[chain.length - 1] ?? 0): Peer => ({ uid, gid: uid, pid: chain[0] ?? 0, sid, chain });

describe('who is asking', () => {
  it('a process of the CLI user that descends from a run\'s CLI process gets that run', () => {
    expect(place(peer(1002, [900, 800, 500, 400]), [builder, assistant], [], ids)).toEqual({ kind: 'run', run: builder });
    // The second attempt of a run has a CLI process of its own.
    expect(place(peer(1002, [910, 610, 400]), [builder, assistant], [], ids)).toEqual({ kind: 'run', run: assistant });
  });

  it('a detached process, whose parents no longer lead to the CLI process, is refused', () => {
    expect(place(peer(1002, [950, 401, 300]), [builder, assistant], [], ids)).toMatchObject({ kind: 'refused', reason: 'this process does not belong to a run that is going' });
  });

  it('a process of another CLI\'s user is refused, even below a run\'s CLI process', () => {
    expect(place(peer(1003, [900, 500, 400]), [builder, assistant], [], ids)).toMatchObject({ kind: 'refused' });
    expect(place(peer(1003, [990, 700, 400]), [builder, codexRun], [], ids)).toEqual({ kind: 'run', run: codexRun });
  });

  it('work gets the builder run and quiet the assistant or routine run, and nothing when none is going', () => {
    expect(place(peer(1006, [42]), [builder, assistant], [], ids)).toEqual({ kind: 'run', run: builder });
    expect(place(peer(1007, [43]), [builder, assistant], [], ids)).toEqual({ kind: 'run', run: assistant });
    expect(place(peer(1006, [42]), [assistant], [], ids)).toMatchObject({ kind: 'refused', reason: 'no builder run is going' });
    expect(place(peer(1007, [43]), [builder], [], ids)).toMatchObject({ kind: 'refused', reason: 'no assistant or routine run is going' });
  });

  it('a script is known by the session the script service started for it; anything else of `script` is refused', () => {
    const scripts = [{ widget: 'weather', kind: 'refresh' as const, pid: 300 }, { widget: 'todo', kind: 'connect' as const, pid: 310 }];
    expect(place(peer(1008, [320, 300], 300), [], scripts, ids)).toEqual({ kind: 'script', script: scripts[0] });
    expect(place(peer(1008, [330], 310), [], scripts, ids)).toEqual({ kind: 'script', script: scripts[1] });
    // Its own session (setsid), or a script that has ended: no place.
    expect(place(peer(1008, [340, 300], 340), [], scripts, ids)).toMatchObject({ kind: 'refused' });
    expect(place(peer(1008, [350], 999), [], scripts, ids)).toMatchObject({ kind: 'refused' });
    // A CLI user's process in a script's session is still a CLI user's.
    expect(place(peer(1002, [360], 300), [], scripts, ids)).toMatchObject({ kind: 'refused' });
  });

  it('a script or a job is never taken for a run, also below a run\'s CLI process', () => {
    const withJob: UserIds = { ...ids, job: 1009 };
    const script = { widget: 'todo', kind: 'refresh' as const, pid: 800 };
    // A process of script or job whose parents lead to the builder's CLI process (500).
    expect(place(peer(1008, [900, 500, 400]), [builder, assistant], [], withJob)).toMatchObject({ kind: 'refused' });
    expect(place(peer(1009, [900, 500, 400]), [builder, assistant], [], withJob, [])).toMatchObject({ kind: 'refused' });
    expect(place(peer(1008, [900, 500, 400], 800), [builder], [script], withJob)).toEqual({ kind: 'script', script });
    expect(place(peer(1009, [900, 500, 400], 800), [builder], [], withJob, [script])).toEqual({ kind: 'script', script });
  });

  it('the runner and users that run nothing are refused', () => {
    expect(place(peer(1001, [16]), [builder], [], ids)).toMatchObject({ kind: 'refused', reason: 'this user does not run agents or scripts' });
    expect(place(peer(0, [77]), [builder], [], ids)).toMatchObject({ kind: 'refused' });
    expect(place(peer(1000, [78, 500]), [builder], [], ids)).toMatchObject({ kind: 'refused' });
  });

  it('without users (one machine) the processes alone decide', () => {
    expect(place(peer(501, [900, 500]), [builder], [], null)).toEqual({ kind: 'run', run: builder });
    expect(place(peer(501, [900, 300], 300), [builder], [{ widget: 'w', kind: 'refresh', pid: 300 }], null)).toEqual({ kind: 'script', script: { widget: 'w', kind: 'refresh', pid: 300 } });
    expect(place(peer(501, [900, 1]), [builder], [], null)).toMatchObject({ kind: 'refused' });
  });

  it('a script may read and write its own widget\'s data, say its own lines in Today, and nothing else', () => {
    expect(scriptMay('weather', 'GET', '/api/data/weather')).toBe(true);
    expect(scriptMay('weather', 'PUT', '/api/data/weather')).toBe(true);
    expect(scriptMay('weather', 'PUT', '/api/data/todo')).toBe(false);
    expect(scriptMay('weather', 'DELETE', '/api/data/weather')).toBe(false);
    expect(scriptMay('weather', 'PUT', '/api/now')).toBe(false);
    // Nor what the other tiles say in Today, which GET /api/now gives a run.
    expect(scriptMay('weather', 'GET', '/api/now')).toBe(false);
    expect(scriptMay('weather', 'GET', '/api/workspace/secrets')).toBe(false);
    expect(scriptMay('weather', 'GET', '/api/data/weather/x')).toBe(false);
    // Its own tile's lines, and only by replacing them: not another tile's, not the page's, not the placed zone.
    expect(scriptMay('weather', 'PUT', '/api/tile-lines/weather')).toBe(true);
    expect(scriptMay('weather', 'GET', '/api/tile-lines/weather')).toBe(false);
    expect(scriptMay('weather', 'DELETE', '/api/tile-lines/weather')).toBe(false);
    expect(scriptMay('weather', 'PUT', '/api/tile-lines/todo')).toBe(false);
    expect(scriptMay('weather', 'PUT', '/api/tile-lines/weather/x')).toBe(false);
    expect(scriptMay('weather', 'PUT', '/api/tile-lines/@alex/weather')).toBe(false);
    expect(scriptMay('weather', 'PUT', '/api/now-lines')).toBe(false);
    expect(scriptMay('weather', 'POST', '/api/now-lines/dismiss')).toBe(false);
  });
});

// ------------------------------------------------------------------------------- end to end

async function setup(opts: Parameters<typeof startAgentRunner>[4] = {}) {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  fs.cpSync(path.join(TEMPLATE_DIR, 'bin'), path.join(ws.dir, 'bin'), { recursive: true });
  signIn(ws.home, 'claude');
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups, opts);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie, token };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function send(s: Setup, text: string, conversation: 'builder' | 'assistant' = 'builder'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun, timeoutMs = 15_000) => s.hub.waitFor(() => run.endedAt && run, timeoutMs, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;
const fake = (s: Setup, name: string) => path.join(s.ws.home, '.fake-agents', name);

describe('bin/board through the runner', () => {
  it('a refresh script may read and write its own widget\'s data, say its own lines, and nothing else, and has no token', async () => {
    const hubProbe = `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const run = (input, ...args) => { try { return execFileSync(process.execPath, ['../../bin/board', ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) && 'ok'; } catch (e) { return 'refused: ' + String(e.stderr).trim(); } };
const board = (...args) => run('{"n":1}', ...args);
const lines = JSON.stringify([{ text: 'Rain from 15:00', until: new Date(Date.now() + 3600000).toISOString() }]);
const result = {
  token: Object.entries(process.env).filter(([k, v]) => k === 'BOARD_TOKEN' || /^b[wr]_/.test(v ?? '')).map(([k]) => k),
  own: board('data', 'set', 'probe', '-'),
  other: board('data', 'set', 'notes', '-'),
  now: board('now', 'clear'),
  read: board('data', 'get', 'notes'),
  ownLines: run(lines, 'now', 'say', 'probe', '-'),
  otherLines: run(lines, 'now', 'say', 'notes', '-'),
};
fs.writeFileSync('result.json', JSON.stringify(result));
`;
    const s = await setup();
    write(s.ws.dir, 'widgets/probe/widget.json', JSON.stringify({ version: 1, title: 'Probe', refresh: { command: './refresh.mjs', every: '1h' } }));
    write(s.ws.dir, 'widgets/probe/index.html', '<!doctype html><p>probe</p>');
    write(s.ws.dir, 'widgets/probe/refresh.mjs', hubProbe, 0o755);
    const resultFile = path.join(s.ws.dir, 'widgets/probe/result.json');
    // Its result once it is whole: the script may have made the file and not yet written all of it.
    const result = await untilJson<Record<string, unknown>>(resultFile, 20_000, 'the probe script');
    expect(result.token).toEqual([]);
    expect(result.own).toBe('ok');
    expect(result.other).toContain('may read and write the data of its own widget (probe) and say its lines in Today');
    expect(result.now).toContain('may read and write the data of its own widget (probe) and say its lines in Today');
    expect(result.read).toContain('refused');
    expect(result.ownLines).toBe('ok');
    expect(result.otherLines).toContain('may read and write the data of its own widget (probe) and say its lines in Today');
    expect(s.user.data.get('probe')?.data).toEqual({ n: 1 });
    expect(s.user.data.get('notes')).toBeUndefined();
    expect(s.user.tileLines.get('probe')).toEqual([{ text: 'Rain from 15:00', until: expect.any(String) }]);
    expect(s.user.tileLines.has('notes')).toBe(false);
    expect(s.log.events.filter((e) => e.event === 'socket.refused').length).toBeGreaterThanOrEqual(4);
  }, 40_000);

  it('a caller that is neither a run nor a script is refused, and after a run its commands are too', async () => {
    const s = await setup();
    const socket = s.runner.socketPath;
    const outsider = await runBoard(s.ws.dir, ['data', 'get', 'notes'], { BOARD_SOCKET: socket });
    expect(outsider.status).toBe(1);
    expect(outsider.stderr).toContain('The runner did not pass this on: this process does not belong to a run or a script that is going');
    // A builder run's commands get the builder's rights through the socket, and nothing after it.
    const run = await send(s, 'Pin it [fake:board now set notes --reason Built --until +1h]');
    await ended(s, run);
    expect(endOf(s, run).text).toContain('bin/board now set notes --reason Built --until +1h: exit 0');
    expect(s.user.now?.[0]).toMatchObject({ widget: 'notes', by: 'builder' });
    const after = await runBoard(s.ws.dir, ['now', 'clear'], { BOARD_SOCKET: socket });
    expect(after.status).toBe(1);
    expect(s.user.now).toHaveLength(1);
  }, 40_000);

  it('a run\'s commands see the hub\'s refusals in words; an assistant\'s token cannot ask for a refresh', async () => {
    const s = await setup();
    const run = await send(s, 'Refresh [fake:board refresh notes]', 'assistant');
    await ended(s, run);
    // notes has no refresh script: bin/board says so before it asks anybody.
    expect(endOf(s, run).text).toContain('bin/board refresh notes: exit 1');
    write(s.ws.dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes', refresh: { command: './refresh.mjs', every: '1h' } }));
    write(s.ws.dir, 'widgets/notes/refresh.mjs', '#!/bin/sh\nexit 0\n', 0o755);
    await s.hub.waitFor(() => s.user.snapshots.draft?.files['widgets/notes/widget.json']?.includes('refresh'), 10_000, 'the draft with the script');
    const again = await send(s, 'Refresh [fake:board refresh notes]', 'assistant');
    await ended(s, again);
    expect(endOf(s, again).text).toContain('bin/board refresh notes: exit 1: board: The hub refused POST /api/workspace/refresh/notes');
    expect(endOf(s, again).text).toContain('token_not_allowed');
    const build = await send(s, 'Refresh [fake:board refresh notes]');
    await ended(s, build);
    expect(endOf(s, build).text).toContain('bin/board refresh notes: exit 0');
  }, 60_000);

  it('a run\'s command that speaks to the socket itself gets no path its kind may not use; nothing of it reaches the hub', async () => {
    const s = await setup();
    // As a command could do it without bin/board: plain HTTP on the runner's socket.
    write(s.ws.dir, 'ask.mjs', `import http from 'node:http';
const ask = (method, path) => new Promise((resolve) => {
  const req = http.request({ socketPath: process.env.BOARD_SOCKET, path, method, headers: { 'content-type': 'application/json' } }, (res) => {
    let body = '';
    res.on('data', (c) => (body += c));
    res.on('end', () => resolve(res.statusCode + ' ' + (JSON.parse(body || '{}').error?.code ?? 'ok')));
  });
  req.on('error', (e) => resolve('error ' + e.code));
  req.end(method === 'GET' ? undefined : JSON.stringify({ text: 'for another user' }));
});
for (const [method, path] of [['POST', '/api/push/pa_0123456789abcdef'], ['POST', '/api/public/pl_0123456789abcdef/queries/latest'], ['POST', '/api/pages/bob/queries/todo/latest'], ['GET', '/api/explore'], ['GET', '/api/health'], ['GET', '/api/board'], ['POST', '/api/workspace/refresh/notes'], ['GET', '/api/check']]) {
  console.log(method, path, await ask(method, path));
}
`);
    write(s.ws.dir, 'ask.sh', `#!/bin/sh\n${JSON.stringify(process.execPath)} ask.mjs\n`, 0o755);
    for (const conversation of ['assistant', 'builder'] as const) {
      const before = s.hub.seen.length;
      const run = await send(s, 'Ask [fake:run ask.sh]', conversation);
      await ended(s, run);
      const text = endOf(s, run).text;
      for (const path of ['/api/push/pa_0123456789abcdef', '/api/public/pl_0123456789abcdef/queries/latest', '/api/pages/bob/queries/todo/latest', '/api/explore', '/api/health', '/api/board']) {
        expect(text, `${conversation} ${path}`).toContain(`${path} 403 token_not_allowed`);
      }
      expect(text).toContain(conversation === 'assistant' ? 'POST /api/workspace/refresh/notes 403 token_not_allowed' : 'POST /api/workspace/refresh/notes 4');
      expect(text).toContain('GET /api/check 200 ok');
      const reached = s.hub.seen.slice(before).map((r) => r.path);
      expect(reached.filter((p) => /^\/api\/(push|public|pages|explore|health|board)/.test(p)), conversation).toEqual([]);
      expect(reached).toContain('/api/check');
      expect(s.log.events.some((e) => e.event === 'socket.refused' && e.fields.path === '/api/push/pa_0123456789abcdef')).toBe(true);
    }
  }, 60_000);

  it('every command of bin/board works through the socket with a builder\'s and with an assistant\'s run token, as far as the hub allows', async () => {
    const s = await setup();
    const commands = [
      'data get notes', 'widgets', 'now', 'now set notes --reason R --until +1h', 'now remove notes', 'now clear', 'check',
      'routine list', 'routine add --title T --every 60 --prompt P', 'shares', 'shared', 'secrets', 'refresh notes', 'suggest-build Make a clock',
    ];
    const exits = async (conversation: 'builder' | 'assistant') => {
      const run = await send(s, `Try ${commands.map((c) => `[fake:board ${c}]`).join(' ')}`, conversation);
      await ended(s, run, 60_000);
      const text = endOf(s, run).text;
      return Object.fromEntries(commands.map((c) => [c, Number(new RegExp(`bin/board ${c.replace(/[+]/g, '\\+')}: exit (\\d+)`).exec(text)?.[1])]));
    };
    write(s.ws.dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes', refresh: { command: './refresh.mjs', every: '1h' } }));
    write(s.ws.dir, 'widgets/notes/refresh.mjs', '#!/bin/sh\nexit 0\n', 0o755);
    await s.hub.waitFor(() => s.user.snapshots.draft?.files['widgets/notes/widget.json']?.includes('refresh'), 10_000, 'the draft with the script');
    const builder = await exits('builder');
    const assistant = await exits('assistant');
    // 0 works; 1 is the hub's (or bin/board's own) refusal, said in words. `secrets` works for a
    // builder against this mock; the real hub has no GET /api/workspace/secrets yet (404).
    expect(builder).toEqual({ ...Object.fromEntries(commands.map((c) => [c, 0])), 'suggest-build Make a clock': 1 });
    expect(assistant).toEqual({ ...Object.fromEntries(commands.map((c) => [c, 0])), secrets: 1, 'refresh notes': 1 });
  }, 120_000);

  it('bin/board says that the runner cannot be reached (exit 3) when its socket is gone', async () => {
    const dir = tmpDir();
    writeWorkspace(dir);
    fs.cpSync(path.join(TEMPLATE_DIR, 'bin'), path.join(dir, 'bin'), { recursive: true });
    const res = await runBoard(dir, ['data', 'get', 'notes'], { BOARD_SOCKET: path.join(dir, 'no-such.sock') });
    expect(res.status).toBe(3);
    expect(res.stderr).toContain("Cannot reach this workspace's runner");
  });
});

describe('one run of a kind at a time', () => {
  it('a run that arrives while one of its kind is going stops the earlier one, and starts once its place is free', async () => {
    const s = await setup();
    const first = await send(s, 'Long [fake:hang]');
    await s.hub.waitFor(() => fs.existsSync(fake(s, 'run.pid')) && first.status === 'running', 10_000, 'the first run');
    const next = await s.hub.sendTrigger('ann', { type: 'agent-run', run: 'run_next', agent: 'claude', prompt: 'Next', conversation: 'c_next', newConversation: true, mode: 'builder', origin: 'chat', model: null, effort: null, runToken: `br_${'n'.repeat(43)}` }).outcome;
    expect(next).toMatchObject({ ok: true });
    await ended(s, first);
    expect(endOf(s, first)).toMatchObject({ ok: false, error: { kind: 'cancelled', message: 'The server went on to the next run, so this one was stopped.' } });
    await until(() => s.log.events.some((e) => e.event === 'run.end' && e.fields.run === 'run_next'), 15_000, 'the next run');
    expect(s.log.events.find((e) => e.event === 'run.took-over')?.fields).toMatchObject({ run: 'run_next', from: first.id, mode: 'builder' });
    expect(s.log.events.find((e) => e.event === 'run.end' && e.fields.run === 'run_next')?.fields).toMatchObject({ ok: true });
  }, 40_000);

  it('a run whose earlier one cannot be stopped in time ends at once, saying so; a third one is refused meanwhile', async () => {
    const s = await setup({ timings: { run: { limitMs: 60_000, exitWaitMs: 1000, graceMs: 1500, slotWaitMs: 300 } } });
    const first = await send(s, 'Stubborn [fake:stubborn]');
    // Its signal handlers are in place once it says it is working.
    const working = () => (s.user.chat.events.get(first.id) ?? []).map((e) => (e.type === 'text' ? e.text : '')).join('').includes('Working on it');
    await s.hub.waitFor(working, 15_000, 'the stubborn run to work');
    const base = { type: 'agent-run', agent: 'claude', prompt: 'Next', conversation: 'c_next', newConversation: true, mode: 'builder', origin: 'chat', model: null, effort: null };
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_second', runToken: `br_${'s'.repeat(43)}` }).outcome).toMatchObject({ ok: true });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_third', runToken: `br_${'t'.repeat(43)}` }).outcome).toMatchObject({ ok: false, message: 'another builder run is already waiting for the earlier one to stop' });
    await until(() => s.log.events.some((e) => e.event === 'run.not-started' && e.fields.run === 'run_second'), 10_000, 'the second run given up');
    expect(s.log.events.some((e) => e.event === 'run.start' && e.fields.run === 'run_second')).toBe(false);
    // The earlier run ends after all, by SIGKILL.
    await ended(s, first, 20_000);
  }, 40_000);
});

describe('pieces the container relies on', () => {
  it('reads the users and groups of the image', () => {
    const dir = tmpDir();
    write(dir, 'passwd', ['root:x:0:0::/root:/bin/sh', 'runner:x:1001:1001::/home/runner:/usr/sbin/nologin', 'claude:x:1002:1002::/home/claude:/bin/bash', 'codex:x:1003:1003::/home/codex:/bin/bash', 'grok:x:1013:1013::/home/grok:/opt/board/shim/bash', 'agy:x:1005:1005::/home/agy:/bin/bash', 'copilot:x:1011:1011::/home/copilot:/opt/board/shim/bash', 'opencode:x:1012:1012::/home/opencode:/opt/board/shim/bash', 'work:x:1006:1006::/home/work:/bin/bash', 'quiet:x:1007:1007::/home/quiet:/bin/bash', 'script:x:1008:1008::/home/script:/usr/sbin/nologin'].join('\n'));
    write(dir, 'group', ['repo:x:1100:runner,claude', 'memory:x:1101:runner'].join('\n'));
    expect(readUserIds(path.join(dir, 'passwd'), path.join(dir, 'group'))).toEqual(ids);
    // The projects' users, in order, as long as they follow one another.
    fs.appendFileSync(path.join(dir, 'passwd'), '\nproject1:x:1201:1201::/var/lib/board/projects/project1/home:/usr/sbin/nologin\nproject2:x:1202:1202::/var/lib/board/projects/project2/home:/usr/sbin/nologin\nproject4:x:1204:1204::/x:/usr/sbin/nologin\n');
    expect(readUserIds(path.join(dir, 'passwd'), path.join(dir, 'group')).projects).toEqual([1201, 1202]);
    write(dir, 'passwd2', 'runner:x:1001:1001::/home/runner:/bin/sh\n');
    expect(() => readUserIds(path.join(dir, 'passwd2'), path.join(dir, 'group'))).toThrow('the user claude is missing from this image');
  });

  it('takes the workspace token from the runner\'s file, never asking the environment then', () => {
    const dir = tmpDir();
    write(dir, 'token', `bw_${'f'.repeat(43)}\n`);
    const config = loadConfig({ BOARD_HUB_URL: 'http://hub:4400', BOARD_HUB_PLAIN_HTTP_HOST: 'hub', BOARD_TOKEN_FILE: path.join(dir, 'token'), BOARD_TOKEN: 'bw_ignored', WORKSPACE_DIR: dir });
    expect(config).toMatchObject({ token: `bw_${'f'.repeat(43)}` });
    expect(loadConfig({ BOARD_HUB_URL: 'http://hub:4400', BOARD_HUB_PLAIN_HTTP_HOST: 'hub', BOARD_TOKEN_FILE: path.join(dir, 'missing'), WORKSPACE_DIR: dir })).toMatchObject({ error: expect.stringContaining('cannot be read') });
  });

  it('gives a script of another user a BOARD_SECRETS_OUT it can write and not read, and removes it after', async () => {
    const dir = tmpDir();
    const out = path.join(dir, 'script-out');
    fs.mkdirSync(out);
    const store = new SecretStore(path.join(dir, 'secrets.json'), logger(), out);
    const run = await store.beginRun(['A_KEY'], { widget: 'w' });
    const file = run.env.BOARD_SECRETS_OUT!;
    expect(path.dirname(file)).toBe(out);
    expect(path.basename(file)).toMatch(/^out-[0-9a-f]{32}$/);
    expect(fs.statSync(file).mode & 0o777).toBe(0o620);
    fs.appendFileSync(file, 'A_KEY=new-value\n');
    expect(await run.finish(true)).toEqual(['A_KEY']);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('gives a script of a project\'s user its BOARD_SECRETS_OUT in that user\'s folder, and a run as the runner a private one', async () => {
    const dir = tmpDir();
    const out = path.join(dir, 'script-out');
    const projectOut = path.join(dir, 'project-out', 'project2');
    fs.mkdirSync(out);
    fs.mkdirSync(projectOut, { recursive: true });
    const store = new SecretStore(path.join(dir, 'secrets.json'), logger(), out);
    const run = await store.beginRun(['A_KEY'], { widget: 'w' }, projectOut);
    const file = run.env.BOARD_SECRETS_OUT!;
    expect(path.dirname(file)).toBe(projectOut);
    expect(path.basename(file)).toMatch(/^out-[0-9a-f]{32}$/);
    expect(fs.statSync(file).mode & 0o777).toBe(0o620);
    expect(fs.readdirSync(out)).toEqual([]);
    fs.appendFileSync(file, 'A_KEY=from-the-project\nB_KEY=not-declared\n');
    expect(await run.finish(true)).toEqual(['A_KEY']);
    expect(store.values()).toEqual([{ name: 'A_KEY', value: 'from-the-project' }]);
    expect(fs.existsSync(file)).toBe(false);
    // A failed run's lines count for nothing.
    const failed = await store.beginRun(['A_KEY'], { widget: 'w' }, projectOut);
    fs.appendFileSync(failed.env.BOARD_SECRETS_OUT!, 'A_KEY=after-a-failure\n');
    expect(await failed.finish(false)).toEqual([]);
    expect(store.values()).toEqual([{ name: 'A_KEY', value: 'from-the-project' }]);
    expect(fs.readdirSync(projectOut)).toEqual([]);
    // null: a private folder of the runner's, never the folder of `script`.
    const own = await store.beginRun(['A_KEY'], { widget: 'w' }, null);
    const ownFile = own.env.BOARD_SECRETS_OUT!;
    expect([out, projectOut]).not.toContain(path.dirname(ownFile));
    expect(fs.statSync(path.dirname(ownFile)).mode & 0o777).toBe(0o700);
    expect(fs.statSync(ownFile).mode & 0o777).toBe(0o600);
    await own.finish(false);
    expect(fs.existsSync(path.dirname(ownFile))).toBe(false);
  });

  it('lets no git call run while every process of work is being ended, and none is cut off', async () => {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    initRepo(dir, env);
    writeWorkspace(dir);
    commitAll(dir, env, 'Initial');
    // Counts the git processes that are running, as the work service would see them.
    let live = 0;
    const counting: Spawner = (command, args, opts) => {
      const child = plainSpawn(command, args, opts);
      live += 1;
      child.on('close', () => (live -= 1));
      return child;
    };
    const g = new Git(dir, env, counting);
    const seen: number[] = [];
    const before = g.run(['status', '--porcelain']);
    const exclusive = g.exclusive(async () => {
      seen.push(live);
      await new Promise((r) => setTimeout(r, 150));
      seen.push(live);
    });
    const during = (async () => {
      await new Promise((r) => setTimeout(r, 30));
      return g.head();
    })();
    const [status, , head] = await Promise.all([before, exclusive, during]);
    expect(seen).toEqual([0, 0]);
    expect(status.code).toBe(0);
    expect(head).toMatch(/^[0-9a-f]{40}$/);
  });

  it('keeps what the runner writes in the repo writable for the group, and folders passing their group on', () => {
    expect(groupWritable(0o644)).toBe(0o664);
    expect(groupWritable(0o755)).toBe(0o775);
    expect(groupWritable(0o600)).toBe(0o660);
    expect(groupWritable(0o755, true)).toBe(0o2775);
  });
});
