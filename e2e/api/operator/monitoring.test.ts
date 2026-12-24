// What whoever runs the server can watch of it: its numbers, what happens on it, and its load. Which events there
// are is in happened.test.ts.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { freePort } from '../support/folders.ts';
import { Machine } from '../support/machine.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { Monitoring, TOKEN, tokenFile } from '../support/monitoring.ts';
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
    expect((await (await monitored()).world.api('GET', '/api/signin/options')).body.events).toBe(true);
  });

  it('on every address of the machine with a token, and there nobody without it', async () => {
    const { monitoring } = await monitored({ METRICS_HOST: '0.0.0.0' });
    expect((await monitoring.get('/metrics')).status).toBe(401);
    expect(await monitoring.numbers()).toContain('tilee_');
  });
});

describe('the settings', () => {
  const refused = async (env: Record<string, string>, why: RegExp) => {
    const error = await createWorld({ env }).then(() => 'it started', (reason: Error) => reason.message);
    expect(error, JSON.stringify(env)).toMatch(why);
    return error;
  };

  it('an address beyond this machine needs a token', async () => {
    for (const METRICS_HOST of ['0.0.0.0', '::', '192.168.241.14', '10.84.0.2', 'fd00::1']) await refused({ METRICS_PORT: '9464', METRICS_HOST }, /METRICS_HOST .* is not a loopback address.*METRICS_TOKEN_FILE/);
  });

  it('a token lies in a file, which holds one, and no message says what is in it', async () => {
    const METRICS_PORT = '9464';
    const [good, short, spaced] = [await tokenFile(TOKEN.numbers), await tokenFile('too-short-a-token'), await tokenFile(`${'a'.repeat(20)} ${'b'.repeat(20)}`)];
    for (const file of [short, spaced, `${good}-missing`]) {
      expect(await refused({ METRICS_PORT, METRICS_TOKEN_FILE: file }, new RegExp(`METRICS_TOKEN_FILE ${file}`))).not.toMatch(/too-short|aaaa/);
      expect(await refused({ METRICS_PORT, METRICS_TOKEN_FILE: good, EVENTS_TOKEN_FILE: file }, new RegExp(`EVENTS_TOKEN_FILE ${file}`))).not.toMatch(/too-short|aaaa/);
    }
    for (const kind of ['METRICS', 'EVENTS']) {
      expect(await refused({ METRICS_PORT, [`${kind}_TOKEN`]: 'x'.repeat(40) }, new RegExp(`${kind}_TOKEN is set.*${kind}_TOKEN_FILE`))).not.toContain('xxxx');
      await refused({ [`${kind}_TOKEN_FILE`]: good }, new RegExp(`${kind}_TOKEN_FILE is set without METRICS_PORT`));
    }
    await refused({ METRICS_PORT, METRICS_TOKEN_FILE: good, EVENTS_TOKEN_FILE: good }, /one of their own|a token of their own/);
  });

  it('the address is one of the internet protocol, and the port one that is free', async () => {
    for (const METRICS_HOST of ['localhost', '127.0.0.1 bad']) await refused({ METRICS_PORT: '9464', METRICS_HOST }, /METRICS_HOST must be an IP address/);
    for (const METRICS_PORT of ['0', '70000', 'abc']) await refused({ METRICS_PORT }, /METRICS_PORT/);
    const port = String(await freePort());
    for (const other of ['PORT', 'WIDGET_PORT']) await refused({ [other]: port, METRICS_PORT: port }, /must differ/);
  });
});

