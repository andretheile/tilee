// How many accounts are left on a server open to anyone. The settings MAX_PEOPLE and
// ACCOUNTS_LEFT_SHOWN, and `accountsLeft` in GET /api/signin/options with accounts made, deleted and
// suspended and with page accounts, which MAX_PEOPLE does not count; null with the setting off and on
// a server of invited people or a closed one. The page's sentences are e2e/tests/accounts-left.spec.ts.

import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig, type HubConfig } from '../src/config.ts';
import { Database } from '../src/sqlite-db.ts';
import { Browser, codeIn, createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { idFor } from './helpers.ts';

let world: MailWorld | null = null;

afterEach(async () => {
  await world?.close();
  world = null;
});

/** An open sign-up up to its code, as the page does it: the browser, ready for POST /api/signup. */
async function verified(w: MailWorld, address: string): Promise<Browser> {
  const browser = w.browser();
  const started = await browser.api('POST', '/api/codes', { purpose: 'signup', address, language: 'en' });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const code = codeIn((await w.mailsTo(address)).at(-1));
  expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  return browser;
}

async function openSignUp(w: MailWorld, address: string, handle: string): Promise<void> {
  const made = await (await verified(w, address)).api('POST', '/api/signup', { handle, name: handle.toUpperCase(), password: PASSWORD, language: 'en' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
}

function admin(w: MailWorld, ...args: string[]): number {
  return runAdmin(args, w.hub.config, { out: () => {}, err: () => {} });
}

/** What anyone is told: the sign-in options, from a client address of its own. */
async function options(w: MailWorld): Promise<Record<string, unknown>> {
  const res = await w.browser().api('GET', '/api/signin/options');
  expect(res.status).toBe(200);
  return res.body as Record<string, unknown>;
}

const left = async (w: MailWorld) => (await options(w)).accountsLeft;

describe('the setting', () => {
  it('ACCOUNTS_LEFT_SHOWN is on when not set or empty, takes on and off, and stops the start with anything else; a local hub does not read it', () => {
    expect(loadConfig({ MODE: 'server' }, []).accountsLeftShown).toBe(true);
    expect(loadConfig({ MODE: 'server', ACCOUNTS_LEFT_SHOWN: '' }, []).accountsLeftShown).toBe(true);
    expect(loadConfig({ MODE: 'server', ACCOUNTS_LEFT_SHOWN: 'on' }, []).accountsLeftShown).toBe(true);
    expect(loadConfig({ MODE: 'server', ACCOUNTS_LEFT_SHOWN: 'off' }, []).accountsLeftShown).toBe(false);
    expect(() => loadConfig({ MODE: 'server', ACCOUNTS_LEFT_SHOWN: 'some' }, [])).toThrow('ACCOUNTS_LEFT_SHOWN must be "on" or "off", got "some"');
    // A local hub has no accounts, and a wrong value does not stop it.
    expect(loadConfig({ MODE: 'local', ACCOUNTS_LEFT_SHOWN: 'some' }, []).accountsLeftShown).toBe(false);
  });

  it('MAX_PEOPLE is no limit when not set or empty, 1 to 100,000 and at most MAX_ACCOUNTS; otherwise the start stops and says what to set', () => {
    expect(loadConfig({ MODE: 'server' }, []).maxPeople).toBeNull();
    expect(loadConfig({ MODE: 'server', MAX_PEOPLE: '' }, []).maxPeople).toBeNull();
    expect(loadConfig({ MODE: 'server', MAX_PEOPLE: '100' }, [])).toMatchObject({ maxPeople: 100, maxAccounts: 1000 });
    expect(loadConfig({ MODE: 'server', MAX_PEOPLE: '500', MAX_ACCOUNTS: '500' }, [])).toMatchObject({ maxPeople: 500, maxAccounts: 500 });
    for (const wrong of ['0', '-3', '2.5', 'many', '100001']) {
      expect(() => loadConfig({ MODE: 'server', MAX_PEOPLE: wrong, MAX_ACCOUNTS: '100000' }, []), wrong).toThrow(`MAX_PEOPLE must be a whole number from 1 to 100000, got "${wrong}"`);
    }
    expect(() => loadConfig({ MODE: 'server', MAX_PEOPLE: '150', MAX_ACCOUNTS: '100' }, [])).toThrow(
      'MAX_PEOPLE (150) must not be larger than MAX_ACCOUNTS (100), which counts every account, persons and page accounts: set MAX_ACCOUNTS to at least 150, or MAX_PEOPLE to at most 100',
    );
    // MAX_ACCOUNTS not set is 1,000.
    expect(() => loadConfig({ MODE: 'server', MAX_PEOPLE: '2000' }, [])).toThrow(/MAX_PEOPLE \(2000\) must not be larger than MAX_ACCOUNTS \(1000\)/);
  });
});

describe('the number', () => {
  it('without MAX_PEOPLE, is MAX_ACCOUNTS less every account, persons and page accounts made by any way; a suspended one keeps its place, a deleted one gives it back; never below 0', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxAccounts: 5 } });
    expect(await left(world)).toBe(5);
    // Each change is seen at the next look: those of the hub's own connection to the database, and
    // those of another one (the admin CLI here, or another process of the hub's).
    await openSignUp(world, 'alice@example.org', 'alice');
    expect(await left(world)).toBe(4);
    await world.person('bob');
    expect(await left(world)).toBe(3);
    const bob = await world.signedIn('bob');
    expect((await bob.api('POST', '/api/page-accounts', { handle: 'bobclub', name: 'Club' })).status).toBe(201);
    expect(await left(world)).toBe(2);
    expect(admin(world, 'page-account', 'alicepage', '--manager', 'alice')).toBe(0);
    expect(await left(world)).toBe(1);
    // A suspended account keeps its place, and so does its page account.
    expect(admin(world, 'suspend', 'alice')).toBe(0);
    const { accounts } = world.hub.context.server!;
    expect(accounts.suspended(accounts.byHandle('alicepage')!.id)).toBe(true);
    expect(await left(world)).toBe(1);
    // An account that is gone gives its place back. A deletion deletes the row last, here from
    // another connection.
    const db = new Database(path.join(world.dataDir, 'hub.sqlite'));
    try {
      db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
      db.prepare('DELETE FROM users WHERE handle = ?').run('alicepage');
    } finally {
      db.close();
    }
    expect(await left(world)).toBe(2);
    await openSignUp(world, 'carol@example.org', 'carol');
    expect(await left(world)).toBe(1);
    await world.person('dave');
    expect(await left(world)).toBe(0);
    // Invitations are not held to MAX_ACCOUNTS, so a server can hold more: still 0.
    await world.person('erin');
    expect(world.hub.context.server!.accounts.accountCounts().accounts).toBe(6);
    expect(await left(world)).toBe(0);
    // What the next open sign-up meets: its own check, which refuses it.
    const refused = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'frank@example.org', language: 'en' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('accounts_full');
  });

  it('promises nothing: a sign-up that saw one left is refused at its last step when another took it', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxAccounts: 1 } });
    const first = await verified(world, 'first@example.org');
    const second = await verified(world, 'second@example.org');
    expect(await left(world)).toBe(1);
    expect((await first.api('POST', '/api/signup', { handle: 'first', name: 'First', password: PASSWORD })).status).toBe(201);
    expect(await left(world)).toBe(0);
    const late = await second.api('POST', '/api/signup', { handle: 'second', name: 'Second', password: PASSWORD });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('accounts_full');
  });

  it('counts once for many looks while the database stays as it is, with the one function MAX_ACCOUNTS is checked by', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxAccounts: 10 } });
    await world.person('alice');
    const counted = vi.spyOn(world.hub.context.server!.accounts, 'accountCounts');
    for (let i = 0; i < 20; i++) expect(await left(world)).toBe(9);
    expect(counted.mock.calls.length).toBeLessThanOrEqual(1);
    await world.person('bob');
    expect(await left(world)).toBe(8);
    expect(counted.mock.calls.length).toBeLessThanOrEqual(2);
  });
});

