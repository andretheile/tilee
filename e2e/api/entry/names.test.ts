// A person's name stands beside their handle, wherever others see them. So a name can hold nothing that looks
// like a handle, pushes the real one out of sight or turns it around.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMailWorld } from '../support/mail-world.ts';
import { accept, invite, proven, signUp } from '../support/sign-up.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

/** Somebody else's name and handle, then blanks that push the real handle out of its place. */
const IMITATES = `Alice (@alice)${'\u2800'.repeat(60)}`;

let world: World;
beforeEach(async () => void (world = await createWorld()));
afterEach(closeWorlds);

it.each([
  [IMITATES, /"@"/],
  ['Alice (alice)', /brackets/],
  ['Alice [team]', /brackets/],
  ['Alice \uff20alice', /"@"/],
  ['Alice \u27e8x\u27e9', /brackets/],
  ['Alice <3', /brackets/],
  [`Alice${'\u2800'.repeat(3)}`, /invisible/],
  ['Ali\u200bce', /invisible/],
  ['Ali\u202ece', /direction/],
  ['Ali\u200fce', /direction/],
  ['Ali\u0007ce', /control/],
  ['x'.repeat(41), /at most 40/],
  ['   ', /empty/],
])('%j is no name', async (name, why) => {
  const code = await invite(world);
  const { status, body } = await accept(world, code, { name });
  expect([status, body.error.message]).toEqual([400, expect.stringMatching(why)]);
  // The invitation is there for a better one.
  expect((await accept(world, code)).status).toBe(201);
});

it('nor anywhere else where somebody gives one', async () => {
  const open = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const browser = await proven(open, 'mallory@example.org');
  expect((await signUp(browser, { handle: 'mallory', name: IMITATES })).status).toBe(400);
  expect((await signUp(browser, { handle: 'mallory', name: 'Mallory' })).status).toBe(201);
  await world.addUsers('alice');
  const club = (method: string, path: string, body: unknown) => world.api(method, `/api/page-accounts${path}`, { as: 'alice', body });
  expect((await club('POST', '', { handle: 'club', name: IMITATES })).status).toBe(400);
  expect((await club('POST', '', { handle: 'club', name: 'Chess  club' })).body.name).toBe('Chess club');
  expect((await club('PATCH', '/club', { name: 'Bob (@bob)' })).status).toBe(400);
  expect((await club('GET', '', undefined)).body.accounts).toEqual([expect.objectContaining({ name: 'Chess club' })]);
});

it('one is kept with composed letters and single spaces, and has room for 40 of them', async () => {
  expect((await accept(world, await invite(world), { handle: 'zoe', name: '  Zoe\u0301    van   Dam ' })).body.user.name).toBe('Zoé van Dam');
  expect((await accept(world, await invite(world), { handle: 'eve', name: 'e\u0301'.repeat(40) })).body.user.name).toBe('é'.repeat(40));
});
