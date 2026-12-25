// What happens on a server, as programs of whoever runs it read it (docs/events.md): each event on the list is
// told once it happens, of whom, and with nothing that a person wrote. Who may read them is in monitoring.test.ts.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { deleted, DELETES_AT_ONCE } from '../support/deletions.ts';
import { Library } from '../support/library.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { Monitoring, type Happened } from '../support/monitoring.ts';
import { createOidcWorld } from '../support/oidc-world.ts';
import { createPasskeyWorld } from '../support/passkey-world.ts';
import { makeKey, ServerByHand } from '../support/server-by-hand.ts';
import { publish, startServers, type Servers } from '../support/servers-world.ts';
import { Sharing } from '../support/shares.ts';
import { accept, codeOf, invite, proven, signUp } from '../support/sign-up.ts';
import { makeKey as makePasskeyKey } from '../support/soft-authenticator.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, idFor, type World } from '../support/world.ts';

/** A word that stands in everything that people write here, and in no event. */
const WORD = 'Zitronenkuchen';
const CAKE = { cake: { manifest: { version: 1, title: WORD }, html: `<!doctype html><p>${WORD}</p>` } };

let monitoring: Monitoring;
beforeEach(async () => {
  monitoring = await Monitoring.on();
});
afterEach(closeWorlds);

/** Every kind that some test here saw. */
const seen = new Set<string>();
const next = async (world: World, count = 1): Promise<Happened[]> => {
  const events = await monitoring.happened(world, count);
  for (const { kind } of events) seen.add(kind);
  return events;
};

/** The accounts of what was refused `count` times, one for each time. What is counted can be told in several parts. */
const refused = async (world: World, count: number, how: string) => {
  const accounts: unknown[] = [];
  await waitFor(async () => {
    for (const event of await next(world, 0)) {
      expect(event).toEqual({ kind: 'signin.refused', account: event.account, how, count: expect.any(Number) });
      accounts.push(...Array<unknown>(Number(event.count)).fill(event.account));
    }
    return accounts.length >= count;
  });
  return accounts.sort();
};