describe('the numbers', () => {
  /** What the number has now; null where there is none. */
  const numberOf = async (monitoring: Monitoring, name: string) => {
    const line = (await monitoring.numbers()).split('\n').find((line) => line.startsWith(`${name} `));
    return line ? Number(line.split(' ')[1]) : null;
  };

  it('say how much there is now and name nobody', async () => {
    const { world, monitoring } = await monitored();
    await world.addUser('waldemar', 'Waldemar Example');
    await publish(world, 'waldemar');
    const page = await world.shell('waldemar');
    await world.runner('waldemar');
    for (const path of ['/waldemar', '/api/not-there-waldemar', '/p/waldemar', '/f/waldemar', '/api/public/waldemar?x=waldemar', '/%0a%22}', '/"waldemar"']) {
      await world.request('GET', path, { headers: { 'user-agent': 'waldemar', 'x-forwarded-for': '203.0.113.9' } });
      await world.widget(path, { headers: { 'user-agent': 'waldemar' } });
    }
    const text = await monitoring.numbers();
    expect(text).toContain('tilee_sse_streams_open{bus="board"} 1\n');
    expect(text).toContain('tilee_runners_connected 1\n');
    expect(text).toMatch(/\ntilee_http_requests_total\{origin="shell",status_class="4xx"\} [1-9]/);
    expect(text).toMatch(/\ntilee_http_requests_total\{origin="widget",status_class="4xx"\} [1-9]/);
    expect(text).toMatch(/\ntilee_given_file_answers_total\{answer="not_valid"\} [1-9]/);
    expect(text).toMatch(/\ntilee_snapshot_cache_entries [1-9]/);
    expect(text).toMatch(/\ntilee_process_resident_memory_bytes \d{7,}\n/);
    expect(text).not.toMatch(/waldemar|example|203\.0/i);
    // Every number is explained once, and all its values follow.
    const names = [...text.matchAll(/^# TYPE (\S+) (gauge|counter|histogram)$/gm)].map(([, name]) => name);
    expect(new Set(names).size).toBe(names.length);
    for (const line of text.trimEnd().split('\n')) expect(line).toMatch(/^(# (HELP|TYPE) tilee_\w+ .+|tilee_\w+(\{\w+="[\w+-]+"(,\w+="[\w+-]+")*\})? \d+(\.\d+)?)$/);

    page.close();
    await expect.poll(() => numberOf(monitoring, 'tilee_sse_streams_open{bus="board"}')).toBe(0);
  });

  it('have the names that programs of operators ask for', async () => {
    const { monitoring } = await monitored();
    const text = await monitoring.numbers();
    const named = new Set([...text.matchAll(/^# TYPE (\S+) /gm)].map(([, name]) => name));
    const known = [
      'tilee_http_requests_total', 'tilee_rate_limit_refusals_total', 'tilee_sse_streams_open', 'tilee_process_uptime_seconds', 'tilee_process_resident_memory_bytes',
      'tilee_runners_connected', 'tilee_triggers_waiting',
      'tilee_snapshot_cache_entries', 'tilee_snapshot_cache_bytes', 'tilee_snapshot_cache_evictions_total',
      'tilee_picture_lane_waiting', 'tilee_picture_lane_drawing', 'tilee_picture_lane_refused_total', 'tilee_picture_lane_wait_ms', 'tilee_pictures_total', 'tilee_given_file_answers_total',
    ];
    expect(known.filter((name) => !named.has(name))).toEqual([]);
    // What a number has several of is a word from a short list, also before the first of them.
    for (const [name, values] of Object.entries({
      'tilee_http_requests_total{origin="shell",status_class': ['1xx', '2xx', '3xx', '4xx', '5xx'],
      'tilee_sse_streams_open{bus': ['board', 'pages', 'public', 'admin'],
      'tilee_given_file_answers_total{answer': ['served', 'not_valid', 'not_found', 'too_many'],
      'tilee_picture_lane_refused_total{reason': ['lane_full', 'account'],
      'tilee_pictures_total{outcome': ['drawn', 'not_picture', 'timed_out', 'memory', 'failed'],
    })) {
      expect([...text.matchAll(new RegExp(`^${name.replace('{', '\\{')}="(\\w+)"\\} \\d+$`, 'gm'))].map(([, value]) => value).sort(), name).toEqual([...values].sort());
    }
  });

  it('of mail and of the workspaces of its machine only where a server has them', async () => {
    const plain = (await monitored()).monitoring;
    expect(await plain.numbers()).not.toMatch(/tilee_mail_waiting|tilee_workspaces_state/);
    const monitoring = await Monitoring.on();
    await Machine.world({ env: monitoring.env });
    for (const state of ['awake', 'falling_asleep', 'asleep', 'waking']) await expect.poll(() => numberOf(monitoring, `tilee_workspaces_state{state="${state}"}`), { message: state, timeout: 5000 }).toBe(0);
    const mails = await Monitoring.on();
    await createMailWorld({ env: mails.env });
    expect(await numberOf(mails, 'tilee_mail_waiting')).toBe(0);
  });

  it('count what a limit refused at the address that refused it, and no other refusal', async () => {
    const { world, monitoring } = await monitored();
    let refused = 0;
    for (let i = 0; i < 125; i++) if ((await world.request('GET', '/api/public/no-such-link')).status === 429) refused++;
    expect(refused).toBeGreaterThan(0);
    expect(await numberOf(monitoring, 'tilee_rate_limit_refusals_total{origin="shell"}')).toBe(refused);
    expect(await numberOf(monitoring, 'tilee_rate_limit_refusals_total{origin="widget"}')).toBe(0);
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
