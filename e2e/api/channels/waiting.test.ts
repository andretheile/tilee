// A notification when something begins to wait for a person: two minutes after it began, so that who answers at once is not
// bothered, once, and once for all that began together. Each person has a switch for what waits and one for questions of
// others. What waited already when they switched it on is no news.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { channelsOf, letTell, withAssistant, type Assistant } from '../support/assistant.ts';
import { boardFiles, publish, REPORT } from '../support/board.ts';
import { createDeviceWorld, type Device, type DeviceWorld } from '../support/device-world.ts';
import type { NoticesResponse } from '../support/types.ts';
import { closeWorlds, DAY_MS } from '../support/world.ts';

const NOON = '2026-12-01T12:00:00.000Z';
const MINUTE_MS = 60_000;
const SOON_MS = 2 * MINUTE_MS;

let world: DeviceWorld;
let assistant: Assistant;
let builder: Record<string, any>;
beforeEach(async () => {
  world = await createDeviceWorld({ at: NOON });
  await joined('alice');
  assistant = await withAssistant(world, 'alice');
  builder = await assistant.asked('build', 'builder');
});
afterEach(closeWorlds);

async function joined(handle: string): Promise<void> {
  await world.addUser(handle);
  await publish(world, handle, boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Ada’s board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }) }));
}
/** The server looks at what waits, as it does again and again, and what it tells of it goes. */
async function look(): Promise<void> {
  await world.round('device-waits');
  await world.round('devices');
  await world.settled();
}
async function later(ms: number): Promise<void> {
  await world.pass(ms);
  await look();
}
/** A device that Alice allows, whose server knows what waits already. */
async function phoneOf(handle = 'alice'): Promise<Device> {
  const phone = await world.device(handle);
  await look();
  return phone;
}
/** The builder proposes a routine, which waits for the person's yes. */
async function proposed(title: string, widget?: string): Promise<string> {
  const made = await world.api('POST', '/api/routines', { token: builder.runToken, body: { title, prompt: 'p', schedule: { kind: 'daily', times: ['09:00'] }, ...(widget ? { widget } : {}) } });
  expect(made.status, made.text).toBe(201);
  await look();
  return made.body.id;
}
const answered = async (id: string): Promise<void> => {
  expect((await world.api('DELETE', `/api/routines/${id}`, { as: 'alice' })).status).toBe(200);
  await look();
};
const switched = async (body: Record<string, boolean>): Promise<void> => {
  const set = await world.api('PATCH', '/api/channels/device', { as: 'alice', body });
  expect(set.body.device, set.text).toMatchObject(body);
  await look();
};
const bodies = (phone: Device) => phone.shown.map(({ notification }) => notification.body);

it('is told once, two minutes after it began and never before: the tile’s name, the bell’s words, where to answer, and how much waits', async () => {
  const phone = await phoneOf();
  expect((await channelsOf(world, 'alice')).device!.waits).toBe(true);
  const morning = await proposed('Morning', 'todo');
  await later(SOON_MS - 1000);
  expect(phone.came).toEqual([]);
  await later(1000);
  await phone.says(1);
  const { waiting } = (await world.api<NoticesResponse>('GET', '/api/notices', { as: 'alice' })).body;
  expect(phone.shown).toEqual([
    expect.objectContaining({ notification: expect.objectContaining({ title: 'Todo', body: 'Allow the routine “Morning”?', navigate: `${world.origin}/settings/routines`, lang: 'en' }), app_badge: String(waiting) }),
  ]);
  // Never twice, also not by a server that started again.
  await later(SOON_MS);
  await world.restart();
  await look();
  await later(SOON_MS);
  expect(phone.came).toHaveLength(1);
  // What waits again later is told again.
  await withAssistant(world, 'alice');
  await answered(morning);
  await proposed('Morning', 'todo');
  await later(SOON_MS);
  expect(await phone.says(2)).toEqual(Array(2).fill(['Todo', 'Allow the routine “Morning”?']));
});

it('what is answered within the two minutes is never told', async () => {
  const phone = await phoneOf();
  const quick = await proposed('Quick');
  await later(MINUTE_MS);
  await answered(quick);
  await later(SOON_MS);
  expect(phone.came).toEqual([]);
});

