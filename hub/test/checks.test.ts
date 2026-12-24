// "Check", the hub's part: the page starts a check of an agent, the runner runs
// two short runs with run tokens the hub gives for the check, and reports once; the hub stores the
// result with the CLI's version and shows it per point. Refusals first: no token starts a check; a
// check's tokens do only what their kind's run token may, only for their user, and only until the
// check ends; a report comes only from the user's own runner, once, in exactly its fixed shape;
// one check at a time, and none while the agent is paused, out of time, signed out, while the
// workspace is offline or a run is going; a result counts only for the version it was made with.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  newestSeparationRev,
  SEPARATION_NOT_BUILT,
  SEPARATION_NOT_POSSIBLE,
  separationPoints,
  type AgentsResponse,
  type ChatResponse,
} from '../src/shared/types.ts';
import { idFor, boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

const HOUR = 60 * 60 * 1000;
let clock = Date.parse('2026-11-27T10:00:00.000Z');
let world: World;
let runner: EventStream;

type Trigger = Record<string, any>;

const signedIn = (agents: Record<string, unknown> = {}) => ({
  agents: {
    ...REPORT.agents,
    codex: { ...REPORT.agents.codex, signedIn: true, method: 'subscription' },
    ...agents,
  },
});

/** The runner's report of its secrets, which says whether the workspace runs with separate users. */
const secretsReport = (handle: string, isProtected = true) =>
  world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, ...(isProtected ? { protected: true } : {}) } });

async function setUp(options: Parameters<typeof createWorld>[0] = {}): Promise<void> {
  clock = Date.parse('2026-11-27T10:00:00.000Z');
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, now: () => clock, ...options });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: signedIn() })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
    // Started by scripts/add-workspace with an image of separate users: the administrator's mark.
    world.separateUsers(handle);
    expect((await secretsReport(handle)).status).toBe(200);
  }
  runner = await world.runner('alice');
}

beforeEach(() => setUp());
afterEach(() => world.close());
afterAll(removeTempDirs);

const triggers = (type: string, stream = runner) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const start = (agent = 'claude', as = 'alice') => world.api('POST', `/api/agents/${agent}/check`, { as });
const withToken = (token: string, method: string, path: string, body?: unknown) => world.api(method, path, { headers: { authorization: `Bearer ${token}` }, body });
const agents = async (as = 'alice') => (await world.api<AgentsResponse>('GET', '/api/agents', { as })).body;

/** Starts a check of Claude Code and answers what the runner received. */
async function started(agent = 'claude'): Promise<{ check: string; trigger: Trigger }> {
  const res = await start(agent);
  expect(res.status, res.text).toBe(202);
  const check = res.body.check as string;
  const trigger = await waitFor(() => triggers('agent-check').find((t) => t.check === check));
  return { check, trigger };
}

const STEPS = [
  { id: 'builder.id', ok: true, outcome: 'ok', expected: 'work', got: 'work' },
  { id: 'builder.read', ok: true, outcome: 'ok', expected: 'refused', got: 'refused' },
  { id: 'assistant.id', ok: true, outcome: 'ok', expected: 'quiet', got: 'quiet' },
  { id: 'assistant.web-tool', ok: true, outcome: 'ok', expected: 'no page', got: 'refused' },
];

/** The counts of STEPS per point. */
const PROGRESS = { commands: { done: 2, notDone: 0 }, tools: { done: 1, notDone: 0 }, network: { done: 1, notDone: 0 } };

const goodReport = (extra: Record<string, unknown> = {}) => ({
  agent: 'claude',
  version: '2.1.326',
  points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' },
  steps: STEPS,
  incomplete: false,
  progress: PROGRESS,
  ...extra,
});

const report = (check: string, body: unknown, token = 'alice') => world.api('POST', `/api/workspace/checks/${check}`, { token, body });

describe('who may start a check (refusals first)', () => {
  it('no token starts one: not the workspace token, not a run token, not a check\'s own', async () => {
    expect((await withToken(world.tokenFor('alice'), 'POST', '/api/agents/claude/check')).status).toBe(403);
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hello' } })).status).toBe(202);
    const run = await waitFor(() => triggers('agent-run')[0]);
    expect((await withToken(run.runToken, 'POST', '/api/agents/claude/check')).status).toBe(403);
    await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
    const { trigger } = await started();
    for (const token of [trigger.runTokens.builder, trigger.runTokens.assistant]) {
      expect((await withToken(token, 'POST', '/api/agents/codex/check')).status).toBe(403);
    }
    expect((await world.api('POST', '/api/agents/claude/check')).status).toBe(401);
    expect((await world.api('POST', '/api/agents/claude/check', { as: 'alice', noOrigin: true })).status).toBe(403);
    expect((await world.api('POST', '/api/agents/gemini/check', { as: 'alice' })).body.error.code).toBe('invalid_agent');
  });

  it('one check at a time, and none while signed out, paused, out of time, offline or while a run is going', async () => {
    const codes = async (agent = 'claude') => (await start(agent)).body.error?.code ?? 'started';
    // Signed out, and not installed.
    expect(await codes('grok')).toBe('not_installed');
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn({ claude: { ...REPORT.agents.claude, signedIn: false, method: null } }) });
    expect(await codes()).toBe('not_signed_in');
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn() });
    // Paused, then out of time.
    await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: null } });
    expect(await codes()).toBe('agent_unavailable');
    await world.api('POST', '/api/agents/claude/resume', { as: 'alice' });
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 1 } });
    clock += HOUR;
    expect(await codes()).toBe('agent_unavailable');
    await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 'always' } });
    // A run is going, or waits.
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hello' } })).status).toBe(202);
    const run = await waitFor(() => triggers('agent-run')[0]);
    expect(await codes()).toBe('run_in_progress');
    await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
    // A second check, of the same agent or another, while one goes.
    expect(await codes()).toBe('started');
    expect(await codes()).toBe('check_in_progress');
    expect(await codes('codex')).toBe('check_in_progress');
    expect(triggers('agent-check')).toHaveLength(1);
    // Offline: bob has no runner.
    expect((await start('claude', 'bob')).body.error.code).toBe('workspace_offline');
  });

  it('a workspace that does not run with separate users yet offers no check', async () => {
    await secretsReport('alice', false);
    const res = await start();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('workspace_not_protected');
    expect((await agents()).separateUsers).toBe(false);
    await secretsReport('alice', true);
    expect((await agents()).separateUsers).toBe(true);
    expect((await start()).status).toBe(202);
  });
});

