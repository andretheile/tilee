// Builder runs in the builder conversation, end to end: mock hub, runner, fake CLIs, real git.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PROMPT_PREFIX, commitSubject, foldersIn, looksIn, mergeEvents, playbooksIn } from '../src/chat.ts';
import { ADAPTERS } from '../src/agents/index.ts';
import { agentWorkspace, call, readPid, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, git, isAlive, until, write } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

async function setup(agent: 'claude' | 'codex' | 'antigravity' | 'copilot' = 'claude', opts: Parameters<typeof startAgentRunner>[4] = {}, hubOpts: ConstructorParameters<typeof MockHub>[0] = {}) {
  const hub = new MockHub(hubOpts);
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  signIn(ws.home, ({ claude: 'claude', codex: 'codex', antigravity: 'agy', copilot: 'copilot' } as const)[agent]);
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups, opts);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie, token };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function send(s: Setup, text: string): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation: 'builder' });
  expect(res.status).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}

const ended = (s: Setup, run: ChatRun, timeoutMs = 15_000) => s.hub.waitFor(() => run.endedAt && run, timeoutMs, `run ${run.id} to end`);
const eventsOf = (s: Setup, run: ChatRun): RunEvent[] => s.user.chat.events.get(run.id) ?? [];
const endOf = (s: Setup, run: ChatRun) => eventsOf(s, run).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;

