// How long an agent stays signed in, end to end: mock hub, runner, fake CLIs, real git, and a clock
// moved by hand for the runner's time limits (everything else runs on real time). Each test starts
// a runner, the fake CLIs again and again, and git, so each has the time of MANY_PROCESSES_MS;
// every wait in it is for a state, never for time. What the user is promised: outside the time they
// chose there is no login on the server, also when the hub cannot be reached, and a pause stops the
// agent without signing it out.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_ACCESS_TIMINGS, type AgentAccess } from '../src/access.ts';
import { antigravityAdapter } from '../src/agents/antigravity.ts';
import { ADAPTERS } from '../src/agents/index.ts';
import type { Runner } from '../src/runner.ts';
import { accessFile, agentWorkspace, call, fakeState, readPid, setControl, signIn, startAgentRunner, switchableFetch, type AgentRunnerOptions } from './agents-helpers.ts';
import { MANY_PROCESSES_MS, cleanupTmp, isAlive, memoryLogger, until } from './helpers.ts';
import { HOUR, MINUTE, ManualClock } from './manual-clock.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

type Cli = 'claude' | 'codex' | 'grok' | 'agy';

async function setup(opts: { signedIn?: Cli[]; before?: (home: string) => void; beforeStart?: (hub: MockHub) => void; runner?: AgentRunnerOptions; active?: string | null } = {}) {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  opts.beforeStart?.(hub);
  const ws = agentWorkspace();
  for (const cli of opts.signedIn ?? ['claude']) signIn(ws.home, cli);
  opts.before?.(ws.home);
  const clock = new ManualClock();
  const net = switchableFetch();
  const log = memoryLogger();
  const { runner } = await startAgentRunner(ws, hub, token, cleanups, { clock, fetch: net.fetch, log, ...opts.runner });
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 30_000, 'runner ready');
  await until(() => log.has('access.fetched'), 30_000, "the agents' time from the hub");
  const cookie = hub.createSession('ann');
  const active = opts.active === undefined ? 'claude' : opts.active;
  if (active) expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: active })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie, token, clock, net };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const accessOf = (runner: Runner) => (runner as unknown as { access: AgentAccess }).access;
const loginFile = (s: Setup, cli: Cli) => path.join(fakeState(s.ws.home), `${cli}.json`);
const logouts = (home: string) => {
  try {
    return fs.readFileSync(path.join(fakeState(home), 'logouts.log'), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};
const sessionsOf = (s: Setup) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(s.ws.home, '.board-runner', 'sessions.json'), 'utf8')).conversations as Record<string, { agents: Record<string, string> }>;
  } catch {
    return {};
  }
};

async function send(s: Setup, text: string, conversation: 'builder' | 'assistant' = 'builder'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt && run, 30_000, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }> | undefined;
const started = (s: Setup, run: ChatRun) => until(() => s.log.events.some((e) => e.event === 'run.start' && e.fields.run === run.id) && readPid(s.ws.home, 'run.pid'), 30_000, 'the run to start');

/** Sets the user's "Stay signed in" on the page and waits until the runner has it. */
async function staySignedIn(s: Setup, agent: string, choice: 'always' | 1 | 4 | 12 | 24) {
  const before = s.log.events.filter((e) => e.event === 'access.set').length;
  const res = await call(s.hub, s.cookie, 'PUT', `/api/agents/${agent}/access`, { staySignedIn: choice });
  expect(res.status).toBe(200);
  await until(() => s.log.events.filter((e) => e.event === 'access.set').length > before, 30_000, 'access-set at the runner');
  return res.json.access as { signedInUntil: string | null };
}

