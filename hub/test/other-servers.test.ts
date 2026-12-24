// A tile shared with somebody on another Tilee server, with two hubs that talk to each other over https:
// the two steps in which the owner confirms, the offer that changes nothing until it is taken, the tile
// on the other person's board with its page and data, what changes arriving there, and every way it ends.
// How servers prove who they are and what they refuse is tested with the Rust part
// (crates/servers/tests/two_servers.rs); a server that misbehaves is in other-servers-rogue.test.ts.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { seedHubBoard } from '../src/hub-board.ts';
import type { BoardResponse, DataResponse, GivenAway, NoticesResponse, OtherServersResponse, ShareProposal, SharedResponse, TakenIn } from '../src/shared/types.ts';
import { idFor, removeTempDirs, waitFor } from './helpers.ts';
import { publish, startServers, type Servers } from './servers-world.ts';
import type { World } from './world.ts';

const BUDGET = { manifest: { version: 1, title: 'Budget', de: { title: 'Haushalt' }, description: 'What is left this month', size: { w: 4, h: 3 }, refresh: { command: './secret.mjs', every: '15m' } }, html: '<!doctype html><p>budget v1</p>' };
const PLANS = { manifest: { version: 1, title: 'Plans', size: { w: 4, h: 3 } }, html: '<!doctype html><p>plans</p>' };

let servers: Servers;
let tilee: World;
let mira: World;

beforeEach(async () => {
  servers = await startServers(['tilee', 'mira', 'changed']);
  tilee = await servers.hub('tilee');
  mira = await servers.hub('mira');
  tilee.addUser('andi', 'Andi');
  tilee.addUser('ben', 'Ben');
  mira.addUser('mira', 'Mira');
  mira.addUser('noah', 'Noah');
  await publish(tilee, 'andi', { budget: BUDGET, plans: PLANS });
  await tilee.api('PUT', '/api/data/budget', { as: 'andi', body: { left: 240 } });
});
afterEach(() => servers.close());
afterAll(removeTempDirs);

const person = (handle: string) => `${handle}@${servers.name('mira')}`;
const andi = () => `andi@${servers.name('tilee')}`;
const ref = (widget = 'budget') => `@${andi()}/${widget}`;

const given = async (as = 'andi') => (await tilee.api<OtherServersResponse>('GET', '/api/other-servers', { as })).body.given;
const received = async (as = 'mira') => (await mira.api<OtherServersResponse>('GET', '/api/other-servers', { as })).body.received;
const propose = (body: { widget?: string; person?: string } = {}, as = 'andi') => tilee.api<ShareProposal>('POST', '/api/other-servers/given', { as, body: { widget: 'budget', person: person('mira'), ...body } });
const confirm = (code: string, as = 'andi') => tilee.api<GivenAway>('POST', '/api/other-servers/given/confirm', { as, body: { code } });
const board = async (as = 'mira') => (await mira.api<BoardResponse>('GET', '/api/board', { as })).body;

/** Both steps, and the offer has arrived. */
async function offer(widget = 'budget', to = 'mira'): Promise<TakenIn> {
  const { body } = await propose({ widget, person: person(to) });
  expect((await confirm(body.code)).status).toBe(201);
  return waitFor(async () => (await received(to)).find((share) => share.ref === ref(widget) && share.state === 'offered'));
}
const answer = (share: TakenIn, as = 'mira') => mira.api<TakenIn>('POST', `/api/other-servers/received/${share.server.name}/${share.share}/accept`, { as });

/** The tile is taken, on Mira's board, and its first copy is there. */
async function taken(widget = 'budget'): Promise<TakenIn> {
  const share = await offer(widget);
  expect((await answer(share)).status).toBe(200);
  await publish(mira, 'mira', {}, [ref(widget)]);
  await waitFor(async () => (await board()).widgets[ref(widget)]);
  return share;
}

