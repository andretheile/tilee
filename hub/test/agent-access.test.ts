// Limiting how long an agent is available: "Stay signed in" and the pause, as
// the hub keeps them, tells the runner about them, and refuses what needs the model while an agent
// is paused or its time is up. Refusals first: no token uses the three paths, nothing starts while
// paused or after the time, not even a run that already waited in the queue. The clock is the
// hub's option, so the tests move time instead of waiting.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentsResponse, ChatResponse, RoutinesResponse } from '../src/shared/types.ts';
import { createHub } from './test-hub.ts';
import { removeTempDirs, serverConfig, waitFor, type EventStream } from './helpers.ts';
import { BASE, createWorld, REPORT, RUNS_WITH, type World } from './world.ts';

const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-11-27T10:00:00.000Z');
let clock = START;
let world: World;
let runner: EventStream;

type Trigger = Record<string, any>;

const signedOut = { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn: false, method: null } } };
const report = (body: unknown) => world.api('PUT', '/api/workspace/agents', { token: 'alice', body });
const triggers = (type?: string) =>
  runner.events.filter((e) => e.event === 'trigger' && (!type || (e.data as Trigger).type === type)).map((e) => e.data as Trigger);
const agents = async () => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body;
const access = async (agent = 'claude') => (await agents()).agents[agent as 'claude']!.access;
const send = (text: string) => world.api('POST', '/api/chat/messages', { as: 'alice', body: { text } });
const iso = (ms: number) => new Date(ms).toISOString();

