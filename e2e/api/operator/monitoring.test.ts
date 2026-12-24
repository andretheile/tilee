// What whoever runs the server can watch of it, and who may: its numbers (numbers.test.ts), what happens on it
// (happened.test.ts), and its load.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Monitoring, TOKEN } from '../support/monitoring.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

async function monitored(env: Record<string, string> = {}): Promise<{ world: World; monitoring: Monitoring }> {
  const monitoring = await Monitoring.on(env);
  return { monitoring, world: await createWorld({ env: monitoring.env }) };
}

describe('who may read', () => {
  it('whoever has the token of the numbers or of the events, at a port of their own', async () => {
    const { world, monitoring } = await monitored();
    for (const where of ['/metrics', '/events', '/', '/api/health']) {
      const [own, other] = where === '/events' ? [TOKEN.events, TOKEN.numbers] : [TOKEN.numbers, TOKEN.events];
      for (const authorization of [null, `Bearer ${'x'.repeat(40)}`, `Bearer ${other}`, own, `Basic ${Buffer.from(`x:${own}`).toString('base64')}`]) {
        const refused = await monitoring.get(where, { authorization });
        expect([refused.status, refused.text, refused.headers.get('www-authenticate')], `${where} ${authorization}`).toEqual([401, '', 'Bearer']);
      }
    }
    expect((await monitoring.get('/metrics', { method: 'POST' })).status).toBe(401);

    const token = TOKEN.numbers;
    const numbers = await monitoring.get('/metrics', { token });
    expect([numbers.status, numbers.headers.get('content-type'), numbers.headers.get('cache-control')]).toEqual([200, 'text/plain; version=0.0.4; charset=utf-8', 'no-store']);
    expect(await monitoring.get('/metrics', { token, method: 'HEAD' })).toMatchObject({ status: 200, text: '' });
    const posted = await monitoring.get('/metrics', { token, method: 'POST' });
    expect([posted.status, posted.headers.get('allow')]).toEqual([405, 'GET, HEAD']);
    expect((await monitoring.get('/events', { token: TOKEN.events, method: 'POST' })).status).toBe(405);
    for (const where of ['/', '/api/health']) expect((await monitoring.get(where, { token })).status, where).toBe(404);

    // Neither the page's address nor the tiles' knows them.
    for (const where of ['/metrics', '/events']) {
      for (const [name, value] of Object.entries(TOKEN)) {
        const headers = { authorization: `Bearer ${value}` };
        for (const answer of [await world.request('GET', where, { headers }), await world.widget(where, { headers })]) expect(await answer.text(), `${where} ${name}`).not.toMatch(/tilee_|"events"/);
      }
    }
  });

  it('without tokens the numbers are for this machine, and there are no events', async () => {
    const { world, monitoring } = await monitored({ METRICS_TOKEN_FILE: '', EVENTS_TOKEN_FILE: '' });
    const [numbers, events] = [await monitoring.get('/metrics'), await monitoring.get('/events')];
    expect([numbers.status, events.status]).toEqual([200, 404]);
    expect((await world.api('GET', '/api/signin/options')).body).not.toHaveProperty('events');
  });

  it('on every address of the machine with a token, and there nobody without it', async () => {
    const { monitoring } = await monitored({ METRICS_HOST: '0.0.0.0' });
    expect((await monitoring.get('/metrics')).status).toBe(401);
    expect(await monitoring.numbers()).toContain('tilee_');
  });
});

describe('the events', () => {
  it('are read by a program from where it was, and only the server knows whose name is whose', async () => {
    const { world, monitoring } = await monitored();
    expect(await monitoring.events('0')).toEqual({ events: [], next: '0', missed: false });
    await world.addUser('anna', 'Anna', { password: 'correct horse battery' });
    await world.api('POST', '/api/session', { body: { login: 'anna', password: 'correct horse battery' } });
    await expect.poll(async () => (await monitoring.events('0')).events).toHaveLength(1);
    const { events, next } = await monitoring.events('0');
    expect(events).toEqual([{ id: next, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), kind: 'signin.done', account: expect.stringMatching(/^acc_[\w-]{16}$/), how: 'password' }]);
    expect(await monitoring.events(next)).toMatchObject({ events: [], next });
    for (const after of ['', 'last', '-1', '+1', '9'.repeat(19)]) expect((await monitoring.get(`/events?after=${encodeURIComponent(after)}`, { token: TOKEN.events })).status, after).toBe(400);

    const account = events[0]!.account!;
    expect(await world.admin('event-account', 'anna')).toBe(account);
    expect(await world.admin('event-account', account)).toBe('anna');
    expect(await world.tryAdmin('event-account', 'acc_0000000000000000')).toEqual({ code: 1, out: [], err: [expect.stringContaining('may have been deleted')] });
    expect(await world.tryAdmin('event-account', 'nobody')).toMatchObject({ code: 1, err: [expect.stringContaining('there is no user "nobody"')] });
    expect((await world.tryAdmin('event-account')).code).toBe(2);
  });
});

describe('the load of a server', () => {
  const load = async (world: World): Promise<{ code: number; text: string }> => {
    const { code, out } = await world.tryAdmin('load');
    return { code, text: out.join('\n') };
  };

  it('is there from the start, in words and without a name', async () => {
    const world = await createWorld();
    await world.addUser('waldemar');
    await expect.poll(async () => (await load(world)).code, { timeout: 5000 }).toBe(0);
    const { text } = await load(world);
    expect(text).toMatch(/^The hub's load, \d+ seconds ago:\n/);
    expect(text).not.toContain('waldemar');
    // What it was is only for whoever runs the server.
    expect((await fs.stat(path.join(world.dataDir, 'load.json'))).mode & 0o777).toBe(0o600);
  });

  it('is told to be old when the server writes it no more, and not to be there when it never did', async () => {
    const world = await createWorld();
    await expect.poll(async () => (await load(world)).code, { timeout: 5000 }).toBe(0);
    await world.pass(31_000);
    const old = await load(world);
    expect([old.code, old.text]).toEqual([1, expect.stringMatching(/^The hub's last load is 3\d seconds old: /)]);
    await world.close();
    await fs.rm(path.join(world.dataDir, 'load.json'));
    const none = await load(world);
    expect([none.code, none.text]).toEqual([1, expect.stringMatching(/has not written its load/)]);
  });
});
