// A tile shared with somebody on another Tilee server, with two servers that talk to each other over HTTPS:
// what a server says of itself, the two steps in which the owner confirms, and the offer, which changes
// nothing until it is taken. The tile on the other board is in other-servers-tiles.test.ts, a server that
// misbehaves in other-servers-rogue.test.ts, and how servers prove who they are in crates/servers/tests.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { publish, startServers, type Servers } from '../support/servers-world.ts';
import { BUDGET, PLANS, TwoServers } from '../support/two-servers.ts';
import type { NoticesResponse } from '../support/types.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

let two: TwoServers;
const start = async (options?: Parameters<typeof TwoServers.start>[0]) => (two = await TwoServers.start(options));

describe('with somebody on another server', () => {
  beforeEach(() => start());
  afterEach(() => two.close());

  it('a tile is shared once its owner confirmed what they were shown', async () => {
    const { status, body } = await two.propose({ person: ` @Mira@${two.servers.name('mira').toUpperCase()} ` });
    expect(status).toBe(201);
    expect(body).toMatchObject({ widget: 'budget', title: { title: 'Budget', de: { title: 'Haushalt' } }, person: two.at('mira'), server: two.servers.name('mira'), standing: 'unproven' });
    // The other server was asked who it is, and told nothing.
    expect([two.servers.requests.map(({ path }) => path), await two.given()]).toEqual([['/.well-known/tilee-server'], []]);

    const confirmed = await two.confirm(body.code);
    expect(confirmed.status).toBe(201);
    expect(confirmed.body).toMatchObject({ widget: 'budget', person: two.at('mira'), state: 'offered', name: null, onItsWay: true });
    expect(codeOf(await two.confirm(body.code))).toBe('confirm_late');
    await two.said();
  });

  it('only what they were shown is shared, and only by them', async () => {
    const { code } = (await two.propose()).body;
    expect(codeOf(await two.confirm(code, 'ben'))).toBe('confirm_late');
    // The tile has another title now.
    await publish(two.tilee, 'andi', { budget: { ...BUDGET, manifest: { ...BUDGET.manifest, title: 'Salaries' } }, plans: PLANS });
    expect([codeOf(await two.confirm(code)), await two.given()]).toEqual(['confirm_changed', []]);
  });

  it('no tile is that is not there or stays here, and nobody has one who is not on another server', async () => {
    const refused = async (body: { widget?: string; person?: string }) => codeOf(await two.propose(body));
    expect(await refused({ widget: 'nothing' })).toBe('not_published');
    for (const person of ['ben', two.at('ben', 'tilee'), 'not an address']) expect(await refused({ person }), person).toBe('no_address');
    expect(await refused({ person: 'mira@nobody.test' })).toBe('server_unknown');
    two.servers.at('mira', () => new Response('<html>parked</html>'));
    expect(await refused({})).toBe('server_unknown');
    await publish(two.tilee, 'andi', { budget: BUDGET, web: { manifest: { version: 1, title: 'Web', kind: 'embed', embed: { url: 'https://example.org/' } }, html: '' } });
    expect(await refused({ widget: 'web' })).toBe('stays_here');
  });

  it('only a person’s session shares, sees and ends it, and no workspace', async () => {
    for (const [method, path] of [['GET', ''], ['POST', '/given'], ['POST', '/given/confirm'], ['DELETE', `/given/${'A'.repeat(22)}`]] as const) {
      const body = method === 'POST' ? {} : undefined;
      const answers = [await two.tilee.api(method, `/api/other-servers${path}`, { token: 'andi', body }), await two.tilee.api(method, `/api/other-servers${path}`, { body })];
      expect(answers.map(({ status }) => status), `${method} ${path}`).toEqual([403, 401]);
    }
  });

  it('whether anybody has a handle there is not told', async () => {
    const { code } = (await two.propose({ person: two.at('nobody') })).body;
    expect((await two.confirm(code)).status).toBe(201);
    await two.said();
    expect(await two.given()).toMatchObject([{ state: 'offered', person: two.at('nobody'), name: null }]);
  });

  it('an offer waits for an answer, tells them of itself and changes nothing', async () => {
    const share = await two.offer();
    expect(share).toMatchObject({ title: { title: 'Budget' }, owner: { handle: two.at('andi', 'tilee'), name: 'Andi' }, server: { name: two.servers.name('tilee'), standing: 'unproven' }, state: 'offered' });
    const { notices } = (await two.mira.api<NoticesResponse>('GET', '/api/notices', { as: 'mira' })).body;
    expect(notices.filter(({ kind }) => kind === 'tile-offer')).toMatchObject([{ group: 'waiting', offer: { share: share.share } }]);
    expect((await two.mira.api('GET', '/api/shared', { as: 'mira' })).body.widgets).toEqual([]);
    // Written on the board, it is not shown either, and nothing of it was fetched.
    await two.places('budget');
    expect([(await two.board()).widgets, two.servers.requests.some(({ body }) => body.includes('"read"'))]).toEqual([{}, false]);
    // It is Mira's alone.
    expect([await two.received('noah'), (await two.accept(share, 'noah')).status]).toEqual([[], 404]);
  });

  it('an offer can be declined, which its owner sees, or taken back before it is answered, by its owner', async () => {
    const declined = await two.offer();
    expect((await two.leave(declined)).status).toBe(200);
    expect([await two.ended('given', declined.share), (await two.accept(declined)).status]).toEqual([expect.objectContaining({ why: 'declined' }), 404]);
    const back = await two.offer('plans');
    expect([(await two.stop(back, 'ben')).status, (await two.stop(back)).status]).toEqual([404, 200]);
    expect([await two.ended('received', back.share), (await two.accept(back)).status]).toEqual([expect.objectContaining({ why: 'stopped' }), 404]);
  });
});

