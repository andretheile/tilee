// Sources: a person lets a program outside publish tiles and sites into their account, under names that they give it. It
// has a token of its own for that, which opens nothing else.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ADDRESSES } from '../support/addresses.ts';
import { sha256 } from '../support/hash.ts';
import { Publisher, refusal, Taker, tileBody } from '../support/publish-world.ts';
import type { SourcesResponse } from '../support/types.ts';
import { closeWorlds, createWorld, DAY_MS, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
});
afterEach(closeWorlds);

const list = async (as = 'alice') => (await world.api<SourcesResponse>('GET', '/api/sources', { as })).body.sources;
const make = (body: Record<string, unknown>) => world.api('POST', '/api/sources', { as: 'alice', body });

describe('a source', () => {
  test('is made by its person, who sees its token this once: the server keeps its hash alone', async () => {
    const page = await world.shell('alice');
    const { token, source } = await Publisher.of(world, 'alice');
    expect(token).toMatch(/^bs_[A-Za-z0-9_-]{43}$/);
    expect(source).toEqual({
      ...{ id: expect.stringMatching(/^ps_/), name: 'budget-repo', widgets: ['budget'], sites: ['simulator'], place: true, ends: null, ended: false, last: null },
      ...{ createdAt: expect.any(String), createdBy: { handle: 'alice', name: 'Alice Example' } },
    });
    expect(page.events).toContainEqual({ event: 'sources', data: {} });
    const listed = await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' });
    expect(listed.body.sources).toEqual([source]);
    expect(listed.body.limits).toEqual({ sourcesPerAccount: 20, widgetsPerSource: 20, sitesPerSource: 5, widgetsPerHour: 30, widgetsPerDay: 200, sitesPerHour: 6, sitesPerDay: 30 });
    expect(await list('bob')).toEqual([]);
    const secret = token.slice(3);
    expect(listed.text).not.toContain(secret);
    expect(world.log.join('\n')).not.toContain(secret);
    for (const file of fs.readdirSync(world.dataDir).filter((name) => name.startsWith('hub.sqlite'))) {
      expect(fs.readFileSync(path.join(world.dataDir, file)).includes(secret), file).toBe(false);
    }
    expect(world.db.prepare('SELECT token_hash FROM publish_sources').get()).toEqual({ token_hash: sha256(token) });
  });

  test('is its person\'s matter: a workspace neither sees nor makes one', async () => {
    const { source } = await Publisher.of(world, 'alice');
    expect((await world.api('GET', '/api/sources')).status).toBe(401);
    for (const [method, path] of [['GET', '/api/sources'], ['POST', '/api/sources'], ['DELETE', `/api/sources/${source.id}`]] as const) {
      const body = method === 'POST' ? { name: 'x', widgets: ['x'] } : undefined;
      expect(refusal(await world.api(method, path, { token: 'alice', body })), `${method} ${path}`).toEqual([403, 'token_not_allowed']);
    }
    // Nor does somebody else end it.
    expect(refusal(await world.api('DELETE', `/api/sources/${source.id}`, { as: 'bob' }))).toEqual([404, 'unknown_source']);
    expect(await list()).toEqual([source]);
  });

  test('has a name of its own, and names what it may publish', async () => {
    for (const body of [
      { name: 'Bad Name', widgets: ['budget'] },
      { name: 'x', widgets: ['Bad Name'] },
      { name: 'x', widgets: [] },
      { name: 'x', widgets: Array.from({ length: 21 }, (_, i) => `w${i}`) },
      { name: 'x', sites: ['a', 'b', 'c', 'd', 'e', 'f'] },
      { name: 'x', widgets: ['budget'], token: 'bs_mine' },
    ]) {
      expect(refusal(await make(body)), JSON.stringify(body)).toEqual([400, 'invalid_body']);
    }
    for (const ends of ['2020-01-01', '2027-02-30']) expect(refusal(await make({ name: 'x', widgets: ['budget'], ends })), ends).toEqual([400, 'invalid_end']);
    expect(await list()).toEqual([]);
    const { source } = await Publisher.of(world, 'alice', { widgets: ['b', 'a', 'b'], sites: [], place: false });
    expect(source).toMatchObject({ widgets: ['b', 'a'], sites: [], place: false });
    expect(refusal(await make({ name: 'budget-repo', widgets: ['x'] }))).toEqual([409, 'source_exists']);
    for (let i = 1; i < 20; i++) expect((await make({ name: `s${i}`, widgets: ['x'] })).status).toBe(201);
    expect(refusal(await make({ name: 's20', widgets: ['x'] }))).toEqual([409, 'too_many_sources']);
  });

  test('is ended by its person: its token is then as one that never was, and what it published stays', async () => {
    const [alice, repo] = [await Taker.of(world, 'alice'), await Publisher.of(world, 'alice')];
    const published = repo.tile('budget', tileBody({ data: { balance: 3 } }));
    await alice.takesTile();
    expect((await published).status).toBe(200);
    expect((await world.api('DELETE', `/api/sources/${repo.source.id}`, { as: 'alice' })).status).toBe(200);
    expect(await list()).toEqual([]);
    const ended = await repo.tile();
    expect(refusal(ended)).toEqual([401, 'invalid_token']);
    const unknown = new Publisher(world, { source: repo.source, token: `bs_${'A'.repeat(43)}` });
    expect((await unknown.tile()).body).toEqual(ended.body);
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).body.data).toEqual({ balance: 3 });
    expect((await world.api('DELETE', `/api/sources/${repo.source.id}`, { as: 'alice' })).status).toBe(404);
  });

  test('works until its last day is over where its account is', async () => {
    await world.setClock('2026-12-14T10:00:00.000Z');
    const repo = await Publisher.of(world, 'alice', { ends: '2026-12-15' });
    // Its workspace is not there, which it hears as long as its token works.
    await world.setClock('2026-12-15T10:00:00.000Z');
    expect(refusal(await repo.tile())).toEqual([409, 'workspace_offline']);
    expect((await list())[0]!.ended).toBe(false);
    await world.pass(2 * DAY_MS);
    expect(refusal(await repo.tile())).toEqual([401, 'invalid_token']);
    expect((await list())[0]!.ended).toBe(true);
  });
});