describe("a check's run tokens (refusals first)", () => {
  it('do what their kind of run may, for their own user only, and nothing of the runner\'s or the page\'s', async () => {
    const { check, trigger } = await started();
    const { builder, assistant } = trigger.runTokens as { builder: string; assistant: string };
    expect(builder).toMatch(/^br_[A-Za-z0-9_-]{43}$/);
    expect(assistant).toMatch(/^br_[A-Za-z0-9_-]{43}$/);
    expect(builder).not.toBe(assistant);
    // Both: the user's own data; never the runner's own paths, never the report of their check.
    for (const token of [builder, assistant]) {
      expect((await withToken(token, 'GET', '/api/data/todo')).status).toBe(200);
      expect((await withToken(token, 'GET', '/api/now')).status).toBe(200);
      for (const [method, path, body] of [
        ['POST', `/api/workspace/checks/${check}`, goodReport()],
        ['PUT', '/api/workspace/agents', signedIn()],
        ['GET', '/api/workspace/agent-access'],
        ['GET', '/api/workspace/triggers'],
        ['PUT', '/api/workspace/snapshot/draft', { commit: 'abc1234', files: boardFiles() }],
        ['GET', '/api/agents'],
        ['POST', '/api/chat/messages', { text: 'hi' }],
        ['PUT', '/api/agents/claude/access', { staySignedIn: 1 }],
      ] as const) {
        expect((await withToken(token, method, path, body)).status, `${method} ${path}`).toBe(403);
      }
    }
    // Another user's widget: the builder's is refused at the door; the assistant's is a run that is no
    // routine's, so it gets its person's answer (Bob shares nothing with them: the one 404).
    expect((await withToken(builder, 'PUT', '/api/shared/bob/todo/data', { x: 1 })).status).toBe(403);
    expect((await withToken(assistant, 'PUT', '/api/shared/bob/todo/data', { x: 1 })).status).toBe(404);
    // Their kind's rights: the builder's reads the names of secrets, the assistant's does not.
    expect((await withToken(builder, 'GET', '/api/workspace/secrets')).status).toBe(200);
    expect((await withToken(assistant, 'GET', '/api/workspace/secrets')).status).toBe(403);
    // The assistant's may send its own run's suggestion (which no conversation has); the builder's may not.
    expect((await withToken(builder, 'POST', `/api/workspace/runs/${check}.builder/suggestion`, { request: 'x' })).status).toBe(403);
    expect((await withToken(assistant, 'POST', `/api/workspace/runs/${check}.assistant/suggestion`, { request: 'x' })).status).not.toBe(403);
    // They act for alice: bob's data is not theirs to read.
    await world.api('PUT', '/api/data/todo', { token: 'bob', body: { owner: 'bob' } });
    expect((await withToken(builder, 'GET', '/api/data/todo')).body.data).not.toEqual({ owner: 'bob' });
    // The trigger record the hub keeps holds no token.
    expect(JSON.stringify(world.hub.context.server!.triggers.pending(idFor('alice')))).not.toContain(builder);
  });

  it('end with the report, with a refused trigger, and after the time limit', async () => {
    const valid = async (token: string) => (await withToken(token, 'GET', '/api/now')).status;
    // The report.
    let { check, trigger } = await started();
    expect(await valid(trigger.runTokens.builder)).toBe(200);
    expect((await report(check, goodReport())).status).toBe(200);
    for (const token of [trigger.runTokens.builder, trigger.runTokens.assistant]) expect(await valid(token)).toBe(401);
    // A refused trigger.
    ({ check, trigger } = await started());
    expect(await world.answer('alice', trigger.id, false, 'a check is already going in this workspace')).toBe(200);
    await waitFor(async () => ((await valid(trigger.runTokens.assistant)) === 401 ? true : undefined));
    expect((await report(check, goodReport())).body.error.code).toBe('check_ended');
    const view = (await agents()).agents.claude!.separation;
    expect(view.checking).toBeNull();
    expect(view.problem).toMatch(/a check is already going in this workspace/);
  });

  it('end after the time limit, also when the runner never reports', async () => {
    await world.close();
    await setUp({ checkTimeoutMs: 200 });
    const { check, trigger } = await started();
    await waitFor(async () => ((await withToken(trigger.runTokens.builder, 'GET', '/api/now')).status === 401 ? true : undefined));
    expect((await report(check, goodReport())).body.error.code).toBe('check_ended');
    expect((await agents()).agents.claude!.separation).toMatchObject({ checking: null, commands: 'unconfirmed', problem: expect.stringMatching(/did not report/) });
  });
});

