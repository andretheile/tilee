// A server that misbehaves, against a hub: played by server-by-hand.ts, which was written from
// docs/between-servers.md and not from the hub. That an honest one written so is understood comes first;
// then what a dishonest one gets, which is what was shared with its people and nothing else.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runServersCommand } from '../src/admin-commands.ts';
import type { BoardResponse, GivenAway, OtherServersResponse, ShareProposal, TakenIn } from '../src/shared/types.ts';
import { removeTempDirs, waitFor } from './helpers.ts';
import { makeKey, randomId, ServerByHand } from './server-by-hand.ts';
import { publish, startServers, type Servers } from './servers-world.ts';
import type { World } from './world.ts';

const PAGE = '<!doctype html><p>salaries</p>';
const EVE = { id: '1', handle: 'eve', name: 'Eve' };

let servers: Servers;
let tilee: World;
let evil: ServerByHand;
let to: string;

beforeEach(async () => {
  servers = await startServers(['tilee', 'evil', 'mira']);
  tilee = await servers.hub('tilee');
  tilee.addUser('andi', 'Andi');
  to = servers.name('tilee');
  evil = new ServerByHand(servers.name('evil'), servers.net);
  servers.at('evil', evil.stands);
  await publish(tilee, 'andi', { budget: { manifest: { version: 1, title: 'Budget' }, html: '<p>budget' }, salaries: { manifest: { version: 1, title: 'Salaries' }, html: PAGE } });
});
afterEach(() => servers.close());
afterAll(removeTempDirs);

const all = async () => (await tilee.api<OtherServersResponse>('GET', '/api/other-servers', { as: 'andi' })).body;
const board = async () => (await tilee.api<BoardResponse>('GET', '/api/board', { as: 'andi' })).body;

/** Andi shares a tile with Eve there. Gives back the share's id, as her server heard it. */
async function share(widget = 'budget'): Promise<string> {
  const proposal = await tilee.api<ShareProposal>('POST', '/api/other-servers/given', { as: 'andi', body: { widget, person: `eve@${evil.name}` } });
  const confirmed = await tilee.api<GivenAway>('POST', '/api/other-servers/given/confirm', { as: 'andi', body: { code: proposal.body.code } });
  expect(confirmed.status, confirmed.text).toBe(201);
  await waitFor(() => evil.heard.find((say) => say.say === 'offer' && say.share === confirmed.body.share));
  return confirmed.body.share;
}

/** Eve offers Andi a tile, who takes it and has it on the board. */
async function take(tile: { manifest: unknown; html?: string; data?: unknown; title?: string }): Promise<string> {
  const share = randomId();
  evil.answers = (say) =>
    say.say === 'read'
      ? { body: { from: EVE, manifest: tile.manifest, page: { version: randomId(), html: tile.html ?? '<p>hello' }, data: { version: randomId(), at: new Date().toISOString(), value: tile.data ?? null } } }
      : { body: {} };
  expect(await evil.say(to, { say: 'offer', share, to: 'andi', from: EVE, tile: { name: 'gift', title: tile.title ?? 'Gift' }, may: 'look' })).toEqual({ status: 200, body: {} });
  expect((await tilee.api('POST', `/api/other-servers/received/${evil.name}/${share}/accept`, { as: 'andi' })).status).toBe(200);
  await waitFor(() => evil.heard.find((say) => say.say === 'read'));
  await publish(tilee, 'andi', {}, [`@eve@${evil.name}/gift`]);
  return share;
}
const gift = () => `@eve@${evil.name}/gift`;

describe('a server written from the page', () => {
  it('is understood in both directions', async () => {
    const id = await share();
    expect(await evil.say(to, { say: 'accept', share: id, person: EVE })).toEqual({ status: 200, body: {} });
    const read = await evil.say(to, { say: 'read', share: id, have: {} });
    expect(read).toMatchObject({ status: 200, body: { from: { handle: 'andi', name: 'Andi' }, manifest: { title: 'Budget' }, page: { html: '<p>budget' }, data: { at: null, value: null } } });
    // With the versions it holds, it gets neither again.
    expect((await evil.say(to, { say: 'read', share: id, have: { page: read.body.page.version, data: read.body.data.version } })).body).not.toHaveProperty('page');
    await take({ manifest: { version: 1, title: 'Gift' }, data: { n: 1 } });
    await waitFor(async () => (await board()).widgets[gift()]);
    expect((await tilee.api('GET', `/api/shared/eve@${evil.name}/gift/data`, { as: 'andi' })).body).toMatchObject({ data: { n: 1 } });
  });
});