describe('accounts and sign-ins', () => {
  it('with a password, a passkey and a link of the operator; a page account; and those that go', async () => {
    const world = await createPasskeyWorld({ ...DELETES_AT_ONCE, env: monitoring.env });
    await world.person('anna', 'anna@example.org');
    await world.person('ben');
    // The page tells its people that it is so.
    expect((await world.api('GET', '/api/signin/options')).body.events).toBe(true);
    // Made with the operator's own hands, not by somebody who came.
    expect(await next(world, 0)).toEqual([]);

    const { browser: anna, device } = await world.owner('carla');
    expect(await next(world)).toEqual([{ kind: 'signin.done', account: 'carla', how: 'password' }]);
    for (const login of ['anna', 'anna@example.org', WORD]) await world.browser().api('POST', '/api/session', { login, password: WORD });
    expect(await refused(world, 3, 'password')).toEqual(['anna', 'anna', null]);

    expect((await world.adds(anna, device)).status).toBe(201);
    expect((await world.signsIn(device, { signWith: makePasskeyKey() })).status).toBe(401);
    expect((await world.signsIn(device)).status).toBe(200);
    const link = await world.admin('reset-password', 'ben');
    expect((await world.browser().api('POST', `/api/password-resets/${codeOf(link)}`, { password: 'another long password' })).status).toBe(200);
    const ways = await next(world, 3);
    expect(ways).toContainEqual({ kind: 'signin.refused', account: null, how: 'passkey', count: 1 });
    expect(ways.filter(({ kind }) => kind !== 'signin.refused')).toEqual([
      { kind: 'signin.done', account: 'carla', how: 'passkey' },
      { kind: 'signin.done', account: 'ben', how: 'code' },
    ]);

    expect((await world.api('POST', '/api/page-accounts', { as: 'anna', body: { handle: 'choir', name: WORD } })).status).toBe(201);
    expect(await next(world)).toEqual([{ kind: 'account.made', account: 'choir', how: 'page' }]);
    await deleted(world, 'anna', 'choir');
    // Each goes in its own time, so either may be the first.
    expect((await next(world, 2)).map(({ kind, account }) => `${kind} ${account}`).sort()).toEqual(['account.deleted anna', 'account.deleted choir']);
  });

  it('with a provider of identities', async () => {
    const world = await createOidcWorld({ env: monitoring.env });
    try {
      await world.person('ben');
      const ben = await world.signedIn('ben');
      await world.adds(ben, 'ben-there');
      await next(world);
      expect((await world.signsIn('ben-there')).location).toBe('/');
      expect(await next(world)).toEqual([{ kind: 'signin.done', account: 'ben', how: 'provider' }]);
    } finally {
      await world.close();
    }
  });

  it('new ones, with an invitation and without', async () => {
    const plain = await createWorld({ env: monitoring.env });
    expect((await accept(plain, await invite(plain), { handle: 'mira', name: WORD })).status).toBe(201);
    expect(await next(plain)).toEqual([{ kind: 'account.made', account: 'mira', how: 'invitation' }]);

    monitoring = await Monitoring.on();
    const world = await createMailWorld({ env: { ...monitoring.env, REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    expect((await signUp(await proven(world, 'noah@example.org'), { handle: 'noah', name: WORD })).status).toBe(201);
    expect((await signUp(await proven(world, 'zoe@example.org', { code: await invite(world) }), { handle: 'zoe', name: WORD })).status).toBe(201);
    expect(await next(world, 2)).toEqual([
      { kind: 'account.made', account: 'noah', how: 'open' },
      { kind: 'account.made', account: 'zoe', how: 'invitation' },
    ]);
  });
});

it('who can see a tile, and who no longer can', async () => {
  const world = await createWorld({ env: monitoring.env });
  await world.addUsers('anna', 'ben');
  await publish(world, 'anna', CAKE);
  const sharing = new Sharing(world);
  const list = await sharing.list('anna', WORD);
  const told = async (count: number) => (await next(world, count)).map(({ kind, account, with: who }) => `${kind} ${account} ${who}`);

  await sharing.share('anna', { lists: [list], everyone: 'view', page: true }, 'cake');
  expect((await told(3)).sort()).toEqual(['tile.shared anna everyone', 'tile.shared anna list', 'tile.shared anna page']);
  // What they may do with it is no event.
  expect((await world.api('PUT', '/api/shares/cake', { as: 'anna', body: { lists: [{ id: list, access: 'edit' }], instance: 'view', page: true } })).status).toBe(200);
  expect(await told(0)).toEqual([]);
  await sharing.share('anna', { page: false }, 'cake');
  expect((await told(3)).sort()).toEqual(['tile.unshared anna everyone', 'tile.unshared anna list', 'tile.unshared anna page']);

  await sharing.give('anna', 'ben', 'view', 'cake');
  await sharing.stop('anna', 'ben', 'cake');
  await sharing.link('anna', 'cake');
  expect((await world.api('DELETE', '/api/shares/cake/public-link', { as: 'anna' })).status).toBe(200);
  expect(await told(4)).toEqual(['tile.shared anna person', 'tile.unshared anna person', 'tile.shared anna link', 'tile.unshared anna link']);

  await sharing.link('anna', 'cake');
  await publish(world, 'anna', {});
  expect(await told(2)).toEqual(['tile.shared anna link', 'tile.unshared anna all']);
});

it('runs and offers to the library, with nothing of what was said or made', async () => {
  const world = await createWorld({ env: monitoring.env });
  await world.addUser('anna', WORD);
  const agents = await Agents.of(world, 'anna');
  const run = await agents.chat('anna', 'assistant', WORD);
  // The second one waits behind the first.
  const { body } = await world.api('POST', '/api/chat/messages', { as: 'anna', body: { text: WORD, conversation: 'assistant' } });
  expect((await world.api('POST', `/api/chat/runs/${body.run.id}/cancel`, { as: 'anna' })).status).toBe(200);
  await agents.end('anna', run);
  await new Library(world).offer('anna', 'cake');

  expect(await next(world, 3)).toEqual([
    { kind: 'run.ended', account: 'anna', cause: 'chat', outcome: 'cancelled', seconds: expect.any(Number) },
    { kind: 'run.ended', account: 'anna', cause: 'chat', outcome: 'done', seconds: expect.any(Number) },
    { kind: 'library.offered', account: 'anna' },
  ]);
  const whole = JSON.stringify(await monitoring.events('0'));
  expect(whole).not.toMatch(new RegExp(`anna|cake|${WORD}`, 'i'));
  expect(whole).not.toContain(idFor('anna'));
});

it('requests beyond a limit, of somebody who is not signed in', async () => {
  const world = await createWorld({ env: monitoring.env });
  for (let i = 0; i < 40; i++) await world.api('POST', '/api/session', { body: { login: `nobody${i}`, password: WORD } });
  await expect.poll(async () => await next(world, 0)).toContainEqual({ kind: 'request.limited', account: null, count: expect.any(Number) });
});

describe('between servers', () => {
  let servers: Servers;
  let mira: World;
  beforeEach(async () => {
    servers = await startServers(['tilee', 'mira', 'other']);
    mira = await servers.hub('mira', { env: monitoring.env });
    await mira.addUser('mira');
  });
  afterEach(() => servers.close());

  it('a tile that is given there and received here, until it is taken back', async () => {
    const theirs = await Monitoring.on();
    const tilee = await servers.hub('tilee', { env: theirs.env });
    await tilee.addUser('andi');
    await publish(tilee, 'andi', CAKE);
    const [there, here] = [servers.name('mira'), servers.name('tilee')];
    const { code } = (await tilee.api('POST', '/api/other-servers/given', { as: 'andi', body: { widget: 'cake', person: `mira@${there}` } })).body;
    const { share } = (await tilee.api('POST', '/api/other-servers/given/confirm', { as: 'andi', body: { code } })).body;
    expect(await next(mira, 2)).toEqual([
      { kind: 'server.met', server: here, standing: 'unproven' },
      { kind: 'tile.received', account: 'mira', server: here, now: 'offered' },
    ]);
    expect((await mira.api('POST', `/api/other-servers/received/${here}/${share}/accept`, { as: 'mira' })).status).toBe(200);
    // Mira's server fetches it meanwhile, and would be refused once it is taken back.
    await waitFor(() => servers.requests.some(({ body, status }) => body.includes('"read"') && status === 200));
    await waitFor(async () => (await tilee.api('GET', '/api/other-servers', { as: 'andi' })).body.given[0].state === 'accepted');
    await tilee.api('DELETE', `/api/other-servers/given/${share}`, { as: 'andi' });
    expect(await next(mira, 2)).toEqual([
      { kind: 'tile.received', account: 'mira', server: here, now: 'accepted' },
      { kind: 'tile.received', account: 'mira', server: here, now: 'ended' },
    ]);
    const given = await theirs.happened(tilee, 4);
    for (const { kind } of given) seen.add(kind);
    expect(given).toEqual([
      { kind: 'server.met', server: there, standing: 'unproven' },
      { kind: 'tile.given', account: 'andi', server: there, now: 'offered' },
      { kind: 'tile.given', account: 'andi', server: there, now: 'accepted' },
      { kind: 'tile.given', account: 'andi', server: there, now: 'ended' },
    ]);
  });

  it('a server that is refused is named once it is proven to be the one', async () => {
    // Nobody can have a server blamed by naming it.
    await mira.api('POST', '/api/servers/inbox', { body: { say: 'end' } });
    expect(await next(mira)).toEqual([{ kind: 'server.refused', server: null, why: 'not_signed', count: 1 }]);

    const evil = new ServerByHand(servers.name('other'), servers.ask);
    servers.at('other', evil.stands);
    await evil.say(servers.name('mira'), { say: WORD });
    expect(await next(mira, 2)).toEqual([
      { kind: 'server.met', server: evil.name, standing: 'unproven' },
      { kind: 'server.refused', server: evil.name, why: 'not_understood', count: 1 },
    ]);
    // It shows another key than before.
    evil.key = makeKey();
    await publish(mira, 'mira', CAKE);
    const refused = await mira.api('POST', '/api/other-servers/given', { as: 'mira', body: { widget: 'cake', person: `eve@${evil.name}` } });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'server_doubted']);
    expect(await next(mira)).toEqual([{ kind: 'server.doubted', server: evil.name }]);
  });
});

it('every event of the list happened here', () => {
  const list = fs.readFileSync(fileURLToPath(new URL('../../../docs/events.md', import.meta.url)), 'utf8');
  const kinds = [...list.matchAll(/^\| `([a-z]+\.[a-z]+)` /gm)].map(([, kind]) => kind);
  // The disk is never full here: crates/events/tests/events.rs has that one.
  expect([...seen, 'events.lost'].sort()).toEqual(kinds.sort());
});