describe('sharing with somebody on another server', () => {
  it('says what would be shared, and shares it once it is confirmed', async () => {
    const { status, body } = await propose({ person: ` @Mira@${servers.name('mira').toUpperCase()} ` });
    expect(status).toBe(201);
    expect(body).toMatchObject({ widget: 'budget', title: { title: 'Budget', de: { title: 'Haushalt' } }, person: person('mira'), server: servers.name('mira'), standing: 'unproven' });
    // Nothing is said to the other server but the question who it is.
    expect(servers.requests.map((r) => r.path)).toEqual(['/.well-known/tilee-server']);
    expect(await given()).toEqual([]);

    const confirmed = await confirm(body.code);
    expect(confirmed.status).toBe(201);
    expect(confirmed.body).toMatchObject({ widget: 'budget', person: person('mira'), state: 'offered', name: null, onItsWay: true });
    // The code is used up.
    expect((await confirm(body.code)).body).toMatchObject({ error: { code: 'confirm_late' } });
    await waitFor(async () => (await given())[0]?.onItsWay === false || undefined);
  });

  it('takes only what was shown, in the session it was shown in', async () => {
    const { body } = await propose();
    expect((await confirm(body.code, 'ben')).body).toMatchObject({ error: { code: 'confirm_late' } });
    // Its title is another one now.
    await publish(tilee, 'andi', { budget: { ...BUDGET, manifest: { ...BUDGET.manifest, title: 'Salaries' } }, plans: PLANS });
    expect((await confirm(body.code)).body).toMatchObject({ error: { code: 'confirm_changed' } });
    expect(await given()).toEqual([]);
  });

  it('refuses what cannot be shared, or with whom', async () => {
    const code = async (body: { widget?: string; person?: string }) => ((await propose(body)).body as unknown as { error: { code: string } }).error.code;
    expect(await code({ widget: 'nothing' })).toBe('not_published');
    expect(await code({ person: 'ben' })).toBe('no_address');
    expect(await code({ person: `ben@${servers.name('tilee')}` })).toBe('no_address');
    expect(await code({ person: 'not an address' })).toBe('no_address');
    expect(await code({ person: 'mira@nobody.test' })).toBe('server_unknown');
    servers.at('mira', () => new Response('<html>parked</html>'));
    expect(await code({})).toBe('server_unknown');
    await publish(tilee, 'andi', { budget: BUDGET, web: { manifest: { version: 1, title: 'Web', kind: 'embed', embed: { url: 'https://example.org/' } }, html: '' } });
    expect(await code({ widget: 'web' })).toBe('stays_here');
  });

  it('is for a person with a session alone', async () => {
    for (const [method, path] of [['GET', ''], ['POST', '/given'], ['POST', '/given/confirm'], ['DELETE', `/given/${'A'.repeat(22)}`]] as const) {
      expect((await tilee.api(method, `/api/other-servers${path}`, { token: 'andi', body: method === 'POST' ? {} : undefined })).status, path).toBe(403);
      expect((await tilee.api(method, `/api/other-servers${path}`, { body: method === 'POST' ? {} : undefined })).status, path).toBe(401);
    }
  });

  it('does not tell whether anybody has a handle there', async () => {
    const { body } = await propose({ person: person('nobody') });
    expect((await confirm(body.code)).status).toBe(201);
    await waitFor(async () => (await given())[0]?.onItsWay === false || undefined);
    expect((await given())[0]).toMatchObject({ state: 'offered', person: person('nobody'), name: null });
  });
});

describe('an offer', () => {
  it('waits for an answer and changes nothing on the board', async () => {
    const share = await offer();
    expect(share).toMatchObject({ title: { title: 'Budget' }, owner: { handle: andi(), name: 'Andi' }, server: { name: servers.name('tilee'), standing: 'unproven' }, state: 'offered' });
    const { body } = await mira.api<NoticesResponse>('GET', '/api/notices', { as: 'mira' });
    expect(body.notices.filter((n) => n.kind === 'tile-offer')).toMatchObject([{ group: 'waiting', offer: { share: share.share } }]);
    expect((await mira.api<SharedResponse>('GET', '/api/shared', { as: 'mira' })).body.widgets).toEqual([]);
    // Written on the board, it is still not shown, and nothing of it was fetched.
    await publish(mira, 'mira', {}, [ref()]);
    expect((await board()).widgets).toEqual({});
    expect(servers.requests.some((r) => r.body.includes('"read"'))).toBe(false);
    // It is Mira's alone.
    expect(await received('noah')).toEqual([]);
    expect((await answer(share, 'noah')).status).toBe(404);
  });

  it('can be declined, which the owner sees', async () => {
    const share = await offer();
    expect((await mira.api('DELETE', `/api/other-servers/received/${share.server.name}/${share.share}`, { as: 'mira' })).status).toBe(200);
    expect(await waitFor(async () => (await given()).find((s) => s.state === 'ended'))).toMatchObject({ why: 'declined' });
    expect((await answer(share)).status).toBe(404);
  });

  it('can be taken back before it is answered', async () => {
    const share = await offer();
    expect((await tilee.api('DELETE', `/api/other-servers/given/${share.share}`, { as: 'ben' })).status).toBe(404);
    expect((await tilee.api('DELETE', `/api/other-servers/given/${share.share}`, { as: 'andi' })).status).toBe(200);
    expect(await waitFor(async () => (await received()).find((s) => s.state === 'ended'))).toMatchObject({ why: 'stopped' });
    expect((await answer(share)).status).toBe(404);
  });
});

