// A server that misbehaves, against ours: played by support/server-by-hand.ts, which was written from
// docs/between-servers.md and not from a server of ours. That an honest one written so is understood comes
// first; then what a dishonest one gets, which is what was shared with its people and nothing else.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { makeKey, randomId, ServerByHand } from '../support/server-by-hand.ts';
import { publish, startServers, type Servers } from '../support/servers-world.ts';
import type { BoardResponse, GivenAway, OtherServersResponse, ShareProposal, TakenIn } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { Answer, World } from '../support/world.ts';

const SALARIES = { manifest: { version: 1, title: 'Salaries' }, html: '<!doctype html><p>salaries</p>' };
const EVE = { id: '1', handle: 'eve', name: 'Eve' };

let servers: Servers;
let tilee: World;
let evil: ServerByHand;
/** The name of our server, for messages to it. */
let to: string;

beforeEach(async () => {
  servers = await startServers(['tilee', 'evil', 'mira']);
  tilee = await servers.hub('tilee');
  await tilee.addUser('andi', 'Andi');
  to = servers.name('tilee');
  evil = new ServerByHand(servers.name('evil'), servers.ask);
  servers.at('evil', evil.stands);
  await publish(tilee, 'andi', { budget: { manifest: { version: 1, title: 'Budget' }, html: '<p>budget' }, salaries: SALARIES });
});
afterEach(() => servers.close());

const all = async () => (await tilee.api<OtherServersResponse>('GET', '/api/other-servers', { as: 'andi' })).body;
const board = async () => (await tilee.api<BoardResponse>('GET', '/api/board', { as: 'andi' })).body;
const propose = (tile = 'budget'): Promise<Answer<ShareProposal>> => tilee.api('POST', '/api/other-servers/given', { as: 'andi', body: { widget: tile, person: `eve@${evil.name}` } });
/** Eve's tile on Andi's board. */
const gift = () => `@eve@${evil.name}/gift`;
/** The word that Eve offers Andi a tile; `more` in place of what it says. */
const offered = (more: Record<string, unknown> = {}) => ({ say: 'offer', share: randomId(), to: 'andi', from: EVE, tile: { name: 'gift', title: 'Gift' }, may: 'look', ...more });

/** Andi shares a tile with Eve there. The share's id, as her server heard it. */
async function share(): Promise<string> {
  const { code } = (await propose()).body;
  const confirmed = await tilee.api<GivenAway>('POST', '/api/other-servers/given/confirm', { as: 'andi', body: { code } });
  expect(confirmed.status, confirmed.text).toBe(201);
  await waitFor(() => evil.heard.find(({ say, share }) => say === 'offer' && share === confirmed.body.share));
  return confirmed.body.share;
}

/** Eve offers Andi a tile, who takes it and has it on the board. The share's id. */
async function take(tile: { manifest: unknown; html?: string; data?: unknown }): Promise<string> {
  const word = offered();
  evil.answers = ({ say }) =>
    say === 'read'
      ? { body: { from: EVE, manifest: tile.manifest, page: { version: randomId(), html: tile.html ?? '<p>hello' }, data: { version: randomId(), at: new Date().toISOString(), value: tile.data ?? null } } }
      : { body: {} };
  expect(await evil.say(to, word)).toEqual({ status: 200, body: {} });
  expect((await tilee.api('POST', `/api/other-servers/received/${evil.name}/${word.share}/accept`, { as: 'andi' })).status).toBe(200);
  await waitFor(() => evil.heard.find(({ say }) => say === 'read'));
  await publish(tilee, 'andi', {}, [gift()]);
  return word.share;
}

describe('a server written from the page', () => {
  it('is understood in both directions', async () => {
    const id = await share();
    expect(await evil.say(to, { say: 'accept', share: id, person: EVE })).toEqual({ status: 200, body: {} });
    const read = await evil.say(to, { say: 'read', share: id, have: {} });
    expect(read).toMatchObject({ status: 200, body: { from: { handle: 'andi', name: 'Andi' }, manifest: { title: 'Budget' }, page: { html: '<p>budget' }, data: { at: null, value: null } } });
    // What it says it has is not sent again.
    const { body } = await evil.say(to, { say: 'read', share: id, have: { page: read.body.page.version, data: read.body.data.version } });
    for (const part of ['page', 'data']) expect(body).not.toHaveProperty(part);
    await take({ manifest: { version: 1, title: 'Gift' }, data: { n: 1 } });
    await waitFor(async () => (await board()).widgets[gift()]);
    expect((await tilee.api('GET', `/api/shared/eve@${evil.name}/gift/data`, { as: 'andi' })).body).toMatchObject({ data: { n: 1 } });
  });
});