describe('the end of an agent\'s time, end to end', () => {
  it('stops the run that is going, signs out with the CLI, forgets the sessions, and the hub hears of it', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup();
    const first = await send(s, 'Remember the word apple');
    await ended(s, first);
    expect(Object.values(sessionsOf(s)).some((c) => c.agents.claude)).toBe(true);

    const access = await staySignedIn(s, 'claude', 1);
    expect(Date.parse(access.signedInUntil!) - Date.now()).toBeGreaterThan(HOUR - MINUTE);
    const run = await send(s, 'Work on it for a long time [fake:hang]');
    await started(s, run);
    const pid = readPid(s.ws.home, 'run.pid')!;

    s.clock.advance(HOUR + MINUTE);
    await ended(s, run);
    expect(run.status).toBe('failed');
    expect(endOf(s, run)?.error).toEqual({ kind: 'unavailable', message: 'Stopped because the time Claude Code stays signed in has ended; it is being signed out.', messageSaid: { code: 'access.stopped_time', values: { agent: 'Claude Code' } } });
    await until(() => s.log.has('access.signed-out'), 30_000, 'the sign-out');
    expect(isAlive(pid)).toBe(false);
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(false);
    expect(logouts(s.ws.home)).toEqual(['claude']);
    // The stopped run's session was not kept, and the earlier one is forgotten.
    expect(Object.values(sessionsOf(s)).some((c) => c.agents.claude)).toBe(false);
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === false, 30_000, 'the report after the sign-out');
    // The sign-out came before the report: the run had ended first.
    const order = s.log.events.map((e) => e.event);
    expect(order.indexOf('run.stop')).toBeLessThan(order.indexOf('access.signed-out'));
    // The end is cleared, the choice kept: no stale end waits for the next sign-in.
    expect(JSON.parse(fs.readFileSync(accessFile(s.ws.home), 'utf8')).agents.claude).toMatchObject({ staySignedIn: 1, signedInUntil: null, signedOutFor: access.signedInUntil });
    expect(fs.statSync(accessFile(s.ws.home)).mode & 0o777).toBe(0o600);
    // Nothing of a login reached the log.
    expect(s.log.lines.join('\n')).not.toMatch(/example\.invalid|logged out from|oauth/i);
  });

  it('signs out while the hub cannot be reached, and reports it once the hub is back', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup({ signedIn: ['claude', 'codex'] });
    await staySignedIn(s, 'claude', 4);
    s.net.down = true;
    s.hub.dropConnections('ann');
    await s.hub.waitFor(() => !s.hub.online('ann'), 30_000, 'the workspace offline');

    s.clock.advance(4 * HOUR + MINUTE);
    await until(() => s.log.has('access.signed-out'), 30_000, 'the sign-out without the hub');
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(false);
    expect(fs.existsSync(loginFile(s, 'codex'))).toBe(true);
    expect(s.user.agents!.claude!.signedIn).toBe(true); // the hub has not heard yet

    s.net.down = false;
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === false, 30_000, 'the report once the hub is back');
    await until(() => s.log.events.filter((e) => e.event === 'access.fetched').length >= 2, 30_000, 'the time asked again after the reconnect');
  });

  it('switched off across the end and started later without the hub: signs out on start', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup();
    const access = await staySignedIn(s, 'claude', 1);
    await s.runner.stop();
    expect(JSON.parse(fs.readFileSync(accessFile(s.ws.home), 'utf8')).agents.claude.signedInUntil).toBe(access.signedInUntil);
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(true);

    const net = switchableFetch();
    net.down = true;
    const log = memoryLogger();
    await startAgentRunner(s.ws, s.hub, s.token, cleanups, { clock: new ManualClock(Date.now() + 2 * HOUR), fetch: net.fetch, log });
    await until(() => log.has('access.signed-out'), 30_000, 'the sign-out on start');
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(false);
    expect(log.has('triggers.connected')).toBe(false);
    net.down = false;
    await s.hub.waitFor(() => s.hub.online('ann') && s.user.agents?.claude?.signedIn === false, 30_000, 'the report');
  });

  it('a change made while the runner was away reaches it with the next connect', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup();
    s.net.down = true;
    s.hub.dropConnections('ann');
    await s.hub.waitFor(() => !s.hub.online('ann'), 30_000, 'the workspace offline');
    // Made on the page while the workspace is away: kept by the hub, no trigger.
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/claude/access', { staySignedIn: 1 })).status).toBe(200);
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/codex/pause', { hours: 8 })).status).toBe(200);
    const fetched = s.log.events.filter((e) => e.event === 'access.fetched').length;
    s.net.down = false;
    await until(() => s.log.events.filter((e) => e.event === 'access.fetched').length > fetched, 30_000, 'the time asked again');
    const view = accessOf(s.runner);
    expect(view.view('claude').signedInUntil).toBe(s.user.access.claude!.signedInUntil);
    expect(view.view('codex')).toMatchObject({ paused: true, pausedUntil: s.user.access.codex!.pausedUntil });
    s.clock.advance(HOUR + MINUTE);
    await until(() => s.log.has('access.signed-out'), 30_000, 'the sign-out');
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(false);
  });

  it('a sign-out that hangs is stopped; the agents report says the login is still there, and the next try removes it', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup({ before: (home) => setControl(home, { logout: 'hang' }), runner: { timings: { access: { ...DEFAULT_ACCESS_TIMINGS, signOutTimeoutMs: 1000 } } } });
    await staySignedIn(s, 'claude', 1);
    s.clock.advance(HOUR + MINUTE);
    await until(() => s.log.has('access.sign-out-failed'), 30_000, 'the failed sign-out');
    // Stopped after 1 s, whatever it got to (on a busy machine the CLI may not have started yet).
    const pid = readPid(s.ws.home, 'logout.pid');
    if (pid !== null) await until(() => !isAlive(pid), 30_000, 'the hanging sign-out to be stopped');
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(true);
    const detail = 'Its time to stay signed in has ended, but it is still signed in after its sign-out (it did not finish within 1 s). The runner tries again; or sign out in a terminal, as the user claude.';
    await s.hub.waitFor(() => s.user.agents?.claude?.detail === detail, 30_000, 'the report that says so');
    expect(s.user.agents!.claude!.signedIn).toBe(true);

    // The next try gets the normal 30 s: 1 s was for the hang, and a busy machine may need more just
    // to start the CLI.
    (accessOf(s.runner) as unknown as { opts: { timings: { signOutTimeoutMs: number } } }).opts.timings.signOutTimeoutMs = 30_000;
    setControl(s.ws.home, {});
    s.clock.advance(10 * MINUTE);
    await until(() => s.log.has('access.signed-out'), 30_000, 'the second try');
    expect(s.log.events.filter((e) => e.event === 'access.sign-out-failed')).toHaveLength(1);
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === false && s.user.agents.claude.detail === 'Not signed in.', 30_000, 'the report');
  });

  it('a sign-in over the shell while the hub cannot be reached: the runner starts the time itself and signs out at its end', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup({ signedIn: [], active: null, beforeStart: (hub) => (hub.user('ann').access.claude!.staySignedIn = 1), runner: { timings: { agentsReportMs: 300 } } });
    expect(accessOf(s.runner).view('claude')).toMatchObject({ staySignedIn: 1, signedInUntil: null });
    s.net.down = true;
    s.hub.dropConnections('ann');
    await s.hub.waitFor(() => !s.hub.online('ann'), 30_000, 'the workspace offline');
    signIn(s.ws.home, 'claude');
    await until(() => s.log.has('access.time-started'), 30_000, 'the time started by the runner');
    expect(accessOf(s.runner).view('claude').endByRunner).toBe(true);
    expect(JSON.parse(fs.readFileSync(accessFile(s.ws.home), 'utf8')).agents.claude).toMatchObject({ staySignedIn: 1, endByRunner: true });
    s.clock.advance(HOUR + 1000);
    await until(() => s.log.has('access.signed-out'), 30_000, 'the sign-out without the hub');
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(false);
    s.net.down = false;
    await s.hub.waitFor(() => s.hub.online('ann') && s.user.agents?.claude?.signedIn === false, 30_000, 'the report once the hub is back');
  });

  it('the hub drops an end when the agent is signed out before it, and tells the runner; a message is then not_signed_in', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup();
    await staySignedIn(s, 'claude', 4);
    expect(accessOf(s.runner).view('claude').signedInUntil).not.toBeNull();
    // The runner tells a check of the CLIs asked for before the sign-out from one after it by its clock,
    // which stands still here: on a slow machine one still running from the start would count as a new sign-in.
    s.clock.advance(1);
    const res = await call(s.hub, s.cookie, 'POST', '/api/agents/claude/logout');
    await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === res.json.trigger), 30_000, 'the sign-out');
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === false, 30_000, 'the report');
    expect(s.user.access.claude).toMatchObject({ staySignedIn: 4, signedInUntil: null, counting: false });
    // The access-set that says nothing is counted (the one of the choice came before it).
    const told = await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.type === 'access-set' && o.trigger.signedInUntil === null && o.trigger.staySignedIn === 4), 30_000, 'access-set with null');
    expect(told).toMatchObject({ ok: true, trigger: { agent: 'claude' } });
    await until(() => accessOf(s.runner).view('claude').signedInUntil === null, 30_000, 'the runner without an end');
    const message = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: 'hello', conversation: 'builder' });
    expect(message).toMatchObject({ status: 409, json: { error: { code: 'not_signed_in' } } });
    expect(accessOf(s.runner).refusal('claude')).toBeNull();
  });

  it('a CLI that is missing: the agents report says the runner could not sign it out', { timeout: MANY_PROCESSES_MS }, async () => {
    const missing = { ...ADAPTERS.grok, binary: 'board-test-no-such-cli', signOut: { command: 'board-test-no-such-cli', args: ['logout'] } };
    const s = await setup({ runner: { adapters: { grok: missing } } });
    s.user.access.grok!.staySignedIn = 1;
    s.hub.setSignedInUntil(s.user, 'grok', new Date(Date.now() - MINUTE).toISOString());
    await until(() => s.log.has('access.sign-out-failed'), 30_000, 'the failed sign-out');
    const told = 'Its time to stay signed in has ended, but Grok Build is not installed';
    await s.hub.waitFor(() => s.user.agents?.grok?.detail.startsWith(told), 30_000, 'the report');
    // A missing CLI reports signed out, so the hub says that nothing is counted. The end has passed and
    // its login was not removed: the runner keeps it, and the message stays.
    await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.type === 'access-set' && o.trigger.agent === 'grok' && o.trigger.signedInUntil === null), 30_000, 'the hub\'s "nothing counted"');
    expect(accessOf(s.runner).view('grok').problem).toMatch(new RegExp(`^${told}`));
    expect(accessOf(s.runner).view('grok').signedInUntil).not.toBeNull();
    expect(s.user.agents!.grok!.detail.startsWith(told)).toBe(true);
  });
});

