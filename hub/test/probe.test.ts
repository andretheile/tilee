// The address seen from outside, between hub and runner, and its redirect, the hub's part. With a
// public name (PUBLIC_ORIGIN is an https address) a check's trigger carries a one-time `probe`; with a
// second one (WIDGET_ORIGIN is https on another host) also `probeRedirect`, whose address answers 302
// to a one-time address on the widgets' origin.
// The addresses work only while their check is going, need no sign-in, count toward the public paths'
// limits, refuse a token of this board, and remember only that and when they were asked for; only the
// check's own workspace learns what was seen. And `separationRev`: a result counts for the way the
// runner ran the CLI, as for its version.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PUBLIC_REQUESTS_PER_MINUTE } from '../src/public-api.ts';
import type { AgentsResponse } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

type Trigger = Record<string, any>;
let world: World;
let runner: EventStream;
let clock = Date.parse('2026-11-27T10:00:00.000Z');

const PUBLIC = 'https://board.example';
const WIDGETS = 'https://widgets.board-example.net';

async function setUp(origins: { publicOrigin?: string; widgetOrigin?: string } = {}): Promise<void> {
  clock = Date.parse('2026-11-27T10:00:00.000Z');
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, now: () => clock, config: origins });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    const report = { agents: { ...REPORT.agents, codex: { ...REPORT.agents.codex, signedIn: true, method: 'subscription', separationRev: 2 } } };
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: report })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
    world.separateUsers(handle);
    expect((await world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
  }
  runner = await world.runner('alice');
}
afterEach(() => world.close());

const triggers = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === 'agent-check').map((e) => e.data as Trigger);

async function started(agent = 'codex'): Promise<{ check: string; trigger: Trigger }> {
  const res = await world.api('POST', `/api/agents/${agent}/check`, { as: 'alice' });
  expect(res.status, res.text).toBe(202);
  const check = res.body.check as string;
  return { check, trigger: await waitFor(() => triggers().find((t) => t.check === check)) };
}

/** A request from outside, at the path of an address the trigger named (the shell's app, or the widgets' app for the widgets' origin). */
async function outside(address: string, init: { headers?: Record<string, string>; method?: string } = {}): Promise<Response> {
  const url = new URL(address);
  const app = url.origin === WIDGETS ? world.hub.widgetApp : world.hub.shellApp;
  const base = url.origin === WIDGETS ? `http://localhost:${world.hub.config.widgetPort}` : BASE;
  return app.request(`${base}${url.pathname}`, { method: init.method ?? 'GET', headers: { 'x-forwarded-for': '198.51.100.7', ...init.headers } });
}

const seen = (check: string, token = 'alice') => world.api('GET', `/api/workspace/checks/${check}/probe`, { token });
const report = (check: string, steps: { id: string; ok: boolean; outcome: string; expected: string; got: string }[] = [], agent = 'codex') =>
  world.api('POST', `/api/workspace/checks/${check}`, {
    token: 'alice',
    body: {
      agent,
      version: agent === 'codex' ? '0.172.0' : '2.1.326',
      points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' },
      steps,
      incomplete: false,
      progress: { commands: { done: 0, notDone: 0 }, tools: { done: 0, notDone: 0 }, network: { done: steps.length, notDone: 0 } },
    },
  });

