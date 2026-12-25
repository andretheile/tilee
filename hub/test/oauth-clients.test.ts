// Who an app is (oauth-clients.ts): the metadata document at an app's https address, fetched from
// a stand-in with its own authority (gallery-stand-in.ts), checked, kept an hour and refused when a
// fetch fails after that; the addresses that are none; the return address of a request; and the
// registration's reading, as the authorization server uses them.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseMcpSettings } from '../src/mcp-settings.ts';
import { cleanAppName, ClientDocuments, METADATA_KEEP_MS, metadataAddressProblem } from '../src/oauth-clients.ts';
import type { OauthClient, OauthStore } from '../src/oauth-store.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { APP_REDIRECT, createMcpWorld, oauthOf } from './mcp-world.ts';
import { BASE, type World } from './world.ts';

const HOST = 'app.test';
/** The account that looks at an app's request. */
const ME = 'ann';
let standIn: GalleryStandIn;
let world: World;
let store: OauthStore;
let shift = 0;
let log: string[];

beforeAll(async () => {
  standIn = await galleryStandIn([HOST, 'localhost']);
});
afterAll(async () => {
  await standIn.close();
  await removeTempDirs();
});
beforeEach(async () => {
  shift = 0;
  log = [];
  standIn.answers.clear();
  standIn.requests.length = 0;
  world = await createMcpWorld();
  store = oauthOf(world);
});
afterEach(async () => {
  await world.close();
});

const idOf = (path = '/client.json') => `https://${HOST}:${standIn.port}${path}`;

/** The documents as the hub's wiring makes them, but reaching the stand-in. */
function documents(options: { publicOnly?: boolean; hosts?: string; timeoutMs?: number; own?: string } = {}): ClientDocuments {
  return new ClientDocuments({
    store,
    settings: parseMcpSettings(true, options.hosts, BASE)!,
    fetch: {
      ca: standIn.ca,
      lookup: testLookup({ [HOST]: ['127.0.0.1'] }),
      ...(options.publicOnly ? {} : { policy: allowOnly('127.0.0.1') }),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    },
    log: (line) => log.push(line),
    now: () => Date.now() + shift,
    ownHost: (name) => name === options.own,
  });
}

function serve(document: unknown, path = '/client.json'): void {
  standIn.answers.set(path, JSON.stringify(document));
}

