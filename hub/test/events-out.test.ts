// The way out for events (docs/events.md): who may read them, that each one on the list is told when it
// happens and of whom, and that nothing people wrote is in them. How they are kept, counted and handed
// on is tested with the Rust part (crates/events/tests/events.rs).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig, type HubConfig } from '../src/config.ts';
import { readEvents } from '../src/events-out.ts';
import type { EventPage } from '../src/native.ts';
import { DEFAULT_PASSKEY_ALGORITHMS } from '../src/passkey-settings.ts';
import { LIBRARY_CONSENT_VERSION, type ShareProposal } from '../src/shared/types.ts';
import { createInvite, idFor, removeTempDirs, tempDir, waitFor } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { signInWith } from './oidc-world.ts';
import { OidcStandIn } from './oidc-stand-in.ts';
import { makeKey, ServerByHand } from './server-by-hand.ts';
import { publish, startServers } from './servers-world.ts';
import { makeKey as makePasskeyKey, SoftAuthenticator } from './soft-authenticator.ts';
import { createWorld, REPORT, type World } from './world.ts';

const root = path.resolve(import.meta.dirname, '../..');
const TOKEN = 'e'.repeat(20) + '0123456789abcdefghij';
const METRICS_TOKEN = 'm'.repeat(20) + '0123456789abcdefghij';
/** Events are kept, and what is counted comes at once. */
const KEPT = { config: { eventsTokenFile: '/read-at-the-start-only' } satisfies Partial<HubConfig>, events: { countForMs: 0 } };

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});
afterAll(removeTempDirs);

function closed<T extends { close(): Promise<unknown> }>(one: T): T {
  closing.push(() => one.close());
  return one;
}

async function tokenFile(text: string): Promise<string> {
  const file = path.join(await tempDir('hub-events-token-'), 'token');
  await fsp.writeFile(file, `${text}\n`, { mode: 0o600 });
  return file;
}

/** Every kind that some test here saw. */
const seen = new Set<string>();

/** What was told since the last look, each account by its handle (null for one that is none of `handles`). */
function told(world: World, handles: readonly string[]): () => Promise<Record<string, unknown>[]> {
  let last: string | null = null;
  return async () => {
    const page: EventPage = await world.hub.context.server!.events!.after(last)!;
    last = page.next;
    const names = readEvents(world.dataDir)!;
    return page.events.map(({ id: _id, at: _at, ...event }) => {
      seen.add(event.kind);
      return 'account' in event ? { ...event, account: handles.find((handle) => names.account(idFor(handle)) === event.account) ?? null } : event;
    });
  };
}