/** Waits a moment for triggers that should not come. */
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(async () => {
  clock = START;
  world = await createWorld({ now: () => clock, routineTickMs: 0, triggerTimeoutMs: 60_000 });
  world.addUser('alice');
  world.addUser('bob');
  runner = await world.runner('alice');
  expect((await report(REPORT)).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

describe('who may change it (refusals first)', () => {
  it('a workspace token and a run token cannot use the three paths, for themselves or anyone', async () => {
    // The runner's first report started the time (always) and said so: that is all it heard.
    expect(await waitFor(() => triggers('access-set')[0])).toMatchObject({ agent: 'claude', staySignedIn: 'always', signedInUntil: null });
    expect((await send('hello')).status).toBe(202);
    const run = await waitFor(() => triggers('agent-run')[0]);
    const tokens = [`Bearer ${world.tokenFor('alice')}`, `Bearer ${run.runToken}`, `Bearer ${world.tokenFor('bob')}`];
    for (const authorization of tokens) {
      for (const [method, path, body] of [
        ['PUT', '/api/agents/claude/access', { staySignedIn: 1 }],
        ['POST', '/api/agents/claude/pause', { hours: null }],
        ['POST', '/api/agents/claude/resume', {}],
      ] as const) {
        const res = await world.api(method, path, { headers: { authorization }, body });
        expect(res.status, `${method} ${path}`).toBe(403);
      }
    }
    expect(await access()).toEqual({ staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null });
    await settle();
    expect(triggers().filter((t) => ['access-set', 'pause', 'resume'].includes(t.type))).toHaveLength(1);
  });

  it('the runner\'s own view needs the workspace token: not a session, not a run token', async () => {
    expect((await world.api('GET', '/api/workspace/agent-access', { as: 'alice' })).status).toBe(403);
    expect((await send('hello')).status).toBe(202);
    const run = await waitFor(() => triggers('agent-run')[0]);
    expect((await world.api('GET', '/api/workspace/agent-access', { headers: { authorization: `Bearer ${run.runToken}` } })).status).toBe(403);
    expect((await world.api('GET', '/api/workspace/agent-access')).status).toBe(401);
  });

  it('checks what it is given', async () => {
    for (const body of [{ staySignedIn: 2 }, { staySignedIn: '4' }, { staySignedIn: 'never' }, {}, { staySignedIn: 1, extra: true }]) {
      const res = await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('invalid_access');
    }
    for (const body of [{ hours: 0 }, { hours: -1 }, { hours: 'soon' }, { hours: 24 * 31 }, {}]) {
      const res = await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('invalid_pause');
    }
    expect((await world.api('PUT', '/api/agents/gemini/access', { as: 'alice', body: { staySignedIn: 1 } })).status).toBe(400);
  });
});

describe('stay signed in', () => {
  it('is "always" by default, and GET /api/agents carries the access of each agent', async () => {
    const body = await agents();
    for (const name of ['claude', 'codex', 'grok'] as const) {
      expect(body.agents[name]?.access).toEqual({ staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null });
    }
    // The runner reads every agent, also those it did not report.
    const forRunner = (await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body;
    expect(forRunner).toEqual({
      agents: Object.fromEntries(['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'].map((a) => [a, { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null }])),
    });
  });

  it('a guided sign-in starts the time from the user\'s choice, and the runner hears of it', async () => {
    await report(signedOut);
    // The first report started the time ("always"), the sign-out ended it: the runner heard both, with no end.
    await waitFor(() => (triggers('access-set').length === 2 ? true : undefined));
    expect(triggers('access-set').map((t) => [t.staySignedIn, t.signedInUntil])).toEqual([
      ['always', null],
      ['always', null],
    ]);
    const choose = await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 4 } });
    expect(choose.status, choose.text).toBe(200);
    expect(choose.body.access).toEqual({ staySignedIn: 4, signedInUntil: null, paused: false, pausedUntil: null });
    // Not signed in: nothing counts yet, but the runner knows the choice ("4 and no end"), so that a
    // sign-in it sees while the hub cannot be reached gets this limit too.
    expect(await waitFor(() => triggers('access-set')[2])).toEqual({ id: expect.any(String), type: 'access-set', agent: 'claude', staySignedIn: 4, signedInUntil: null });
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.claude).toEqual({ staySignedIn: 4, signedInUntil: null, paused: false, pausedUntil: null });

    const login = (await world.api('POST', '/api/agents/claude/login', { as: 'alice' })).body.login as string;
    clock += 5 * 60_000;
    expect((await world.api('POST', `/api/workspace/logins/${login}/steps`, { token: 'alice', body: { step: 'done', ok: true, message: '' } })).status).toBe(200);
    const until = iso(clock + 4 * HOUR);
    const set = await waitFor(() => triggers('access-set')[3]);
    expect(set).toEqual({ id: expect.any(String), type: 'access-set', agent: 'claude', staySignedIn: 4, signedInUntil: until });
    expect(await access()).toEqual({ staySignedIn: 4, signedInUntil: until, paused: false, pausedUntil: null });
    // The runner's report that follows does not start it again.
    clock += 1000;
    await report(REPORT);
    await settle();
    expect(triggers('access-set')).toHaveLength(4);
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.claude).toEqual({ staySignedIn: 4, signedInUntil: until, paused: false, pausedUntil: null });

    // A guided sign-in while it is signed in is a new sign-in: the time starts again.
    clock += HOUR;
    const again = (await world.api('POST', '/api/agents/claude/login', { as: 'alice' })).body.login as string;
    await world.api('POST', `/api/workspace/logins/${again}/steps`, { token: 'alice', body: { step: 'done', ok: true, message: '' } });
    expect(await waitFor(() => triggers('access-set')[4])).toMatchObject({ staySignedIn: 4, signedInUntil: iso(clock + 4 * HOUR) });
  });

  it('a report that says signed in while a time counts does not restart it, also when the runner started its own', async () => {
    await report(signedOut);
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 4 } });
    // The runner saw the sign-in while the hub could not be reached, started its own time, and reports at once.
    clock += 30_000;
    await report(REPORT);
    const until = iso(clock + 4 * HOUR);
    expect(await waitFor(() => triggers('access-set').find((t) => t.signedInUntil !== null))).toMatchObject({ staySignedIn: 4, signedInUntil: until });
    const sent = triggers('access-set').length;
    // Later reports that still say signed in (the hourly check, a restart of the runner) change nothing.
    for (const step of [10 * 60_000, HOUR, 2 * HOUR]) {
      clock += step;
      await report({ agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, detail: `check ${step}` } } });
    }
    await settle();
    expect(triggers('access-set')).toHaveLength(sent);
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.claude).toMatchObject({ staySignedIn: 4, signedInUntil: until });
    expect((await access()).signedInUntil).toBe(until);
  });

  it('a sign-in over the server\'s shell starts the time with the runner\'s report', async () => {
    await report(signedOut);
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 1 } });
    clock += 10_000;
    await report(REPORT);
    const set = await waitFor(() => triggers('access-set').find((t) => t.signedInUntil !== null));
    expect(set).toMatchObject({ agent: 'claude', staySignedIn: 1, signedInUntil: iso(clock + HOUR) });
  });

  it('"Extend" and a new choice count from the moment they are made; "always" ends the limit', async () => {
    await report(signedOut);
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 12 } });
    await report(REPORT);
    clock += 3 * HOUR;
    const extend = await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 12 } });
    expect(extend.body.access.signedInUntil).toBe(iso(clock + 12 * HOUR));
    await waitFor(() => triggers('access-set').find((t) => t.signedInUntil === iso(clock + 12 * HOUR)));
    clock += HOUR;
    expect((await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 24 } })).body.access.signedInUntil).toBe(iso(clock + 24 * HOUR));
    const always = await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 'always' } });
    expect(always.body.access).toMatchObject({ staySignedIn: 'always', signedInUntil: null });
    // "always" with no end: no limit.
    await waitFor(() => (triggers('access-set').at(-1)?.staySignedIn === 'always' ? true : undefined));
    expect(triggers('access-set').at(-1)).toMatchObject({ staySignedIn: 'always', signedInUntil: null });
    // Each agent has its own choice.
    expect((await access('codex')).staySignedIn).toBe('always');
  });

  it('after a sign-out the runner hears and reads the choice with no end: never a stale end, never "always"', async () => {
    const forRunner = async () => (await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.claude;
    await report(signedOut);
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 1 } });
    await report(REPORT);
    await waitFor(() => triggers('access-set').find((t) => t.signedInUntil !== null));
    // Signed out before the time was up: the end is gone with the login, everywhere.
    const count = triggers('access-set').length;
    await report(signedOut);
    expect(await waitFor(() => triggers('access-set')[count])).toEqual({ id: expect.any(String), type: 'access-set', agent: 'claude', staySignedIn: 1, signedInUntil: null });
    expect((await access()).signedInUntil).toBeNull();
    expect(await forRunner()).toMatchObject({ staySignedIn: 1, signedInUntil: null });
    // The same report again: nothing new to tell.
    await report(signedOut);
    await settle();
    expect(triggers('access-set')).toHaveLength(count + 1);
    // Signed in again and out by the runner when the time was up: the page keeps when that was; the
    // runner hears the choice and no end, not the end that passed.
    await report(REPORT);
    const until = iso(clock + HOUR);
    clock += HOUR + 1000;
    const before = triggers('access-set').length;
    await report(signedOut);
    expect(await waitFor(() => triggers('access-set')[before])).toMatchObject({ staySignedIn: 1, signedInUntil: null });
    expect((await access()).signedInUntil).toBe(until);
    expect(await forRunner()).toMatchObject({ staySignedIn: 1, signedInUntil: null });
    // Since the choice was made, nothing the runner heard said "always": only the first report and sign-out, before it.
    expect(triggers('access-set').slice(2).map((t) => t.staySignedIn)).toEqual(Array(triggers('access-set').length - 2).fill(1));
  });

  it('a sign-out ends the agent\'s sessions for the chat: the next sign-in starts fresh conversations', async () => {
    expect((await send('remember this')).status).toBe(202);
    const first = await waitFor(() => triggers('agent-run')[0]);
    await world.api('POST', `/api/workspace/runs/${first.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
    await report(signedOut);
    for (const conversation of ['assistant', 'builder']) {
      const chat = (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body;
      expect(chat.messages.at(-1)).toMatchObject({ role: 'notice', notice: 'conversation' });
    }
    await report(REPORT);
    expect((await send('hello again')).status).toBe(202);
    const second = await waitFor(() => triggers('agent-run')[1]);
    expect(second.newConversation).toBe(true);
    expect(second.conversation).not.toBe(first.conversation);
  });
});

describe('after a restart of the hub', () => {
  it('the runner reads the stored state, not a default', async () => {
    await report(signedOut);
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 4 } });
    await report(REPORT);
    await world.api('POST', '/api/agents/codex/pause', { as: 'alice', body: { hours: 2 } });
    const token = world.tokenFor('alice');
    const before = (await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body;
    expect(before.agents.claude.signedInUntil).toBe(iso(START + 4 * HOUR));
    await world.close();
    const again = createHub(serverConfig(world.dataDir), { now: () => clock, routineTickMs: 0 });
    try {
      const res = await again.shellApp.request(`${BASE}/api/workspace/agent-access`, { headers: { authorization: `Bearer ${token}` } });
      expect(await res.json()).toEqual(before);
    } finally {
      await again.close();
    }
    // The afterEach closes the first world again, which does nothing.
    world = await createWorld({ routineTickMs: 0 });
  });
});

describe('pause', () => {
  it('sends pause and resume to the runner; a pause with an end is over by itself', async () => {
    const pause = await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: 8 } });
    expect(pause.status, pause.text).toBe(200);
    const until = iso(clock + 8 * HOUR);
    expect(pause.body.access).toMatchObject({ paused: true, pausedUntil: until });
    expect(await waitFor(() => triggers('pause')[0])).toEqual({ id: expect.any(String), type: 'pause', agent: 'claude', until });
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.claude).toEqual({ staySignedIn: 'always', signedInUntil: null, paused: true, pausedUntil: until });
    clock += 8 * HOUR;
    expect(await access()).toMatchObject({ paused: false, pausedUntil: null });
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.claude.paused).toBe(false);
    expect((await send('hello')).status).toBe(202);

    const forever = await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: null } });
    expect(forever.body.access).toMatchObject({ paused: true, pausedUntil: null });
    await waitFor(() => triggers('pause').find((t) => t.until === null));
    const resume = await world.api('POST', '/api/agents/claude/resume', { as: 'alice' });
    expect(resume.status).toBe(200);
    expect(resume.body.access).toMatchObject({ paused: false, pausedUntil: null });
    expect(await waitFor(() => triggers('resume')[0])).toEqual({ id: expect.any(String), type: 'resume', agent: 'claude' });
  });

  it('works while the workspace is offline: the runner reads it when it is back', async () => {
    runner.close();
    await waitFor(async () => ((await agents()).workspace.online ? undefined : true));
    expect((await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: 2 } })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 4 } })).status).toBe(200);
    const view = (await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.claude;
    expect(view).toEqual({ staySignedIn: 4, signedInUntil: iso(START + 4 * HOUR), paused: true, pausedUntil: iso(START + 2 * HOUR) });
  });
});

describe('nothing that needs the model runs while paused or after the time', () => {
  it('a chat message is refused with 409 agent_unavailable, and the hub\'s own commands still answer', async () => {
    await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: null } });
    const res = await send('hello');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'agent_unavailable', message: expect.stringMatching(/paused/i) } });
    expect((await send('/help')).status).toBe(200);
    await settle();
    expect(triggers('agent-run')).toEqual([]);
    await world.api('POST', '/api/agents/claude/resume', { as: 'alice' });
    expect((await send('hello')).status).toBe(202);
  });

  it('after the time is up, even before the runner signed the agent out', async () => {
    await report(signedOut);
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 1 } });
    await report(REPORT);
    clock += HOUR;
    const res = await send('hello');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'agent_unavailable', message: expect.stringMatching(/time/i) } });
    const routine = (await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 } } })).body;
    expect((await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' })).body).toMatchObject({ error: { code: 'agent_unavailable' } });
    await settle();
    expect(triggers('agent-run')).toEqual([]);
  });

  it('once the runner signed the agent out because the time was up, that is still why; a plain sign-out is not_signed_in', async () => {
    await report(signedOut);
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 1 } });
    await report(REPORT);
    const routine = (await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 } } })).body;
    clock += HOUR;
    await report(signedOut);
    const res = await send('hello');
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: 'agent_unavailable',
      message: 'The time you chose for Claude Code is up. Sign in again in Settings, Your AI, to use it.',
      // The sentence's code beside it, for the page to say it in its language.
      messageSaid: { code: 'access.time_up', values: { agent: 'Claude Code' } },
    });
    await world.hub.context.server!.routines.tick();
    const listed = (await world.api<RoutinesResponse>('GET', '/api/routines', { as: 'alice' })).body.routines.find((r) => r.id === routine.id)!;
    expect(listed.lastRun).toMatchObject({ skipped: 'unavailable', message: 'Skipped: the time you chose for Claude Code was up.' });
    // Signed in again: available; signed out by the user before the time: not signed in, and nothing else.
    await report(REPORT);
    expect((await send('hello again')).status).toBe(202);
    await report(signedOut);
    expect((await send('and again')).body.error.code).toBe('not_signed_in');
  });

  it('an agent whose CLI cannot say whether it is signed in counts from the user\'s choice', async () => {
    await report({ agents: { ...REPORT.agents, antigravity: { installed: true, version: '1.0', signedIn: null, method: null, expiresAt: null, detail: '', ...RUNS_WITH } } });
    const res = await world.api('PUT', '/api/agents/antigravity/access', { as: 'alice', body: { staySignedIn: 12 } });
    expect(res.body.access.signedInUntil).toBe(iso(clock + 12 * HOUR));
    expect(await waitFor(() => triggers('access-set').find((t) => t.agent === 'antigravity'))).toMatchObject({ staySignedIn: 12, signedInUntil: iso(clock + 12 * HOUR) });
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.antigravity).toMatchObject({ staySignedIn: 12, signedInUntil: iso(clock + 12 * HOUR) });
  });

  it('Antigravity that says whether it is signed in counts like the others: from its sign-in, not from the choice', async () => {
    const agy = (signedIn: boolean) => ({ installed: true, version: '1.5.17', signedIn, method: signedIn ? 'subscription' : null, expiresAt: null, detail: '', ...RUNS_WITH });
    // Claude Code signed out, so that nothing else takes over the chat meanwhile.
    const only = (signedIn: boolean) => ({ agents: { ...signedOut.agents, antigravity: agy(signedIn) } });
    await report(only(false));
    // Signed out: a choice counts nothing yet, as for any agent that is signed out.
    const chosen = await world.api('PUT', '/api/agents/antigravity/access', { as: 'alice', body: { staySignedIn: 12 } });
    expect(chosen.status).toBe(200);
    expect(chosen.body.access).toMatchObject({ staySignedIn: 12, signedInUntil: null });
    // Its runner reports the sign-in: the 12 hours start now, the runner hears the end, and as the
    // only signed-in agent it answers the chat.
    clock += HOUR;
    await report(only(true));
    expect((await access('antigravity')).signedInUntil).toBe(iso(clock + 12 * HOUR));
    expect(await waitFor(() => triggers('access-set').find((t) => t.agent === 'antigravity' && t.signedInUntil))).toMatchObject({ staySignedIn: 12, signedInUntil: iso(clock + 12 * HOUR) });
    expect((await agents()).active).toBe('antigravity');
    // The time is up: a message for it is refused with the reason, as for Claude Code.
    clock += 13 * HOUR;
    const refused = await send('hello');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: 'agent_unavailable', message: 'The time you chose for Antigravity is up. Sign in again in Settings, Your AI, to use it.' });
    // The runner signs it out for that: the end stays for the page to say so.
    await report(only(false));
    expect(await access('antigravity')).toMatchObject({ signedInUntil: iso(START + HOUR + 12 * HOUR) });
    expect((await send('still?')).body.error).toMatchObject({ code: 'agent_unavailable' });
    // Signed in again, then paused and resumed like the others.
    await report(only(true));
    expect((await send('again')).status).toBe(202);
    expect((await world.api('POST', '/api/agents/antigravity/pause', { as: 'alice', body: { hours: 1 } })).status).toBe(200);
    expect((await send('paused?')).body.error.code).toBe('agent_unavailable');
    expect((await world.api('POST', '/api/agents/antigravity/resume', { as: 'alice', body: {} })).status).toBe(200);
  });

  it('a routine that comes due is skipped with the reason, which the routines panel shows', async () => {
    const routine = (await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 } } })).body;
    await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: 1 } });
    clock += 16 * 60_000;
    await world.hub.context.server!.routines.tick();
    const listed = (await world.api<RoutinesResponse>('GET', '/api/routines', { as: 'alice' })).body.routines.find((r) => r.id === routine.id)!;
    expect(listed.lastRun).toMatchObject({ ok: false, run: null, skipped: 'unavailable', message: expect.stringMatching(/paused/i) });
    const run = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(run.status).toBe(409);
    expect(run.body).toMatchObject({ error: { code: 'agent_unavailable' } });
    await settle();
    expect(triggers('agent-run')).toEqual([]);
    // Once the pause is over, it runs on its schedule again.
    clock += 60 * 60_000;
    await world.hub.context.server!.routines.tick();
    await waitFor(() => triggers('agent-run')[0]);
  });

  it('a run that waited in the queue does not start once the agent is paused', async () => {
    expect((await send('first')).status).toBe(202);
    const first = await waitFor(() => triggers('agent-run')[0]);
    expect((await send('second')).status).toBe(202);
    await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: null } });
    // The runner stops the running run itself, and may say why.
    const end = await world.api('POST', `/api/workspace/runs/${first.run}/events`, {
      token: 'alice',
      body: { events: [{ type: 'end', ok: false, text: '', error: { kind: 'unavailable', message: 'Claude Code was paused.' }, commit: null }] },
    });
    expect(end.status, end.text).toBe(200);
    await settle();
    expect(triggers('agent-run')).toHaveLength(1);
    const chat = (await world.api<ChatResponse>('GET', '/api/chat', { as: 'alice' })).body;
    expect(chat.run).toBeNull();
    expect(chat.queued).toBe(0);
    expect(chat.messages.filter((m) => m.role === 'notice').map((m) => m.text)).toEqual(['Claude Code was paused.', expect.stringMatching(/paused/i)]);
    // Calm notices the page adds what to do to, not crashes.
    expect(chat.messages.filter((m) => m.role === 'notice').map((m) => m.notice)).toEqual(['unavailable', 'unavailable']);
  });
});

describe('what a runner answers', () => {
  it('reaches the log without control or unshown characters: no forged line, nothing a terminal acts on', async () => {
    const trigger = await waitFor(() => triggers('access-set')[0]);
    const message = 'not now\naccess-set for bob/claude: forged\r\u001b[2J\u0007\u202egnp.exe\u2028done';
    const res = await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'alice', body: { ok: false, message } });
    expect(res.status).toBe(200);
    const line = await waitFor(() => world.log.find((l) => l.startsWith('access-set for @alice/claude: ')));
    expect(line).toBe('access-set for @alice/claude: not now access-set for bob/claude: forged  [2J  gnp.exe done');
    expect(line).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  });
});
