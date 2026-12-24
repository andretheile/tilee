// Connecting a service, the hub's part: the agents' guided sign-in flow, for a widget's connect
// script, started only by the user on the page. The refusals come first.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptLoginCode } from '../../shell/src/login-crypto.ts';
import { allowedConnectLink } from '../src/connects.ts';
import type { ConnectEvent, ConnectsResponse, PostMessageResponse } from '../src/shared/types.ts';
import { idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { fakeEncrypted, runnerKey } from './runner-key.ts';
import { SECRET_FILES } from './secret-files.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;

type Trigger = Record<string, any>;
const AT = '2026-11-26T08:00:00.000Z';

async function setUp(options: Parameters<typeof createWorld>[0] = {}): Promise<void> {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, ...options });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: SECRET_FILES } })).status).toBe(200);
    }
    // Started by scripts/add-workspace with an image of separate users: the administrator's mark.
    world.separateUsers(handle);
  }
  runner = await world.runner('alice');
  await protect('alice');
}

const protect = (handle: string, isProtected = true) =>
  world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [{ name: 'STRAVA_CLIENT_ID', updatedAt: AT }], publicKey: runnerKey().publicJwk, protected: isProtected } });

beforeEach(() => setUp());
afterEach(() => world.close());
afterAll(removeTempDirs);

const triggers = (type: string, stream = runner) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const withRun = <T = any>(token: string, method: string, path: string, body?: unknown) => world.api<T>(method, path, { headers: { authorization: `Bearer ${token}` }, body });
const start = (widget = 'strava', as = 'alice') => world.api('POST', `/api/widgets/${widget}/connect`, { as });
const step = (id: string, body: unknown, token = 'alice') => world.api('POST', `/api/workspace/connects/${id}/steps`, { token, body });

async function running(conversation: 'assistant' | 'builder'): Promise<{ token: string; trigger: Trigger }> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Connect Strava for me', conversation } });
  const trigger = await waitFor(() => triggers('agent-run').find((t) => t.run === sent.body.run.id));
  return { token: trigger.runToken as string, trigger };
}