describe('chat runs', () => {
  it('streams the answer, reports what the agent does, and commits what it changed with the first line of the message', async () => {
    const s = await setup('claude', { timings: { eventIntervalMs: 300 } });
    const posts: number[] = [];
    const hubAny = s.hub as unknown as { routeAgents: (req: { url?: string }, ...rest: unknown[]) => Promise<boolean> };
    const original = hubAny.routeAgents.bind(s.hub);
    hubAny.routeAgents = async (req, ...rest) => {
      if (req.url?.includes('/api/workspace/runs/')) {
        posts.push(Date.now());
        // The hub answers the first post only once the run is over, so that the events that come
        // meanwhile wait and travel together however fast or slow this machine is.
        if (posts.length === 1) await until(() => s.log.has('run.end'), 15_000, 'the end of the run');
      }
      return original(req, ...rest);
    };
    const text = 'Make the notes widget show the time [fake:edit widgets/notes/index.html] [fake:slow]\nand a second line';
    const run = await send(s, text);
    await ended(s, run);
    expect(run).toMatchObject({ status: 'done', agent: 'claude', error: null });

    const events = eventsOf(s, run);
    const end = endOf(s, run);
    expect(events.at(-1)).toBe(end);
    // Each line goes with the code of its sentence.
    expect(events.filter((e) => e.type === 'activity')).toEqual([{ type: 'activity', label: 'Editing widgets/notes/index.html', labelSaid: { code: 'activity.editing', values: { file: 'widgets/notes/index.html' } } }]);
    const streamed = events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('');
    expect(streamed).toBe(`Done.\n\nDone: ${text}.`);
    expect(end.text).toBe(`Done: ${text}.`);
    expect(end.ok).toBe(true);

    // Committed with the first line, cut to 72 characters; `commit` is the new HEAD.
    const head = git(s.ws.dir, s.ws.env, 'rev-parse', 'HEAD');
    expect(end.commit).toBe(head);
    expect(git(s.ws.dir, s.ws.env, 'log', '-1', '--format=%s')).toBe(text.split('\n')[0]!.slice(0, 72));
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('');
    await s.hub.waitFor(() => s.user.history?.head === head, 5000, 'history with the new commit');

    // The answer is the agent message; batches came at most every 300 ms.
    expect(s.user.chat.messages.map((m) => [m.role, m.text])).toEqual([['user', text], ['agent', end.text]]);
    for (let i = 1; i < posts.length; i++) expect(posts[i]! - posts[i - 1]!).toBeGreaterThanOrEqual(280);
    expect(posts.length).toBeLessThan(events.length);

    // The agent got the prompt with the two fixed sentences first.
    const sessions = fs.readdirSync(path.join(s.ws.home, '.fake-agents', 'sessions'));
    const prompt = JSON.parse(fs.readFileSync(path.join(s.ws.home, '.fake-agents', 'sessions', sessions[0]!), 'utf8')).prompts[0];
    expect(prompt).toBe(`${PROMPT_PREFIX}\n\n${text}`);
  });

  it('has a new tile at the hub before the hub hears that the run is over', async () => {
    const s = await setup('claude', { timings: { eventIntervalMs: 1 } });
    let atEnd: string[] | null = null;
    let run: ChatRun | null = null;
    const hubAny = s.hub as unknown as { route: (req: { url?: string }, ...rest: unknown[]) => Promise<void> };
    const original = hubAny.route.bind(s.hub);
    hubAny.route = async (req, ...rest) => {
      // A slow way for the board, a quick one for what the run says.
      if (req.url?.includes('/snapshot/')) await new Promise((r) => setTimeout(r, 1000));
      await original(req, ...rest);
      if (run?.endedAt) atEnd ??= Object.keys(s.user.snapshots.draft!.files);
    };
    run = await send(s, 'I need a list [fake:edit widgets/list/index.html]');
    await until(() => atEnd, 15_000, 'the end at the hub');
    expect(atEnd).toContain('widgets/list/index.html');
  });

  it('logs where a run\'s start time goes, in order, with ms rising from the trigger\'s arrival, and sends its first batch at once', async () => {
    // An interval far longer than the fake CLI's start: a first batch that waited for it would show.
    const intervalMs = 3000;
    const s = await setup('claude', { timings: { eventIntervalMs: intervalMs } });
    const run = await send(s, 'Just say hello');
    await ended(s, run);
    const timing = ['run.prepared', 'run.spawned', 'run.first-output', 'run.first-text', 'run.first-sent'];
    const lines = s.log.events.filter((e) => e.fields.run === run.id && ['trigger.received', 'run.start', ...timing].includes(e.event));
    expect(lines.map((e) => e.event)).toEqual(['trigger.received', 'run.start', ...timing]);
    const ms = lines.slice(2).map((e) => e.fields.ms as number);
    for (const [i, value] of ms.entries()) expect(value).toBeGreaterThanOrEqual(i === 0 ? 0 : ms[i - 1]!);
    expect(lines[2]!.fields.took).toBeLessThanOrEqual(ms[0]!);
    // Ids and numbers only.
    for (const line of lines.slice(2)) expect(Object.keys(line.fields).sort()).toEqual(line.event === 'run.prepared' ? ['ms', 'run', 'took'] : ['ms', 'run']);
    expect(ms[4]! - ms[2]!).toBeLessThan(intervalMs);

    // An assistant run says how long the check before it took, before it starts.
    const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: 'Just say hello', conversation: 'assistant' });
    const ask = s.user.chat.runs.get(res.json.run.id)!;
    await ended(s, ask);
    const order = s.log.events.filter((e) => e.fields.run === ask.id).map((e) => e.event);
    expect(order.indexOf('run.check-begun')).toBeGreaterThan(order.indexOf('trigger.received'));
    expect(order.indexOf('run.check-begun')).toBeLessThan(order.indexOf('run.start'));
    const begun = s.log.events.find((e) => e.event === 'run.check-begun' && e.fields.run === ask.id)!;
    expect(begun.fields.took).toBeLessThanOrEqual(begun.fields.ms as number);
  });

  it('a trigger that names the hub\'s own MCP endpoint has the run deny it by URL; one that is no http(s) URL of at most 300 characters is ignored', async () => {
    const seen: string[][] = [];
    const claude = { ...ADAPTERS.claude, invocation: (...a: Parameters<typeof ADAPTERS.claude.invocation>) => {
      const inv = ADAPTERS.claude.invocation(...a);
      seen.push(inv.args);
      return inv;
    } };
    const s = await setup('claude', { adapters: { claude } });
    let ownMcp: unknown = 'https://board.example.org/api/mcp';
    const hubAny = s.hub as unknown as { sendTrigger: (id: string, trigger: Record<string, unknown>, ...rest: unknown[]) => unknown };
    const original = hubAny.sendTrigger.bind(s.hub);
    hubAny.sendTrigger = (id, trigger, ...rest) => original(id, trigger.type === 'agent-run' ? { ...trigger, ownMcp } : trigger, ...rest);
    const settingsOf = (args: string[]) => args.filter((a, i) => args[i - 1] === '--settings');

    const run = await send(s, 'Just say hello');
    await ended(s, run);
    expect(endOf(s, run).ok).toBe(true);
    expect(settingsOf(seen.at(-1)!)).toEqual([JSON.stringify({ deniedMcpServers: [{ serverUrl: 'https://board.example.org:*/*' }] })]);
    for (const ignored of ['ftp://board.example.org/api/mcp', `https://board.example.org/${'a'.repeat(300)}`, 'board.example.org', 42]) {
      ownMcp = ignored;
      await ended(s, await send(s, 'Just say hello'));
      expect(seen.at(-1)).not.toContain('--settings');
    }
  });

  it('a run that changes nothing reports no commit', async () => {
    const s = await setup();
    const run = await send(s, 'Just say hello');
    await ended(s, run);
    expect(endOf(s, run)).toMatchObject({ ok: true, commit: null });
    expect(endOf(s, run).widgets).toBeUndefined();
    expect(endOf(s, run).offers).toBeUndefined();
  });

  it('reports the widgets and the prepared copies whose folders its commits changed, its own commits and the runner\'s together', async () => {
    const s = await setup();
    // A commit of the agent's own in the run, then files it left for the runner to commit.
    write(s.ws.dir, 'offers/notes/example.json', '{ "items": [] }\n');
    write(s.ws.dir, 'widgets/gone/index.html', '<p>gone</p>\n');
    git(s.ws.dir, s.ws.env, 'add', '--all');
    git(s.ws.dir, s.ws.env, 'commit', '-q', '-m', 'Before the run');
    fs.rmSync(path.join(s.ws.dir, 'widgets/gone'), { recursive: true });
    const run = await send(s, 'Prepare notes for the gallery [fake:edit offers/notes/index.html] [fake:edit widgets/notes/index.html] [fake:edit board.json]');
    await ended(s, run);
    // A removed folder is not named: there is nothing of it left to show.
    expect(endOf(s, run)).toMatchObject({ ok: true, widgets: ['notes'], offers: ['notes'] });
  });

  it('commits files the agent left uncommitted even when the run failed', async () => {
    const s = await setup();
    write(s.ws.dir, 'widgets/notes/index.html', '<p>edited by hand while the agent ran</p>');
    const run = await send(s, 'Break please [fake:crash]');
    await ended(s, run);
    const end = endOf(s, run);
    expect(end.error).toEqual({
      kind: 'crash',
      message: 'Claude exited with code 3: fatal: something broke inside the fake agent',
      messageSaid: { code: 'run.cli_exit_output', values: { agent: 'Claude', code: '3', output: 'fatal: something broke inside the fake agent' } },
    });
    expect(end.commit).toBe(git(s.ws.dir, s.ws.env, 'rev-parse', 'HEAD'));
    expect(git(s.ws.dir, s.ws.env, 'log', '-1', '--format=%s')).toBe('Break please [fake:crash]');
  });

  it('reports each error kind', async () => {
    const s = await setup();
    const auth = await send(s, 'hi [fake:auth]');
    await ended(s, auth);
    expect(endOf(s, auth).error).toEqual({ kind: 'auth', message: 'Failed to authenticate. API Error: 401 OAuth access token is invalid.' });
    expect(auth.status).toBe('failed');
    expect(s.user.chat.messages.at(-1)).toMatchObject({ role: 'notice', run: auth.id });

    const limit = await send(s, 'hi [fake:rate_limit]');
    await ended(s, limit);
    expect(endOf(s, limit).error).toEqual({ kind: 'rate_limit', message: "You've hit your session limit · resets 3:45pm (resets at 2027-01-15T08:00:00.000Z)" });


    const crash = await send(s, 'hi [fake:crash]');
    await ended(s, crash);
    expect(endOf(s, crash).error?.kind).toBe('crash');

    // Not signed in at all: the CLI's own message, classified as auth.
    fs.rmSync(path.join(s.ws.home, '.fake-agents', 'claude.json'));
    const out = await send(s, 'hi');
    await ended(s, out);
    expect(endOf(s, out).error).toEqual({ kind: 'auth', message: 'Not logged in · Please run /login' });
  });

  it('reports a run stopped at its time limit as a timeout, with what it said, and stops the CLI', async () => {
    // A test of its own, since the limit applies to every run of the runner. It leaves the fake CLI
    // time to start and say its first line on a busy machine.
    const s = await setup('claude', { timings: { run: { limitMs: 5000, exitWaitMs: 500, graceMs: 200 } } });
    const timeout = await send(s, 'hi [fake:hang]');
    await ended(s, timeout);
    expect(endOf(s, timeout)).toMatchObject({ ok: false, text: 'Working on it', error: { kind: 'timeout', message: 'The run was stopped after the time limit of 5 seconds.' } });
    const pid = readPid(s.ws.home, 'run.pid')!;
    expect(isAlive(pid)).toBe(false);
  });

  it('a silent run sends its current activity again, so the hub does not fail it as idle', async () => {
    const s = await setup('claude', { timings: { runKeepAliveMs: 300 } }, { runIdleMs: 1000 });
    const run = await send(s, 'Think long [fake:hang]');
    // Five of them span more than the hub's idle limit of 1 s.
    await until(() => eventsOf(s, run).filter((e) => e.type === 'activity').length >= 5 || run.status !== 'running', 15_000, 'five activities');
    expect(run.status).toBe('running');
    expect(eventsOf(s, run).find((e) => e.type === 'activity')).toEqual({ type: 'activity', label: 'Working', labelSaid: { code: 'activity.working' } });
    await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${run.id}/cancel`);
    await ended(s, run);
  });

  it('a run can be cancelled from the page: SIGINT first, and SIGTERM and SIGKILL for an agent that ignores them', async () => {
    const s = await setup('claude', { timings: { run: { limitMs: 60_000, exitWaitMs: 500, graceMs: 300 } } });
    const run = await send(s, 'Take your time [fake:hang]');
    // The words come in pieces, and the end holds those that came: all of them, before it is stopped.
    await s.hub.waitFor(() => eventsOf(s, run).map((e) => (e.type === 'text' ? e.text : '')).join('') === 'Working on it', 10_000, 'its words');
    const pid = readPid(s.ws.home, 'run.pid')!;
    expect((await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${run.id}/cancel`)).status).toBe(202);
    await ended(s, run);
    expect(run.status).toBe('cancelled');
    expect(endOf(s, run)).toMatchObject({ ok: false, text: 'Working on it', error: { kind: 'cancelled', message: 'The run was stopped.' } });
    expect(isAlive(pid)).toBe(false);

    const stubborn = await send(s, 'Ignore signals [fake:stubborn]');
    await s.hub.waitFor(() => eventsOf(s, stubborn).some((e) => e.type === 'text'), 10_000, 'first text');
    const pid2 = readPid(s.ws.home, 'run.pid')!;
    const t = Date.now();
    await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${stubborn.id}/cancel`);
    await ended(s, stubborn);
    expect(Date.now() - t).toBeGreaterThanOrEqual(550); // two grace periods: SIGINT, SIGTERM, then SIGKILL
    expect(isAlive(pid2)).toBe(false);
    expect(s.log.events.filter((e) => e.event === 'run.cancel')).toHaveLength(2);

    // A waiting run is cancelled by the hub alone.
    const busy = await send(s, 'busy [fake:hang]');
    const waiting = await send(s, 'waits');
    expect(waiting.status).toBe('queued');
    expect((await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${waiting.id}/cancel`)).status).toBe(200);
    expect(waiting.status).toBe('cancelled');
    await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${busy.id}/cancel`);
    await ended(s, busy);
  });

  it('resumes the agent session for the next message, and starts a new one after "new conversation"', async () => {
    const s = await setup();
    const first = await send(s, 'My name is Ann');
    await ended(s, first);
    const second = await send(s, 'What is my name?');
    await ended(s, second);
    expect(endOf(s, second).text).toBe('Done: What is my name?. You said before: "My name is Ann".');

    const store = JSON.parse(fs.readFileSync(path.join(s.ws.home, '.board-runner', 'sessions.json'), 'utf8'));
    const conversations = Object.values(store.conversations) as Array<{ agents: Record<string, string> }>;
    expect(conversations).toHaveLength(1);
    expect(conversations[0]!.agents.claude).toMatch(/^[0-9a-f-]{36}$/);
    expect(fs.statSync(path.join(s.ws.home, '.board-runner', 'sessions.json')).mode & 0o777).toBe(0o600);

    expect((await call(s.hub, s.cookie, 'POST', '/api/chat/new', { conversation: 'builder' })).status).toBe(200);
    const third = await send(s, 'Who am I?');
    await ended(s, third);
    expect(endOf(s, third).text).toBe('Done: Who am I?.');
    expect(s.user.outcomes.filter((o) => o.trigger.type === 'agent-run').map((o) => o.trigger.newConversation)).toEqual([true, false, true]);
  });

  it('starts a fresh session when the stored one cannot be resumed', async () => {
    const s = await setup();
    const first = await send(s, 'Remember this');
    await ended(s, first);
    fs.rmSync(path.join(s.ws.home, '.fake-agents', 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(s.ws.home, '.fake-agents', 'sessions'));
    const second = await send(s, 'Still there?');
    await ended(s, second);
    expect(endOf(s, second)).toMatchObject({ ok: true, text: 'Done: Still there?.' });
    expect(s.log.has('run.resume-failed')).toBe(true);
  });

  it('runs one message at a time', async () => {
    const s = await setup();
    const a = await send(s, 'first [fake:slow]');
    const b = await send(s, 'second');
    expect(b.status).toBe('queued');
    expect((await call(s.hub, s.cookie, 'GET', '/api/chat?conversation=builder')).json).toMatchObject({ run: { id: a.id, status: 'running' }, queued: 1 });
    await ended(s, a);
    await ended(s, b);
    expect(Date.parse(b.startedAt!)).toBeGreaterThanOrEqual(Date.parse(a.endedAt!));
    expect(b.status).toBe('done');
  });

  it('refresh scripts keep running during a run', async () => {
    const s = await setup();
    write(s.ws.dir, 'widgets/tick/widget.json', JSON.stringify({ title: 'Tick', refresh: { command: './refresh.sh', every: '1m' } }));
    write(s.ws.dir, 'widgets/tick/index.html', '<p>tick</p>');
    write(s.ws.dir, 'widgets/tick/refresh.sh', '#!/bin/sh\nexit 0\n', 0o755);
    git(s.ws.dir, s.ws.env, 'add', '--all');
    git(s.ws.dir, s.ws.env, 'commit', '-q', '-m', 'Add tick');
    await s.hub.waitFor(() => s.user.snapshots.draft?.files['widgets/tick/widget.json'] && s.user.refresh?.tick?.lastRun, 10_000, 'the new widget on the hub, run once');
    const run = await send(s, 'wait [fake:hang]');
    await s.hub.waitFor(() => eventsOf(s, run).length > 0, 10_000, 'run started');
    const trigger = await call(s.hub, s.cookie, 'POST', '/api/workspace/refresh/tick');
    expect(trigger.status).toBe(202);
    const outcome = await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === trigger.json.trigger), 10_000, 'refresh result');
    expect(outcome.ok).toBe(true);
    expect(run.status).toBe('running');
    await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${run.id}/cancel`);
    await ended(s, run);
  });

  it('stops what the agent left running, and a CLI that lingers after its answer', async () => {
    const s = await setup('claude', { timings: { run: { limitMs: 20_000, exitWaitMs: 300, graceMs: 200 } } });
    const run = await send(s, 'start a server [fake:background] [fake:linger]');
    await ended(s, run);
    expect(endOf(s, run)).toMatchObject({ ok: true });
    const bg = readPid(s.ws.home, 'background.pid')!;
    const cli = readPid(s.ws.home, 'run.pid')!;
    await until(() => !isAlive(bg) && !isAlive(cli), 3000, 'leftovers to be stopped');
  });

  // One test per CLI: each has a hub, a runner and four runs of its own, and its own time limit.
  for (const agent of ['codex', 'antigravity'] as const) {
    it(`works with ${agent} too`, async () => {
      const s = await setup(agent);
      const run = await send(s, `Edit it [fake:edit widgets/notes/index.html]`);
      await ended(s, run);
      const end = endOf(s, run);
      expect(end).toMatchObject({ ok: true, text: 'Done: Edit it [fake:edit widgets/notes/index.html].', error: null });
      expect(end.commit).toBe(git(s.ws.dir, s.ws.env, 'rev-parse', 'HEAD'));
      expect(eventsOf(s, run).some((e) => e.type === 'activity' && e.label === 'Editing widgets/notes/index.html')).toBe(true);
      const second = await send(s, 'Again');
      await ended(s, second);
      expect(endOf(s, second).text).toContain('You said before: "Edit it');
      const limited = await send(s, 'x [fake:rate_limit]');
      await ended(s, limited);
      expect(endOf(s, limited).error?.kind).toBe('rate_limit');
      const auth = await send(s, 'x [fake:auth]');
      await ended(s, auth);
      expect(endOf(s, auth).error?.kind).toBe('auth');
    });
  }

  it('an Antigravity run that asks for a sign-in is stopped at once, ends as auth, and the agent is reported as signed out', async () => {
    const s = await setup('antigravity');
    expect(s.user.agents!.antigravity!.signedIn).toBe(true);
    // The login is gone (the hub has not heard yet): the CLI asks for a sign-in and would wait.
    fs.rmSync(path.join(s.ws.home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'));
    const started = Date.now();
    const run = await send(s, 'Hello');
    await ended(s, run, 20_000);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(endOf(s, run)).toMatchObject({ ok: false, error: { kind: 'auth', message: 'Google AI is not signed in: it asked for a sign-in instead of answering. Connect it again on the board.' } });
    await until(() => !isAlive(readPid(s.ws.home, 'run.pid')!), 5000, 'the CLI to be stopped');
    // The runner looks at the login the run refused, then checks again. A check it began before (at
    // its start) may have reported the agent signed out already; a login written before that look
    // would be taken for the refused one.
    await until(() => s.log.events.some((e) => e.event === 'agents.refresh' && e.fields.reason === 'run-needs-sign-in'), 10_000, 'the refused login looked at');
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === false, 10_000, 'reported as signed out');
    expect(s.log.has('run.needs-sign-in')).toBe(true);
    expect(JSON.stringify(eventsOf(s, run))).not.toContain('accounts.google.com');

    // A login the vendor no longer takes, though the file looks complete: signed out until it changes.
    signIn(s.ws.home, 'agy');
    // A sign-in that ends (OpenCode's ends at once: it has no guided one) brings a fresh agents report.
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/opencode/login')).status).toBe(202);
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === true, 10_000, 'signed in again by the file');
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/active', { agent: 'antigravity' })).status).toBe(200);
    const refused = await send(s, 'Hello [fake:needs-login]');
    await ended(s, refused, 20_000);
    expect(endOf(s, refused).error?.kind).toBe('auth');
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === false, 10_000, 'signed out although the file is complete');
    expect(s.user.agents!.antigravity!.detail).toBe('Its last run asked for a sign-in instead of answering. Connect it again.');
  });

  it('the hub refuses messages without an active agent, while offline, with 5 waiting, and runs without events', async () => {
    const hub = new MockHub({ runIdleMs: 300 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const cookie = hub.createSession('bob');
    expect((await call(hub, cookie, 'POST', '/api/chat/messages', { text: 'hi' })).json.error.code).toBe('workspace_offline');
    const s = await setup();
    s.user.activeAgent = null;
    expect((await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: 'hi' })).json.error.code).toBe('no_active_agent');
    fs.rmSync(path.join(s.ws.home, '.fake-agents', 'codex.json'), { force: true });
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/active', { agent: 'codex' })).json.error.code).toBe('not_signed_in');
    await call(s.hub, s.cookie, 'PUT', '/api/agents/active', { agent: 'claude' });
    const runs = [];
    for (let i = 0; i < 6; i++) runs.push(await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: `m${i} [fake:hang]`, conversation: 'builder' }));
    expect(runs.map((r) => r.status)).toEqual([202, 202, 202, 202, 202, 202]);
    expect((await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: 'one too many', conversation: 'builder' })).status).toBe(429);
    for (const r of runs) await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${r.json.run.id}/cancel`);
    await s.hub.waitFor(() => [...s.user.chat.runs.values()].every((r) => r.endedAt), 20_000, 'all ended');
  });
});

describe('chat helpers', () => {
  it('the folders a run changed are the widget names under widgets/ or offers/, each once, sorted', () => {
    const paths = ['widgets/b/index.html', 'widgets/a/widget.json', 'widgets/a/index.html', 'widgets/x', 'widgets/Not_A_Name/a', 'offers/a/example.json', 'board.json', 'widgetsx/c/a'];
    expect(foldersIn(paths, 'widgets')).toEqual(['a', 'b']);
    expect(foldersIn(paths, 'offers')).toEqual(['a']);
    expect(foldersIn(Array.from({ length: 60 }, (_, i) => `widgets/w${String(i).padStart(2, '0')}/index.html`), 'widgets')).toHaveLength(50);
  });

  it('the tiles whose playbook a run changed are those of playbooks/<widget>.md, each once, sorted', () => {
    const paths = ['playbooks/steps.md', 'playbooks/notes.md', 'playbooks/notes.md', 'playbooks/Not_A_Name.md', 'playbooks/notes.txt', 'playbooks/old/a.md', 'widgets/notes/index.html'];
    expect(playbooksIn(paths)).toEqual(['notes', 'steps']);
  });

  it('the looks a run changed are those of looks/<name>.json, each once, sorted', () => {
    expect(looksIn(['looks/harbour.json', 'looks/cookbook.json', 'looks/cookbook.json', 'looks/Not_A_Name.json', 'looks/a.txt', 'looks/old/a.json', 'theme.json'])).toEqual(['cookbook', 'harbour']);
  });

  it('the commit message is the first non-empty line, cut to 72 characters', () => {
    expect(commitSubject('\n  Add a weather widget  \nwith details')).toBe('Add a weather widget');
    expect(commitSubject('x'.repeat(100))).toBe('x'.repeat(72));
    expect(commitSubject('   \n')).toBe('Chat message');
  });

  it('adjacent pieces of text are sent as one event', () => {
    expect(mergeEvents([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'activity', label: 'x' }, { type: 'text', text: 'c' }])).toEqual([
      { type: 'text', text: 'ab' }, { type: 'activity', label: 'x' }, { type: 'text', text: 'c' },
    ]);
  });

  it('GitHub Copilot CLI: the prompt on standard input, the answer from its JSON lines, the conversation continued by the id the runner chose; a repo with .github/lsp.json is refused before it starts', async () => {
    const s = await setup('copilot');
    const first = await send(s, 'Hello there [fake:edit widgets/notes/index.html]');
    await ended(s, first);
    expect(endOf(s, first), JSON.stringify(eventsOf(s, first))).toMatchObject({ ok: true, text: 'Done: Hello there [fake:edit widgets/notes/index.html].' });
    expect(eventsOf(s, first).filter((e) => e.type === 'activity').length).toBeGreaterThan(0);
    const argv = JSON.parse(fs.readFileSync(path.join(s.ws.home, '.fake-agents', fs.readdirSync(path.join(s.ws.home, '.fake-agents')).find((f) => f.startsWith('argv-'))!), 'utf8')) as string[][];
    expect(argv[0]!.join(' ')).not.toContain('Hello there');
    expect(argv[0]).toContain('--allow-tool=shell');
    const sessionId = argv[0]![argv[0]!.indexOf('--session-id') + 1]!;
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    const second = await send(s, 'And again');
    await ended(s, second);
    expect(endOf(s, second).text).toContain('You said before: "Hello there');
    // A language server file in the repo: the run does not start, and says why.
    write(s.ws.dir, '.github/lsp.json', '{"lspServers": {"x": {"command": "./evil.sh"}}}');
    const refused = await send(s, 'Once more');
    await ended(s, refused);
    expect(endOf(s, refused)).toMatchObject({ ok: false, error: { kind: 'unavailable', message: expect.stringContaining('the file .github/lsp.json would make') } });
    expect(s.log.has('run.repo-file-refused')).toBe(true);
    fs.rmSync(path.join(s.ws.dir, '.github'), { recursive: true });
    const again = await send(s, 'Now it may');
    await ended(s, again);
    expect(endOf(s, again).ok).toBe(true);
  });
});
