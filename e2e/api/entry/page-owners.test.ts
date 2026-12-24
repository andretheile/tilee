// Whose a page account is: of the one who has managed it longest. Only the owner takes somebody else off it or
// deletes it; anybody but the last manager leaves; whoever's own account goes is off it at once. So nobody can
// take one from others, tie them to one or have them sent mails.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDeletingWorld, deleted, deletesOwn, gone } from '../support/deletions.ts';
import { PASSWORD, type MailWorld } from '../support/mail-world.ts';
import { DAY_MS } from '../support/world.ts';

let world: MailWorld;
beforeEach(async () => {
  world = await createDeletingWorld();
  for (const handle of ['anna', 'eve', 'quentin', 'rosa']) await world.person(handle, `${handle}@example.org`);
});
afterEach(() => world.close());

const answer = ({ status, body }: { status: number; body: any }) => (status < 300 ? 'yes' : body.error.code);
const makes = (as: string, handle: string) => world.api('POST', '/api/page-accounts', { as, body: { handle, name: 'A page' } });
const adds = (as: string, handle: string, manager: string) => world.api('PUT', `/api/page-accounts/${handle}/managers/${manager}`, { as });
const takesOff = async (as: string, handle: string, manager: string) => answer(await world.api('DELETE', `/api/page-accounts/${handle}/managers/${manager}`, { as }));
const leaves = (as: string, handle: string) => takesOff(as, handle, as);
const deletes = async (as: string, handle: string) => answer(await world.api('DELETE', `/api/page-accounts/${handle}`, { as, body: { password: PASSWORD, handle } }));
/** A page account that the first of them made, who added the others one after the other. */
async function page(handle: string, maker: string, ...managers: string[]): Promise<void> {
  expect(answer(await makes(maker, handle))).toBe('yes');
  for (const manager of managers) {
    await world.pass(1000);
    expect(answer(await adds(maker, handle, manager))).toBe('yes');
  }
}
type Listed = { handle: string; owner: string; managers: { handle: string }[] };
const listOf = async (as: string): Promise<Listed[]> => (await world.api('GET', '/api/page-accounts', { as })).body.accounts;
/** Its managers as they are listed for one of them, the owner first. */
async function managers(as: string, handle: string): Promise<string[]> {
  const { owner, managers } = (await listOf(as)).find((account) => account.handle === handle)!;
  expect(managers[0]!.handle).toBe(owner);
  return managers.map((manager) => manager.handle);
}

describe('the owner', () => {
  it('is the maker, then whoever has managed it longest; somebody who comes back counts from then', async () => {
    await page('club', 'rosa', 'quentin', 'anna');
    expect(await managers('anna', 'club')).toEqual(['rosa', 'quentin', 'anna']);
    expect(await leaves('rosa', 'club')).toBe('yes');
    await world.pass(1000);
    expect(answer(await adds('anna', 'club', 'rosa'))).toBe('yes');
    expect(await managers('rosa', 'club')).toEqual(['quentin', 'anna', 'rosa']);
    // Of two who came at the same moment, the one who was added first.
    const since = (handle: string, at: string) => world.db.prepare('UPDATE page_managers SET added_at = ? WHERE manager_id = (SELECT id FROM users WHERE handle = ?)').run(at, handle);
    for (const handle of ['quentin', 'anna']) since(handle, '2026-01-01T00:00:00.000Z');
    expect(await managers('rosa', 'club')).toEqual(['quentin', 'anna', 'rosa']);
    since('anna', '2025-12-31T00:00:00.000Z');
    expect(await managers('rosa', 'club')).toEqual(['anna', 'quentin', 'rosa']);
  });

  it('alone takes others off and, once alone with it, deletes it; the others add and leave', async () => {
    await page('club', 'rosa', 'quentin');
    expect(answer(await adds('quentin', 'club', 'anna'))).toBe('yes');
    for (const manager of ['anna', 'rosa']) expect(await takesOff('quentin', 'club', manager)).toBe('not_owner');
    expect(await deletes('quentin', 'club')).toBe('not_owner');
    expect(await managers('rosa', 'club')).toEqual(['rosa', 'quentin', 'anna']);
    expect(await leaves('quentin', 'club')).toBe('yes');
    expect(await deletes('rosa', 'club')).toBe('other_managers');
    expect(await takesOff('rosa', 'club', 'anna')).toBe('yes');
    expect(await leaves('rosa', 'club')).toBe('last_manager');
    expect(await deletes('rosa', 'club')).toBe('yes');
    await gone(world, 'club');
    expect(await listOf('rosa')).toEqual([]);
  });

  it('who is suspended stays the owner', async () => {
    await page('club', 'rosa', 'quentin');
    await world.admin('suspend', 'rosa');
    expect([await takesOff('quentin', 'club', 'rosa'), await deletes('quentin', 'club'), await managers('quentin', 'club')]).toEqual(['not_owner', 'not_owner', ['rosa', 'quentin']]);
    expect(await leaves('quentin', 'club')).toBe('yes');
    await world.admin('unsuspend', 'rosa');
    await world.session('rosa');
    expect(await managers('rosa', 'club')).toEqual(['rosa']);
  });

  it('who deletes their own account is off it at once, and the next one owns it', async () => {
    await page('club', 'rosa', 'quentin', 'eve');
    expect((await deletesOwn(world, 'rosa')).status).toBe(202);
    expect(await managers('eve', 'club')).toEqual(['quentin', 'eve']);
    await gone(world, 'rosa');
    await deleted(world, 'eve');
    expect(await managers('quentin', 'club')).toEqual(['quentin']);
  });

  it('is not asked when the operator adds a manager or deletes it', async () => {
    await page('club', 'rosa');
    await world.admin('page-account', 'club', '--manager', 'quentin');
    expect(await managers('quentin', 'club')).toEqual(['rosa', 'quentin']);
    expect((await world.adminReading('club\n', 'delete-account', 'club')).code).toBe(0);
    await gone(world, 'club');
    expect([await listOf('rosa'), await listOf('quentin')]).toEqual([[], []]);
  });
});