describe('a metadata document', () => {
  it('is fetched once, checked, kept an hour, fetched again after that, and refused when that fails', async () => {
    const id = idOf();
    serve({ client_id: id, client_name: 'Claude\n(the app)', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', logo_uri: `https://${HOST}/logo.png` });
    const docs = documents();
    const first = await docs.resolve(id, idFor(ME));
    expect(first).toEqual({ ok: true, client: { id, kind: 'metadata', name: 'Claude (the app)', redirectUris: [APP_REDIRECT], authMethod: 'none', fetchedAt: expect.any(Number) } });
    expect(standIn.requests.map((r) => r.path)).toEqual(['/client.json']);
    expect(standIn.requests[0]!.headers['user-agent']).toBe('Tilee-client-metadata/1');
    expect(standIn.requests[0]!.headers.cookie).toBeUndefined();
    // Within the hour, what is kept; nothing is fetched.
    shift = METADATA_KEEP_MS - 60_000;
    expect((await docs.resolve(id, idFor(ME))).ok).toBe(true);
    expect(standIn.requests).toHaveLength(1);
    // After it, fetched again; when that fails, refused, though it was kept.
    shift = METADATA_KEEP_MS + 60_000;
    standIn.answers.set('/client.json', (_req, res) => res.writeHead(500).end());
    expect(await docs.resolve(id, idFor(ME))).toMatchObject({ ok: false, problem: 'app_unreadable' });
    expect(standIn.requests).toHaveLength(2);
    // Two looks at once fetch once.
    serve({ client_id: id, redirect_uris: [APP_REDIRECT] });
    const [a, b] = await Promise.all([docs.resolve(id, idFor(ME)), docs.resolve(id, idFor(ME))]);
    expect(a.ok && b.ok).toBe(true);
    expect(standIn.requests).toHaveLength(3);
    if (a.ok) expect(a.client.name).toBe(`${HOST}:${standIn.port}`);
  });

  it('is refused when it is not one: another client_id, a redirect, too large, not JSON, a secret, bad return addresses', async () => {
    const id = idOf();
    const docs = documents();
    const refused: [string, unknown | ((req: unknown, res: import('node:http').ServerResponse) => void)][] = [
      ['another client_id', { client_id: idOf('/other.json'), redirect_uris: [APP_REDIRECT] }],
      ['a trailing slash in client_id', { client_id: `${id}/`, redirect_uris: [APP_REDIRECT] }],
      ['a redirect', (_req: unknown, res: import('node:http').ServerResponse) => res.writeHead(302, { location: idOf('/other.json') }).end()],
      ['over 16 KB', { client_id: id, redirect_uris: [APP_REDIRECT], pad: 'x'.repeat(17 * 1024) }],
      ['not JSON', 'nope'],
      ['no redirect_uris', { client_id: id }],
      ['eleven redirect_uris', { client_id: id, redirect_uris: Array.from({ length: 11 }, (_, i) => `${APP_REDIRECT}${i}`) }],
      ['a secret', { client_id: id, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'client_secret_basic' }],
      ['a list without none', { client_id: id, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: ['private_key_jwt'] }],
      // The plural decides when it is there, whatever the singular says.
      ['a supported list without none', { client_id: id, redirect_uris: [APP_REDIRECT], token_endpoint_auth_methods_supported: ['private_key_jwt'], token_endpoint_auth_method: 'none' }],
      ['a supported list that is no list', { client_id: id, redirect_uris: [APP_REDIRECT], token_endpoint_auth_methods_supported: 'none' }],
      ['plain http elsewhere', { client_id: id, redirect_uris: ['http://claude.ai/cb'] }],
      ['a fragment', { client_id: id, redirect_uris: [`${APP_REDIRECT}#x`] }],
    ];
    for (const [what, answer] of refused) {
      standIn.answers.set('/client.json', typeof answer === 'function' ? (answer as never) : typeof answer === 'string' ? answer : JSON.stringify(answer));
      const result = await docs.resolve(id, idFor(ME));
      expect(result, what).toMatchObject({ ok: false, problem: 'app_unreadable' });
    }
    // A list that holds none is taken.
    serve({ client_id: id, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: ['none'] });
    expect((await docs.resolve(id, idFor(ME))).ok).toBe(true);
    // ChatGPT's, as OpenAI describes it: the methods it supports, and a singular preference for one
    // with a key; the app picks none, which both sides know.
    const chatgpt = idOf('/chatgpt.json');
    serve({ client_id: chatgpt, redirect_uris: [APP_REDIRECT], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_method: 'private_key_jwt' }, '/chatgpt.json');
    expect(await docs.resolve(chatgpt, idFor(ME))).toMatchObject({ ok: true, client: { authMethod: 'none' } });
    expect(store.client(idOf('/other.json'))).toBeNull();
  });

  it('is fetched from public addresses only', async () => {
    const id = idOf();
    serve({ client_id: id, redirect_uris: [APP_REDIRECT] });
    const result = await documents({ publicOnly: true }).resolve(id, idFor(ME));
    expect(result).toMatchObject({ ok: false, problem: 'app_unreadable' });
    if (!result.ok) expect(result.detail).toContain('not at a public address');
    expect(standIn.requests).toHaveLength(0);
  });

  it('is fetched once at a time for an account, and a look that finds the four fetches taken waits for one', async () => {
    // Slow addresses that answer only when the test lets them.
    const held: (() => void)[] = [];
    for (let i = 0; i < 16; i += 1) {
      const path = `/slow${i}.json`;
      standIn.answers.set(path, (_req, res) => held.push(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ client_id: idOf(path), redirect_uris: [APP_REDIRECT] }))));
    }
    const asked = async (count: number) => {
      for (let i = 0; i < 200 && standIn.requests.length < count; i += 1) await new Promise((r) => setTimeout(r, 10));
      expect(standIn.requests).toHaveLength(count);
    };
    const docs = documents({ timeoutMs: 4_000 });
    // One account's second slow address is refused for that account alone, before anything is fetched.
    const first = docs.resolve(idOf('/slow0.json'), idFor('mallory'));
    const second = await docs.resolve(idOf('/slow1.json'), idFor('mallory'));
    expect(second).toMatchObject({ ok: false, problem: 'app_unreadable' });
    if (!second.ok) expect(second.detail).toContain('another app of yours');
    // Another account's look at the same address shares the fetch.
    const shared = docs.resolve(idOf('/slow0.json'), idFor('bob'));
    const others = [1, 2, 3].map((i) => docs.resolve(idOf(`/slow${i}.json`), idFor(`other${i}`)));
    await asked(4);
    // The four are taken: an honest look waits instead of failing, and is fetched once one ends.
    serve({ client_id: idOf(), redirect_uris: [APP_REDIRECT] });
    let mine: Awaited<ReturnType<ClientDocuments['resolve']>> | null = null;
    const waiting = docs.resolve(idOf(), idFor(ME)).then((result) => (mine = result));
    // Seven more accounts wait with it; the ninth that would wait is refused at once.
    const queued = [4, 5, 6, 7, 8, 9, 10].map((i) => docs.resolve(idOf(`/slow${i}.json`), idFor(`other${i}`)));
    const beyond = await docs.resolve(idOf('/slow11.json'), idFor('other11'));
    expect(beyond).toMatchObject({ ok: false, problem: 'app_unreadable' });
    if (!beyond.ok) expect(beyond.detail).toContain('other apps are being looked up');
    await new Promise((r) => setTimeout(r, 100));
    expect(mine).toBeNull();
    expect(standIn.requests).toHaveLength(4);
    held.shift()!();
    expect(await first).toMatchObject({ ok: true });
    expect(await shared).toMatchObject({ ok: true });
    expect(await waiting).toMatchObject({ ok: true, client: { id: idOf() } });
    expect(standIn.requests.map((r) => r.path)).toContain('/client.json');
    // Mallory's first look has ended, so a look of theirs is fetched again; everything else ends too.
    const again = docs.resolve(idOf('/slow12.json'), idFor('mallory'));
    const rest = Promise.all([again, ...others, ...queued]);
    let done = false;
    void rest.finally(() => (done = true));
    for (let i = 0; i < 400 && !done; i += 1) {
      while (held.length > 0) held.shift()!();
      await new Promise((r) => setTimeout(r, 10));
    }
    for (const result of await rest) expect(result.ok).toBe(true);
    expect(standIn.requests.filter((r) => r.path === '/slow0.json')).toHaveLength(1);
  });

  it("is not on one of the hub's own hosts, also with a dot at its end or on another port", async () => {
    serve({ client_id: idOf(), redirect_uris: [APP_REDIRECT] });
    const docs = documents({ own: HOST });
    for (const id of [idOf(), `https://${HOST}./client.json`, `https://${HOST}:8443/client.json`]) {
      const result = await docs.resolve(id, idFor(ME));
      expect(result, id).toMatchObject({ ok: false, problem: 'unknown_app' });
      if (!result.ok) expect(result.detail).toContain("this server's own host");
    }
    expect(standIn.requests).toHaveLength(0);
    expect((await documents({ own: 'other.test' }).resolve(idOf(), idFor(ME))).ok).toBe(true);
  });

  it('has an address that is https, with a path, written as an address is, and nothing more', async () => {
    for (const bad of [
      'http://app.example/client.json',
      'https://app.example',
      'https://app.example/',
      'https://user@app.example/client.json',
      'https://app.example/client.json?x=1',
      'https://app.example/client.json#x',
      'https://app.example/a/../client.json',
      'https://app.example/a/%2e%2e/client.json',
      'https://app.example/./client.json',
      'https://APP.example/client.json',
      'https://app.example:443/client.json',
      `https://app.example/${'x'.repeat(300)}`,
      'not an address',
    ]) {
      expect(metadataAddressProblem(bad), bad).not.toBeNull();
      expect(await documents().resolve(bad, idFor(ME)), bad).toMatchObject({ ok: false, problem: 'unknown_app' });
    }
    for (const good of ['https://claude.ai/oauth/claude-client-metadata', 'https://chatgpt.com/oauth/client.json', 'https://app.example:8443/a/b.json']) expect(metadataAddressProblem(good), good).toBeNull();
    expect(standIn.requests).toHaveLength(0);
  });
});

