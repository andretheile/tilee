// The stream on which a page hears what is new belongs to the session that opened it, and ends with it.

import { afterEach, beforeEach, expect, test } from 'vitest';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
});
afterEach(closeWorlds);

const page = (cookie: string) => world.events('/api/events', { headers: { cookie } });
const signsOut = (cookie?: string) => world.api('DELETE', '/api/session', { headers: cookie ? { cookie } : {} });
/** Whether a page still hears of what happens on its board. */
async function hears(stream: EventStream, handle = 'alice'): Promise<boolean> {
  const before = stream.events.length;
  const commit = { sha: 'a'.repeat(40), message: 'Initial board', at: '2026-11-23T12:00:00Z', author: 'agent' };
  expect((await world.api('PUT', '/api/workspace/history', { token: handle, body: { head: commit.sha, commits: [commit] } })).status).toBe(200);
  return stream.events.length > before;
}
const comesBack = async (cookie: string) => (await world.api('GET', '/api/me', { headers: { cookie } })).status;

test('a sign-out ends the pages of that session, and of no other', async () => {
  const mine = world.cookieOf('alice');
  const phone = await world.session('alice');
  const [here, there, bobs] = [await page(mine), await page(phone), await page(world.cookieOf('bob'))];
  const runner = await world.runner('alice');
  expect((await signsOut(mine)).status).toBe(200);
  await here.ended;
  expect([await comesBack(mine), await comesBack(phone)]).toEqual([401, 200]);
  expect([await hears(there), await hears(bobs, 'bob')]).toEqual([true, true]);
  expect(await world.online('alice')).toBe(true);
  runner.close();
});

test('a new password ends them all', async () => {
  const cookies = [world.cookieOf('alice'), await world.session('alice')];
  const pages = await Promise.all(cookies.map(page));
  const code = (await world.admin('reset-password', 'alice')).trim().split('/').at(-1)!;
  const { status, headers } = await world.api('POST', `/api/password-resets/${code}`, { body: { password: 'a brand new password' } });
  expect(status).toBe(200);
  await Promise.all(pages.map(({ ended }) => ended));
  for (const cookie of cookies) expect(await comesBack(cookie)).toBe(401);
  // Who set it is signed in with a session of their own.
  expect(await hears(await page(headers.getSetCookie()[0]!.split(';')[0]!))).toBe(true);
});

test('a sign-out without a session ends nothing', async () => {
  const stream = await page(world.cookieOf('alice'));
  expect((await signsOut()).status).toBe(200);
  expect(await hears(stream)).toBe(true);
});
