// A notification when something starts to wait for the person (device-waits.ts), against the stand-in
// push service (push-stand-in.ts) and a clock the test moves: a new Waiting entry is told once, two
// minutes after it began and never before; answered before, never; never twice, also after a restart;
// again when it waits again; what began together as one; the switch off and an account without a
// device do no work; what waited when the device came is old news; questions from people with a switch of
// their own, told again as a reminder; the slow look catches what begins by time alone; the day's cap; the
// words in German.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { severalNotice, waitingNotice, WAIT_BOUND_MS, WAIT_WORDS } from '../src/device-waits.ts';
import { NOTICE_WAITING_KINDS } from '../src/shared/types.ts';
import { de } from '../../shell/src/i18n/de.ts';
import { noticesChanged } from '../src/notice-events.ts';
import type { ChannelsResponse, DeviceAllowedResponse, NoticesResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { decryptAsDevice, makeDevice, pushStandIn, type PushStandIn } from './push-stand-in.ts';
import { ROUTINE } from '../src/routines.ts';
import { aRoutine, putRecords, removeRecord } from './records.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

const DAY = 24 * 60 * 60_000;
let push: PushStandIn;
let world: World;
let skew = 0;

const files = () =>
  boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Ada’s board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
  });

async function startWorld(dataDir?: string): Promise<World> {
  const made = await createWorld({
    ...(dataDir ? { dataDir } : {}),
    now: () => Date.now() + skew,
    routineTickMs: 0,
    lineTellTickMs: 0,
    askTickMs: 0,
    deviceTickMs: 0,
    // Looked at at once after an event; the slow look only when the test asks.
    deviceWaits: { gatherMs: 0, lookEveryMs: 0 },
    pushNet: push.net,
    config: { appName: 'Example', deviceNotifications: true },
  });
  made.hub.context.server!.devices!.start();
  made.hub.context.server!.deviceWaits!.start();
  return made;
}

async function ready(handle: string): Promise<void> {
  world.addUser(handle);
  await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
  for (const view of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files: files() } });
}

beforeEach(async () => {
  skew = 0;
  push = await pushStandIn();
  world = await startWorld();
  await ready('alice');
});
afterEach(async () => {
  await world.close();
  await push.close();
});

const server = () => world.hub.context.server!;
const waits = () => server().deviceWaits!;
const channels = async (handle = 'alice') => (await world.api<ChannelsResponse>('GET', '/api/channels', { as: handle })).body;

async function allow(handle: string, name: string) {
  const device = makeDevice();
  const endpoint = push.endpoint(name);
  const res = await world.api<DeviceAllowedResponse>('POST', '/api/channels/device', { as: handle, body: { endpoint, keys: { p256dh: device.p256dh, auth: device.auth } } });
  expect(res.status).toBe(201);
  return { ...device, path: `/sub/${name}` };
}
const got = (device: Awaited<ReturnType<typeof allow>>) =>
  push.pushed.filter((p) => p.path === device.path).map((p) => JSON.parse(decryptAsDevice(p.body, device).toString()) as { notification: { title: string; body: string; navigate: string; lang: string }; app_badge: string });

/** The switch's state as kept: 1 until the first look after it came on. */
const switchOf = (handle = 'alice') => (server().db.prepare(`SELECT waits FROM channel_links WHERE user_id = ? AND channel = 'device'`).get(idFor(handle)) as { waits: number } | undefined)?.waits;

/** A routine proposed by a run: it waits for the person's yes. */
async function propose(id: string, widget: string | null = null, handle = 'alice'): Promise<void> {
  await putRecords(await world.records(handle), ROUTINE, aRoutine({ id, title: id === 'rt_morning000000' ? 'Morning' : `Routine ${id.slice(3, 8)}`, widget, approved: false }));
  noticesChanged(world.hub.context.bus, idFor(handle));
}
async function answer(id: string, handle = 'alice'): Promise<void> {
  await removeRecord(await world.records(handle), ROUTINE, id);
  noticesChanged(world.hub.context.bus, idFor(handle));
}
/** The look an event asked for has run. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
/** The clock moves on, and the account is looked at again, as its timer would. */
async function later(ms: number, handle = 'alice'): Promise<void> {
  skew += ms;
  await waits().check(idFor(handle));
  await server().devices!.pump();
}
/** What reached the push service, once nothing is on its way any more. */
const pushedNow = async () => {
  await server().devices!.pump();
  await vi.waitFor(() => expect(server().db.prepare('SELECT COUNT(*) AS n FROM device_outbox').get()).toEqual({ n: 0 }));
  return push.pushed.length;
};

