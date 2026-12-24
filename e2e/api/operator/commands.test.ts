// The commands with which whoever runs the server looks after its people, at the command line. A script reads what
// they print, so that has nothing beside the one thing asked for; everything else is said on the error output.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { PASSWORD } from '../support/mail-world.ts';
import { accept, codeOf } from '../support/sign-up.ts';
import { closeWorlds, createWorld, idFor, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld({ env: { PUBLIC_ORIGIN: 'http://localhost:4400' } });
});
afterEach(closeWorlds);

/** One line for a script, and at least one for a person. */
const one = (pattern: RegExp) => ({ code: 0, out: [expect.stringMatching(pattern)], err: expect.arrayContaining([expect.any(String)]) });

it('`invite` prints a link that makes one account', async () => {
  const invited = await world.tryAdmin('invite');
  expect(invited).toEqual(one(/^http:\/\/localhost:4400\/invite\/[\w-]{43}$/));
  expect(invited.err.join()).toMatch(/7 days/);
  const code = codeOf(invited.out[0]!);
  const { status, headers } = await accept(world, code);
  expect([status, headers.getSetCookie()[0]]).toEqual([201, expect.stringMatching(/^board_session=/)]);
  expect((await accept(world, code, { handle: 'ben' })).status).toBe(404);
});

it('`invite --handle` keeps it for one handle, which has to be one that nobody has', async () => {
  const [link] = (await world.tryAdmin('invite', '--handle', 'Bob')).out;
  expect((await accept(world, codeOf(link!), { handle: 'bill' })).status).toBe(400);
  expect((await accept(world, codeOf(link!), { handle: 'bob' })).status).toBe(201);
  for (const handle of ['bob', 'not valid', 'local']) expect(await world.tryAdmin('invite', '--handle', handle), handle).toMatchObject({ code: 1, out: [] });
  expect((await world.tryAdmin('invite', '--handle')).code).toBe(2);
});

it('`users` is a table of them, with the number that names their folder', async () => {
  expect(await world.tryAdmin('users')).toMatchObject({ code: 0, out: [] });
  await world.addUsers('alice', 'bob');
  await world.tokenFor('bob');
  const table = async () => (await world.admin('users')).split('\n');
  const [head, alice, bob] = await table();
  expect(head).toMatch(/^HANDLE\s+NAME\s+TOKEN\s+RUNNER LAST SEEN\s+CREATED\s+NUMBER$/);
  expect(alice).toMatch(new RegExp(`^alice\\s+Alice Example\\s+no\\s+never\\s+\\d{4}-.*  ${idFor('alice')}$`));
  expect(bob).toMatch(/^bob\s+Bob Example\s+yes\s+never\s+\d{4}-/);
  await world.runner('bob');
  expect((await table())[2]).toMatch(/^bob\s+Bob Example\s+yes\s+\d{4}-\S+.*\d{4}-/);
});

it('`workspace-token` prints a new token, once, and `revoke-token` ends it', async () => {
  await world.addUsers('alice');
  const made = await world.tryAdmin('workspace-token', 'alice');
  expect(made).toEqual(one(/^bw_[\w-]{43}$/));
  const holds = async (token: string) => (await world.api('GET', '/api/check', { token })).status;
  expect(await holds(made.out[0]!)).toBe(200);
  const next = await world.tryAdmin('workspace-token', 'Alice');
  expect([await holds(made.out[0]!), await holds(next.out[0]!)]).toEqual([401, 200]);
  const ended = await world.tryAdmin('revoke-token', 'Alice');
  expect(ended).toEqual({ code: 0, out: [], err: [expect.stringContaining('"alice"')] });
  expect(await holds(next.out[0]!)).toBe(401);
  expect(await world.tryAdmin('revoke-token', 'alice')).toEqual({ code: 0, out: [], err: [expect.stringContaining('nothing to revoke')] });
  for (const command of ['workspace-token', 'revoke-token']) {
    expect(await world.tryAdmin(command, 'nobody'), command).toEqual({ code: 1, out: [], err: [expect.stringContaining('there is no user "nobody"')] });
    expect((await world.tryAdmin(command)).code, command).toBe(2);
  }
});

it('`reset-password` prints a link with which the person sets a new one', async () => {
  await world.addUsers('alice');
  const reset = await world.tryAdmin('reset-password', 'alice');
  expect(reset).toEqual(one(/^http:\/\/localhost:4400\/reset\/[\w-]{43}$/));
  expect(reset.err.join()).toMatch(/24 hours/);
  expect((await world.api('POST', `/api/password-resets/${codeOf(reset.out[0]!)}`, { body: { password: PASSWORD } })).status).toBe(200);
  expect((await world.api('POST', '/api/session', { body: { login: 'alice', password: PASSWORD } })).status).toBe(200);
  expect(await world.tryAdmin('reset-password', 'nobody')).toMatchObject({ code: 1, out: [] });
});

it('what is no command ends with 2, and `help` lists them all', async () => {
  expect((await world.tryAdmin()).code).toBe(2);
  expect((await world.tryAdmin('frobnicate')).code).toBe(2);
  const help = await world.admin('help');
  expect(help).toMatch(/^Usage:/);
  for (const command of ['invite', 'users', 'workspace-token', 'revoke-token', 'reset-password', 'busy', 'agents', 'load', 'suspend', 'export-account']) expect(help).toMatch(new RegExp(`^\\s+${command}\\b`, 'm'));
});