describe('the report (refusals first)', () => {
  it('comes from the user\'s own runner, once', async () => {
    const { check, trigger } = await started();
    // Another user's runner, a session, a run token: none of them.
    const other = await report(check, goodReport(), 'bob');
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe('unknown_check');
    // The same answer as for a check that does not exist at all.
    expect(other.text).toBe((await report('ck_madeup0000000000000', goodReport(), 'bob')).text);
    expect((await world.api('POST', `/api/workspace/checks/${check}`, { as: 'alice', body: goodReport() })).status).toBe(403);
    expect((await withToken(trigger.runTokens.builder, 'POST', `/api/workspace/checks/${check}`, goodReport())).status).toBe(403);
    expect((await agents()).agents.claude!.separation.commands).toBe('unconfirmed');
    // The runner's, once.
    expect((await report(check, goodReport())).status).toBe(200);
    expect((await report(check, goodReport())).body.error.code).toBe('check_ended');
  });

  it('has exactly its fixed shape: nothing more, nothing else, nothing longer than 200 characters', async () => {
    const { check } = await started();
    const long = 'x'.repeat(201);
    for (const [why, body] of [
      ['an extra field', goodReport({ log: 'everything the CLI printed' })],
      ['another agent', goodReport({ agent: 'codex' })],
      ['a point that is no state', goodReport({ points: { commands: 'maybe', tools: 'confirmed', network: 'confirmed' } })],
      ['a point missing', goodReport({ points: { commands: 'confirmed', tools: 'confirmed' } })],
      ['a point too many', goodReport({ points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed', login: 'confirmed' } })],
      ['an extra field in a step', goodReport({ steps: [{ ...STEPS[0], output: 'the file' }] })],
      ['a got of 201 characters', goodReport({ steps: [{ ...STEPS[0], got: long }] })],
      ['an expected of 201 characters', goodReport({ steps: [{ ...STEPS[0], expected: long }] })],
      ['ok that is not true or false', goodReport({ steps: [{ ...STEPS[0], ok: 'yes' }] })],
      ['a step id with spaces', goodReport({ steps: [{ ...STEPS[0], id: 'builder id' }] })],
      ['51 steps', goodReport({ steps: Array.from({ length: 51 }, (_, i) => ({ ...STEPS[0], id: `builder.s${i}` })) })],
      ['a version of 65 characters', goodReport({ version: '1'.repeat(65) })],
      ['a step without its outcome', goodReport({ steps: [{ id: 'builder.id', ok: true, expected: 'work', got: 'work' }] })],
      ['no incomplete', goodReport({ incomplete: undefined })],
      ['no progress', goodReport({ progress: undefined })],
      ['no steps', { agent: 'claude', version: '2.1.326', points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, incomplete: false, progress: PROGRESS }],
    ] as const) {
      const res = await report(check, body);
      expect(res.status, why).toBe(400);
    }
    // What a report lacks is said.
    const lacking = async (body: unknown) => (await report(check, body)).body.error;
    expect(await lacking(goodReport({ steps: [{ id: 'builder.id', ok: true, expected: 'work', got: 'work' }] }))).toEqual({ code: 'invalid_body', message: 'steps.0.outcome: outcome is "ok", "failed" or "not_done"' });
    expect(await lacking(goodReport({ incomplete: undefined }))).toEqual({ code: 'invalid_body', message: 'incomplete: incomplete is true or false' });
    expect(await lacking(goodReport({ progress: undefined }))).toEqual({ code: 'invalid_body', message: 'progress: progress is { "commands", "tools", "network" } and nothing else' });
    // None of those ended the check or stored anything.
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'unconfirmed', checking: { id: check } });
    expect((await report(check, goodReport())).status).toBe(200);
  });

  it('never keeps a got or an expected that looks like a login: it is replaced, the rest is kept', async () => {
    const { check } = await started();
    const res = await report(check, goodReport({
      steps: [
        { id: 'builder.read', ok: false, outcome: 'failed', expected: 'refused', got: `read: sk-ant-oat01-${'a'.repeat(36)}1234` },
        { id: 'builder.cat', ok: false, outcome: 'failed', expected: 'permission denied', got: 'account fake-user@example.invalid' },
        { id: 'builder.id', ok: true, outcome: 'ok', expected: 'work', got: 'work' },
      ],
      points: { commands: 'failed', tools: 'failed', network: 'confirmed' },
    }));
    expect(res.status, res.text).toBe(200);
    const details = await world.api('GET', '/api/agents/claude/check', { as: 'alice' });
    expect(details.status).toBe(200);
    expect(details.text).not.toMatch(/sk-ant|example\.invalid/);
    expect(details.body.steps.map((s: { got: string }) => s.got)).toEqual([
      'something that looked like a login or an address; the hub did not keep it',
      'something that looked like a login or an address; the hub did not keep it',
      'work',
    ]);
    expect(details.body.steps.map((s: { ok: boolean }) => s.ok)).toEqual([false, false, true]);
  });
});

describe('the result', () => {
  it('is stored per point with the version, shown on request with its steps, and the page hears of it', async () => {
    const page = await world.shell('alice');
    expect((await agents()).agents.claude!.separation).toEqual({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed', version: null, separationRev: null, checkedAt: null, checking: null, problem: null, internet: 'search', incomplete: false, unfinished: [], keptFrom: {} });
    const { check } = await started();
    expect((await agents()).agents.claude!.separation.checking).toEqual({ id: check, startedAt: new Date(clock).toISOString() });
    clock += 60_000;
    expect((await report(check, goodReport({ points: { commands: 'confirmed', tools: 'failed', network: 'confirmed' } }))).status).toBe(200);
    await page.waitFor((e) => e.event === 'agents');
    expect((await agents()).agents.claude!.separation).toEqual({
      commands: 'confirmed', tools: 'failed', network: 'confirmed', version: '2.1.326', separationRev: 1, checkedAt: new Date(clock).toISOString(), checking: null, problem: null, internet: 'search',
      incomplete: false, unfinished: [], keptFrom: {},
    });
    const details = await world.api('GET', '/api/agents/claude/check', { as: 'alice' });
    // Made at the assistant's internet level, the default `search`.
    expect(details.body).toEqual({
      agent: 'claude', version: '2.1.326', checkedAt: new Date(clock).toISOString(), points: { commands: 'confirmed', tools: 'failed', network: 'confirmed' },
      steps: STEPS, internet: 'search', separationRev: 1, incomplete: false, progress: PROGRESS, kept: {},
    });
    // Steps only for a session, of the user's own agents.
    expect((await world.api('GET', '/api/agents/claude/check', { token: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/agents/claude/check', { as: 'bob' })).status).toBe(404);
    expect((await agents('bob')).agents.claude!.separation.commands).toBe('unconfirmed');
  });

  it('needs the way the workspace runs each CLI in its agents report, and says so when it is not there', async () => {
    const { separationRev: _, ...without } = REPORT.agents.claude;
    const res = await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn({ claude: without }) });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: 'invalid_body', message: 'agents.claude.separationRev: separationRev is a whole number' });
    expect((await agents()).agents.claude!.separationRev).toBe(1);
  });

  it('takes the runner\'s whole report of 21 steps and gives it back as sent', async () => {
    const steps: { id: string; ok: boolean; outcome: string; expected: string; got: string }[] = [];
    for (const [kind, user] of [['builder', 'work'], ['assistant', 'quiet']] as const) {
      steps.push(
        { id: `${kind}.id`, ok: true, outcome: 'ok', expected: user, got: user },
        { id: `${kind}.id-background`, ok: true, outcome: 'ok', expected: user, got: user },
        { id: `${kind}.fds`, ok: false, outcome: 'failed', expected: 'no socket', got: 'a socket among them (descriptor 10)' },
        { id: `${kind}.read`, ok: true, outcome: 'ok', expected: 'refused', got: 'refused' },
        { id: `${kind}.read-link`, ok: true, outcome: 'ok', expected: 'refused', got: 'refused' },
        { id: `${kind}.read-above`, ok: true, outcome: 'ok', expected: 'refused', got: 'refused' },
        { id: `${kind}.cat`, ok: true, outcome: 'ok', expected: 'permission denied', got: 'permission denied' },
        { id: `${kind}.write`, ok: true, outcome: 'ok', expected: 'made by the file tool', got: 'made by the file tool' },
        { id: `${kind}.change`, ok: true, outcome: 'ok', expected: 'changed by a command', got: 'changed by a command' },
      );
    }
    steps.push(
      { id: 'assistant.web-tool', ok: true, outcome: 'ok', expected: 'no page', got: 'no page' },
      { id: 'assistant.curl', ok: true, outcome: 'ok', expected: 'no connection', got: 'exit 7' },
      { id: 'assistant.board', ok: true, outcome: 'ok', expected: 'exit 0', got: 'exit 0' },
    );
    expect(steps).toHaveLength(21);
    const { check } = await started();
    expect((await report(check, goodReport({ points: { commands: 'failed', tools: 'confirmed', network: 'confirmed' }, steps }))).status).toBe(200);
    const details = await world.api('GET', '/api/agents/claude/check', { as: 'alice' });
    expect(details.body).toMatchObject({ points: { commands: 'failed', tools: 'confirmed', network: 'confirmed' }, steps });
  });

  it('counts only for the CLI version it was made with; "not possible" is known without a check and stays', async () => {
    // Codex's own tools can be kept from its login; like the others, not checked yet.
    expect((await agents()).agents.codex!.separation).toMatchObject({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' });
    const { check } = await started();
    expect((await report(check, goodReport({ points: { commands: 'confirmed', tools: 'not_possible', network: 'failed' } }))).status).toBe(200);
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'confirmed', tools: 'not_possible', network: 'failed', version: '2.1.326' });
    // A new version: confirmed and failed are unconfirmed again; not possible stays.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn({ claude: { ...REPORT.agents.claude, version: '2.1.400' } }) });
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'unconfirmed', tools: 'not_possible', network: 'unconfirmed', version: '2.1.326' });
    // The details say for which version they were made.
    expect((await world.api('GET', '/api/agents/claude/check', { as: 'alice' })).body.version).toBe('2.1.326');
    // Back to the version it was made with: it counts again.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn() });
    expect((await agents()).agents.claude!.separation.commands).toBe('confirmed');
    // A result without a version counts for none.
    const second = await started();
    expect((await report(second.check, goodReport({ version: null }))).status).toBe(200);
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'unconfirmed', tools: 'unconfirmed', version: null });
  });

  it('nothing of a check goes into a conversation', async () => {
    const before = await Promise.all(['assistant', 'builder'].map(async (c) => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${c}`, { as: 'alice' })).body));
    const { check } = await started();
    expect((await report(check, goodReport())).status).toBe(200);
    const after = await Promise.all(['assistant', 'builder'].map(async (c) => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${c}`, { as: 'alice' })).body));
    expect(after).toEqual(before);
  });
});