describe('a source\'s token', () => {
  test('publishes under the names that it was given, and learns nothing of others', async () => {
    const [alices, bobs] = [await Publisher.of(world, 'alice'), await Publisher.of(world, 'bob', { name: 'bobs-repo', sites: [] })];
    const [alice, bob] = [await Taker.of(world, 'alice'), await Taker.of(world, 'bob')];
    const published = bobs.tile();
    await bob.takesTile();
    expect((await published).status).toBe(200);
    expect(alice.told).toEqual([]);
    // `budget` is a tile of Bob's by now, which nobody hears who may not publish it.
    const refused = await alices.tile('notes');
    expect(refusal(refused)).toEqual([403, 'name_not_allowed']);
    for (const name of ['nothing-here', 'Bad_Name', 'simulator']) expect([name, (await alices.tile(name)).body]).toEqual([name, refused.body]);
    expect(refusal(await alices.site('budget'))).toEqual([403, 'name_not_allowed']);
    expect(refusal(await bobs.site('simulator'))).toEqual([403, 'name_not_allowed']);
  });

  test('is what publishing needs: nothing else is taken for it', async () => {
    const { token } = await Publisher.of(world, 'alice');
    await Taker.of(world, 'alice');
    const status = async (headers: Record<string, string>) => (await world.api('PUT', '/api/publish/widgets/budget', { raw: tileBody(), noOrigin: true, headers })).status;
    expect(await status({})).toBe(401);
    expect(await status({ authorization: 'Bearer bs_short' })).toBe(401);
    expect(await status({ authorization: `Bearer ${await world.tokenFor('alice')}` })).toBe(403);
    // In another place of the header it is no token of a source, wherever it is sent.
    for (const authorization of [`Basic ${token}`, `Bearer x, ${token}`, token, `Bearer ${token}x`]) {
      expect((await world.api('GET', '/api/board', { headers: { authorization } })).status, authorization).toBe(401);
    }
    // And another service's header that only begins like one goes to the push address that it names.
    const push = await world.api('POST', `/api/push/${'x'.repeat(43)}`, { noOrigin: true, body: {}, headers: { authorization: 'Bearer bs_live_service-key' } });
    expect(push.status).toBe(404);
  });

  test('opens no other address, whether it works or not', async () => {
    const { token } = await Publisher.of(world, 'alice', { widgets: ['x'], sites: ['x'] });
    // The one that is left out is a file for everybody.
    const others = ['/', '/api/publish', '/api/publish/widgets/x/other', '/api/publish/sites/x/data', '/api/public/x', ...ADDRESSES.shell].filter((path) => path !== '/manifest.webmanifest');
    const own = ['/api/publish/widgets/x', '/api/publish/widgets/x/data', '/api/publish/sites/x'];
    const wrong: string[] = [];
    for (const sent of [token, `bs_${'Z'.repeat(43)}`]) {
      const asks = async (method: string, path: string) => {
        const { status, body } = await world.api(method, path, { token: sent });
        if (status !== 403 || body.error.code !== 'token_not_allowed') wrong.push(`${method} ${path}: ${status}`);
      };
      for (const path of others) for (const method of ['GET', 'PUT', 'POST', 'DELETE']) await asks(method, path);
      for (const path of own) for (const method of ['GET', 'POST', 'DELETE']) await asks(method, path);
      for (const path of ADDRESSES.widgets) {
        const { status } = await world.widget(path, { token: sent });
        if (status !== 403) wrong.push(`the tiles' ${path}: ${status}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
