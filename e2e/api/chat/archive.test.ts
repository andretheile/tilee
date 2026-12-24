// What an account's archive brings along of the chat: what was said, the chats about tiles, and what the person chose for
// their agents. How an archive is written and read at all is in operator/archive.test.ts.

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import type { ChatResponse, PostMessageResponse } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

const TODO = 'assistant:todo';
const LEVELS = { assistant: 'sites', routine: 'search', sites: ['tilee.example'] };

let world: World;
beforeEach(async () => {
  world = await createWorld();
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle);
    await world.workspace(handle, 'provisioned');
    await done('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
  }
  await world.runner('alice');
  await done('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
  await done('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
  await done('PUT', '/api/agents/models', { as: 'alice', body: { agent: 'claude', assistant: { model: 'sonnet', effort: 'low' } } });
  await done('PUT', '/api/agents/models', { as: 'alice', body: { internet: LEVELS } });
  await done('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'todo', title: 'My list' } });
  await says(TODO, 'What is due?', 'Ship the archive.');
});
afterEach(() => world.close());

async function done(method: string, path: string, how: Parameters<World['api']>[2]) {
  const res = await world.api(method, path, how);
  expect(res.status, res.text).toBeLessThan(300);
  return res;
}

/** Alice writes to her assistant, and is answered. */
async function says(conversation: string, text: string, answer: string) {
  const { run } = (await done('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation } })).body as PostMessageResponse;
  await done('POST', `/api/workspace/runs/${run!.id}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: answer, error: null, commit: null }] } });
}

const said = async (as: string, conversation = TODO) => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as })).body.messages.map((m) => [m.role, m.text]);
const chosen = async (as: string) => {
  const { settings, internet } = (await world.api('GET', '/api/agents/models', { as })).body;
  return { assistant: settings.claude.assistant, internet };
};

test('another account gets what was said and the chats about tiles, and its agents have their own reach', async () => {
  const text = await world.admin('export-account', 'alice', '--with-logins');
  const plan = JSON.parse((await world.adminReading(text, 'import-account', 'bob')).out.join('\n'));
  expect(plan).toMatchObject({ restore: false, counts: { chatMessages: 2 }, loginsEnded: [] });
  expect(plan.leftOut).toContain('the internet levels of the agents come back to their defaults');
  expect(await said('bob')).toEqual([['user', 'What is due?'], ['agent', 'Ship the archive.']]);
  expect((await world.api('GET', '/api/chat/tiles', { as: 'bob' })).body.tileChats).toMatchObject([{ widget: 'todo', title: 'My list' }]);
  expect(await chosen('bob')).toEqual({ assistant: { model: 'sonnet', effort: 'low' }, internet: { assistant: 'search', routine: 'off', sites: [] } });
});

test('the same account has it again as it was', async () => {
  const text = await world.admin('export-account', 'alice');
  const { account, server } = JSON.parse(text);
  const parts = { 'hub.json': { sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) } };
  const manifest = JSON.stringify({ handle: account.handle, accountCreatedAt: account.createdAt, server, parts });
  const { mac } = JSON.parse((await world.adminReading(manifest, 'archive-mac')).out.join(''));

  await says('assistant', 'And now?', 'Nothing.');
  await done('DELETE', '/api/chat/tiles/todo', { as: 'alice' });
  await done('PUT', '/api/agents/models', { as: 'alice', body: { agent: 'claude', assistant: null, internet: { assistant: 'open' } } });
  const framed = `board-archive-import 1\nmac ${mac}\nmanifest ${Buffer.byteLength(manifest)}\n${manifest}\n${text}`;
  const plan = JSON.parse((await world.adminReading(framed, 'import-account', 'alice', '--replace', '--framed')).out.join('\n'));
  expect(plan).toMatchObject({ restore: true, replaces: true, leftOut: [] });
  expect(await said('alice')).toEqual([['user', 'What is due?'], ['agent', 'Ship the archive.']]);
  expect(await said('alice', 'assistant')).toEqual([]);
  expect(await chosen('alice')).toEqual({ assistant: { model: 'sonnet', effort: 'low' }, internet: LEVELS });
});
