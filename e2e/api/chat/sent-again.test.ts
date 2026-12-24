// A message to an agent whose answer was lost, because the server was replaced just then: the page sends it again
// with the key that it had, and it is one message and one run.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
});
afterEach(closeWorlds);

const KEY = 'k3y-for-one-message_0001';
const sends = async (text: string, key: string, as = 'alice') => {
  const { status, body, text: whole } = await world.api('POST', '/api/chat/messages', { as, body: { text, conversation: 'assistant', key } });
  expect([200, 202], whole).toContain(status);
  return body;
};
const said = async () => (await world.api('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.filter(({ role }: { role: string }) => role === 'user').map(({ text }: { text: string }) => text);

it('is stored and run once, also by the next server, before and after the workspace is back', async () => {
  const before = await Agents.of(world, 'alice');
  const first = await sends('Will it rain?', KEY);
  expect((await before.comes('alice')).run).toBe(first.run.id);
  await world.restart();
  const again = await sends('Will it rain?', KEY);
  expect([again.message.id, again.run.id]).toEqual([first.message.id, first.run.id]);
  const after = await Agents.of(world, 'alice');
  expect((await sends('Will it rain?', KEY)).message.id).toBe(first.message.id);
  await world.settled();
  expect([await said(), after.asked('alice')]).toEqual([['Will it rain?'], 0]);
});

it('a command too; another key is another message, and a key is its person’s own', async () => {
  await Agents.of(world, 'alice', 'bob');
  const first = await sends('Will it rain?', KEY);
  const help = await sends('/help', 'help-key-00003');
  expect(await sends('/help', 'help-key-00003')).toEqual(help);
  expect((await sends('Will it rain?', 'another-key-0002')).message.id).not.toBe(first.message.id);
  expect((await sends('Something else', KEY, 'bob')).message.id).not.toBe(first.message.id);
  expect(await said()).toEqual(['Will it rain?', '/help', 'Will it rain?']);
  expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'x', key: 'no' } })).status).toBe(400);
});
