// The runner of a workspace holds one stream open, on which the server asks things of it. While it does, the
// workspace is online. What it is asked it answers once, and in time.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { upload } from '../support/database-world.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const MINUTE = 60_000;
const SHA = 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';

let world: World;
beforeEach(async () => {
  world = await createWorld({ waits: { 'token-check': 50 } });
  await world.addUsers('alice', 'bob');
});
afterEach(closeWorlds);

/** Whether the runner is there, as its person's board says it. */
const workspace = async (handle = 'alice') => (await world.api('GET', '/api/board', { as: handle })).body.workspace;
const online = async (handle = 'alice') => (await workspace(handle)).online;
const presence = (page: EventStream) => page.events.filter(({ event }) => event === 'workspace').map(({ data }) => (data as { online: boolean }).online);
/** The stream of a runner with this token. */
const runs = (token: string) => world.events('/api/workspace/triggers', { headers: { authorization: `Bearer ${token}` } });
/** Alice's page asks the workspace for an earlier board. */
async function asks(): Promise<string> {
  const { status, body, text } = await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: SHA } });
  expect(status, text).toBe(202);
  return body.trigger;
}
const answers = async (id: string, token = 'alice') => {
  const { status, body } = await world.api('POST', `/api/workspace/triggers/${id}/result`, { token, body: { ok: true, message: '' } });
  return status === 200 ? 'taken' : `${status} ${body.error.code}`;
};
const withHistory = async () => {
  const history = { head: SHA, commits: [{ sha: SHA, message: 'Initial board', at: '2026-11-23T12:00:00Z', author: 'Board setup' }] };
  expect((await world.api('PUT', '/api/workspace/history', { token: 'alice', body: history })).status).toBe(200);
};

describe('while it is connected', () => {
  test('the workspace is online, and the pages hear when it comes and goes', async () => {
    const page = await world.shell('alice');
    expect(await workspace()).toEqual({ online: false, lastSeen: null });
    const runner = await world.runner('alice');
    expect([await online(), await online('bob')]).toEqual([true, false]);
    runner.close();
    await expect.poll(() => online()).toBe(false);
    expect(Date.parse((await workspace()).lastSeen)).toBeGreaterThan((await world.now()) - MINUTE);
    expect(presence(page)).toEqual([true, false]);
  });

  test('only with the token of the workspace', async () => {
    expect((await world.api('GET', '/api/workspace/triggers', { as: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/workspace/triggers')).status).toBe(401);
  });

  test('a second takes the place of the first', async () => {
    await withHistory();
    const first = await world.runner('alice');
    const second = await world.runner('alice');
    await first.ended;
    expect(await online()).toBe(true);
    const id = await asks();
    expect([first, second].map((stream) => triggers(stream))).toEqual([[], [{ id, type: 'restore', sha: SHA }]]);
  });
});

describe('what it was asked', () => {
  test('it alone answers, and once', async () => {
    await withHistory();
    const page = await world.shell('alice');
    await world.runner('alice');
    const id = await asks();
    expect(await answers(id, 'bob')).toBe('404 unknown_trigger');
    expect(await answers(id)).toBe('taken');
    expect(await answers(id)).toBe('404 unknown_trigger');
    expect(triggers(page)).toEqual([{ id, type: 'restore', ok: true, message: '', sha: SHA }]);
  });

  test('has failed when it does not answer in time', async () => {
    await world.close();
    world = await createWorld({ waits: { trigger: 150 } });
    await world.addUser('alice');
    await withHistory();
    const page = await world.shell('alice');
    await world.runner('alice');
    const id = await asks();
    const { data } = await page.waitFor(({ event }) => event === 'trigger');
    expect(data).toMatchObject({ id, ok: false, message: expect.stringMatching(/no answer within/) });
    expect(await answers(id)).toBe('404 unknown_trigger');
  });

  test('is asked again when it comes back, unless that would change something twice', async () => {
    const manifest = { version: 1, title: 'Files', kind: 'script', refresh: { command: './refresh.py', every: '1h' } };
    await upload(world, 'alice', boardFiles({ 'widgets/files/widget.json': JSON.stringify(manifest) }));
    const first = await world.runner('alice', 'scripts');
    const page = world.api('GET', '/api/scripts/files', { as: 'alice' });
    const read = await first.waitFor(({ event }) => event === 'trigger');
    expect((await world.api('POST', '/api/workspace/refresh/files', { as: 'alice' })).status).toBe(202);
    const second = await world.runner('alice', 'scripts');
    await world.caughtUp();
    expect(triggers(second)).toEqual([read.data]);
    await world.answer('alice', (read.data as { id: string }).id, false, 'it has no script');
    await page;
    const third = await world.runner('alice', 'scripts');
    await world.caughtUp();
    expect(triggers(third)).toEqual([]);
  });
});

describe('its token', () => {
  test('that an operator takes away ends its stream, and nobody else’s', async () => {
    const page = await world.shell('alice');
    const token = await world.tokenFor('alice');
    const stream = await world.runner('alice');
    await world.runner('bob');
    await world.admin('revoke-token', 'alice');
    await stream.ended;
    await expect.poll(() => presence(page)).toEqual([true, false]);
    expect([await online(), await online('bob')]).toEqual([false, true]);
    const { status, body } = await world.api('GET', '/api/workspace/triggers', { headers: { authorization: `Bearer ${token}` } });
    expect([status, body.error.code]).toEqual([401, 'invalid_token']);
  });

  test('that has a newer one ends its stream, and the newer one connects', async () => {
    const old = await world.runner('alice');
    const token = await world.newToken('alice');
    await old.ended;
    await runs(token);
    expect(await online()).toBe(true);
  });
});
