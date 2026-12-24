// A chat message sent while the hub is replaced: the page sends it again with the key it had, and
// the hub stores and runs it once, also when the first attempt arrived before the hub went away and
// only its answer was lost.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import type { ChatResponse } from '../src/shared/types.ts';
import { createInvite, idFor, readEvents, removeTempDirs, serverConfig, tempDir, waitFor } from './helpers.ts';
import { BASE, REPORT } from './world.ts';

const hubs: Hub[] = [];
afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.close();
});
afterAll(removeTempDirs);

function start(dataDir: string): Hub {
  const hub = createHub(serverConfig(dataDir), { routineTickMs: 0 });
  hubs.push(hub);
  return hub;
}

async function call(hub: Hub, method: string, path: string, init: { cookie?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (init.cookie) headers.cookie = init.cookie;
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (method !== 'GET') headers.origin = BASE;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await hub.shellApp.request(`${BASE}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return { status: res.status, body: (await res.json()) as any };
}

async function connectRunner(hub: Hub, token: string) {
  const controller = new AbortController();
  const res = await hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
  const stream = await readEvents(res, controller);
  await call(hub, 'PUT', '/api/workspace/agents', { token, body: REPORT });
  return stream;
}

describe('a chat message sent again after the hub restarted', () => {
  it('is stored and run once, with the key it had', async () => {
    const dataDir = await tempDir('hub-restart-');
    let hub = start(dataDir);
    const accounts = hub.context.server!.accounts;
    const made = accounts.acceptInvite(createInvite(accounts, null), { handle: 'alice', name: 'Alice', password: 'not used' });
    expect(made.ok).toBe(true);
    const cookie = `board_session=${accounts.createSession(idFor('alice'))}`;
    const token = accounts.createWorkspaceToken(idFor('alice'));
    let runner = await connectRunner(hub, token);
    expect((await call(hub, 'PUT', '/api/agents/active', { cookie, body: { agent: 'claude' } })).status).toBe(200);

    // The first attempt arrives; its answer is lost (the proxy answered for a hub that went away).
    const key = 'k3y-for-one-message_0001';
    const first = await call(hub, 'POST', '/api/chat/messages', { cookie, body: { text: 'Will it rain?', conversation: 'assistant', key } });
    expect(first.status).toBe(202);
    await runner.waitFor((e) => e.event === 'trigger');
    runner.close();
    await hub.close();
    hubs.length = 0;

    // A new hub on the same data. The page sends the message again, before the runner is back.
    hub = start(dataDir);
    const again = await call(hub, 'POST', '/api/chat/messages', { cookie, body: { text: 'Will it rain?', conversation: 'assistant', key } });
    expect(again.status).toBe(202);
    expect(again.body.message.id).toBe(first.body.message.id);
    expect(again.body.run.id).toBe(first.body.run.id);
    // And once more, with the runner back: still the same message, and no second run.
    runner = await connectRunner(hub, token);
    const third = await call(hub, 'POST', '/api/chat/messages', { cookie, body: { text: 'Will it rain?', conversation: 'assistant', key } });
    expect(third.body.message.id).toBe(first.body.message.id);
    const chat = (await call(hub, 'GET', '/api/chat?conversation=assistant', { cookie })).body as ChatResponse;
    expect(chat.messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['Will it rain?']);
    await new Promise((r) => setTimeout(r, 100));
    expect(runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run')).toEqual([]);

    // A new key is a new message; a command with a key is answered once too.
    expect((await call(hub, 'POST', '/api/chat/messages', { cookie, body: { text: 'Will it rain?', conversation: 'assistant', key: 'another-key-0002' } })).status).toBe(202);
    const help = await call(hub, 'POST', '/api/chat/messages', { cookie, body: { text: '/help', conversation: 'assistant', key: 'help-key-00003' } });
    const helpAgain = await call(hub, 'POST', '/api/chat/messages', { cookie, body: { text: '/help', conversation: 'assistant', key: 'help-key-00003' } });
    expect(helpAgain.body).toEqual(help.body);
    const after = (await call(hub, 'GET', '/api/chat?conversation=assistant', { cookie })).body as ChatResponse;
    expect(after.messages.filter((m) => m.text === '/help')).toHaveLength(1);
    // A key belongs to its user, and has a shape.
    const now = hub.context.server!.accounts;
    const bob = now.acceptInvite(createInvite(now, null), { handle: 'bob', name: 'Bob', password: 'not used' });
    expect(bob.ok).toBe(true);
    const bobCookie = `board_session=${hub.context.server!.accounts.createSession(idFor('bob'))}`;
    const stolen = await call(hub, 'POST', '/api/chat/messages', { cookie: bobCookie, body: { text: 'x', conversation: 'assistant', key } });
    expect(stolen.body.message?.id).not.toBe(first.body.message.id);
    expect((await call(hub, 'POST', '/api/chat/messages', { cookie, body: { text: 'x', key: 'no' } })).status).toBe(400);
    runner.close();
    await waitFor(() => true);
  });
});