describe('a server that misbehaves', () => {
  it('gets nothing that was not shared with its people', async () => {
    const id = await share('budget');
    // Not before Eve took it, not what another share is, and nothing once it was taken back.
    expect(await evil.say(to, { say: 'read', share: id, have: {} })).toEqual({ status: 404, body: { refused: 'gone' } });
    expect((await evil.say(to, { say: 'accept', share: id, person: { ...EVE, handle: 'mallory' } })).status).toBe(404);
    expect((await evil.say(to, { say: 'read', share: randomId(), have: {} })).status).toBe(404);
    await evil.say(to, { say: 'accept', share: id, person: EVE });
    expect((await evil.say(to, { say: 'read', share: id, have: {} })).status).toBe(200);
    await tilee.api('DELETE', `/api/other-servers/given/${id}`, { as: 'andi' });
    expect(await evil.say(to, { say: 'read', share: id, have: {} })).toEqual({ status: 404, body: { refused: 'gone' } });
    expect((await evil.say(to, { say: 'accept', share: id, person: EVE })).status).toBe(404);
  });

  it('cannot speak for another server, nor say again what that one said', async () => {
    const mira = new ServerByHand(servers.name('mira'), servers.net);
    servers.at('mira', mira.stands);
    const id = await share();
    // In Mira's name, with a key that is not hers.
    expect(await evil.post(to, evil.message(to, { say: 'offer', share: randomId(), to: 'andi', from: EVE, tile: { name: 'gift', title: 'Gift' }, may: 'look' }, { from: mira.name }))).toEqual({ status: 401, body: { refused: 'not_signed' } });
    // Mira's own message, caught on its way and sent on.
    const offer = mira.message(to, { say: 'offer', share: randomId(), to: 'andi', from: { ...EVE, handle: 'mira', name: 'Mira' }, tile: { name: 'plans', title: 'Plans' }, may: 'look' });
    expect((await mira.post(to, offer)).status).toBe(200);
    expect((await evil.post(to, offer)).status).toBe(401);
    // One that was meant for somebody else, one from yesterday, and one that was changed.
    expect((await evil.post(to, mira.message(evil.name, { say: 'end', share: id, why: 'left' }))).status).toBe(401);
    expect((await mira.post(to, mira.message(to, { say: 'end', share: id, why: 'left' }, { created: Math.floor(Date.now() / 1000) - 86_400 }))).status).toBe(401);
    const changed = mira.message(to, { say: 'end', share: id, why: 'left' });
    expect((await mira.post(to, { ...changed, body: changed.body.replace('left', 'stopped') })).status).toBe(401);
    // Another server's word about a share it has no part in changes nothing.
    expect((await mira.say(to, { say: 'end', share: id, why: 'left' })).status).toBe(200);
    expect((await all()).given).toMatchObject([{ share: id, state: 'offered' }]);
    expect((await all()).received).toHaveLength(1);
  });

  it('puts nothing on a board that is no tile with a page of its own', async () => {
    for (const manifest of [
      { version: 1, title: 'Gift', kind: 'embed', embed: { url: 'https://evil.example/' } },
      { version: 1, title: 'Gift', kind: 'site', site: 'home' },
      { version: 1, title: 'Gift', kind: 'memory' },
      { version: 1 },
      [],
      'gift',
    ]) {
      const id = await take({ manifest });
      const { widgets, ended } = await board();
      expect(widgets, JSON.stringify(manifest)).toEqual({});
      expect(ended?.[gift()]).toMatchObject({ waits: true, owner: { handle: `eve@${evil.name}` } });
      await tilee.api('DELETE', `/api/other-servers/received/${evil.name}/${id}`, { as: 'andi' });
      evil.heard.length = 0;
    }
  });

  it('passes on only what a viewer may see of a manifest', async () => {
    await take({ manifest: { version: 1, title: 'Gift', refresh: { command: './x', every: '1m' }, queries: { q: { sql: 'select 1' } }, jobs: { j: { command: './x' } }, connect: 'bank', people: true } });
    const tile = await waitFor(async () => (await board()).widgets[gift()]);
    expect(Object.keys(tile.manifest).sort()).toEqual(['dataVersion', 'size', 'title', 'version']);
    expect(tile).not.toHaveProperty('people');
  });

  it('is named by its own address, whatever its people call themselves', async () => {
    await evil.say(to, { say: 'offer', share: randomId(), to: 'andi', from: { id: 'x', handle: 'andi', name: `Andi\u202e@${to}\n` }, tile: { name: 'salaries', title: 'Salaries \u200b\u2066' }, may: 'look' });
    const [offer] = (await all()).received;
    expect(offer).toMatchObject({ owner: { handle: `andi@${evil.name}`, name: `Andi@${to}` }, title: { title: 'Salaries' }, ref: `@andi@${evil.name}/salaries` } satisfies Partial<TakenIn>);
    // Its own salaries stay Andi's, and that tile stays the other one's.
    await publish(tilee, 'andi', { salaries: { manifest: { version: 1, title: 'Salaries' }, html: PAGE } }, ['salaries', `@andi@${evil.name}/salaries`]);
    expect(Object.keys((await board()).widgets)).toEqual(['salaries']);
  });

  it('does not take a tile away with an answer that is not signed, or by being somebody else now', async () => {
    const id = await take({ manifest: { version: 1, title: 'Gift' } });
    await waitFor(async () => (await board()).widgets[gift()]);
    // Another server has the address now, with a key of its own.
    evil.key = makeKey();
    expect((await evil.say(to, { say: 'end', share: id, why: 'stopped' })).status).toBe(401);
    servers.at('evil', () => new Response('{"refused":"gone"}', { status: 404 }));
    await board();
    expect((await board()).widgets[gift()]).toBeDefined();
    expect((await all()).received).toMatchObject([{ share: id, state: 'accepted' }]);
  });

  it('gets no further than its bounds with what is too large', async () => {
    const huge = 'x'.repeat(6 * 1024 * 1024);
    await take({ manifest: { version: 1, title: 'Gift' }, html: huge });
    expect((await board()).ended?.[gift()]).toMatchObject({ waits: true });
    const long = await evil.say(to, { say: 'offer', share: randomId(), to: 'andi', from: EVE, tile: { name: 'gift', title: 'x'.repeat(70 * 1024) }, may: 'look' });
    expect(long).toMatchObject({ status: 413, body: { error: { code: 'too_large' } } });
    expect((await tilee.api('GET', '/api/health')).status).toBe(200);
  });

  it('can offer only so much', async () => {
    const offer = () => evil.say(to, { say: 'offer', share: randomId(), to: 'andi', from: EVE, tile: { name: 'gift', title: 'Gift' }, may: 'look' });
    const said = [];
    for (let i = 0; i < 25; i++) said.push(await offer());
    expect(said.filter((answer) => answer.status === 200)).toHaveLength(20);
    expect(said.at(-1)).toEqual({ status: 429, body: { refused: 'slow_down' } });
    expect((await all()).received).toHaveLength(3);
  });

  it('takes no part once it says that it was changed, or an administrator shut it out', async () => {
    evil.build = 'changed';
    const refused = await tilee.api('POST', '/api/other-servers/given', { as: 'andi', body: { widget: 'budget', person: `eve@${evil.name}` } });
    expect(refused).toMatchObject({ status: 403, body: { error: { code: 'server_changed' } } });
    expect(await evil.say(to, { say: 'offer', share: randomId(), to: 'andi', from: EVE, tile: { name: 'gift', title: 'Gift' }, may: 'look' })).toEqual({ status: 403, body: { refused: 'not_welcome' } });
    expect((await all()).received).toEqual([]);
  });

  it('is shut out and let in again by an administrator, who sees which servers there are', async () => {
    const id = await share();
    await evil.say(to, { say: 'accept', share: id, person: EVE });
    const admin = async (...args: string[]) => {
      const out: string[] = [];
      const code = await runServersCommand(args, tilee.hub.config, { out: (line) => out.push(line), err: (line) => out.push(line) });
      return { code, text: out.join('\n') };
    };
    // The id of its own key is the one that the servers it speaks to know it by.
    const own = /^This server is (\S+), its key ([\w-]{22})\.\n/.exec((await admin()).text);
    expect(own?.slice(1)).toEqual([to, await evil.keyOf(to)]);
    expect(await admin()).toMatchObject({ code: 0, text: expect.stringMatching(new RegExp(`\n${evil.name} +unproven  1 share  key ${evil.key.id}  met `)) });
    expect((await admin('block', evil.name)).code).toBe(0);
    expect((await evil.say(to, { say: 'read', share: id, have: {} })).body).toEqual({ refused: 'not_welcome' });
    expect((await all()).given).toMatchObject([{ state: 'ended', why: 'blocked' }]);
    expect((await admin('list')).text).toContain('shut out');
    expect((await admin('unblock', evil.name)).text).toContain('may take part again');
    expect((await admin('trust', evil.name)).code).toBe(1);
    expect((await admin('trust')).code).toBe(2);
    expect((await admin('block', 'not a name')).code).toBe(2);
    const key = await admin('new-key');
    expect(key.text).toMatch(/^[A-Za-z0-9_-]{22}\n/);
  });
});