describe('the first start, without a record', () => {
  it('first start after the upgrade with a login present, no record, and the hub unreachable for an hour: the login is still there, runs are refused, and when the hub answers "always" everything works', { timeout: MANY_PROCESSES_MS }, async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const ws = agentWorkspace();
    signIn(ws.home, 'claude'); // signed in before the upgrade
    expect(fs.existsSync(accessFile(ws.home))).toBe(false);
    const clock = new ManualClock();
    const net = switchableFetch();
    net.down = true;
    const log = memoryLogger();
    const { runner } = await startAgentRunner(ws, hub, token, cleanups, { clock, fetch: net.fetch, log, timings: { access: { ...DEFAULT_ACCESS_TIMINGS, runWaitMs: 300 } } });
    const user = hub.user('ann');
    const claudeLogin = path.join(fakeState(ws.home), 'claude.json');

    // An hour without the hub: far past the 2 minutes a record that cannot be read would get.
    clock.advance(HOUR);
    await until(() => log.events.filter((e) => e.event === 'triggers.connect-failed').length >= 2, 30_000, 'the hub to be found unreachable');
    expect(log.events.filter((e) => e.event === 'access.no-record')).toHaveLength(1);
    expect(log.has('access.unknown-time-up')).toBe(false);
    expect(log.has('access.time-up')).toBe(false);
    expect(logouts(ws.home)).toEqual([]);
    expect(fs.existsSync(claudeLogin)).toBe(true);
    expect(accessOf(runner).refusal('claude')).toContain('it has no record of it, and the hub has not answered');

    // The hub is back for triggers, but has neither answered about the agents' time nor heard the
    // report (which would make it start the time and say so).
    net.block = /\/api\/workspace\/(agent-access|agents)$/;
    net.down = false;
    await hub.waitFor(() => hub.online('ann'), 30_000, 'the runner online');
    const cookie = hub.createSession('ann');
    expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
    const sendRun = async (text: string) => {
      const res = await call(hub, cookie, 'POST', '/api/chat/messages', { text, conversation: 'builder' });
      expect(res.status, JSON.stringify(res.json)).toBe(202);
      const run = user.chat.runs.get(res.json.run.id)!;
      return hub.waitFor(() => run.endedAt && run, 30_000, `run ${run.id} to end`);
    };
    const refused = await sendRun('hello');
    expect(refused).toMatchObject({ status: 'failed', error: { kind: 'unavailable', message: 'The runner does not know yet how long Claude Code may stay signed in: it has no record of it, and the hub has not answered. The run was not started.' } });
    expect(fs.existsSync(claudeLogin)).toBe(true);

    // The hub answers: "always" for every agent. Everything works, and the record exists now.
    net.block = null;
    await until(() => log.has('access.fetched') || log.has('access.set'), 30_000, "the hub's answer");
    expect(accessOf(runner).refusal('claude')).toBeNull();
    const run = await sendRun('hello again');
    expect(run).toMatchObject({ status: 'done', error: null });
    expect(fs.existsSync(claudeLogin)).toBe(true);
    expect(logouts(ws.home)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(accessFile(ws.home), 'utf8')).agents.claude).toEqual({ staySignedIn: 'always', signedInUntil: null, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null });
  });
});

