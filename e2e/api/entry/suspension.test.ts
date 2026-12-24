// An account that the operator suspends: until that is lifted, its person does not get in and nothing of it is
// to be seen, and then everything is as it was. What of a board's tiles, sites and files is held back stands
// with them, in boards/.

import { afterEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { createMailWorld, PASSWORD, type MailWorld } from '../support/mail-world.ts';
import { closeWorlds } from '../support/world.ts';

let world: MailWorld;
const start = async (...people: string[]) => {
  world = await createMailWorld({ waits: { 'token-check': 50 } });
  for (const handle of people) await world.person(handle, `${handle}@example.org`);
};
afterEach(closeWorlds);

const signIn = async (login: string, password = PASSWORD) => {
  const { status, body } = await world.browser().api('POST', '/api/session', { login, password });
  return status === 200 ? 'yes' : `${status} ${body.error.code}`;
};
const page = async (handle: string) => (await world.browser().api('GET', `/api/pages/${handle}`)).status;
const workspace = async (handle: string) => (await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status;
const shows = async (as: string) => expect((await world.api('PUT', '/api/me/page', { as, body: { enabled: true } })).status).toBe(200);
const actsFor = async (as: string, handle: string | null) => {
  const { status } = await (handle ? world.api('POST', '/api/session/act-as', { as, body: { handle } }) : world.api('DELETE', '/api/session/act-as', { as }));
  expect(status).toBe(200);
};

describe('a person', () => {
  it('is signed out everywhere and hears why when they sign in, but only who knows the password', async () => {
    await start('alice');
    await shows('alice');
    const [browser, runner] = [await world.signedIn('alice'), await world.runner('alice')];
    expect([await page('alice'), await workspace('alice')]).toEqual([200, 200]);
    await world.admin('suspend', 'alice');
    expect([(await browser.api('GET', '/api/me')).status, await page('alice'), await workspace('alice')]).toEqual([401, 404, 401]);
    await runner.ended;
    expect([await signIn('alice'), await signIn('alice', 'not the password at all')]).toEqual(['403 account_suspended', '401 bad_credentials']);
    // No mail reaches them, and whoever asks for one does not learn that.
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'alice@example.org' })).status).toBe(202);
    expect(await world.mailsTo('alice@example.org')).toEqual([]);

    await world.admin('unsuspend', 'alice');
    expect([await signIn('alice'), await page('alice'), await workspace('alice')]).toEqual(['yes', 200, 200]);
    // The sessions of before are not among it.
    expect((await browser.api('GET', '/api/me')).status).toBe(401);
  });

  it('that is none, or a word too many, is said to the operator', async () => {
    await start('alice');
    for (const command of ['suspend', 'unsuspend']) expect([(await world.tryAdmin(command, 'nobody')).code, (await world.tryAdmin(command, 'alice', 'bob')).code]).toEqual([1, 2]);
  });
});

describe('a page account', () => {
  it('goes with its managers: suspended once all of them are', async () => {
    await start('bob', 'carol');
    expect((await world.api('POST', '/api/page-accounts', { as: 'bob', body: { handle: 'bobclub', name: 'Club' } })).status).toBe(201);
    await actsFor('bob', 'bobclub');
    await shows('bob');
    await actsFor('bob', null);
    expect([await page('bobclub'), await workspace('bobclub')]).toEqual([200, 200]);
    await world.admin('suspend', 'bob');
    expect([await page('bobclub'), await workspace('bobclub')]).toEqual([404, 401]);
    await world.admin('unsuspend', 'bob');
    await world.session('bob');
    expect((await world.api('PUT', '/api/page-accounts/bobclub/managers/carol', { as: 'bob' })).status).toBe(200);
    await world.admin('suspend', 'bob');
    expect([await page('bobclub'), await workspace('bobclub')]).toEqual([200, 200]);
  });
});