describe('a registered app', () => {
  it('is known by its id alone', async () => {
    const made = store.register({ name: 'App', redirectUris: [APP_REDIRECT], authMethod: 'none' });
    if (made === 'full') throw new Error('full');
    expect(await documents().resolve(made.client.id, idFor(ME))).toEqual({ ok: true, client: made.client });
    for (const id of ['mc_AAAAAAAAAAAAAAAAAAAAAA', 'mc_short', '', 'anything']) expect(await documents().resolve(id, idFor(ME)), id).toMatchObject({ ok: false, problem: 'unknown_app' });
  });
});

describe('the return address', () => {
  const client = (redirectUris: string[]): OauthClient => ({ id: 'mc_x', kind: 'registered', name: 'App', redirectUris, authMethod: 'none', fetchedAt: null });

  it('is one the app named, exactly; on this machine with any port; left out only when there is one', () => {
    const docs = documents({ hosts: 'claude.ai,loopback' });
    expect(docs.returnAddress(client([APP_REDIRECT]), APP_REDIRECT)).toEqual({ ok: true, uri: APP_REDIRECT, host: 'claude.ai', loopback: false });
    expect(docs.returnAddress(client([APP_REDIRECT]), null)).toEqual({ ok: true, uri: APP_REDIRECT, host: 'claude.ai', loopback: false });
    expect(docs.returnAddress(client([APP_REDIRECT, `${APP_REDIRECT}2`]), null).ok).toBe(false);
    for (const asked of [`${APP_REDIRECT}/`, 'https://CLAUDE.ai/api/mcp/auth_callback', `${APP_REDIRECT}?x=1`, `${APP_REDIRECT}#x`]) expect(docs.returnAddress(client([APP_REDIRECT]), asked).ok, asked).toBe(false);
    const loop = client(['http://127.0.0.1/callback']);
    expect(docs.returnAddress(loop, 'http://127.0.0.1:53111/callback')).toEqual({ ok: true, uri: 'http://127.0.0.1:53111/callback', host: '127.0.0.1:53111', loopback: true });
    expect(docs.returnAddress(loop, 'http://127.0.0.1:53111/other').ok).toBe(false);
    expect(docs.returnAddress(loop, 'https://127.0.0.1:53111/callback').ok).toBe(false);
    expect(docs.returnAddress(loop, 'http://localhost:53111/callback').ok).toBe(false);
    // Without `loopback` in the list, none of this machine's addresses.
    expect(documents().returnAddress(loop, 'http://127.0.0.1:53111/callback').ok).toBe(false);
  });

  it('is on a host allowed now, and a refused host is logged by its host alone', () => {
    const docs = documents({ hosts: 'chatgpt.com' });
    expect(docs.returnAddress(client([APP_REDIRECT]), APP_REDIRECT)).toMatchObject({ ok: false });
    expect(log).toEqual(['oauth.redirect-host-refused host=claude.ai']);
    expect(documents({ hosts: '*' }).returnAddress(client(['https://grok.example/cb']), 'https://grok.example/cb').ok).toBe(true);
  });
});