it('what began together is one notification that says how many, under the board’s name; German for who reads German', async () => {
  const phone = await phoneOf();
  await proposed('One', 'todo');
  await proposed('Two');
  await proposed('Three');
  await later(SOON_MS);
  expect(await phone.says(1)).toEqual([['Ada’s board', '3 things wait for you']]);
  expect(phone.shown[0]).toMatchObject({ notification: { navigate: `${world.origin}/` }, app_badge: '3' });
  await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } });
  await proposed('Vier');
  await later(SOON_MS);
  expect((await phone.says(2))[1]).toEqual(['Ada’s board', 'Die Routine „Vier“ erlauben?']);
  await proposed('Fünf');
  await proposed('Sechs');
  await later(SOON_MS);
  expect((await phone.says(3))[2]).toEqual(['Ada’s board', '2 Dinge warten auf dich']);
});

it('what waited when the first device was allowed, or when the switch came on, is no news; switched off, and for an account without a device, nothing is told', async () => {
  await proposed('Before');
  const phone = await phoneOf();
  await later(SOON_MS);
  await switched({ waits: false });
  await proposed('While it is off');
  await later(SOON_MS);
  await switched({ waits: true });
  await later(SOON_MS);
  expect(phone.came).toEqual([]);
  await proposed('After');
  await later(SOON_MS);
  expect(await phone.says(1)).toEqual([['Ada’s board', 'Allow the routine “After”?']]);
  await world.api('DELETE', `/api/channels/device/${phone.id}`, { as: 'alice' });
  await proposed('For nobody');
  await later(SOON_MS);
  expect(world.push.pushed).toHaveLength(1);
});

it('questions of others have a switch of their own, and a reminder of one is told as something new', async () => {
  await joined('bob');
  await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 'Europe/Berlin' } });
  expect((await world.api('PUT', '/api/shares/todo/people/alice', { as: 'bob', body: { access: 'view' } })).status).toBe(200);
  const asks = async (text: string): Promise<void> => {
    const asked = await world.api('POST', '/api/asks', { as: 'bob', body: { owner: 'bob', widget: 'todo', text, answers: ['Yes', 'No'], need: 1, until: null, people: ['alice'] } });
    expect(asked.status, asked.text).toBe(201);
    await look();
  };
  const phone = await phoneOf();
  await switched({ waits: false });
  await asks('First?');
  await proposed('Unheard');
  await later(SOON_MS);
  await phone.says(1);
  expect(bodies(phone)).toEqual(['Bob Example asks: First?']);
  expect(phone.shown[0]!.notification.navigate).toContain('/shared/bob/todo');
  await switched({ waits: true, asks: false });
  await asks('Second?');
  await proposed('Heard');
  await later(SOON_MS);
  await phone.says(2);
  expect(bodies(phone)[1]).toBe('Allow the routine “Heard”?');
  // On again: what waits is no news, until its person is reminded, the next day at six in the evening.
  await switched({ asks: true });
  await later(SOON_MS);
  expect(phone.came).toHaveLength(2);
  await world.setClock('2026-12-02T17:01:00.000Z');
  await world.round('asks');
  await look();
  await later(SOON_MS);
  await phone.says(3);
  expect(bodies(phone).slice(2)).toEqual(['2 things wait for you']);
  await world.round('asks');
  await later(SOON_MS);
  expect(phone.came).toHaveLength(3);
});

it('what begins to wait by time alone is seen as well: a sign-in of an agent that ends within three days', async () => {
  const phone = await phoneOf();
  const expiresAt = new Date(Date.parse(NOON) + 3 * DAY_MS + MINUTE_MS).toISOString();
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, expiresAt } } } })).status).toBe(200);
  await look();
  await later(2 * MINUTE_MS);
  expect(phone.came).toEqual([]);
  await later(SOON_MS);
  expect(await phone.says(1)).toEqual([['Ada’s board', 'You’ll soon be signed out of Claude']]);
  expect(phone.shown[0]!.notification.navigate).toBe(`${world.origin}/settings/agent-sign-in`);
});

it('is one of the forty a day; after them nothing goes and it is not made up for', async () => {
  await assistant.answers(builder, 'Done.');
  const phone = await phoneOf();
  await letTell(world, 'alice', 'device');
  await assistant.tellsMany('device', 40);
  await phone.says(40);
  builder = await assistant.asked('build', 'builder');
  await proposed('Capped');
  await later(SOON_MS);
  expect(world.logged('device.waits-not-sent')).toEqual([expect.stringContaining('@alice')]);
  await later(DAY_MS);
  expect(phone.came).toHaveLength(40);
}, 30_000);