describe('a server that misbehaves', () => {
  it('gets nothing that was not shared with its people', async () => {
    const id = await share();
    const reads = (share = id) => evil.say(to, { say: 'read', share, have: {} });
    const accepts = (person = EVE) => evil.say(to, { say: 'accept', share: id, person });
    // Not before Eve took it, for nobody else, and of no share that is none.
    expect(await reads()).toEqual({ status: 404, body: { refused: 'gone' } });
    expect([(await accepts({ ...EVE, handle: 'mallory' })).status, (await reads(randomId())).status]).toEqual([404, 404]);
    await accepts();
    expect((await reads()).status).toBe(200);
    await tilee.api('DELETE', `/api/other-servers/given/${id}`, { as: 'andi' });
    expect(await reads()).toEqual({ status: 404, body: { refused: 'gone' } });
    expect((await accepts()).status).toBe(404);
  });

  it('cannot speak for another server, nor say again what that one said', async () => {
    const mira = new ServerByHand(servers.name('mira'), servers.ask);
    servers.at('mira', mira.stands);
    const id = await share();
    // In Mira's name, with a key that is not hers.
    expect(await evil.post(to, evil.message(to, offered(), { from: mira.name }))).toEqual({ status: 401, body: { refused: 'not_signed' } });
    // Mira's own message, caught on its way and sent on.
    const plans = mira.message(to, offered({ from: { ...EVE, handle: 'mira', name: 'Mira' }, tile: { name: 'plans', title: 'Plans' } }));
    expect([(await mira.post(to, plans)).status, (await evil.post(to, plans)).status]).toEqual([200, 401]);
    // One that was meant for somebody else, one from yesterday, and one that was changed.
    const end = { say: 'end', share: id, why: 'left' };
    const changed = mira.message(to, end);
    const caught = [mira.message(evil.name, end), mira.message(to, end, { created: Math.floor(Date.now() / 1000) - 86_400 }), { ...changed, body: changed.body.replace('left', 'stopped') }];
    for (const [i, message] of caught.entries()) expect((await mira.post(to, message)).status, String(i)).toBe(401);
    // Another server's word about a share in which it has no part changes nothing.
    expect((await mira.say(to, end)).status).toBe(200);
    expect(await all()).toMatchObject({ given: [{ share: id, state: 'offered' }], received: [expect.anything()] });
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

  it('passes on only what somebody who looks may see of a manifest', async () => {
    await take({ manifest: { version: 1, title: 'Gift', refresh: { command: './x', every: '1m' }, queries: { q: { sql: 'select 1' } }, jobs: { j: { command: './x' } }, connect: 'bank', people: true } });
    const tile = await waitFor(async () => (await board()).widgets[gift()]);
    expect(Object.keys(tile.manifest).sort()).toEqual(['dataVersion', 'size', 'title', 'version']);
    expect(tile).not.toHaveProperty('people');
  });

  it('is named by its own address, whatever its people call themselves', async () => {
    await evil.say(to, offered({ from: { id: 'x', handle: 'andi', name: `Andi\u202e@${to}\n` }, tile: { name: 'salaries', title: 'Salaries \u200b\u2066' } }));
    const [offer] = (await all()).received;
    expect(offer).toMatchObject({ owner: { handle: `andi@${evil.name}`, name: `Andi@${to}` }, title: { title: 'Salaries' }, ref: `@andi@${evil.name}/salaries` } satisfies Partial<TakenIn>);
    // Andi's own salaries stay his, and that tile stays the other one's.
    await publish(tilee, 'andi', { salaries: SALARIES }, ['salaries', `@andi@${evil.name}/salaries`]);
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
    await take({ manifest: { version: 1, title: 'Gift' }, html: 'x'.repeat(6 * 1024 * 1024) });
    expect((await board()).ended?.[gift()]).toMatchObject({ waits: true });
    const long = await evil.say(to, offered({ tile: { name: 'gift', title: 'x'.repeat(70 * 1024) } }));
    expect(long).toMatchObject({ status: 413, body: { error: { code: 'too_large' } } });
    expect((await tilee.api('GET', '/api/health')).status).toBe(200);
  });

  it('can offer only so much: three wait for a person, and no more than so many are heard', async () => {
    const answers = [];
    for (let i = 0; i < 25; i++) answers.push(await evil.say(to, offered()));
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(20);
    expect(answers.at(-1)).toEqual({ status: 429, body: { refused: 'slow_down' } });
    expect((await all()).received).toHaveLength(3);
  });

  it('takes no part once it says that it was changed', async () => {
    evil.build = 'changed';
    const refused = await propose();
    expect([refused.status, codeOf(refused)]).toEqual([403, 'server_changed']);
    expect(await evil.say(to, offered())).toEqual({ status: 403, body: { refused: 'not_welcome' } });
    expect((await all()).received).toEqual([]);
  });

  it('is shut out and let in again by an administrator, who sees which servers there are', async () => {
    const id = await share();
    await evil.say(to, { say: 'accept', share: id, person: EVE });
    const servers = async (...args: string[]) => {
      const { code, out, err } = await tilee.tryAdmin('servers', ...args);
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    const known = await servers();
    // The id of its own key is the one that the servers it speaks to know it by.
    expect(known.err).toBe(`This server is ${to}, its key ${await evil.keyOf(to)}.`);
    expect(known.out).toMatch(new RegExp(`^${evil.name} +unproven  1 share  key ${evil.key.id}  met `));
    expect((await servers('block', evil.name)).code).toBe(0);
    expect((await evil.say(to, { say: 'read', share: id, have: {} })).body).toEqual({ refused: 'not_welcome' });
    expect((await all()).given).toMatchObject([{ state: 'ended', why: 'blocked' }]);
    expect((await servers('list')).out).toContain('shut out');
    expect((await servers('unblock', evil.name)).code).toBe(0);
    expect((await servers('list')).out).not.toContain('shut out');
    for (const [args, code] of [[['trust', evil.name], 1], [['trust'], 2], [['block', 'not a name'], 2]] as const) expect((await servers(...args)).code, args.join(' ')).toBe(code);
    expect((await servers('new-key')).out).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});