describe('somebody who means ill', () => {
  it('leaves another one alone with a page account, who then gets rid of it like of any other', async () => {
    for (const handle of ['trap', 'traptwo']) {
      await page(handle, 'eve', 'quentin');
      expect(await leaves('eve', handle)).toBe('yes');
      expect([await managers('quentin', handle), await leaves('quentin', handle)]).toEqual([['quentin'], 'last_manager']);
    }
    expect(await deletes('quentin', 'trap')).toBe('yes');
    await gone(world, 'trap');
    // Not named, it is not deleted behind his back.
    const unnamed = await deletesOwn(world, 'quentin');
    expect([unnamed.status, answer(unnamed), unnamed.body.pageAccounts]).toEqual([409, 'last_manager', ['traptwo']]);
    await deleted(world, 'quentin', 'traptwo');
    expect(await listOf('eve')).toEqual([]);
  });

  it('adds others and takes them off again, and deletes the account: they are left with nothing, and have no mail of it', async () => {
    await page('annasown', 'anna');
    for (const handle of ['dumpone', 'dumptwo']) {
      await page(handle, 'eve', 'anna', 'rosa');
      for (let i = 0; i < 4; i++) {
        expect(await takesOff('eve', handle, 'anna')).toBe('yes');
        expect(answer(await adds('eve', handle, 'anna'))).toBe('yes');
      }
      expect([await leaves('rosa', handle), await takesOff('eve', handle, 'anna')]).toEqual(['yes', 'yes']);
    }
    await deleted(world, 'eve', 'dumpone', 'dumptwo');
    expect([await listOf('rosa'), (await listOf('anna')).map(({ handle }) => handle)]).toEqual([[], ['annasown']]);
    for (const handle of ['anna', 'rosa']) expect(await world.mailsTo(`${handle}@example.org`)).toEqual([]);
  });

  it('takes none from its owner by leaving, coming back or going', async () => {
    await page('club', 'rosa', 'eve', 'quentin');
    await world.pass(9 * DAY_MS);
    expect([await leaves('eve', 'club'), answer(await adds('quentin', 'club', 'eve'))]).toEqual(['yes', 'yes']);
    for (const manager of ['rosa', 'quentin']) expect(await takesOff('eve', 'club', manager)).toBe('not_owner');
    await deleted(world, 'eve');
    expect(await managers('rosa', 'club')).toEqual(['rosa', 'quentin']);
  });
});

it('a person makes at most so many in a day, also when they delete them and when the server starts again; the operator makes more', async () => {
  let made = 0;
  let refused = await makes('eve', `club${made}`);
  for (; refused.status === 201; refused = await makes('eve', `club${made}`)) {
    expect(await deletes('eve', `club${made}`)).toBe('yes');
    await gone(world, `club${made}`);
    made += 1;
  }
  expect([made, refused.status, answer(refused)]).toEqual([5, 429, 'page_accounts_today']);
  expect(Date.parse(refused.body.retryAt) - (await world.now())).toBeGreaterThan(DAY_MS - 60 * 60_000);
  await world.admin('page-account', `club${made}`, '--manager', 'eve');
  await world.restart();
  await world.session('eve');
  expect([answer(await makes('eve', 'another')), answer(await makes('rosa', 'another'))]).toEqual(['page_accounts_today', 'yes']);
  await world.pass(DAY_MS + 1000);
  expect(answer(await makes('eve', 'tomorrow'))).toBe('yes');
});