describe('who may read them', () => {
  it('nobody without EVENTS_TOKEN_FILE: nothing is kept, and the page says nothing of it', async () => {
    const world = closed(await createWorld());
    world.addUser('anna');
    expect(world.hub.context.server!.events).toBeNull();
    expect(fs.existsSync(path.join(world.dataDir, 'events.sqlite'))).toBe(false);
    expect((await world.api('GET', '/api/signin/options')).body).not.toHaveProperty('events');
    expect(loadConfig({}, []).eventsTokenFile).toBeNull();
  });

  it('the settings: with the listener for Prometheus, a token in a file, and never Prometheus’s own', async () => {
    const [events, metrics, short] = await Promise.all([tokenFile(TOKEN), tokenFile(METRICS_TOKEN), tokenFile('too-short-a-token')]);
    const on = { METRICS_PORT: '9464', METRICS_TOKEN_FILE: metrics };
    expect(loadConfig({ ...on, EVENTS_TOKEN_FILE: events }, [])).toMatchObject({ metricsPort: 9464, eventsTokenFile: events });
    expect(() => loadConfig({ EVENTS_TOKEN_FILE: events }, [])).toThrow(/EVENTS_TOKEN_FILE is set without METRICS_PORT/);
    expect(() => loadConfig({ ...on, EVENTS_TOKEN_FILE: metrics }, [])).toThrow(/a token of their own|one of their own/);
    expect(() => loadConfig({ ...on, EVENTS_TOKEN_FILE: '/nowhere' }, [])).toThrow(/EVENTS_TOKEN_FILE \/nowhere cannot be read.*docs\/events\.md/);
    expect(() => loadConfig({ ...on, EVENTS_TOKEN: TOKEN }, [])).toThrow(/^(?!.*eeee).*EVENTS_TOKEN is set.*EVENTS_TOKEN_FILE/);
    expect(() => loadConfig({ ...on, EVENTS_TOKEN_FILE: short }, [])).toThrow(/^(?!.*too-short).*holds no token/);
  });

  it('whoever has their token, at the listener for Prometheus alone, each from where they were', async () => {
    const world = closed(
      await createWorld({ ...KEPT, config: { port: 0, widgetPort: 0, metricsPort: 0, metricsHost: '127.0.0.1', metricsTokenFile: await tokenFile(METRICS_TOKEN), eventsTokenFile: await tokenFile(TOKEN) } }),
    );
    await world.hub.start();
    const { host, port } = world.hub.metricsAddress()!;
    const get = async (query = '', token: string | null = TOKEN, method = 'GET') => {
      const res = await fetch(`http://${host}:${port}/events${query}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
      return { status: res.status, body: await res.text() };
    };
    for (const token of [null, METRICS_TOKEN, `${TOKEN.slice(1)}x`]) expect(await get('', token)).toEqual({ status: 401, body: '' });
    expect((await fetch(`http://${host}:${port}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(401);
    expect((await fetch(`http://${host}:${port}/metrics`, { headers: { authorization: `Bearer ${METRICS_TOKEN}` } })).status).toBe(200);
    expect((await get('', TOKEN, 'POST')).status).toBe(405);
    for (const app of [world.hub.shellApp, world.hub.widgetApp]) {
      const answer = await app.request('http://localhost:4400/events', { headers: { authorization: `Bearer ${TOKEN}` } });
      expect(await answer.text()).not.toContain('"events"');
    }

    const none = JSON.parse((await get()).body);
    expect(none).toEqual({ events: [], next: '0', missed: false });
    world.hub.context.server!.events!.tell('library.offered', { account: idFor('anna') });
    const one = JSON.parse((await get(`?after=${none.next}`)).body);
    expect(one).toEqual({ events: [{ id: one.next, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), kind: 'library.offered', account: expect.stringMatching(/^acc_[\w-]{16}$/) }], next: expect.stringMatching(/^\d+$/), missed: false });
    expect(JSON.parse((await get(`?after=${one.next}`)).body).events).toEqual([]);
    for (const after of ['', 'last', '-1', '9'.repeat(19)]) expect((await get(`?after=${after}`)).status, after).toBe(400);
    expect((await world.api('GET', '/api/signin/options')).body.events).toBe(true);
  });

  it('compose.events.yaml: the token from a file beside the listener for Prometheus, and no port', () => {
    const text = fs.readFileSync(path.join(root, 'compose.events.yaml'), 'utf8');
    expect(text).toMatch(/\n {4}environment:\n(?: {6}#.*\n)* {6}EVENTS_TOKEN_FILE: \/run\/secrets\/events-token\n/);
    expect(text).toMatch(/source: \.\/events-token\n {8}target: \/run\/secrets\/events-token\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    expect(text).not.toMatch(/ports:/);
    for (const ignore of ['.gitignore', '.dockerignore']) expect(fs.readFileSync(path.join(root, ignore), 'utf8')).toMatch(/^\/?events-token$/m);
  });
});

describe('what is told', () => {
  it('accounts and sign-ins', async () => {
    const standIn = closed(await OidcStandIn.start());
    const world: MailWorld = closed(await createMailWorld({ hub: { events: KEPT.events, deletionTimes: { logoutMs: 10, syncMs: 10, keepMs: 0 } }, config: { ...KEPT.config, passkeys: { algorithms: [...DEFAULT_PASSKEY_ALGORITHMS] }, oidc: { providers: [standIn.provider()] }, pages: true } }));
    standIn.now = () => world.clock.now;
    const events = told(world, ['anna', 'ben', 'choir']);
    const { accounts, identities } = world.hub.context.server!;
    await world.person('anna', 'anna@example.org');
    await world.person('ben');
    // Made with the administrator's own hands, not by somebody who came.
    expect(await events()).toEqual([]);

    const anna = await world.signedIn('anna');
    expect(await events()).toEqual([{ kind: 'signin.done', account: 'anna', how: 'password' }]);
    const wrong = (login: string) => world.browser().api('POST', '/api/session', { login, password: 'Zitronenkuchen' });
    await wrong('anna');
    await wrong('anna@example.org');
    await wrong('Zitronenkuchen');
    expect((await events()).sort((a, b) => Number(a.count) - Number(b.count))).toEqual([
      { kind: 'signin.refused', account: null, how: 'password', count: 1 },
      { kind: 'signin.refused', account: 'anna', how: 'password', count: 2 },
    ]);

    const device = new SoftAuthenticator(world.hub.config.publicOrigin);
    const adding = await anna.api('POST', '/api/passkeys/registration', { password: PASSWORD });
    expect((await anna.api('POST', '/api/passkeys', { name: 'Phone', response: device.register(adding.body.options) })).status).toBe(201);
    const phone = world.browser();
    const passkey = async (response: (options: any) => unknown) => phone.api('POST', '/api/signin/passkey', { response: response((await phone.api('POST', '/api/signin/passkey/options')).body.options) });
    expect((await passkey((options) => device.signIn(options, device.credentials[0], { signWith: makePasskeyKey() }))).status).toBe(401);
    expect((await passkey((options) => device.signIn(options, device.credentials[0]))).status).toBe(200);
    identities!.store.add(idFor('ben'), { provider: 'example', issuer: standIn.provider().issuer, subject: 'ben-there' });
    expect((await signInWith(standIn, world.browser(), 'ben-there')).location).toBe('/');
    expect((await world.browser().api('POST', `/api/password-resets/${accounts.createPasswordReset(idFor('ben'))}`, { password: 'another long password' })).status).toBe(200);
    const ways = await events();
    expect(ways).toContainEqual({ kind: 'signin.refused', account: null, how: 'passkey', count: 1 });
    expect(ways.filter((event) => event.kind !== 'signin.refused')).toEqual([
      { kind: 'signin.done', account: 'anna', how: 'passkey' },
      { kind: 'signin.done', account: 'ben', how: 'provider' },
      { kind: 'signin.done', account: 'ben', how: 'code' },
    ]);

    expect((await anna.api('POST', '/api/page-accounts', { handle: 'choir', name: 'Zitronenkuchen' })).status).toBe(201);
    expect((await anna.api('DELETE', '/api/me', { password: PASSWORD, handle: 'anna', pageAccounts: ['choir'] })).status).toBe(202);
    const last: Record<string, unknown>[] = [];
    await waitFor(async () => last.push(...(await events())) && last.filter((event) => event.kind === 'account.deleted').length === 2 ? true : undefined);
    const [made, ...deleted] = last;
    expect(made).toEqual({ kind: 'account.made', account: 'choir', how: 'page' });
    // Each goes in its own time, so either may be the first.
    expect(deleted.sort((a, b) => String(a.account).localeCompare(String(b.account)))).toEqual([
      { kind: 'account.deleted', account: 'anna' },
      { kind: 'account.deleted', account: 'choir' },
    ]);
  });

  it('new accounts, with an invitation and without', async () => {
    const body = { name: 'Zitronenkuchen', password: PASSWORD };
    const plain = closed(await createWorld(KEPT));
    const invited = await plain.api('POST', `/api/invites/${createInvite(plain.hub.context.server!.accounts, null)}/accept`, { body: { ...body, handle: 'mira' } });
    expect(invited.status).toBe(201);
    expect(await told(plain, ['mira'])()).toEqual([{ kind: 'account.made', account: 'mira', how: 'invitation' }]);

    const world = closed(await createMailWorld({ hub: { events: KEPT.events }, config: { ...KEPT.config, registration: 'open', workspaceMode: 'byo' } }));
    for (const [handle, invite] of [['noah', null], ['zoe', createInvite(world.hub.context.server!.accounts, null)]] as const) {
      const browser = world.browser();
      await browser.api('POST', '/api/codes', { purpose: 'signup', address: `${handle}@example.org`, ...(invite ? { invite } : {}) });
      await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo(`${handle}@example.org`)).at(-1)) });
      expect((await browser.api('POST', '/api/signup', { ...body, handle })).status).toBe(201);
    }
    expect(await told(world, ['noah', 'zoe'])()).toEqual([
      { kind: 'account.made', account: 'noah', how: 'open' },
      { kind: 'account.made', account: 'zoe', how: 'invitation' },
    ]);
  });

  it('who can see a tile, and who no longer can', async () => {
    const world = closed(await createWorld({ ...KEPT, config: { ...KEPT.config, pages: true } }));
    for (const handle of ['anna', 'ben']) world.addUser(handle);
    await publish(world, 'anna', { cake: { manifest: { version: 1, title: 'Zitronenkuchen', size: { w: 4, h: 3 } }, html: '<!doctype html><p>Zitronenkuchen</p>' } });
    const events = told(world, ['anna', 'ben']);
    const as = 'anna';
    const list = (await world.api('POST', '/api/lists', { as, body: { name: 'Zitronenkuchen' } })).body.id;
    const share = async (body: Record<string, unknown>) => expect((await world.api('PUT', '/api/shares/cake', { as, body: { lists: [], instance: false, ...body } })).status).toBe(200);
    await share({ lists: [{ id: list, access: 'view' }], instance: 'view', page: true });
    // What they may do with it is no event.
    await share({ lists: [{ id: list, access: 'edit' }], instance: 'view', page: true });
    await share({ page: false });
    expect((await world.api('PUT', '/api/shares/cake/people/ben', { as, body: { access: 'view' } })).status).toBe(200);
    expect((await world.api('DELETE', '/api/shares/cake/people/ben', { as })).status).toBe(200);
    expect((await world.api('POST', '/api/shares/cake/public-link', { as })).status).toBe(201);
    expect((await world.api('DELETE', '/api/shares/cake/public-link', { as })).status).toBe(200);
    const all = (await events()).map(({ kind, account, with: who }) => `${kind} ${account} ${who}`);
    expect(all.slice(0, 6).sort()).toEqual(['tile.shared anna everyone', 'tile.shared anna list', 'tile.shared anna page', 'tile.unshared anna everyone', 'tile.unshared anna list', 'tile.unshared anna page']);
    expect(all.slice(6)).toEqual(['tile.shared anna person', 'tile.unshared anna person', 'tile.shared anna link', 'tile.unshared anna link']);

    await world.api('POST', '/api/shares/cake/public-link', { as });
    await publish(world, 'anna', {});
    expect(await events()).toEqual([
      { kind: 'tile.shared', account: 'anna', with: 'link' },
      { kind: 'tile.unshared', account: 'anna', with: 'all' },
    ]);
  });

  it('runs, offers to the library and requests beyond a limit, with nothing of what was said or made', async () => {
    const world = closed(await createWorld({ ...KEPT, triggerTimeoutMs: 60_000, routineTickMs: 0 }));
    world.addUser('anna', 'Zitronenkuchen');
    const events = told(world, ['anna']);
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'anna', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'anna', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('anna');
    const say = async () => (await world.api('POST', '/api/chat/messages', { as: 'anna', body: { text: 'Zitronenkuchen', conversation: 'assistant' } })).body.run.id as string;
    const run = await say();
    // The second one waits behind the first.
    expect((await world.api('POST', `/api/chat/runs/${await say()}/cancel`, { as: 'anna' })).status).toBe(200);
    await waitFor(() => runner.events.find((e) => (e.data as { run?: string } | null)?.run === run));
    await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'anna', body: { events: [{ type: 'end', ok: true, text: 'Zitronenkuchen', error: null, commit: null }] } });
    const manifest = { version: 1, title: 'Zitronenkuchen', description: 'Zitronenkuchen', size: { w: 3, h: 2 }, dataVersion: 1 };
    const files = [{ path: 'index.html', content: '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Zitronenkuchen</p></body></html>\n' }, { path: 'widget.json', content: `${JSON.stringify(manifest, null, 2)}\n` }, { path: 'example.json', content: '{ "count": 3 }\n' }];
    expect((await world.api('PUT', '/api/workspace/offers/cake', { token: 'anna', body: { commit: 'abc1234', files, problems: [], hash: 'a'.repeat(64) } })).status).toBe(200);
    const { shown } = (await world.api('GET', '/api/library/prepared/cake', { as: 'anna' })).body;
    expect((await world.api('POST', '/api/library', { as: 'anna', body: { widget: 'cake', consent: LIBRARY_CONSENT_VERSION, shown } })).status).toBe(201);
    const got = await waitFor(async () => {
      const page = (await world.hub.context.server!.events!.after(null)!).events;
      return page.filter((event) => event.kind === 'run.ended').length === 2 ? page : undefined;
    });
    expect(JSON.stringify(got)).not.toMatch(/anna|zitronenkuchen|cake/i);
    expect(JSON.stringify(got)).not.toContain(idFor('anna'));
    expect((await events()).sort((a, b) => String(a.outcome).localeCompare(String(b.outcome)))).toEqual([
      { kind: 'run.ended', account: 'anna', cause: 'chat', outcome: 'cancelled', seconds: expect.any(Number) },
      { kind: 'run.ended', account: 'anna', cause: 'chat', outcome: 'done', seconds: expect.any(Number) },
      { kind: 'library.offered', account: 'anna' },
    ]);

    for (let i = 0; i < 40; i++) await world.api('POST', '/api/session', { body: { login: `nobody${i}`, password: 'Zitronenkuchen' } });
    expect(await events()).toContainEqual({ kind: 'request.limited', account: null, count: expect.any(Number) });
  });

  it('tiles between servers, on both of them, and servers that are refused', async () => {
    const servers = closed(await startServers(['tilee', 'mira', 'other']));
    const tilee = await servers.hub('tilee', KEPT);
    const mira = await servers.hub('mira', KEPT);
    tilee.addUser('andi');
    mira.addUser('mira');
    await publish(tilee, 'andi', { cake: { manifest: { version: 1, title: 'Zitronenkuchen', size: { w: 4, h: 3 } }, html: '<!doctype html><p>Zitronenkuchen</p>' } });
    const [there, here] = [told(tilee, ['andi']), told(mira, ['mira'])];
    const received = async () => (await mira.api('GET', '/api/other-servers', { as: 'mira' })).body.received[0];
    const code = async () => (await tilee.api<ShareProposal>('POST', '/api/other-servers/given', { as: 'andi', body: { widget: 'cake', person: `mira@${servers.name('mira')}` } })).body.code;
    expect((await tilee.api('POST', '/api/other-servers/given/confirm', { as: 'andi', body: { code: await code() } })).status).toBe(201);
    const offer = await waitFor(received);
    const of = (name: string) => servers.name(name);
    expect(await here()).toEqual([
      { kind: 'server.met', server: of('tilee'), standing: 'unproven' },
      { kind: 'tile.received', account: 'mira', server: of('tilee'), now: 'offered' },
    ]);
    await mira.api('POST', `/api/other-servers/received/${of('tilee')}/${offer.share}/accept`, { as: 'mira' });
    const given = async () => (await tilee.api('GET', '/api/other-servers', { as: 'andi' })).body.given[0];
    await waitFor(async () => (await given()).state === 'accepted' || undefined);
    // Mira's server fetches it meanwhile, and would be refused once it is taken back.
    await waitFor(() => servers.requests.some((request) => request.body.includes('"read"') && request.status === 200) || undefined);
    await tilee.api('DELETE', `/api/other-servers/given/${offer.share}`, { as: 'andi' });
    await waitFor(async () => (await received()).state === 'ended' || undefined);
    expect(await there()).toEqual([
      { kind: 'server.met', server: of('mira'), standing: 'unproven' },
      { kind: 'tile.given', account: 'andi', server: of('mira'), now: 'offered' },
      { kind: 'tile.given', account: 'andi', server: of('mira'), now: 'accepted' },
      { kind: 'tile.given', account: 'andi', server: of('mira'), now: 'ended' },
    ]);
    expect(await here()).toEqual([
      { kind: 'tile.received', account: 'mira', server: of('tilee'), now: 'accepted' },
      { kind: 'tile.received', account: 'mira', server: of('tilee'), now: 'ended' },
    ]);

    // Nobody can have a server blamed by naming it.
    await mira.api('POST', '/api/servers/inbox', { body: { say: 'end' } });
    expect(await here()).toEqual([{ kind: 'server.refused', server: null, why: 'not_signed', count: 1 }]);

    // A server is named once it is proven to be the one, also when it shows another key than before.
    const evil = new ServerByHand(servers.name('other'), servers.net);
    servers.at('other', evil.stands);
    await evil.say(of('mira'), { say: 'Zitronenkuchen' });
    expect(await here()).toEqual([
      { kind: 'server.met', server: evil.name, standing: 'unproven' },
      { kind: 'server.refused', server: evil.name, why: 'not_understood', count: 1 },
    ]);
    evil.key = makeKey();
    await publish(mira, 'mira', { cake: { manifest: { version: 1, title: 'Zitronenkuchen', size: { w: 4, h: 3 } }, html: '<!doctype html><p>Zitronenkuchen</p>' } });
    const refused = await mira.api('POST', '/api/other-servers/given', { as: 'mira', body: { widget: 'cake', person: `eve@${evil.name}` } });
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'server_doubted' } } });
    expect(await here()).toEqual([{ kind: 'server.doubted', server: evil.name }]);
  });
});