describe('a server', () => {
  let servers: Servers | null = null;
  afterEach(async () => {
    await servers?.close();
    servers = null;
    await closeWorlds();
  });

  it('says of its build which release and which image it is, when it was started from one that was published, and nothing else', async () => {
    const image = `sha256:${'a'.repeat(64)}`;
    const official = { BUILD_RELEASE: 'v0.6.0', BUILD_SOURCE: 'https://github.com/andretheile/tilee', HUB_IMAGE: `ghcr.io/andretheile/tilee-hub@${image}` };
    servers = await startServers(['said']);
    const { hub, name, ask } = servers;
    const says = async (env: Record<string, string>) => {
      const world = await hub('said', { env });
      const { build } = JSON.parse((await ask(`https://${name('said')}/.well-known/tilee-server`)).text);
      await world.close();
      return build;
    };
    expect(await says(official)).toEqual({ release: 'v0.6.0', image });
    expect(await says({ ...official, BUILD_RELEASE: 'v0.7.0-rc.1' })).toEqual({ release: 'v0.7.0-rc.1', image });
    // It cannot tell when it was built here, is no release, or is an image of another name.
    for (const env of [{}, ...Object.keys(official).map((setting) => ({ ...official, [setting]: '' })), ...['mallory/tilee-hub', 'andretheile/tilee-workspace'].map((other) => ({ ...official, HUB_IMAGE: `ghcr.io/${other}@${image}` }))]) {
      expect(await says(env), JSON.stringify(env)).toBeNull();
    }
    for (const env of [{ BUILD_SOURCE: 'https://git.example.org/ann/tilee' }, { ...official, BUILD_SOURCE: 'https://github.com/ann/tilee' }]) expect(await says(env)).toBe('changed');
  });

  it('that was changed takes no part, and says so to its own people and to those of another', async () => {
    await start({ more: ['changed'] });
    ({ servers } = two);
    const changed = await servers.hub('changed', { env: { BUILD_SOURCE: 'https://git.example.org/ann/tilee' } });
    await changed.addUser('eva', 'Eva');
    await publish(changed, 'eva', { budget: BUDGET });
    const refused = await changed.api('POST', '/api/other-servers/given', { as: 'eva', body: { widget: 'budget', person: two.at('mira') } });
    expect([refused.status, codeOf(refused), servers.requests]).toEqual([403, 'own_build_changed', []]);
    const from = await two.propose({ person: two.at('eva', 'changed') });
    expect([from.status, codeOf(from)]).toEqual([403, 'server_changed']);
  });

  it('that takes no part has none of the addresses, and is none to the others', async () => {
    await start();
    ({ servers } = two);
    const alone = await servers.hub('mira', { env: { SERVERS: 'off' } });
    await alone.addUser('zoe');
    expect(codeOf(await two.propose())).toBe('server_unknown');
    expect((await alone.api('POST', '/api/servers/inbox', { body: {} })).status).toBe(401);
    expect((await alone.api('GET', '/api/other-servers', { as: 'zoe' })).status).toBe(404);
    expect((await alone.api('GET', '/api/me', { as: 'zoe' })).body.otherServers).toBeUndefined();
  });

  it('takes part only when it is told to, and does not start without an address that others can check', async () => {
    const world = await createWorld({ env: { PUBLIC_ORIGIN: 'https://board.example.org' } });
    await world.addUser('alice');
    expect((await world.api('GET', '/api/other-servers', { as: 'alice' })).status).toBe(404);
    for (const PUBLIC_ORIGIN of ['http://board.example.org', 'http://localhost:4400', 'https://192.0.2.7', 'https://[2001:db8::1]:8443']) {
      await expect(createWorld({ env: { SERVERS: 'on', PUBLIC_ORIGIN } }), PUBLIC_ORIGIN).rejects.toThrow(/SERVERS=on needs .*PUBLIC_ORIGIN/);
    }
    await expect(createWorld({ env: { SERVERS: 'maybe' } })).rejects.toThrow(/SERVERS must be/);
    const [setting, value] = ['HUB_IMAGE', 'ghcr.io/andretheile/tilee-hub:0.6.0'];
    for (const env of [{ BUILD_RELEASE: 'latest' }, { [setting]: value }, { [setting]: `${value.split(':')[0]}@sha256:aaaa` }]) await expect(createWorld({ env }), JSON.stringify(env)).rejects.toThrow(new RegExp(Object.keys(env)[0]!));
  });
});