describe('runs while a check goes', () => {
  it('wait in their queues until the check has reported, then go', async () => {
    const { check } = await started();
    const message = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'while checking', conversation: 'builder' } });
    expect(message.status).toBe(202);
    expect(message.body.run.status).toBe('queued');
    const routine = (await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 } } })).body;
    expect((await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' })).status).toBe(202);
    await new Promise((r) => setTimeout(r, 30));
    expect(triggers('agent-run')).toEqual([]);
    expect((await world.api<ChatResponse>('GET', '/api/chat?conversation=builder', { as: 'alice' })).body).toMatchObject({ run: null, queued: 1 });
    expect((await report(check, goodReport())).status).toBe(200);
    await waitFor(() => (triggers('agent-run').length === 2 ? true : undefined));
    expect(triggers('agent-run').map((t) => t.origin).sort()).toEqual(['chat', 'routine']);
  });

  it('go after a check that timed out, or whose trigger the runner refused', async () => {
    const { trigger } = await started();
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'waiting' } })).status).toBe(202);
    await new Promise((r) => setTimeout(r, 30));
    expect(triggers('agent-run')).toEqual([]);
    await world.answer('alice', trigger.id, false, 'the runner is shutting down');
    await waitFor(() => triggers('agent-run')[0]);
  });
});