describe('who may start a connect script (refusals first)', () => {
  it('never a workspace token, never a run token of any kind: it runs when the user presses the button, and never in a run', async () => {
    const builder = await running('builder');
    const assistant = await running('assistant');
    const asToken = await world.api('POST', '/api/widgets/strava/connect', { token: 'alice' });
    expect(asToken.status).toBe(403);
    expect(asToken.body.error.code).toBe('token_not_allowed');
    for (const { token } of [builder, assistant]) {
      for (const [method, path] of [
        ['POST', '/api/widgets/strava/connect'],
        ['GET', '/api/connects'],
        ['POST', '/api/connects/cn_abcdefghijklmnop/cancel'],
        ['POST', '/api/workspace/connects/cn_abcdefghijklmnop/steps'],
      ] as const) {
        const res = await withRun(token, method, path, method === 'POST' ? { step: 'done', ok: true } : undefined);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(res.body.error.code).toBe('token_not_allowed');
      }
      expect((await withRun(token, 'POST', '/api/connects/cn_abcdefghijklmnop/code', fakeEncrypted(40))).status).toBe(403);
    }
    expect((await world.api('POST', '/api/widgets/strava/connect', {})).status).toBe(401);
    expect((await world.api('POST', '/api/widgets/strava/connect', { as: 'alice', headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect(triggers('connect-start')).toEqual([]);
  });

  it('not for a workspace that cannot keep secrets, not without a connect script, not for an unknown widget, not offline', async () => {
    expect((await start('todo')).body.error.code).toBe('no_connect_script');
    expect((await start('nothing-here')).status).toBe(404);
    expect((await start('Bad_Name')).status).toBe(400);
    await protect('alice', false);
    const refused = await start();
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('workspace_not_protected');
    expect((await start('strava', 'bob')).body.error.code).toBe('workspace_offline');
    expect(triggers('connect-start')).toEqual([]);
  });

  it("one at a time, five starts in ten minutes, and another user's session cannot touch it", async () => {
    const first = await start();
    expect(first.status).toBe(202);
    expect(first.body.connect).toMatch(/^cn_[A-Za-z0-9_-]{8,64}$/);
    expect((await start()).body.error.code).toBe('connect_in_progress');
    const id = first.body.connect as string;
    // Bob's session does not find Alice's connection.
    expect((await world.api('POST', `/api/connects/${id}/cancel`, { as: 'bob' })).status).toBe(404);
    expect((await world.api('POST', `/api/connects/${id}/code`, { as: 'bob', body: fakeEncrypted(40) })).status).toBe(404);
    expect((await world.api<ConnectsResponse>('GET', '/api/connects', { as: 'bob' })).body).toEqual({ connect: null });
    // Nor does Bob's runner.
    await world.runner('bob');
    expect((await step(id, { step: 'done', ok: true, message: 'mine now' }, 'bob')).status).toBe(404);
    for (let n = 0; n < 4; n++) {
      const current = (await world.api<ConnectsResponse>('GET', '/api/connects', { as: 'alice' })).body.connect!;
      expect((await world.api('POST', `/api/connects/${current.id}/cancel`, { as: 'alice' })).status).toBe(202);
      expect((await start()).status, `start ${n + 2}`).toBe(202);
    }
    const current = (await world.api<ConnectsResponse>('GET', '/api/connects', { as: 'alice' })).body.connect!;
    await world.api('POST', `/api/connects/${current.id}/cancel`, { as: 'alice' });
    const sixth = await start();
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('too_many_connects');
  });
});

describe('the flow', () => {
  it('passes the steps on, relays the pasted value encrypted with the connect id bound in, and ends with done', async () => {
    const shell = await world.shell('alice');
    const id = (await start()).body.connect as string;
    const trigger = await waitFor(() => triggers('connect-start')[0]);
    expect(trigger).toEqual({ id: expect.any(String), type: 'connect-start', connect: id, widget: 'strava' });
    expect(await world.answer('alice', trigger.id, true)).toBe(200);

    const url = 'https://www.strava.com/oauth/authorize?client_id=12345&response_type=code&redirect_uri=http://localhost/exchange_token&scope=read';
    expect((await step(id, { step: 'link', url, note: 'Sign in, then copy\tthe address you land on.' })).status).toBe(200);
    const link = (await shell.waitFor((e) => e.event === 'connect' && (e.data as ConnectEvent).step === 'link')).data;
    expect(link).toEqual({ connect: id, widget: 'strava', step: 'link', url, note: 'Sign in, then copy the address you land on.' });

    const key = runnerKey();
    expect((await step(id, { step: 'need-code', publicKey: key.publicJwk, label: 'The address you landed on' })).status).toBe(200);
    await shell.waitFor((e) => e.event === 'connect' && (e.data as ConnectEvent).step === 'need-code');
    const current = (await world.api<ConnectsResponse>('GET', '/api/connects', { as: 'alice' })).body.connect;
    expect(current).toMatchObject({ id, widget: 'strava', step: { step: 'need-code', publicKey: key.publicJwk, label: 'The address you landed on' } });

    const pasted = 'http://localhost/exchange_token?state=&code=made-up-code-4711&scope=read';
    const encrypted = await encryptLoginCode(pasted, id, key.publicJwk);
    const sent = await world.api('POST', `/api/connects/${id}/code`, { as: 'alice', body: encrypted });
    expect(sent.status).toBe(202);
    const code = await waitFor(() => triggers('connect-code')[0]);
    expect(Object.keys(code).sort()).toEqual(['ciphertext', 'connect', 'ephemeralKey', 'id', 'iv', 'type']);
    expect(key.open('board-login-code', id, code as never)).toBe(pasted);
    expect(() => key.open('board-login-code', 'cn_another_connection', code as never)).toThrow();
    // Once per value asked for.
    expect((await world.api('POST', `/api/connects/${id}/code`, { as: 'alice', body: encrypted })).body.error.code).toBe('not_waiting_for_code');
    expect(world.hub.context.server!.triggers.pending(idFor('alice')).find((t) => t.type === 'connect-code')).toEqual({ id: code.id, type: 'connect-code', connect: id });

    expect((await step(id, { step: 'done', ok: true, message: 'Connected to Strava.' })).status).toBe(200);
    const done = (await shell.waitFor((e) => e.event === 'connect' && (e.data as ConnectEvent).step === 'done')).data;
    expect(done).toEqual({ connect: id, widget: 'strava', step: 'done', ok: true, message: 'Connected to Strava.' });
    // A page that did not hear it learns it here; nobody else does.
    expect((await world.api<ConnectsResponse>('GET', '/api/connects', { as: 'alice' })).body).toEqual({ connect: null, ended: done });
    expect((await world.api<ConnectsResponse>('GET', '/api/connects', { as: 'bob' })).body).toEqual({ connect: null });
    expect((await step(id, { step: 'done', ok: true, message: 'again' })).body.error.code).toBe('connect_ended');
    expect(world.log.filter((line) => line.includes(id))).toEqual([`connect ${id}: started by @alice for strava`, `connect ${id}: ended, connected`]);
    expect(world.log.join('\n')).not.toContain('made-up-code');
  });

  it('never shows a link that is not https, has a user name or a password, and ends the connection with why', async () => {
    const bad = [
      'http://www.strava.com/oauth/authorize',
      'javascript:alert(1)',
      'https://user@www.strava.com/oauth',
      'https://user:pass@www.strava.com/oauth',
      'https://:pass@www.strava.com/oauth',
      'data:text/html,hello',
      'ftp://example.org/x',
      `https://example.org/${'a'.repeat(4100)}`,
      'not a link',
      'https://',
    ];
    for (const url of bad) expect(allowedConnectLink(url), url).toBe(false);
    for (const url of ['https://www.strava.com/oauth/authorize?client_id=1&redirect_uri=http://localhost/x', 'https://accounts.example.org:8443/a#b']) {
      expect(allowedConnectLink(url), url).toBe(true);
    }
    // Two of them end to end (five starts in ten minutes are all a user gets).
    for (const url of ['http://www.strava.com/oauth/authorize', 'javascript:alert(1)']) {
      const shell = await world.shell('alice');
      const id = (await start()).body.connect as string;
      const res = await step(id, { step: 'link', url, note: null });
      expect(res.status, url).toBe(403);
      expect(res.body.error.code).toBe('link_not_allowed');
      const done = (await shell.waitFor((e) => e.event === 'connect' && (e.data as ConnectEvent).connect === id)).data as ConnectEvent;
      expect(done, url).toMatchObject({ step: 'done', ok: false, message: expect.stringContaining('not a plain https address') });
      expect(shell.events.some((e) => e.event === 'connect' && (e.data as ConnectEvent).step === 'link')).toBe(false);
      expect(triggers('connect-cancel').some((t) => t.connect === id), url).toBe(true);
      shell.close();
    }
  });

  it('a link with a user name in it is refused even when its shape is otherwise fine', async () => {
    const id = (await start()).body.connect as string;
    const res = await step(id, { step: 'link', url: 'https://admin@accounts.example.org/authorize', note: 'Go' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('link_not_allowed');
    expect((await world.api<ConnectsResponse>('GET', '/api/connects', { as: 'alice' })).body.connect).toBeNull();
  });

  it('cancel, the runner refusing to start, the workspace going away and the time limit each end it, and the page hears so', async () => {
    const shell = await world.shell('alice');
    const ended = (id: string) => shell.waitFor((e) => e.event === 'connect' && (e.data as ConnectEvent).connect === id && (e.data as ConnectEvent).step === 'done');

    const cancelled = (await start()).body.connect as string;
    const cancel = await world.api('POST', `/api/connects/${cancelled}/cancel`, { as: 'alice' });
    expect(cancel.status).toBe(202);
    expect(triggers('connect-cancel').map((t) => t.connect)).toContain(cancelled);
    expect((await ended(cancelled)).data).toMatchObject({ ok: false, message: 'The connection was cancelled.' });
    expect((await world.api('POST', `/api/connects/${cancelled}/cancel`, { as: 'alice' })).body).toEqual({ ok: true });

    const refused = (await start()).body.connect as string;
    const startTrigger = await waitFor(() => triggers('connect-start').find((t) => t.connect === refused));
    await world.answer('alice', startTrigger.id, false, 'Widget "strava" has no connect script.');
    expect((await ended(refused)).data).toMatchObject({ ok: false, message: 'Widget "strava" has no connect script.' });

    const dropped = (await start()).body.connect as string;
    runner.close();
    expect((await ended(dropped)).data).toMatchObject({ ok: false, message: expect.stringContaining('went offline') });
  });

  it('ends one that the runner never ends, after the limit', async () => {
    await world.close();
    await setUp({ connectLimitMs: 100, connectGraceMs: 50 });
    const shell = await world.shell('alice');
    const id = (await start()).body.connect as string;
    const done = await shell.waitFor((e) => e.event === 'connect' && (e.data as ConnectEvent).step === 'done', 3000);
    expect(done.data).toMatchObject({ connect: id, ok: false, message: expect.stringContaining('took longer than') });
    expect(triggers('connect-cancel').map((t) => t.connect)).toContain(id);
  });

  it('refuses a step that is not one, with a message that repeats none of it', async () => {
    const id = (await start()).body.connect as string;
    const secretish = 'refresh-token-in-a-bad-step-77aa';
    for (const body of [{ step: 'secret', value: secretish }, { step: 'need-code', publicKey: { kty: 'EC', crv: 'P-256', x: secretish, y: secretish } }, { step: 'done', ok: 'yes', message: secretish }]) {
      const res = await step(id, body);
      expect(res.status).toBe(400);
      expect(res.text).not.toContain(secretish);
    }
  });
});