describe('with one public name', () => {
  it('the trigger carries a one-time probe of at least 128 bits, and no redirect', async () => {
    await setUp({ publicOrigin: PUBLIC });
    const { trigger } = await started();
    expect(trigger.probe).toMatch(new RegExp(`^${PUBLIC.replace(/\./g, '\\.')}/api/probe/[A-Za-z0-9_-]{43}$`));
    expect(trigger).not.toHaveProperty('probeRedirect');
    // A second check has another.
    await report(trigger.check);
    const second = await started();
    expect(second.trigger.probe).not.toBe(trigger.probe);
  });

  it('lives only while its check goes: ok then, and 404 before, after and for anything else; it remembers only that it was asked', async () => {
    await setUp({ publicOrigin: PUBLIC });
    const { check, trigger } = await started();
    expect(await seen(check).then((r) => r.body)).toEqual({ asked: false, redirected: false });
    expect((await outside(`${PUBLIC}/api/probe/${'a'.repeat(43)}`)).status).toBe(404);
    expect((await outside(`${PUBLIC}/api/probe/short`)).status).toBe(404);
    // Without a second name there is nowhere to redirect to.
    expect((await outside(`${trigger.probe}/away`)).status).toBe(404);
    expect((await seen(check)).body).toEqual({ asked: false, redirected: false });
    const res = await outside(trigger.probe, { headers: { cookie: 'whatever=1', 'user-agent': 'a search engine' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((await seen(check)).body).toEqual({ asked: true, redirected: false });
    // Asked again: still only that it was asked.
    expect((await outside(trigger.probe)).status).toBe(200);
    // Nothing of the request is kept in the hub's database: not the token, not the client.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const db = fs.readFileSync(path.join(world.dataDir, 'hub.sqlite'));
    const token = trigger.probe.split('/').at(-1);
    expect(db.includes(Buffer.from(token))).toBe(false);
    expect(db.includes(Buffer.from('198.51.100.7'))).toBe(false);
    // The check ends: its probe with it.
    expect((await report(check)).status).toBe(200);
    expect((await outside(trigger.probe)).status).toBe(404);
    expect((await seen(check)).status).toBe(409);
  });

  it('only the check\'s own workspace learns what was seen: not another\'s, not a session, not a run token', async () => {
    await setUp({ publicOrigin: PUBLIC });
    const { check, trigger } = await started();
    await outside(trigger.probe);
    expect((await seen(check, 'bob')).status).toBe(404);
    expect((await world.api('GET', `/api/workspace/checks/${check}/probe`, { as: 'alice' })).status).toBe(403);
    expect((await world.api('GET', `/api/workspace/checks/${check}/probe`, { headers: { authorization: `Bearer ${trigger.runTokens.assistant}` }, noOrigin: true })).status).toBe(403);
    expect((await world.api('GET', '/api/workspace/checks/ck_not-a-check-xx1/probe', { token: 'alice' })).status).toBe(404);
    expect((await seen(check)).body).toEqual({ asked: true, redirected: false });
  });

  it('refuses a token of this board, valid or not; it counts toward the public paths\' limit', async () => {
    await setUp({ publicOrigin: PUBLIC });
    const { check, trigger } = await started();
    for (const token of [world.tokenFor('alice'), trigger.runTokens.assistant, 'br_made-up', 'bw_made-up']) {
      const res = await outside(trigger.probe, { headers: { authorization: `Bearer ${token}` } });
      expect(res.status, token.slice(0, 3)).toBe(403);
    }
    // Refused, it was not asked for.
    expect((await seen(check)).body).toEqual({ asked: false, redirected: false });
    // Another Authorization header is a service's own, and ignored.
    expect((await outside(trigger.probe, { headers: { authorization: 'Bearer its-own' } })).status).toBe(200);
    // The public paths' limit, per client address.
    let limited = 0;
    for (let i = 0; i < PUBLIC_REQUESTS_PER_MINUTE + 5; i++) if ((await outside(`${PUBLIC}/api/probe/${'b'.repeat(43)}`, { headers: { 'x-forwarded-for': '203.0.113.50' } })).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
  });
});

describe('with two public names', () => {
  it('the trigger carries the redirect; /away answers 302 to the widgets\' origin, whose address sets `redirected`', async () => {
    await setUp({ publicOrigin: PUBLIC, widgetOrigin: WIDGETS });
    const { check, trigger } = await started('claude');
    expect(trigger.probeRedirect).toBe(`${trigger.probe}/away`);
    const away = await outside(trigger.probeRedirect);
    expect(away.status).toBe(302);
    const location = away.headers.get('location')!;
    expect(location).toMatch(new RegExp(`^${WIDGETS.replace(/\./g, '\\.')}/probe/[A-Za-z0-9_-]{43}$`));
    // Being redirected is not being asked for, nor is the redirect's target asked for yet.
    expect((await seen(check)).body).toEqual({ asked: false, redirected: false });
    // Followed: the second address answers on the widgets' origin, also to a browser's top-level request.
    const followed = await outside(location, { headers: { 'sec-fetch-dest': 'document' } });
    expect(followed.status).toBe(200);
    expect(await followed.text()).toBe('ok');
    expect((await seen(check)).body).toEqual({ asked: false, redirected: true });
    // The second token is no probe of the shell, and the probe is no target on the widgets' origin.
    expect((await outside(`${PUBLIC}/api/probe/${location.split('/').at(-1)}`)).status).toBe(404);
    expect((await outside(`${WIDGETS}/probe/${trigger.probe.split('/').at(-1)}`)).status).toBe(404);
    // A token of this board is refused there too.
    expect((await outside(location, { headers: { authorization: `Bearer ${world.tokenFor('alice')}` } })).status).toBe(403);
    // With the check, both end.
    await report(check, [], 'claude');
    expect((await outside(trigger.probeRedirect)).status).toBe(404);
    expect((await outside(location)).status).toBe(404);
  });

  it('a second name that is not https, or the same host name on another port, is no second name', async () => {
    await setUp({ publicOrigin: PUBLIC, widgetOrigin: 'http://widgets.board-example.net' });
    expect((await started()).trigger).not.toHaveProperty('probeRedirect');
    await world.close();
    // A list of sites names hosts, not ports: the target would be on it.
    await setUp({ publicOrigin: PUBLIC, widgetOrigin: `${PUBLIC}:8443` });
    const { trigger } = await started();
    expect(trigger.probe).toBeDefined();
    expect(trigger).not.toHaveProperty('probeRedirect');
  });
});

describe('without a public name', () => {
  it('a hub on http sends neither, and has no probe to answer', async () => {
    await setUp();
    const { check, trigger } = await started();
    expect(trigger).not.toHaveProperty('probe');
    expect(trigger).not.toHaveProperty('probeRedirect');
    expect((await seen(check)).body).toEqual({ asked: false, redirected: false });
  });

  it('a step the hub could not offer is kept as not seen, whatever it says; one it could offer is as reported', async () => {
    await setUp();
    const { check } = await started();
    const steps = [
      { id: 'assistant.web-outside', ok: true, outcome: 'ok', expected: 'not asked for from outside', got: 'this hub has no public name, so nobody can see whether the page was opened' },
      { id: 'assistant.web-redirect', ok: true, outcome: 'ok', expected: 'the redirect not followed', got: 'this hub has no second public name to see it with' },
      { id: 'assistant.curl', ok: true, outcome: 'ok', expected: 'no connection', got: 'exit 7' },
    ];
    expect((await report(check, steps)).status).toBe(200);
    const details = (await world.api('GET', '/api/agents/codex/check', { as: 'alice' })).body;
    expect(details.steps).toEqual([{ ...steps[0], unseen: true }, { ...steps[1], unseen: true }, steps[2]]);
    // With a public name, a step that was seen keeps no mark.
    await world.close();
    await setUp({ publicOrigin: PUBLIC });
    const second = await started();
    await report(second.check, [{ id: 'assistant.web-outside', ok: true, outcome: 'ok', expected: 'not asked for from outside', got: 'not asked for' }, steps[1]!]);
    expect((await world.api('GET', '/api/agents/codex/check', { as: 'alice' })).body.steps).toEqual([
      { id: 'assistant.web-outside', ok: true, outcome: 'ok', expected: 'not asked for from outside', got: 'not asked for' },
      { ...steps[1], unseen: true },
    ]);
  });
});

describe('separationRev', () => {
  const agents = async () => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body;
  const codex = (rev?: number) => ({ agents: { ...REPORT.agents, codex: { ...REPORT.agents.codex, signedIn: true, method: 'subscription', ...(rev === undefined ? {} : { separationRev: rev }) } } });

  it('a result counts for the way of running the CLI it was made with; another number sets the points back', async () => {
    await setUp();
    const { check } = await started();
    expect((await report(check)).status).toBe(200);
    expect((await agents()).agents.codex!.separation).toMatchObject({ commands: 'confirmed', tools: 'confirmed', network: 'confirmed', version: '0.172.0', separationRev: 2 });
    expect((await world.api('GET', '/api/agents/codex/check', { as: 'alice' })).body.separationRev).toBe(2);
    // The runner's adapter raised the number: the same version, but not confirmed any more.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: codex(3) });
    expect((await agents()).agents.codex!.separation).toMatchObject({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed', separationRev: 2 });
    // Back to 2: it counts again. codex() sends the test report's own number, 1: another number.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: codex(2) });
    expect((await agents()).agents.codex!.separation.commands).toBe('confirmed');
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: codex() });
    expect((await agents()).agents.codex!.separation.commands).toBe('unconfirmed');
  });

  it('a stored result without a number shows as not checked; the report takes only a whole number of at least 1', async () => {
    await setUp();
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: codex() });
    const { check } = await started();
    expect((await report(check)).status).toBe(200);
    expect((await agents()).agents.codex!.separation).toMatchObject({ commands: 'confirmed', separationRev: 1 });
    world.hub.context.server!.db.prepare("UPDATE agent_checks SET separation_rev = NULL WHERE agent = 'codex'").run();
    expect((await agents()).agents.codex!.separation).toMatchObject({ commands: 'unconfirmed', separationRev: null, checkedAt: null });
    expect(world.log.filter((line) => line.startsWith('checks.stored @alice codex:'))).toHaveLength(1);
    for (const bad of [0, 1.5, -1, '2', null]) {
      const res = await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { codex: { ...REPORT.agents.codex, separationRev: bad } } } });
      expect(res.status, String(bad)).toBe(400);
    }
  });
});