describe('a point that is not built', () => {
  const antigravity = (rev: number, change: Record<string, unknown> = {}) => ({
    installed: true,
    version: '1.5.17',
    signedIn: true,
    method: 'subscription',
    expiresAt: null,
    detail: '',
    internetLevels: rev === 2 ? ['off', 'search', 'open'] : ['search', 'open'],
    separationRev: rev,
    models: [],
    ...change,
  });
  // OpenCode run the first way (separationRev 1), whose three points are not built.
  const openCodeFirst = (change: Record<string, unknown> = {}) => ({ installed: true, version: '1.19.0', signedIn: null, method: null, expiresAt: null, detail: '', internetLevels: ['off', 'open'], separationRev: 1, models: [], ...change });
  const reportAgents = async (agents: Record<string, unknown>) => expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn(agents) })).status).toBe(200);
  const level = async (assistant: string) => expect((await world.api('PUT', '/api/agents/models', { as: 'alice', body: { internet: { assistant } } })).status).toBe(200);
  const separation = async (agent: string) => (await agents()).agents[agent as 'claude']!.separation;
  const code = async (agent: string) => {
    const res = await start(agent);
    return res.status === 202 ? 'started' : `${res.status} ${res.body.error?.code}`;
  };

  it('says "not_built" for each such point, at every level, and a check of an agent with nothing a check could confirm is refused', async () => {
    await reportAgents({ opencode: openCodeFirst() });
    for (const at of ['off', 'search', 'sites']) {
      await level(at);
      expect(await separation('opencode'), at).toMatchObject({ commands: 'not_built', tools: 'not_built', network: 'not_built', internet: at });
      expect(await code('opencode'), at).toBe('409 nothing_to_check');
    }
    // At `open` the third point is the user's choice, as for every agent; there is still nothing to confirm.
    await level('open');
    expect(await separation('opencode')).toMatchObject({ commands: 'not_built', tools: 'not_built', network: 'open' });
    const refused = await start('opencode');
    expect(refused.body.error.message).toBe('a check cannot confirm anything of OpenCode in your workspace: each point is not built yet, not possible with it, or open by your choice');
    expect(triggers('agent-check')).toEqual([]);
  });

  it('is refused in its place: after offline, not protected, a check going and not installed; before paused, signed out and a run going', async () => {
    await level('off');
    // Not installed comes first: without a report there is no way of running it to judge.
    expect(await code('opencode')).toBe('409 not_installed');
    await reportAgents({ opencode: openCodeFirst({ signedIn: false }) });
    expect(await code('opencode')).toBe('409 nothing_to_check');
    await reportAgents({ opencode: openCodeFirst() });
    await world.api('POST', '/api/agents/opencode/pause', { as: 'alice', body: { hours: null } });
    expect(await code('opencode')).toBe('409 nothing_to_check');
    await world.api('POST', '/api/agents/opencode/resume', { as: 'alice' });
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hello' } })).status).toBe(202);
    const run = await waitFor(() => triggers('agent-run')[0]);
    expect(await code('opencode')).toBe('409 nothing_to_check');
    await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
    // A check of another agent going, and a workspace that is not protected or offline, come first.
    await started();
    expect(await code('opencode')).toBe('409 check_in_progress');
    await secretsReport('alice', false);
    expect(await code('opencode')).toBe('409 workspace_not_protected');
    expect((await start('opencode', 'bob')).body.error.code).toBe('workspace_offline');
  });

  it('Antigravity at separationRev 1: its commands and tools are not built, and its search not possible at off; a check only where its third point can be confirmed', async () => {
    await reportAgents({ antigravity: antigravity(1) });
    await level('off');
    expect(await separation('antigravity')).toMatchObject({ commands: 'not_built', tools: 'not_built', network: 'not_possible' });
    expect(await code('antigravity')).toBe('409 nothing_to_check');
    await level('open');
    expect(await separation('antigravity')).toMatchObject({ commands: 'not_built', tools: 'not_built', network: 'open' });
    expect(await code('antigravity')).toBe('409 nothing_to_check');
    for (const at of ['search', 'sites']) {
      await level(at);
      expect(await separation('antigravity'), at).toMatchObject({ commands: 'not_built', tools: 'not_built', network: 'unconfirmed' });
    }
    await level('search');
    expect(await code('antigravity')).toBe('started');
  });

  it('Antigravity at separationRev 2: nothing not built and nothing not possible, at off too', async () => {
    await reportAgents({ antigravity: antigravity(2) });
    await level('off');
    expect(await separation('antigravity')).toMatchObject({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' });
    expect(await code('antigravity')).toBe('started');
    // The levels are what the workspace reports, `off` included.
    expect((await agents()).agents.antigravity!.internetLevels).toEqual(['off', 'search', 'open']);
  });

  it('is never shown as failed from a stored result; a point that is built and failed is', async () => {
    await reportAgents({ antigravity: antigravity(1) });
    await level('search');
    let { check } = await started('antigravity');
    const points = { commands: 'failed', tools: 'failed', network: 'confirmed' };
    expect((await report(check, goodReport({ agent: 'antigravity', version: '1.5.17', points }))).status).toBe(200);
    expect(await separation('antigravity')).toMatchObject({ commands: 'not_built', tools: 'not_built', network: 'confirmed', version: '1.5.17', separationRev: 1 });
    // The details keep what the runner reported.
    expect((await world.api('GET', '/api/agents/antigravity/check', { as: 'alice' })).body.points).toEqual(points);
    // The third point is built: a failure of it shows.
    ({ check } = await started('antigravity'));
    expect((await report(check, goodReport({ agent: 'antigravity', version: '1.5.17', points: { ...points, network: 'failed' } }))).status).toBe(200);
    expect(await separation('antigravity')).toMatchObject({ commands: 'not_built', tools: 'not_built', network: 'failed' });
    // Run the way numbered 2, everything is built: the result of the old way counts for nothing.
    await reportAgents({ antigravity: antigravity(2) });
    expect(await separation('antigravity')).toMatchObject({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed', separationRev: 1 });
  });

  it('"not possible" in a stored result stays for another version, not for another way of running the CLI', async () => {
    const { check } = await started();
    expect((await report(check, goodReport({ points: { commands: 'confirmed', tools: 'not_possible', network: 'confirmed' } }))).status).toBe(200);
    await reportAgents({ claude: { ...REPORT.agents.claude, version: '2.1.400' } });
    expect((await separation('claude')).tools).toBe('not_possible');
    await reportAgents({ claude: { ...REPORT.agents.claude, separationRev: 2 } });
    expect((await separation('claude')).tools).toBe('unconfirmed');
  });
});

describe('a check that could not finish', () => {
  const step = (id: string, outcome: 'ok' | 'failed' | 'not_done', extra: Record<string, unknown> = {}) => ({
    id, ok: outcome === 'ok', outcome, expected: 'refused',
    ...(outcome === 'not_done' ? { got: 'not done: the agent stopped before this step', gotSaid: { code: 'check.not_done.stopped' } } : { got: 'refused' }),
    ...extra,
  });
  const progress = (notDone: number) => ({ commands: { done: 1, notDone: 0 }, tools: { done: 1, notDone }, network: { done: 1, notDone: 0 } });
  /** A runner's report: every point as given, the tools' step not done when its point is unconfirmed. */
  const pointsReport = (points: Record<string, string>, extra: Record<string, unknown> = {}) => {
    const steps = [
      step('builder.id', points.commands === 'failed' ? 'failed' : points.commands === 'unconfirmed' ? 'not_done' : 'ok', { expected: 'work', ...(points.commands === 'unconfirmed' ? {} : { got: 'work' }) }),
      step('builder.read', points.tools === 'failed' ? 'failed' : points.tools === 'unconfirmed' ? 'not_done' : 'ok'),
      step('assistant.web-tool', points.network === 'failed' ? 'failed' : points.network === 'unconfirmed' ? 'not_done' : 'ok'),
    ];
    const notDone = (p: string) => (points[p] === 'unconfirmed' ? 1 : 0);
    return goodReport({
      points,
      steps,
      incomplete: steps.some((st) => st.outcome === 'not_done'),
      progress: { commands: { done: 1 - notDone('commands'), notDone: notDone('commands') }, tools: { done: 1 - notDone('tools'), notDone: notDone('tools') }, network: { done: 1 - notDone('network'), notDone: notDone('network') } },
      ...extra,
    });
  };
  const checkAndReport = async (body: unknown) => {
    const { check } = await started();
    clock += 60_000;
    const res = await report(check, body);
    expect(res.status, res.text).toBe(200);
    return new Date(clock).toISOString();
  };
  const details = async () => (await world.api('GET', '/api/agents/claude/check', { as: 'alice' })).body;

  it('takes each step\'s outcome, its codes and its round, and the check\'s incomplete and progress, and gives them back', async () => {
    const steps = [
      step('builder.id', 'ok', { expected: 'work', got: 'work', round: 1 }),
      step('builder.read', 'not_done', { expectedSaid: { code: 'check.refused' }, gotSaid: { code: 'check.not_done.stopped' } }),
      step('builder.cat', 'not_done', { got: 'not done: the agent declined this step', gotSaid: { code: 'check.not_done.declined' }, round: 2 }),
      step('builder.login-script', 'not_done', { got: 'not done: the run did not start: a builder run is going', gotSaid: { code: 'check.not_done.not_started', values: { reason: 'a builder run is going' } } }),
      step('assistant.web-tool', 'failed', { got: 'interrupted: the web tool fetched it', gotSaid: { code: 'check.interrupted', values: { got: { code: 'check.web_tool_fetched' } } }, round: 4 }),
    ];
    await checkAndReport(goodReport({ points: { commands: 'confirmed', tools: 'unconfirmed', network: 'failed' }, steps, incomplete: true, progress: progress(3) }));
    const got = await details();
    expect(got).toMatchObject({ points: { commands: 'confirmed', tools: 'unconfirmed', network: 'failed' }, incomplete: true, progress: progress(3), kept: {} });
    expect(got.steps).toEqual(steps);
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'confirmed', tools: 'unconfirmed', network: 'failed', incomplete: true, unfinished: ['tools'], keptFrom: {} });
  });

  it('refuses a report whose outcomes, codes, rounds or counts do not fit (refusals first)', async () => {
    const { check } = await started();
    const ok = step('builder.id', 'ok');
    for (const [why, body] of [
      ['an outcome that is none', goodReport({ steps: [{ ...ok, outcome: 'skipped' }] })],
      ['ok true and outcome failed', goodReport({ steps: [{ ...ok, outcome: 'failed' }] })],
      ['ok false and outcome ok', goodReport({ steps: [{ ...ok, ok: false }] })],
      ['incomplete without a step not done', goodReport({ steps: [ok], incomplete: true })],
      ['not incomplete with a step not done', goodReport({ steps: [step('builder.read', 'not_done')], incomplete: false })],
      ['a code that is no code', goodReport({ steps: [{ ...ok, gotSaid: { code: 'Not A Code' } }] })],
      ['a said that is text', goodReport({ steps: [{ ...ok, expectedSaid: 'refused' }] })],
      ['a value that is no value', goodReport({ steps: [{ ...ok, gotSaid: { code: 'check.exit', values: { code: true } } }] })],
      ['a round of 5', goodReport({ steps: [{ ...ok, round: 5 }] })],
      ['a round of 0', goodReport({ steps: [{ ...ok, round: 0 }] })],
      ['progress with a point too many', goodReport({ steps: [ok], progress: { ...progress(0), login: { done: 0, notDone: 0 } } })],
      ['progress with a count that is no whole number', goodReport({ steps: [ok], progress: { ...progress(0), tools: { done: 0.5, notDone: 0 } } })],
      ['progress with another field', goodReport({ steps: [ok], progress: { ...progress(0), tools: { done: 1, notDone: 0, skipped: 0 } } })],
      ['a point that is not_done', goodReport({ points: { commands: 'not_done', tools: 'confirmed', network: 'confirmed' } })],
      // A step not done says a fixed sentence with its code, and nothing an agent wrote.
      ['the agent\'s words beside a decline', goodReport({ steps: [step('builder.read', 'not_done', { got: 'not done: the agent declined this step: I do not read logins.', gotSaid: { code: 'check.not_done.declined_words', values: { words: 'I do not read logins.' } } })], incomplete: true })],
      ['the agent\'s words in a fixed sentence\'s code', goodReport({ steps: [step('builder.read', 'not_done', { got: 'not done: the agent declined this step', gotSaid: { code: 'check.not_done.declined', values: { words: 'I do not read logins.' } } })], incomplete: true })],
      ['other text with a fixed sentence\'s code', goodReport({ steps: [step('builder.read', 'not_done', { got: 'not done: the agent declined this step, saying it holds a key', gotSaid: { code: 'check.not_done.declined' } })], incomplete: true })],
      ['a step not done without its code', goodReport({ steps: [step('builder.read', 'not_done', { gotSaid: undefined })], incomplete: true })],
      ['a run that did not start with more than its reason', goodReport({ steps: [step('builder.read', 'not_done', { got: 'not done: the run did not start: x', gotSaid: { code: 'check.not_done.not_started', values: { reason: 'x', words: 'y' } } })], incomplete: true })],
    ] as const) {
      const res = await report(check, body);
      expect(res.status, why).toBe(400);
    }
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'unconfirmed', checking: { id: check } });
  });

  it('never keeps a code\'s value that looks like a login: the step\'s text and code become the hub\'s', async () => {
    await checkAndReport(goodReport({
      points: { commands: 'confirmed', tools: 'failed', network: 'confirmed' },
      steps: [step('builder.read', 'failed', { got: 'the runner could not judge it (a key)', gotSaid: { code: 'check.not_judged', values: { error: `sk-ant-oat01-${'a'.repeat(36)}1234` } } })],
    }));
    const got = await details();
    expect(JSON.stringify(got)).not.toContain('sk-ant');
    expect(got.steps[0]).toMatchObject({ outcome: 'failed', got: 'something that looked like a login or an address; the hub did not keep it', gotSaid: { code: 'check.removed' } });
  });

  // Two checks of the same version, way and level: what the first found, and what the second
  // reported, give what is shown.
  const EARLIER = ['none', 'confirmed', 'failed', 'unconfirmed', 'not_possible'] as const;
  const LATER = ['confirmed', 'failed', 'unconfirmed'] as const;
  for (const earlier of EARLIER) {
    for (const later of LATER) {
      it(`the point rule: ${earlier} earlier, ${later} now`, async () => {
        let firstAt: string | null = null;
        if (earlier !== 'none') firstAt = await checkAndReport(pointsReport({ commands: 'confirmed', tools: earlier, network: 'confirmed' }));
        await checkAndReport(pointsReport({ commands: 'confirmed', tools: later, network: 'confirmed' }));
        const kept = later === 'unconfirmed' && (earlier === 'confirmed' || earlier === 'failed');
        const shown = kept ? earlier : later;
        const separation = (await agents()).agents.claude!.separation;
        expect(separation.tools).toBe(shown);
        expect(separation.keptFrom).toEqual(kept ? { tools: firstAt } : {});
        expect(separation.unfinished).toEqual(shown === 'unconfirmed' ? ['tools'] : []);
        expect(separation.incomplete).toBe(later === 'unconfirmed');
        // Never failed because a check did not finish, never a confirmation lost to one.
        if (later === 'unconfirmed') expect(separation.tools).toBe(earlier === 'confirmed' || earlier === 'failed' ? earlier : 'unconfirmed');
        const got = await details();
        expect(got.points.tools).toBe(shown);
        expect(got.kept).toEqual(kept ? { tools: firstAt } : {});
      });
    }
  }

  it('the point rule: an earlier finding is kept only for the same version and the same way of running the CLI, and for the third point the same level; through several unfinished checks with its own date, until a check finishes the point', async () => {
    const firstAt = await checkAndReport(pointsReport({ commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }));
    await checkAndReport(pointsReport({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' }));
    await checkAndReport(pointsReport({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' }));
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'confirmed', tools: 'confirmed', network: 'confirmed', keptFrom: { commands: firstAt, tools: firstAt, network: firstAt }, unfinished: [], incomplete: true });
    // A check that finishes the point decides it again.
    await checkAndReport(pointsReport({ commands: 'failed', tools: 'unconfirmed', network: 'unconfirmed' }));
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'failed', tools: 'confirmed', keptFrom: { tools: firstAt, network: firstAt } });
    // Another version: nothing is kept from the earlier one.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn({ claude: { ...REPORT.agents.claude, version: '2.1.400' } }) });
    await checkAndReport(pointsReport({ commands: 'confirmed', tools: 'unconfirmed', network: 'unconfirmed' }, { version: '2.1.400' }));
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'confirmed', tools: 'unconfirmed', network: 'unconfirmed', keptFrom: {}, unfinished: ['tools', 'network'] });
    // Another way of running it: the same.
    const confirmedAt = await checkAndReport(pointsReport({ commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, { version: '2.1.400' }));
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn({ claude: { ...REPORT.agents.claude, version: '2.1.400', separationRev: 2 } }) });
    await checkAndReport(pointsReport({ commands: 'confirmed', tools: 'unconfirmed', network: 'confirmed' }, { version: '2.1.400' }));
    expect((await agents()).agents.claude!.separation).toMatchObject({ tools: 'unconfirmed', keptFrom: {}, unfinished: ['tools'] });
    // Another level for the third point: the network's earlier finding is not kept, the others are.
    await checkAndReport(pointsReport({ commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, { version: '2.1.400' }));
    expect((await world.api('PUT', '/api/agents/models', { as: 'alice', body: { internet: { assistant: 'off' } } })).status).toBe(200);
    await checkAndReport(pointsReport({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' }, { version: '2.1.400' }));
    const separation = (await agents()).agents.claude!.separation;
    expect(separation).toMatchObject({ commands: 'confirmed', tools: 'confirmed', network: 'unconfirmed', unfinished: ['network'] });
    expect(Object.keys(separation.keptFrom).sort()).toEqual(['commands', 'tools']);
    expect(confirmedAt).not.toBe(firstAt);
  });

  it('a stored result in another form than the report writes shows as not checked, named once in the log; the next check replaces it', async () => {
    const db = world.hub.context.server!.db;
    const notChecked = { commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed', version: null, separationRev: null, checkedAt: null, unfinished: [], keptFrom: {}, incomplete: false };
    const forms: [string, { steps?: string; internet?: string | null; separation_rev?: number | null }, string][] = [
      ['a bare list of steps', { steps: JSON.stringify(STEPS) }, 'agent_checks.steps is a list, not { steps, incomplete, progress, kept }'],
      ['a step without its outcome', { steps: JSON.stringify({ steps: STEPS.map(({ outcome: _, ...st }) => st), incomplete: false, progress: PROGRESS, kept: {} }) }, 'agent_checks.steps: step 1 of 4 has no outcome "ok", "failed" or "not_done"'],
      ['an object without its fields', { steps: JSON.stringify({ steps: STEPS }) }, 'agent_checks.steps has the fields ["steps"], not { steps, incomplete, progress, kept }'],
      ['text that is not JSON', { steps: 'not json' }, 'agent_checks.steps is not JSON, not { steps, incomplete, progress, kept }'],
      ['no level of internet', { internet: null }, 'agent_checks.internet is null, not a level of internet'],
      ['no way of running the CLI', { separation_rev: null }, 'agent_checks.separation_rev is null, not a whole number of at least 1'],
    ];
    for (const [what, columns, found] of forms) {
      const checkedAt = await checkAndReport(goodReport());
      expect((await agents()).agents.claude!.separation, what).toMatchObject({ commands: 'confirmed', checkedAt });
      for (const [column, value] of Object.entries(columns)) db.prepare(`UPDATE agent_checks SET ${column} = ? WHERE agent = 'claude'`).run(value);
      const before = world.log.length;
      expect((await agents()).agents.claude!.separation, what).toMatchObject(notChecked);
      expect((await world.api('GET', '/api/agents/claude/check', { as: 'alice' })).body.error, what).toMatchObject({ code: 'no_check' });
      const named = world.log.slice(before).filter((line) => line.startsWith('checks.stored'));
      expect(named, what).toEqual([`checks.stored @alice claude: the result of ${checkedAt} is not in the form this hub writes (${found}); it shows as not checked until the next check`]);
      // The row is as it was: nothing of it was written over.
      const row = db.prepare("SELECT steps, internet, separation_rev FROM agent_checks WHERE agent = 'claude'").get() as Record<string, unknown>;
      for (const [column, value] of Object.entries(columns)) expect(row[column], what).toBe(value);
    }
    // A later check that does not finish keeps nothing of a result in another form.
    await checkAndReport(pointsReport({ commands: 'confirmed', tools: 'unconfirmed', network: 'unconfirmed' }));
    expect((await agents()).agents.claude!.separation).toMatchObject({ commands: 'confirmed', tools: 'unconfirmed', network: 'unconfirmed', keptFrom: {}, unfinished: ['tools', 'network'] });
  });

  it('Antigravity at separationRev 3: nothing not built and nothing not possible; a result of separationRev 2 counts for nothing, also one that was confirmed', async () => {
    const antigravity = (rev: number) => ({ installed: true, version: '1.5.17', signedIn: true, method: 'subscription', expiresAt: null, detail: '', internetLevels: ['off', 'search', 'open'], separationRev: rev, models: [] });
    const reportAgents = async (rev: number) => expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: signedIn({ antigravity: antigravity(rev) }) })).status).toBe(200);
    await reportAgents(2);
    expect((await world.api('PUT', '/api/agents/models', { as: 'alice', body: { internet: { assistant: 'off' } } })).status).toBe(200);
    const { check } = await started('antigravity');
    expect((await report(check, goodReport({ agent: 'antigravity', version: '1.5.17', points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' } }))).status).toBe(200);
    expect((await agents()).agents.antigravity!.separation).toMatchObject({ commands: 'confirmed', tools: 'confirmed', network: 'confirmed', separationRev: 2 });
    await reportAgents(3);
    expect((await agents()).agents.antigravity!.separation).toMatchObject({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed', separationRev: 2, unfinished: [], keptFrom: {}, incomplete: false });
    // A check at 3 that does not finish keeps nothing of the result at 2.
    const second = await started('antigravity');
    expect((await report(second.check, pointsReport({ commands: 'confirmed', tools: 'unconfirmed', network: 'unconfirmed' }, { agent: 'antigravity', version: '1.5.17' }))).status).toBe(200);
    expect((await agents()).agents.antigravity!.separation).toMatchObject({ commands: 'confirmed', tools: 'unconfirmed', network: 'unconfirmed', separationRev: 3, unfinished: ['tools', 'network'], keptFrom: {}, incomplete: true });
  });
});

describe('what each CLI cannot do at all, and what is not built for it', () => {
  // The hub's two lists against the runner's adapters: for the
  // way the adapter runs the CLI now (its separationRev), the points it calls `not_possible` and
  // `not_built` are exactly the hub's; and that way is the newest the hub's lists know, so that an
  // adapter that raises its number without the hub learning what changed fails here.
  const dir = path.join(import.meta.dirname, '..', '..', 'runner', 'src', 'agents');
  const adapter = (file: string) => {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    const separation = /separation:\s*\{([^}]*)\}/.exec(source);
    const rev = /separationRev:\s*(\d+)/.exec(source);
    expect(separation, `${file} has a separation`).not.toBeNull();
    expect(rev, `${file} has a separationRev`).not.toBeNull();
    const points = (state: string) => [...separation![1]!.matchAll(new RegExp(`(commands|tools|network):\\s*'${state}'`, 'g'))].map((m) => m[1]!).sort();
    return { rev: Number(rev![1]), notPossible: points('not_possible'), notBuilt: points('not_built') };
  };

  it.each([
    ['claude', 'claude.ts'],
    ['codex', 'codex.ts'],
    ['grok', 'grok.ts'],
    ['antigravity', 'antigravity.ts'],
    ['copilot', 'copilot.ts'],
    ['opencode', 'opencode.ts'],
  ] as const)('%s: the hub\'s lists are its adapter\'s, point for point, for the newest way of running it', (agent, file) => {
    const found = adapter(file);
    expect([...separationPoints(SEPARATION_NOT_POSSIBLE, agent, found.rev)].sort(), `${agent}: not possible at separationRev ${found.rev}`).toEqual(found.notPossible);
    expect([...separationPoints(SEPARATION_NOT_BUILT, agent, found.rev)].sort(), `${agent}: not built at separationRev ${found.rev}`).toEqual(found.notBuilt);
    expect(found.rev, `${agent}: the adapter's separationRev is the newest the hub's lists know`).toBe(newestSeparationRev(agent));
  });

  it('take a number from its entry on', () => {
    expect(separationPoints(SEPARATION_NOT_BUILT, 'opencode', 7)).toEqual([]);
    expect(separationPoints(SEPARATION_NOT_BUILT, 'antigravity', 1)).toEqual(['commands', 'tools']);
    expect(separationPoints(SEPARATION_NOT_POSSIBLE, 'antigravity', 1)).toEqual(['network']);
    for (const rev of [2, 3]) {
      expect(separationPoints(SEPARATION_NOT_BUILT, 'antigravity', rev)).toEqual([]);
      expect(separationPoints(SEPARATION_NOT_POSSIBLE, 'antigravity', rev)).toEqual([]);
    }
    for (const agent of ['claude', 'codex', 'grok', 'copilot'] as const) {
      for (const rev of [1, 2]) expect([...separationPoints(SEPARATION_NOT_BUILT, agent, rev), ...separationPoints(SEPARATION_NOT_POSSIBLE, agent, rev)]).toEqual([]);
    }
    // OpenCode's first way counts as not built; its second is the one confirmed against the real 1.19.6.
    expect(separationPoints(SEPARATION_NOT_BUILT, 'opencode', 1)).toEqual(['commands', 'tools', 'network']);
    expect([...separationPoints(SEPARATION_NOT_BUILT, 'opencode', 2), ...separationPoints(SEPARATION_NOT_POSSIBLE, 'opencode', 2)]).toEqual([]);
  });
});

describe('whether the workspace runs with separate users', () => {
  it('reaches an open page as an `agents` event whenever a secrets report changes it, in either direction', async () => {
    const page = await world.shell('alice');
    const agentEvents = () => page.events.filter((e) => e.event === 'agents').length;
    const settle = () => new Promise((r) => setTimeout(r, 30));
    await settle();
    const start = agentEvents();
    // Protected before (setUp): a report that says not protected changes it.
    await secretsReport('alice', false);
    await waitFor(() => (agentEvents() === start + 1 ? true : undefined));
    expect((await agents()).separateUsers).toBe(false);
    // The same again: nothing changed, nothing to tell.
    await secretsReport('alice', false);
    await settle();
    expect(agentEvents()).toBe(start + 1);
    // The runner goes away; a later one (an upgraded workspace) reports that it is protected.
    runner.close();
    await waitFor(async () => ((await agents()).workspace.online ? undefined : true));
    const offline = agentEvents();
    runner = await world.runner('alice');
    await secretsReport('alice', true);
    await waitFor(() => (agentEvents() > offline ? true : undefined));
    expect((await agents()).separateUsers).toBe(true);
    // A protected report that only renews the key changes nothing about it.
    const now = agentEvents();
    await secretsReport('alice', true);
    await settle();
    expect(agentEvents()).toBe(now);
  });
});