describe('a tile from another server', () => {
  it('stands on the board with its page and data, to look at', async () => {
    await taken();
    const tile = (await board()).widgets[ref()]!;
    expect(tile.manifest).toEqual({ version: 1, title: 'Budget', de: { title: 'Haushalt' }, description: 'What is left this month', size: { w: 4, h: 3 }, dataVersion: 1 });
    expect(tile.shared).toEqual({ owner: { handle: andi(), name: 'Andi' }, via: ['server'], access: 'view', server: { name: servers.name('tilee'), standing: 'unproven' } });
    const page = await mira.hub.widgetApp.request(tile.url, { headers: { host: new URL(mira.hub.config.widgetOrigin).host } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('budget v1');
    expect((await mira.api<DataResponse>('GET', `/api/shared/${andi()}/budget/data`, { as: 'mira' })).body).toMatchObject({ data: { left: 240 }, by: null });
    expect((await mira.api<SharedResponse>('GET', '/api/shared', { as: 'mira' })).body.widgets).toMatchObject([{ ref: ref(), access: 'view', server: { name: servers.name('tilee') } }]);
    expect(await given()).toMatchObject([{ state: 'accepted', name: 'Mira' }]);
    // Nobody changes it from there, and nobody else there sees it.
    expect((await mira.api('PUT', `/api/shared/${andi()}/budget/data`, { as: 'mira', body: { left: 0 } })).status).toBe(404);
    expect((await mira.api('GET', `/api/shared/${andi()}/budget/data`, { as: 'noah' })).status).toBe(404);
    expect((await mira.api('GET', `/api/shared/${andi()}/plans/data`, { as: 'mira' })).status).toBe(404);
  });

  it('is put on a board that the server keeps, once it is taken, and only by whoever took it', async () => {
    mira.addUser('zoe', 'Zoe');
    mira.hub.context.server!.accounts.moveWorkspace(idFor('zoe'), 'hub');
    await seedHubBoard(mira.hub.context, idFor('zoe'), 'en');
    const place = () => mira.api('PUT', '/api/layout', { as: 'zoe', body: { pinned: [{ widget: ref(), x: 0, y: 0, w: 4, h: 3 }] } });
    const share = await offer('budget', 'zoe');
    expect(await place()).toMatchObject({ status: 400, body: { error: { code: 'invalid_layout' } } });
    expect((await answer(share, 'zoe')).status).toBe(200);
    await waitFor(async () => (await place()).status === 202 || undefined);
    expect((await board('zoe')).widgets[ref()]?.manifest.title).toBe('Budget');
  });

  it('may have its lines in Today, which stay on this server, and is one of those the assistant hears of', async () => {
    const line = { widget: ref(), lines: [{ text: '240 left', until: new Date(Date.now() + 3_600_000).toISOString() }] };
    expect((await mira.api('PUT', '/api/now-lines', { as: 'mira', body: line })).status).toBe(404);
    await taken();
    expect((await mira.api('PUT', '/api/now-lines', { as: 'mira', body: line })).status).toBe(200);
    expect((await mira.api('GET', '/api/now', { as: 'mira' })).body.lines).toMatchObject([{ widget: ref(), text: '240 left' }]);
    expect((await mira.api('POST', '/api/now-lines/dismiss', { as: 'mira', body: { widget: ref(), text: '240 left' } })).status).toBe(200);
    expect((await mira.api('GET', '/api/now', { as: 'mira' })).body.lines).toMatchObject([{ widget: ref(), dismissed: true }]);
    const { widgets } = (await mira.api('GET', '/api/workspace/shared-with-me', { token: 'mira' })).body;
    expect(widgets).toMatchObject([{ ref: ref(), owner: { handle: andi(), name: 'Andi' }, name: 'budget', via: ['server'], access: 'view' }]);
    // None of it went to Andi's server.
    expect(servers.requests.some((r) => r.body.includes('240 left'))).toBe(false);
  });

  it('follows what its owner changes while somebody looks', async () => {
    await taken();
    const page = await mira.shell('mira');
    await tilee.api('PUT', '/api/data/budget', { as: 'andi', body: { left: 180 } });
    expect((await page.waitFor((e) => e.event === 'shared-data')).data).toMatchObject({ ref: ref(), data: { left: 180 }, by: null });
    const before = (await board()).widgets[ref()]!.revision;
    await publish(tilee, 'andi', { budget: { ...BUDGET, html: '<!doctype html><p>budget v2</p>' }, plans: PLANS });
    const { data } = await page.waitFor((e) => e.event === 'shared-widget');
    expect(data).toMatchObject({ ref: ref() });
    expect((data as { revision: string }).revision).not.toBe(before);
    await publish(tilee, 'andi', { budget: { ...BUDGET, manifest: { ...BUDGET.manifest, title: 'Money' } }, plans: PLANS });
    await page.waitFor((e) => e.event === 'shared');
    await waitFor(async () => (await board()).widgets[ref()]?.manifest.title === 'Money' || undefined);
  });

  it('is not fetched while nobody looks', async () => {
    await taken();
    await waitFor(() => servers.requests.every((r) => r.status !== null) || undefined);
    const reads = () => servers.requests.filter((r) => r.body.includes('"read"')).length;
    const before = reads();
    for (const left of [1, 2, 3]) await tilee.api('PUT', '/api/data/budget', { as: 'andi', body: { left } });
    await waitFor(() => servers.requests.some((r) => r.body.includes('"changed"')) || undefined);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reads()).toBe(before);
    expect(servers.requests.filter((r) => r.body.includes('"changed"'))).toHaveLength(1);
    // Looking brings it.
    await board();
    await waitFor(async () => ((await mira.api<DataResponse>('GET', `/api/shared/${andi()}/budget/data`, { as: 'mira' })).body.data as { left: number }).left === 3 || undefined);
  });

  it('goes at once when its owner stops, and the board says whose it was', async () => {
    const share = await taken();
    const { url } = (await board()).widgets[ref()]!;
    const page = await mira.shell('mira');
    expect((await tilee.api('DELETE', `/api/other-servers/given/${share.share}`, { as: 'andi' })).status).toBe(200);
    await page.waitFor((e) => e.event === 'shared');
    const now = await board();
    expect(now.widgets).toEqual({});
    expect(now.ended).toEqual({ [ref()]: { owner: { handle: andi(), name: 'Andi' }, title: { title: 'Budget', de: { title: 'Haushalt' } } } });
    expect((await mira.hub.widgetApp.request(url, { headers: { host: new URL(mira.hub.config.widgetOrigin).host } })).status).toBe(404);
    expect((await mira.api('GET', `/api/shared/${andi()}/budget/data`, { as: 'mira' })).status).toBe(404);
  });

  it('goes when it leaves the published board, and when it is given back', async () => {
    const [budget, plans] = [await taken('budget'), await offer('plans')];
    await answer(plans);
    await publish(tilee, 'andi', { plans: PLANS });
    expect(await waitFor(async () => (await received()).find((s) => s.share === budget.share && s.state === 'ended'))).toMatchObject({ why: 'stopped' });
    expect((await given()).find((s) => s.share === budget.share)).toMatchObject({ state: 'ended', why: 'tile' });
    expect((await mira.api('DELETE', `/api/other-servers/received/${plans.server.name}/${plans.share}`, { as: 'mira' })).status).toBe(200);
    expect(await waitFor(async () => (await given()).find((s) => s.share === plans.share && s.state === 'ended'))).toMatchObject({ why: 'left' });
    // Whoever gave it back is not told that somebody stopped.
    await publish(mira, 'mira', {}, [ref('plans')]);
    expect((await board()).ended ?? {}).toEqual({});
  });

  it('goes with the account of either side', async () => {
    const share = await taken();
    mira.hub.context.server!.deletions.begin(idFor('mira'), { by: 'person', pageAccounts: [] });
    expect(await waitFor(async () => (await given()).find((s) => s.share === share.share && s.state === 'ended'), 15_000)).toMatchObject({ why: 'left' });
    const second = await offer('plans', 'noah');
    await answer(second, 'noah');
    tilee.hub.context.server!.deletions.begin(idFor('andi'), { by: 'person', pageAccounts: [] });
    expect(await waitFor(async () => (await received('noah')).find((s) => s.state === 'ended'), 15_000)).toMatchObject({ why: 'stopped' });
  }, 40_000);

  it('stays as it was while the other server hears nothing, which is told as soon as that one says something', async () => {
    const [share, plans] = [await taken(), await offer('plans')];
    const off = servers.at('mira', null)!;
    expect((await tilee.api('DELETE', `/api/other-servers/given/${share.share}`, { as: 'andi' })).body).toMatchObject({ state: 'ended', onItsWay: true });
    expect((await board()).widgets[ref()]).toBeDefined();
    servers.at('mira', off);
    // It would be tried again in a while. That it says something itself shows that it is back.
    await answer(plans);
    expect(await waitFor(async () => (await received()).find((s) => s.share === share.share && s.state === 'ended'))).toMatchObject({ why: 'stopped' });
    await waitFor(async () => (await given()).every((s) => !s.onItsWay) || undefined);
  });
});

describe('SERVERS', () => {
  const read = (env: Record<string, string>) => loadConfig({ MODE: 'server', ...env }, []).servers;

  it('is off unless it is switched on, and needs an address that other servers can check', () => {
    expect([read({}), read({ SERVERS: 'off' }), loadConfig({ MODE: 'local', SERVERS: 'on' }, []).servers]).toEqual([false, false, false]);
    expect(read({ SERVERS: 'on', PUBLIC_ORIGIN: 'https://board.example.org' })).toBe(true);
    for (const origin of ['http://board.example.org', 'http://localhost:4400']) expect(() => read({ SERVERS: 'on', PUBLIC_ORIGIN: origin }), origin).toThrow(/SERVERS=on needs an https PUBLIC_ORIGIN/);
    for (const origin of ['https://192.0.2.7', 'https://[2001:db8::1]:8443']) expect(() => read({ SERVERS: 'on', PUBLIC_ORIGIN: origin }), origin).toThrow(/with a name/);
    expect(() => read({ SERVERS: 'maybe' })).toThrow(/SERVERS must be "on" or "off"/);
  });
});

describe('a server that does not take part', () => {
  it('is a changed Tilee, which tells its own people so and asks nobody', async () => {
    const changed = await servers.hub('changed', { config: { ownBuild: 'changed' } });
    changed.addUser('eva', 'Eva');
    await publish(changed, 'eva', { budget: BUDGET });
    const refused = await changed.api('POST', '/api/other-servers/given', { as: 'eva', body: { widget: 'budget', person: person('mira') } });
    expect(refused).toMatchObject({ status: 403, body: { error: { code: 'own_build_changed' } } });
    expect(servers.requests).toEqual([]);
    // Nor does anybody share with a person there, who is told why.
    expect(await propose({ person: `eva@${servers.name('changed')}` })).toMatchObject({ status: 403, body: { error: { code: 'server_changed' } } });
  });

  it('has none of the addresses', async () => {
    const alone = await servers.hub('mira', { config: { servers: false } });
    alone.addUser('zoe');
    expect((await alone.api('GET', '/.well-known/tilee-server', { headers: { host: servers.name('mira') } })).status).not.toBe(200);
    expect((await alone.api('POST', '/api/servers/inbox', { body: {} })).status).toBe(401);
    expect((await alone.api('GET', '/api/other-servers', { as: 'zoe' })).status).toBe(404);
    expect((await alone.api('GET', '/api/me', { as: 'zoe' })).body.otherServers).toBeUndefined();
    expect(((await propose()).body as unknown as { error: { code: string } }).error.code).toBe('server_unknown');
  });
});