describe('MAX_PEOPLE: page accounts are extra', () => {
  it('a server for three people shows and takes three persons, each of whom makes page accounts', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxPeople: 3, maxAccounts: 20, maxPageAccounts: 3 } });
    expect(await left(world)).toBe(3);
    for (const [n, handle] of ['ann', 'ben', 'cleo'].entries()) {
      await openSignUp(world, `${handle}@example.org`, handle);
      const person = await world.signedIn(handle);
      for (const page of ['a', 'b']) {
        expect((await person.api('POST', '/api/page-accounts', { handle: `${handle}${page}`, name: `${handle} ${page}` })).status).toBe(201);
      }
      expect(await left(world), handle).toBe(2 - n);
    }
    expect(world.hub.context.server!.accounts.accountCounts()).toEqual({ accounts: 9, persons: 3 });
    // A fourth person is refused before a code is sent and at the step that makes the account, with
    // the refusal of MAX_ACCOUNTS, whose message names the limit met.
    const asked = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'dora@example.org', language: 'en' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toEqual({ code: 'accounts_full', message: 'this server has reached its maximum number of people (MAX_PEOPLE)' });
    // Page accounts still go on to MAX_ACCOUNTS.
    const cleo = await world.signedIn('cleo');
    expect((await cleo.api('POST', '/api/page-accounts', { handle: 'cleoc', name: 'Cleo C' })).status).toBe(201);
    expect(await left(world)).toBe(0);
  });

  it('the person who saw the last place and was overtaken is refused at the step that makes the account', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxPeople: 2, maxAccounts: 10 } });
    await world.person('ann');
    const late = await verified(world, 'late@example.org');
    expect(await left(world)).toBe(1);
    await openSignUp(world, 'quick@example.org', 'quick');
    expect(await left(world)).toBe(0);
    const made = await late.api('POST', '/api/signup', { handle: 'late', name: 'Late', password: PASSWORD });
    expect(made.status).toBe(409);
    expect(made.body.error.code).toBe('accounts_full');
    expect(world.hub.context.server!.accounts.accountCounts()).toEqual({ accounts: 2, persons: 2 });
  });

  it('MAX_ACCOUNTS still bounds everything: page accounts that fill it leave no place for a person, and the next page account is refused', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxPeople: 3, maxAccounts: 4, maxPageAccounts: 5 } });
    await openSignUp(world, 'ann@example.org', 'ann');
    expect(await left(world)).toBe(2);
    const ann = await world.signedIn('ann');
    expect((await ann.api('POST', '/api/page-accounts', { handle: 'anna', name: 'Ann A' })).status).toBe(201);
    expect((await ann.api('POST', '/api/page-accounts', { handle: 'annb', name: 'Ann B' })).status).toBe(201);
    // Two persons' places by MAX_PEOPLE, but one account's by MAX_ACCOUNTS: the smaller.
    expect(await left(world)).toBe(1);
    expect((await ann.api('POST', '/api/page-accounts', { handle: 'annc', name: 'Ann C' })).status).toBe(201);
    expect(await left(world)).toBe(0);
    const refused = await ann.api('POST', '/api/page-accounts', { handle: 'annd', name: 'Ann D' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('accounts_full');
    const asked = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'ben@example.org', language: 'en' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toEqual({ code: 'accounts_full', message: 'this server has reached its maximum number of accounts (MAX_ACCOUNTS)' });
  });
});

describe('no number where the setting or the server says so', () => {
  const servers: [string, Partial<HubConfig>][] = [
    ['open with ACCOUNTS_LEFT_SHOWN=off', { registration: 'open', accountsLeftShown: false }],
    ['of invited people', { registration: 'invite' }],
    ['closed', { registration: 'closed' }],
  ];
  for (const [name, config] of servers) {
    it(`a server ${name} answers accountsLeft null, and the rest of the answer as usual`, async () => {
      world = await createMailWorld({ config: { workspaceMode: 'byo', maxAccounts: 5, ...config } });
      await world.person('alice');
      const body = await options(world);
      expect(body).toHaveProperty('accountsLeft', null);
      expect(body).toMatchObject({ registration: config.registration, codes: true, appName: 'Example' });
    });
  }
});