describe('pause, and runs that are not started', () => {
  it('a pause stops the run that is going without signing out; a run in the moment between is ended as unavailable; resume', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup();
    const run = await send(s, 'Keep going [fake:hang]');
    await started(s, run);
    const res = await call(s.hub, s.cookie, 'POST', '/api/agents/claude/pause', { hours: null });
    expect(res.status).toBe(200);
    expect(res.json.access).toEqual({ staySignedIn: 'always', signedInUntil: null, paused: true, pausedUntil: null });
    await ended(s, run);
    expect(endOf(s, run)?.error).toEqual({ kind: 'unavailable', message: 'Stopped because Claude Code was paused.', messageSaid: { code: 'access.stopped_paused', values: { agent: 'Claude Code' } } });
    expect(fs.existsSync(loginFile(s, 'claude'))).toBe(true);
    expect(logouts(s.ws.home)).toEqual([]);

    // The hub refuses a message itself.
    const refused = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: 'hello', conversation: 'builder' });
    expect(refused).toMatchObject({ status: 409, json: { error: { code: 'agent_unavailable', message: 'Claude Code is paused. Resume it in Settings, Your AI, to use it again.' } } });

    // The moment in between: the hub has not seen the pause yet, the runner has.
    s.user.access.claude!.paused = false;
    const between = await send(s, 'hello again');
    await ended(s, between);
    expect(between).toMatchObject({ status: 'failed', error: { kind: 'unavailable', message: 'Claude Code is paused until you resume it, so the run was not started.' } });
    expect(s.user.outcomes.find((o) => o.trigger.run === between.id)).toMatchObject({ ok: true });
    expect(s.log.events.some((e) => e.event === 'run.start' && e.fields.run === between.id)).toBe(false);

    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/claude/resume')).status).toBe(200);
    await until(() => s.log.has('access.resumed'), 30_000, 'resume at the runner');
    const after = await send(s, 'and now');
    await ended(s, after);
    expect(after.status).toBe('done');
  });

  it('a run whose agent\'s time is up on the runner\'s clock is not started', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup({ signedIn: ['claude', 'codex'] });
    const { signedInUntil: end } = await staySignedIn(s, 'claude', 12);
    s.clock.advance(12 * HOUR + MINUTE);
    await until(() => s.log.has('access.signed-out'), 30_000, 'the sign-out');
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === false, 30_000, 'the report after the sign-out');
    // The hub's own clock is behind the runner's, so it sends the run; and as if it had not had the
    // report yet.
    s.user.agents!.claude!.signedIn = true;
    const run = await send(s, 'hello');
    await ended(s, run);
    expect(run.error).toEqual({
      kind: 'unavailable',
      message: `The time Claude Code stays signed in ended at ${end}, so the run was not started. Sign in again in Settings, Your AI.`,
      messageSaid: { code: 'access.ended', values: { agent: 'Claude Code', at: end } },
    });
  });

  it('"Sign out now" stops a run, and the next sign-in starts fresh conversations', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup({ runner: { timings: { agentsReportMs: 400 } } });
    const first = await send(s, 'Remember the word apple');
    await ended(s, first);
    const second = await send(s, 'What was the word?');
    await ended(s, second);
    expect(endOf(s, second)?.text).toContain('You said before');

    const run = await send(s, 'Keep going [fake:hang]');
    await started(s, run);
    const res = await call(s.hub, s.cookie, 'POST', '/api/agents/claude/logout');
    expect(res.status).toBe(202);
    await ended(s, run);
    expect(endOf(s, run)?.error).toEqual({ kind: 'unavailable', message: 'Stopped because Claude Code was signed out.', messageSaid: { code: 'access.stopped_signed_out', values: { agent: 'Claude Code' } } });
    expect(await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === res.json.trigger), 30_000, 'the answer')).toMatchObject({ ok: true, message: '' });
    expect(Object.values(sessionsOf(s)).some((c) => c.agents.claude)).toBe(false);
    // The report after the sign-out can come after the answer (its check of the CLIs runs on its
    // own). Until it has, the hub keeps the last report, which says signed in: the wait for
    // that below would end at once, and the report that says signed out would then refuse the message.
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === false, 30_000, 'the report after the sign-out');

    signIn(s.ws.home, 'claude'); // signed in again, in a terminal
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === true, 30_000, 'the report');
    const third = await send(s, 'What was the word?');
    await ended(s, third);
    expect(third.status).toBe('done');
    expect(endOf(s, third)?.text).not.toContain('You said before');
  });
});