describe('hub admin event-account', () => {
  it('leads from an account to its name in the events and back, on the server alone', async () => {
    const world = closed(await createWorld(KEPT));
    world.addUser('anna');
    const admin = (...args: string[]) => {
      const [out, err]: [string[], string[]] = [[], []];
      const code = runAdmin(['event-account', ...args], world.hub.config, { out: (line) => out.push(line), err: (line) => err.push(line) });
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    const { code, out: name } = admin('anna');
    expect([code, name]).toEqual([0, readEvents(world.dataDir)!.account(idFor('anna'))]);
    expect(admin(name)).toMatchObject({ code: 0, out: 'anna' });
    expect(admin('acc_AAAAAAAAAAAAAAAA')).toMatchObject({ code: 1, out: '', err: expect.stringContaining('may have been deleted') });
    expect(admin('nobody')).toMatchObject({ code: 1, err: expect.stringContaining('there is no user "nobody"') });
    expect(admin().code).toBe(2);
  });
});

it('every event on the list happened here', () => {
  const list = [...fs.readFileSync(path.join(root, 'docs/events.md'), 'utf8').matchAll(/^\| `([a-z]+\.[a-z]+)` /gm)].map((row) => row[1]!);
  // The Rust part tells this one itself.
  expect([...seen, 'events.lost'].sort()).toEqual(list.sort());
});
