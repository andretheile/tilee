// What an agent's run reaches of what a workspace does for its person: the builder's reads the names of the
// secrets, and refreshes a tile to try its script. A run types no secret, connects no service and no mailbox,
// and writes no script of the person's own.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { fakeEncrypted, runnerKey } from '../support/runner-key.ts';
import type { PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const AT = '2026-11-26T08:00:00.000Z';
let world: World;
let runner: EventStream;
const key = runnerKey();

beforeEach(async () => {
  world = await createWorld({ env: { MAILBOXES: 'on' } });
  await world.addUser('alice');
  await world.separateUsers('alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  for (const view of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
  runner = await world.runner('alice');
  await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [{ name: 'WEATHER_API_KEY', updatedAt: AT }], publicKey: key.publicJwk, protected: true } });
});
afterEach(closeWorlds);

/** The token of a run that was just begun. */
async function running(conversation: 'assistant' | 'builder'): Promise<string> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Do it', conversation } });
  expect(sent.status).toBe(202);
  return (await waitFor(() => triggers(runner, 'agent-run').find((trigger) => trigger.run === sent.body.run.id))).runToken;
}
const withRun = (token: string, method: string, path: string, body?: unknown) => world.api(method, path, { headers: { authorization: `Bearer ${token}` }, body });

test("a run's token does nothing that is its person's, and only the builder's reads the secrets' names", async () => {
  const [builder, assistant] = [await running('builder'), await running('assistant')];
  for (const token of [builder, assistant]) {
    for (const [method, path, body] of [
      ['PUT', '/api/secrets/WEATHER_API_KEY', fakeEncrypted(40)],
      ['DELETE', '/api/secrets/WEATHER_API_KEY', undefined],
      ['GET', '/api/secrets', undefined],
      ['PUT', '/api/workspace/secrets', { secrets: [], publicKey: key.publicJwk, protected: true }],
      ['POST', '/api/widgets/todo/connect', undefined],
      ['GET', '/api/connects', undefined],
      ['POST', '/api/connects/cn_abcdefghijklmnop/code', fakeEncrypted(40)],
      ['POST', '/api/connects/cn_abcdefghijklmnop/cancel', undefined],
      ['POST', '/api/workspace/connects/cn_abcdefghijklmnop/steps', { step: 'done', ok: true }],
      ['GET', '/api/mailbox', undefined],
      ['PUT', '/api/mailbox', { server: 'imap.example.org', ...fakeEncrypted(40) }],
      ['POST', '/api/mailbox/test', undefined],
      ['DELETE', '/api/mailbox', undefined],
      ['PUT', '/api/workspace/mailbox', { mailbox: null }],
      ['POST', '/api/scripts', { script: {} }],
      ['GET', '/api/scripts/todo', undefined],
    ] as const) {
      const refused = await withRun(token, method, path, body);
      expect([refused.status, refused.body.error.code], `${method} ${path}`).toEqual([403, 'token_not_allowed']);
    }
  }
  expect((await withRun(assistant, 'GET', '/api/workspace/secrets')).status).toBe(403);
  expect((await withRun(builder, 'GET', '/api/workspace/secrets')).body.secrets).toEqual([{ name: 'WEATHER_API_KEY' }]);
  expect(new Set(runner.events.filter((event) => event.event === 'trigger').map((event) => (event.data as { type: string }).type))).toEqual(new Set(['agent-run']));
});

test('the builder tries a script by refreshing its tile, and hears what it said', async () => {
  const waiting = withRun(await running('builder'), 'POST', '/api/workspace/refresh/todo?wait=1');
  const { id } = await waitFor(() => triggers(runner, 'refresh')[0]);
  const message = 'It ran without WEATHER_API_KEY, which is not set.';
  await world.answer('alice', id, true, message);
  expect((await waiting).body).toEqual({ trigger: id, ok: true, message });
  expect((await withRun(await running('assistant'), 'POST', '/api/workspace/refresh/todo')).status).toBe(403);
});