describe('a new waiting entry', () => {
  it('is told once, two minutes after it began, never before: the tile’s name, the entry’s words, its place, the number', async () => {
    const phone = await allow('alice', 'w1');
    await settled();
    expect(switchOf()).toBe(2);
    expect((await channels()).device!.waits).toBe(true);
    await propose('rt_morning000000', 'todo');
    await settled();
    await later(WAIT_BOUND_MS - 1000);
    expect(await pushedNow()).toBe(0);
    await later(1000);
    await vi.waitFor(() => expect(got(phone)).toHaveLength(1));
    const waiting = (await world.api<NoticesResponse>('GET', '/api/notices', { as: 'alice' })).body.waiting;
    expect(got(phone)[0]).toMatchObject({
      notification: { title: 'Todo', body: 'Morning waits for your yes', navigate: 'http://localhost:4400/settings/routines', lang: 'en' },
      app_badge: String(waiting),
    });
    expect(String(push.pushed[0]!.headers.topic)).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // Never twice: not at the next look, nor after the hub's state is opened again.
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(1);
    const dataDir = world.dataDir;
    await world.close();
    world = await startWorld(dataDir);
    await waits().check(idFor('alice'));
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(1);
    // It stops waiting, and waits again later: one more.
    await answer('rt_morning000000');
    await settled();
    await waits().check(idFor('alice'));
    expect(server().db.prepare(`SELECT COUNT(*) AS n FROM device_waits WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 0 });
    await propose('rt_morning000000', 'todo');
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(2);
  });

  it('answered before the two minutes, nothing is sent', async () => {
    await allow('alice', 'w2');
    await settled();
    await propose('rt_quick00000000');
    await settled();
    await later(60_000);
    await answer('rt_quick00000000');
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(0);
  });

  it('what began together goes as one notification that says how many, with the board’s name; in German in German', async () => {
    const phone = await allow('alice', 'w3');
    await settled();
    await propose('rt_one0000000000', 'todo');
    await propose('rt_two0000000000');
    await propose('rt_three00000000');
    await settled();
    await later(WAIT_BOUND_MS);
    await vi.waitFor(() => expect(got(phone)).toHaveLength(1));
    expect(got(phone)[0]!.notification).toMatchObject({ title: 'Ada’s board', body: '3 things wait for you', navigate: 'http://localhost:4400/' });
    expect(got(phone)[0]!.app_badge).toBe('3');
    // One alone, in German.
    server().accounts.setLanguage(idFor('alice'), 'de');
    await propose('rt_four000000000');
    await settled();
    await later(WAIT_BOUND_MS);
    await vi.waitFor(() => expect(got(phone)).toHaveLength(2));
    expect(got(phone)[1]!.notification).toMatchObject({ title: 'Ada’s board', body: 'Routine four0 wartet auf dein Ja', lang: 'de' });
    await propose('rt_five000000000');
    await propose('rt_six0000000000');
    await settled();
    await later(WAIT_BOUND_MS);
    await vi.waitFor(() => expect(got(phone)).toHaveLength(3));
    expect(got(phone)[2]!.notification.body).toBe('2 Dinge warten auf dich');
  });

  it('that somebody wants to show their notes stands in the bell and is told to no device', async () => {
    await allow('alice', 'w3b');
    await settled();
    world.addUser('ben');
    vi.spyOn(server().entryShares, 'offers').mockResolvedValue([{ owner: { handle: 'ben', name: 'Ben' }, pages: 2, at: new Date().toISOString() }]);
    noticesChanged(world.hub.context.bus, idFor('alice'));
    await settled();
    await later(WAIT_BOUND_MS);
    await later(WAIT_BOUND_MS);
    expect((await world.api<NoticesResponse>('GET', '/api/notices', { as: 'alice' })).body.notices).toContainEqual(expect.objectContaining({ group: 'waiting', kind: 'shown-notes' }));
    expect(await pushedNow()).toBe(0);
    expect(server().db.prepare('SELECT key FROM device_waits').all()).toEqual([]);
  });

  it('what already waited when the first device was allowed, or when the switch came on, is old news', async () => {
    await propose('rt_before0000000');
    await settled();
    await allow('alice', 'w4');
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(0);
    expect((await world.api('PATCH', '/api/channels/device', { as: 'alice', body: { waits: false } })).status).toBe(200);
    await propose('rt_while_off0000');
    await settled();
    expect((await world.api<ChannelsResponse>('PATCH', '/api/channels/device', { as: 'alice', body: { waits: true } })).body.device!.waits).toBe(true);
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(0);
  });
});

describe('no work where nothing is told', () => {
  it('with both switches off, and for an account without a device, the entries are never worked out', async () => {
    await allow('alice', 'w5');
    await settled();
    await world.api('PATCH', '/api/channels/device', { as: 'alice', body: { waits: false, asks: false } });
    expect(switchOf()).toBe(0);
    const entries = vi.spyOn(server().notices, 'entries');
    const before = waits().checks;
    await propose('rt_off0000000000');
    await ready('bob');
    await propose('rt_bob0000000000', null, 'bob');
    await settled();
    await waits().check(idFor('alice'));
    await waits().check(idFor('bob'));
    await waits().look();
    expect(waits().checks).toBe(before);
    expect(entries).not.toHaveBeenCalled();
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(0);
    entries.mockRestore();
  });
});

describe('questions from people', () => {
  const ask = async (text: string) => {
    const res = await world.api('POST', '/api/asks', { as: 'bob', body: { owner: 'bob', widget: 'todo', text, answers: ['Yes', 'No'], need: 1, until: null, people: ['alice'] } });
    expect(res.status, res.text).toBe(201);
    await settled();
    return res.body.id as string;
  };
  const set = async (body: Record<string, boolean>) => (await world.api<ChannelsResponse>('PATCH', '/api/channels/device', { as: 'alice', body })).body.device!;

  it('have a switch of their own, on with the first device, and the reminder is told as something new', async () => {
    await ready('bob');
    server().accounts.setTimezone(idFor('alice'), 'Europe/Berlin');
    await world.api('PUT', '/api/shares/todo/people/alice', { as: 'bob', body: { access: 'view' } });
    const device = await allow('alice', 'w9');
    await settled();
    await later(0);
    const said = async () => (await pushedNow(), got(device).map((one) => one.notification.body));
    // The other switch off: a question is told, a routine is not.
    expect(await set({ waits: false })).toMatchObject({ waits: false, asks: true });
    await ask('First?');
    await propose('rt_unheard000000');
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await said()).toEqual(['Bob Example asks: First?']);
    expect(got(device)[0]!.notification.navigate).toContain('/shared/bob/todo');
    // This one off and the other on: the routine that begins then, and no question.
    expect(await set({ waits: true, asks: false })).toMatchObject({ waits: true, asks: false });
    await settled();
    await later(0);
    await ask('Second?');
    await propose('rt_heard00000000');
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await said()).toEqual(['Bob Example asks: First?', 'Routine heard waits for your yes']);
    // On again: what waits is old news, until its person is reminded.
    await set({ asks: true });
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await said()).toHaveLength(2);
    server().db.prepare("UPDATE ask_people SET remind_at = '2020-01-01T00:00:00.000Z' WHERE ask_id = (SELECT id FROM asks WHERE text = 'Second?')").run();
    // By day in Berlin, whenever this test runs.
    const noon = new Date(Date.now() + skew + DAY);
    noon.setUTCHours(11, 0, 0, 0);
    skew = noon.getTime() - Date.now();
    server().asks.tick();
    await settled();
    await later(WAIT_BOUND_MS);
    expect((await said()).slice(2)).toEqual(['Bob Example asks: Second?']);
    server().asks.tick();
    await settled();
    await later(WAIT_BOUND_MS);
    expect(await said()).toHaveLength(3);
  });
});

describe('what begins by time alone', () => {
  it('an agent’s sign-in that comes within three days of its end is caught by the slow look, and told after the two minutes', async () => {
    const phone = await allow('alice', 'w6');
    await settled();
    const ends = new Date(Date.now() + 3 * DAY + 60_000).toISOString();
    const report = { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, expiresAt: ends } } };
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: report });
    await settled();
    // Not yet within three days: nothing waits. Two minutes on, it does, without any event.
    skew += 2 * 60_000;
    await waits().look();
    expect(server().db.prepare(`SELECT key, told FROM device_waits WHERE user_id = '${idFor('alice')}'`).all()).toEqual([{ key: `signin:claude:${ends}`, told: 0 }]);
    skew += WAIT_BOUND_MS;
    await waits().look();
    await server().devices!.pump();
    await vi.waitFor(() => expect(got(phone)).toHaveLength(1));
    expect(got(phone)[0]!.notification).toMatchObject({ title: 'Ada’s board', body: 'Your sign-in to Claude Code ends soon', navigate: 'http://localhost:4400/settings/agent-sign-in' });
  });
});

describe('limits', () => {
  it('counts toward the device channel’s day: past the cap nothing goes, and it is not tried again', async () => {
    await allow('alice', 'w7');
    await settled();
    await propose('rt_capped0000000');
    await settled();
    server().db.prepare(`INSERT INTO channel_days (user_id, channel, day, sent) VALUES ('${idFor('alice')}', 'device', ?, 40) ON CONFLICT (user_id, channel) DO UPDATE SET day = excluded.day, sent = 40`).run(
      new Date(Date.now() + skew + WAIT_BOUND_MS).toISOString().slice(0, 10),
    );
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(0);
    expect(world.log.some((line) => line.startsWith('device.waits-not-sent @alice'))).toBe(true);
    server().db.prepare(`DELETE FROM channel_days WHERE user_id = '${idFor('alice')}'`).run();
    await later(WAIT_BOUND_MS);
    expect(await pushedNow()).toBe(0);
  });
});

describe('the words', () => {
  it('each kind says the bell’s words and leads where the bell’s entry does', () => {
    const tile = { widget: 'todo', title: 'Todo' };
    const cases = [
      [{ kind: 'job-request', request: 'jr_1', tile, job: 'sync' }, 'Todo', 'The builder asks to start sync', '/widget/todo'],
      [{ kind: 'table-grant', table: 'notes' }, null, 'The assistant asks to write to the table notes', '/settings/database'],
      [{ kind: 'terms', state: 'changed' }, null, 'The terms of use of this server have changed', '/'],
      [{ kind: 'address' }, null, 'Add an e-mail address', '/settings/e-mail-address'],
      [{ kind: 'tile-run', tile, connector: 'Home', state: 'waits' }, 'Todo', 'Todo waits for your yes to run at home', '/settings/connectors'],
      [{ kind: 'project-request', request: 'pr', name: 'x', title: 'Garmin', change: 'add' }, null, 'A project waits for your yes: Garmin', '/settings/projects'],
    ] as const;
    for (const [facts, title, text, navigate] of cases) {
      const notice = { ...facts, key: 'k', group: 'waiting', at: null, dismissable: false } as never;
      expect(waitingNotice(notice, 'en')).toMatchObject({ title, text, navigate });
    }
    expect(severalNotice(4, 'de')).toEqual({ title: null, widget: null, text: '4 Dinge warten auf dich', navigate: '/' });
  });
});

describe('the words are the bell’s', () => {
  const source = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
  /** Each kind's sentences as the bell's panel says them: the t('…') texts of its `case` in describe(). */
  function pageSentences(): Map<string, string[]> {
    const panel = source('../../shell/src/components/NoticesPanel.tsx');
    const body = panel.slice(panel.indexOf('function describe('));
    const out = new Map<string, string[]>();
    const cases = [...body.matchAll(/case '([a-z-]+)':/g)];
    cases.forEach((match, i) => {
      const part = body.slice(match.index!, cases[i + 1]?.index ?? body.length);
      out.set(match[1]!, [...part.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]!.replace(/\\'/g, "'")));
    });
    return out;
  }
  /** Which kind each of the hub's sentences is for. */
  const KIND: Record<Exclude<keyof (typeof WAIT_WORDS)['en'], 'several'>, string> = {
    routineProposed: 'routine-proposed',
    routineWants: 'routine-wants',
    jobRequest: 'job-request',
    projectAdd: 'project-request',
    projectUpdate: 'project-request',
    settingBuilder: 'setting-proposal',
    settingAssistant: 'setting-proposal',
    tableGrant: 'table-grant',
    tileRunChanged: 'tile-run',
    tileRunWaits: 'tile-run',
    proposedData: 'proposed-data',
    signinEnded: 'signin',
    signinSoon: 'signin',
    termsChanged: 'terms',
    termsNew: 'terms',
    address: 'address',
    ask: 'ask',
    askPrepared: 'ask-prepared',
  };

  it('every sentence is one the bell says for that kind, with the same places, and its German is the page’s', () => {
    const page = pageSentences();
    const wrong: string[] = [];
    for (const [name, kind] of Object.entries(KIND)) {
      const english = WAIT_WORDS.en[name as keyof typeof KIND];
      if (!(page.get(kind) ?? []).includes(english)) wrong.push(`${name}: the bell says none of its ${kind} entries as ${JSON.stringify(english)}`);
      const german = (de as Record<string, string>)[english];
      if (german !== WAIT_WORDS.de[name as keyof typeof KIND]) wrong.push(`${name}: the page's German is ${JSON.stringify(german)}, the hub's ${JSON.stringify(WAIT_WORDS.de[name as keyof typeof KIND])}`);
    }
    expect(wrong).toEqual([]);
  });

  it('every kind of the group Waiting has words and a place, and the group has no kind the list does not name', () => {
    // Told to no device, and so without words for one: nobody's phone rings because somebody wants to show them something.
    const inTheBellOnly = ['shown-notes', 'tile-offer'];
    // What notices.ts lists in the group Waiting, read from its source.
    const listed = new Set([...source('../src/notices.ts').matchAll(/add\('waiting',[\s\S]*?kind: '([a-z-]+)'/g)].map((m) => m[1]!));
    expect([...listed].sort()).toEqual([...NOTICE_WAITING_KINDS, ...inTheBellOnly].sort());
    const covered = new Set(Object.values(KIND));
    for (const kind of NOTICE_WAITING_KINDS) expect(covered.has(kind), kind).toBe(true);
  });
});