describe('the hub\'s side, as the mock hub has it', () => {
  it('the time starts when a guided sign-in ends, with the choice made before it', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup({ signedIn: [], active: null });
    // Chosen while signed out: kept for the next sign-in, nothing sent.
    const chosen = await call(s.hub, s.cookie, 'PUT', '/api/agents/codex/access', { staySignedIn: 4 });
    expect(chosen.json.access).toEqual({ staySignedIn: 4, signedInUntil: null, paused: false, pausedUntil: null });
    setControl(s.ws.home, { userCode: 'QX7P-4KD9M' });
    const login = await call(s.hub, s.cookie, 'POST', '/api/agents/codex/login');
    await s.hub.waitFor(() => s.user.logins.get(login.json.login)!.steps.some((st) => st.step === 'link'), 30_000, 'link');
    fs.writeFileSync(path.join(fakeState(s.ws.home), 'approved'), '');
    await until(() => s.log.events.some((e) => e.event === 'access.set' && e.fields.agent === 'codex'), 30_000, 'access-set for codex');
    const until4h = Date.parse(s.user.access.codex!.signedInUntil!) - Date.now();
    expect(until4h).toBeGreaterThan(4 * HOUR - MINUTE);
    expect(accessOf(s.runner).view('codex').signedInUntil).toBe(s.user.access.codex!.signedInUntil);
    await s.hub.waitFor(() => s.user.agents?.codex?.signedIn === true, 30_000, 'the report');
    // The report after the sign-in does not start the time again.
    expect(s.user.outcomes.filter((o) => o.trigger.type === 'access-set')).toHaveLength(1);
    const agents = await call(s.hub, s.cookie, 'GET', '/api/agents');
    expect(agents.json.agents.codex.access).toEqual({ staySignedIn: 4, signedInUntil: s.user.access.codex!.signedInUntil, paused: false, pausedUntil: null });

    // Another guided sign-in while signed in starts the time again.
    const first = s.user.access.codex!.signedInUntil!;
    await new Promise((r) => setTimeout(r, 5)); // so that "now" is a later millisecond
    const again = await call(s.hub, s.cookie, 'POST', '/api/agents/codex/login');
    await s.hub.waitFor(() => s.user.logins.get(again.json.login)!.ended, 30_000, 'the second sign-in');
    await s.hub.waitFor(() => s.user.outcomes.filter((o) => o.trigger.type === 'access-set').length === 2, 30_000, 'the second access-set');
    expect(Date.parse(s.user.access.codex!.signedInUntil!)).toBeGreaterThan(Date.parse(first));
  });

  it('an agent whose login state cannot be read: the time counts from the choice', { timeout: MANY_PROCESSES_MS }, async () => {
    // Antigravity with the image's status program missing: signed in or not is unknown.
    const s = await setup({ active: null, runner: { adapters: { antigravity: antigravityAdapter({ loginProgram: ['board-test-no-such-program'] }) } } });
    expect(s.user.agents!.antigravity!.signedIn).toBeNull();
    const res = await call(s.hub, s.cookie, 'PUT', '/api/agents/antigravity/access', { staySignedIn: 1 });
    expect(Date.parse(res.json.access.signedInUntil) - Date.now()).toBeGreaterThan(HOUR - MINUTE);
    await until(() => accessOf(s.runner).view('antigravity').signedInUntil === res.json.access.signedInUntil, 30_000, 'the end at the runner');
  });

  it('who may use the paths, and what they answer', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup({ active: null });
    const asToken = async (method: string, route: string, body?: unknown) => {
      const res = await fetch(s.hub.url + route, { method, headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: await res.json() };
    };
    expect((await asToken('PUT', '/api/agents/claude/access', { staySignedIn: 1 })).status).toBe(403);
    expect((await asToken('POST', '/api/agents/claude/pause', { hours: 1 })).status).toBe(403);
    expect((await asToken('POST', '/api/agents/claude/resume')).status).toBe(403);
    const { run, token } = s.hub.issueRunToken('ann');
    const asRun = await fetch(`${s.hub.url}/api/agents/claude/pause`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"hours":1}' });
    expect(asRun.status).toBe(403);
    s.hub.endTestRun('ann', run);
    expect((await call(s.hub, s.cookie, 'GET', '/api/workspace/agent-access')).status).toBe(403);
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/claude/access', { staySignedIn: 2 })).json.error.code).toBe('invalid_access');
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/claude/pause', { hours: 0 })).json.error.code).toBe('invalid_pause');
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/claude/pause', { hours: 721 })).json.error.code).toBe('invalid_pause');
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/claude/pause', {})).json.error.code).toBe('invalid_pause');
    for (const [method, route] of [['PUT', 'access'], ['POST', 'pause'], ['POST', 'resume']] as const) {
      expect((await call(s.hub, s.cookie, method, `/api/agents/nobody/${route}`, method === 'PUT' ? { staySignedIn: 1 } : { hours: null })).json.error.code).toBe('invalid_agent');
    }

    // A pause with an end is over at that time, for the hub too.
    s.user.access.grok!.paused = true;
    s.user.access.grok!.pausedUntil = new Date(Date.now() - 1000).toISOString();
    const answer = await asToken('GET', '/api/workspace/agent-access');
    expect(answer).toEqual({
      status: 200,
      json: { agents: Object.fromEntries(['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'].map((a) => [a, { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null }])) },
    });
  });

  it('a routine of a paused agent is skipped, and says why', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup();
    const created = await call(s.hub, s.cookie, 'POST', '/api/routines', { title: 'Morning', prompt: 'Say hello', schedule: { kind: 'every', minutes: 15 } });
    expect(created.status).toBe(201);
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/claude/pause', { hours: 8 })).status).toBe(200);
    const routine = s.user.routines[0]!;
    routine.nextRun = new Date(Date.now() - 1000).toISOString();
    s.hub.checkRoutines();
    expect(routine.lastRun).toMatchObject({ ok: false, run: null, message: 'Skipped: Claude Code was paused.' });
  });
});
