// How many accounts a server open to all has left (`accountsLeft` of the sign-in's options): what
// MAX_ACCOUNTS leaves of all of them, and MAX_PEOPLE of the persons among them, for whom it is a limit of its own.

import { afterEach, describe, expect, it } from 'vitest';
import { createLocalWorld } from '../support/local-world.ts';
import { createMailWorld, type MailWorld } from '../support/mail-world.ts';
import { proven, signUp } from '../support/sign-up.ts';
import { closeWorlds } from '../support/world.ts';

let world: MailWorld;
const start = async (env: Record<string, string>) => {
  world = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', ...env } });
};
afterEach(closeWorlds);

const options = async () => (await world.browser().api('GET', '/api/signin/options')).body;
const left = async () => (await options()).accountsLeft;
const signsUp = async (handle: string) => signUp(await proven(world, `${handle}@example.org`), { handle });
const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error.code, body.error.message];
const FULL = (limit: string) => [409, 'accounts_full', expect.stringContaining(limit)];
/** Somebody asks for a code, to make one more account. */
const oneMore = async () => refusal(await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'one.more@example.org', language: 'en' }));
/** A page account that the person makes. */
const makes = (as: string, handle: string) => world.api('POST', '/api/page-accounts', { as, body: { handle, name: handle } });

describe('the settings', () => {
  it('ACCOUNTS_LEFT_SHOWN is on or off, and on where the operator says nothing; without accounts it is not read', async () => {
    for (const [value, shown] of [['', 5], ['on', 5], ['off', null]] as const) {
      await start({ MAX_ACCOUNTS: '5', ACCOUNTS_LEFT_SHOWN: value });
      expect([value, await left()]).toEqual([value, shown]);
    }
    await expect(start({ ACCOUNTS_LEFT_SHOWN: 'some' })).rejects.toThrow('ACCOUNTS_LEFT_SHOWN must be "on" or "off", got "some"');
    await createLocalWorld({ env: { ACCOUNTS_LEFT_SHOWN: 'some' } });
  });

  it('MAX_PEOPLE is 1 to 100,000 and no more than MAX_ACCOUNTS, which is 1,000 where the operator says nothing', async () => {
    await start({ MAX_PEOPLE: '' });
    expect(await left()).toBe(1000);
    await start({ MAX_PEOPLE: '500', MAX_ACCOUNTS: '500' });
    expect(await left()).toBe(500);
    for (const wrong of ['0', '-3', '2.5', 'many', '100001']) await expect(start({ MAX_PEOPLE: wrong, MAX_ACCOUNTS: '100000' }), wrong).rejects.toThrow(`MAX_PEOPLE must be a whole number from 1 to 100000, got "${wrong}"`);
    await expect(start({ MAX_PEOPLE: '150', MAX_ACCOUNTS: '100' })).rejects.toThrow(/MAX_PEOPLE \(150\).*MAX_ACCOUNTS \(100\)/);
    await expect(start({ MAX_PEOPLE: '2000' })).rejects.toThrow(/MAX_PEOPLE \(2000\).*MAX_ACCOUNTS \(1000\)/);
  });

  it('a server of invited people or a closed one says no number', async () => {
    for (const registration of ['invite', 'closed']) {
      await start({ REGISTRATION: registration, MAX_ACCOUNTS: '5' });
      await world.person('alice');
      expect(await options()).toMatchObject({ registration, accountsLeft: null, codes: true });
    }
  });
});

describe('with MAX_ACCOUNTS alone', () => {
  it('every account counts, however it was made; a suspended one keeps its place, one that is gone gives it back', async () => {
    await start({ MAX_ACCOUNTS: '5' });
    const seen = [await left()];
    const then = async (what: Promise<unknown>) => {
      await what;
      seen.push(await left());
    };
    await then(signsUp('alice'));
    await then(world.person('bob'));
    await then(makes('bob', 'bobclub'));
    await then(world.admin('page-account', 'alicepage', '--manager', 'alice'));
    await then(world.admin('suspend', 'alice'));
    await then(Promise.resolve(world.db.exec("DELETE FROM users WHERE handle = 'alicepage'")));
    await then(signsUp('carol'));
    // An invitation is not held to the limit, so that there can be more.
    await then(world.person('dave'));
    await then(world.person('erin'));
    expect(seen).toEqual([5, 4, 3, 2, 1, 1, 2, 1, 0, 0]);
    expect(await oneMore()).toEqual(FULL('MAX_ACCOUNTS'));
  });

  it('it promises nothing: whoever was overtaken is refused at the last step', async () => {
    await start({ MAX_ACCOUNTS: '1' });
    const [first, second] = [await proven(world, 'first@example.org'), await proven(world, 'second@example.org')];
    expect(await left()).toBe(1);
    expect((await signUp(first, { handle: 'first' })).status).toBe(201);
    expect(await left()).toBe(0);
    expect(refusal(await signUp(second, { handle: 'second' }))).toEqual(FULL('MAX_ACCOUNTS'));
  });
});

describe('with MAX_PEOPLE', () => {
  it('only persons count; the accounts they make for a page are extra', async () => {
    await start({ MAX_PEOPLE: '3', MAX_ACCOUNTS: '20' });
    for (const [i, handle] of ['ann', 'ben', 'cleo'].entries()) {
      expect((await signsUp(handle)).status).toBe(201);
      await world.session(handle);
      for (const page of ['a', 'b']) expect((await makes(handle, `${handle}${page}`)).status).toBe(201);
      expect(await left()).toBe(2 - i);
    }
    expect(await oneMore()).toEqual(FULL('MAX_PEOPLE'));
    expect((await makes('cleo', 'cleoc')).status).toBe(201);
  });

  it('whoever was overtaken is refused at the last step', async () => {
    await start({ MAX_PEOPLE: '2', MAX_ACCOUNTS: '10' });
    await world.person('ann');
    const late = await proven(world, 'late@example.org');
    expect(await left()).toBe(1);
    expect((await signsUp('quick')).status).toBe(201);
    expect(await left()).toBe(0);
    expect(refusal(await signUp(late, { handle: 'late' }))).toEqual(FULL('MAX_PEOPLE'));
  });

  it('MAX_ACCOUNTS still holds for all: the smaller of both is left', async () => {
    await start({ MAX_PEOPLE: '3', MAX_ACCOUNTS: '4' });
    await world.person('ann');
    const seen = [await left()];
    for (const page of ['anna', 'annb', 'annc']) {
      expect((await makes('ann', page)).status).toBe(201);
      seen.push(await left());
    }
    expect(seen).toEqual([2, 2, 1, 0]);
    expect(refusal(await makes('ann', 'annd'))).toEqual(FULL(''));
    expect(await oneMore()).toEqual(FULL('MAX_ACCOUNTS'));
  });
});