describe('a registration', () => {
  it('is read as RFC 7591 says, with the defaults it names', () => {
    const docs = documents();
    expect(docs.registration({ redirect_uris: [APP_REDIRECT], client_name: 'Gemini', scope: 'x', jwks_uri: 'https://evil.example' })).toEqual({
      ok: true,
      registration: { name: 'Gemini', redirectUris: [APP_REDIRECT], authMethod: 'client_secret_basic', grantTypes: ['authorization_code', 'refresh_token'] },
    });
    expect(docs.registration({ redirect_uris: [APP_REDIRECT, APP_REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] })).toEqual({
      ok: true,
      registration: { name: 'claude.ai', redirectUris: [APP_REDIRECT], authMethod: 'none', grantTypes: ['authorization_code'] },
    });
    expect(docs.registration(null)).toMatchObject({ ok: false, error: 'invalid_client_metadata' });
  });

  it('drops grant and response types it does not know, and refuses one without the code flow', () => {
    const docs = documents();
    expect(docs.registration({ redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token', 'x'], response_types: ['code', 'token'] })).toMatchObject({
      ok: true,
      registration: { grantTypes: ['authorization_code', 'refresh_token'] },
    });
    expect(docs.registration({ redirect_uris: [APP_REDIRECT], grant_types: ['client_credentials'] })).toMatchObject({ ok: false, error: 'invalid_client_metadata' });
    expect(docs.registration({ redirect_uris: [APP_REDIRECT], response_types: ['token', 'id_token'] })).toMatchObject({ ok: false, error: 'invalid_client_metadata' });
  });

  it('cleans an app\'s name to one line of at most 80 characters', () => {
    expect(cleanAppName('  My\tApp \u200b\r\n v2  ', 'x')).toBe('My App v2');
    expect(cleanAppName('\u202e\u2066', 'fallback')).toBe('fallback');
    expect(cleanAppName(42, 'fallback')).toBe('fallback');
    expect(Array.from(cleanAppName('😀'.repeat(100), 'x'))).toHaveLength(80);
  });
});
