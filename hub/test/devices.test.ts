// Notifications on devices, the channel `device` (devices.ts, channels.ts), against a stand-in push
// service on this machine (push-stand-in.ts) and the stand-in for Telegram's API: allowing a device in
// Settings, what is refused; a routine's result, an assistant's tell and a tile's line reach it with
// the tile's name, the first line, the address and the number of what waits; the day's 40; what each
// answer of the push service leads to; another account's device is never reached; and with the
// setting off no route exists and nothing is sent.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { devicePushOn, loadConfig } from '../src/config.ts';
import { deviceLabel, firstLine } from '../src/devices.ts';
import type { ChannelsResponse, ChatMessage, ChatResponse, DeviceAllowedResponse, NoticesResponse, TelegramPairingResponse } from '../src/shared/types.ts';
import { VAPID_KEY_FILE } from '../src/web-push.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, type EventStream } from './helpers.ts';
import { decryptAsDevice, makeDevice, pushStandIn, verifyVapid, type PushStandIn } from './push-stand-in.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, TelegramStandIn } from './telegram-stand-in.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

const TIMES = { pollSeconds: 1, backoffMs: [60, 120, 240], refusedMs: 400, conflictMs: 300, emptyMinMs: 250, requestMs: 1500, outboxEveryMs: 100 };
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1';
const PIXEL = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const MINUTE = 60_000;

let telegram: TelegramStandIn;
let push: PushStandIn;
let tokenFile: string;
let world: World;
let runner: EventStream;
let skew = 0;

beforeAll(async () => {
  tokenFile = path.join(await tempDir('hub-device-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
});

const files = () =>
  boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Ada’s board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
  });

async function ready(handle: string): Promise<void> {
  world.addUser(handle);
  await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
  await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
  for (const view of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files: files() } });
}

async function startWorld(on = true): Promise<World> {
  const made = await createWorld({
    now: () => Date.now() + skew,
    routineTickMs: 0,
    lineTellTickMs: 0,
    deviceTickMs: 0,
    triggerTimeoutMs: 60_000,
    telegramTimes: TIMES,
    pushNet: push.net,
    config: { appName: 'Example', telegram: { tokenFile, apiUrl: telegram.url }, deviceNotifications: on },
  });
  made.hub.context.server!.channels.start();
  made.hub.context.server!.devices?.start();
  return made;
}

beforeEach(async () => {
  // Noon on the hub's clock: what is counted by the day stays in one day, however late the tests run.
  skew = new Date().setUTCHours(12, 0, 0, 0) - Date.now();
  telegram = await TelegramStandIn.start();
  push = await pushStandIn();
  world = await startWorld();
  await ready('alice');
  runner = await world.runner('alice');
  await vi.waitFor(() => expect(server().channels.state(idFor('alice')).telegram?.bot).toBe(STAND_IN_BOT), { timeout: 3000 });
});
afterEach(async () => {
  await world.close();
  await telegram.close();
  await push.close();
});

const server = () => world.hub.context.server!;
const channels = async (handle = 'alice') => (await world.api<ChannelsResponse>('GET', '/api/channels', { as: handle })).body;
const board = async (conversation = 'assistant', as = 'alice') => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as })).body.messages as ChatMessage[];

/** A device of `handle`, allowed as its page does it; its keys stay with the test, as a browser's stay with it. */
async function allow(handle: string, name: string, userAgent = IPHONE) {
  const device = makeDevice();
  const endpoint = push.endpoint(name);
  const res = await world.api<DeviceAllowedResponse>('POST', '/api/channels/device', { as: handle, headers: { 'user-agent': userAgent }, body: { endpoint, keys: { p256dh: device.p256dh, auth: device.auth } } });
  expect(res.status).toBe(201);
  return { ...device, endpoint, id: res.body.device.id, path: `/sub/${name}`, text: res.text };
}

/** The messages a device got, as it reads them. */
const got = (device: Awaited<ReturnType<typeof allow>>) =>
  push.pushed.filter((p) => p.path === device.path).map((p) => JSON.parse(decryptAsDevice(p.body, device).toString()) as { notification: { title: string; body: string; navigate: string; lang: string }; app_badge: string });

async function triggerOf(run: string): Promise<Record<string, any>> {
  return (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === run)).data as Record<string, any>;
}
async function answerRun(trigger: Record<string, any>, text: string): Promise<void> {
  await world.answer('alice', trigger.id, true);
  const res = await world.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text, error: null, commit: null }] } });
  expect(res.status).toBe(200);
}
/** A routine of alice's that tells its result on `tell`, run now and answered with `answer`. */
async function routineSays(answer: string, body: Record<string, unknown> = {}): Promise<void> {
  const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Brief me.', schedule: { kind: 'daily', times: ['07:00'] }, tell: ['device'], ...body } });
  expect(made.status).toBe(201);
  const started = await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' });
  expect(started.status).toBe(202);
  await answerRun(await triggerOf(started.body.run.id), answer);
}

describe('Settings, Notifications', () => {
  it('a device is allowed by its session, labelled by its browser and system, never handed back its address or keys; what is refused', async () => {
    const before = await channels();
    expect(before.device).toMatchObject({ devices: [], assistant: false, sentToday: 0, max: 10 });
    expect(Buffer.from(before.device!.key, 'base64url')).toHaveLength(65);
    // The key is the hub's, in its data folder beside hub.sqlite.
    expect(fs.existsSync(path.join(world.dataDir, VAPID_KEY_FILE))).toBe(true);
    const phone = await allow('alice', 'a1');
    expect(phone.text).not.toContain(phone.endpoint);
    expect(phone.text).not.toContain(phone.p256dh);
    expect(phone.text).not.toContain(phone.auth);
    const list = (await channels()).device!.devices;
    expect(list).toEqual([{ id: phone.id, label: 'Safari (iPhone)', since: expect.any(String) }]);
    expect(JSON.stringify(await channels())).not.toContain('push.test');
    // The same browser again keeps its entry.
    const again = await world.api<DeviceAllowedResponse>('POST', '/api/channels/device', { as: 'alice', body: { endpoint: phone.endpoint, keys: { p256dh: phone.p256dh, auth: phone.auth } } });
    expect(again.body.device.id).toBe(phone.id);
    // Refused: no known push service, http, a port of its own, keys of the wrong form, a token.
    const keys = { p256dh: phone.p256dh, auth: phone.auth };
    for (const endpoint of ['https://evil.example/sub/x', 'http://web.push.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://127.0.0.1/x']) {
      const res = await world.api('POST', '/api/channels/device', { as: 'alice', body: { endpoint, keys } });
      expect(res.status, endpoint).toBe(400);
      expect(res.body.error.code).toBe('not_push_service');
    }
    expect((await world.api('POST', '/api/channels/device', { as: 'alice', body: { endpoint: push.endpoint('a2'), keys: { p256dh: phone.p256dh, auth: 'AAAA' } } })).body.error.code).toBe('bad_keys');
    expect((await world.api('POST', '/api/channels/device', { token: 'alice', body: { endpoint: push.endpoint('a2'), keys } })).status).toBe(403);
    // At most 10.
    for (let i = 2; i <= 10; i++) await allow('alice', `a${i}`, PIXEL);
    const eleventh = await world.api('POST', '/api/channels/device', { as: 'alice', body: { endpoint: push.endpoint('a11'), keys } });
    expect(eleventh.status).toBe(409);
    expect(eleventh.body.error.code).toBe('too_many_devices');
    expect((await channels()).device!.devices[1]!.label).toBe('Chrome (Android)');
    // Removing: one's own only.
    world.addUser('bob');
    expect((await world.api('DELETE', `/api/channels/device/${phone.id}`, { as: 'bob' })).status).toBe(404);
    expect((await world.api<ChannelsResponse>('DELETE', `/api/channels/device/${phone.id}`, { as: 'alice' })).body.device!.devices).toHaveLength(9);
  });

  it('a browser another account had moves to the one that allows it now; the last device takes the switch with it', async () => {
    const shared = await allow('alice', 'shared');
    expect((await world.api('PATCH', '/api/channels/device', { as: 'alice', body: { assistant: true } })).body.device.assistant).toBe(true);
    world.addUser('bob');
    const res = await world.api<DeviceAllowedResponse>('POST', '/api/channels/device', { as: 'bob', body: { endpoint: shared.endpoint, keys: { p256dh: shared.p256dh, auth: shared.auth } } });
    expect(res.status).toBe(201);
    expect((await channels('alice')).device).toMatchObject({ devices: [], assistant: false });
    expect((await channels('bob')).device!.devices).toHaveLength(1);
    expect((await world.api('PATCH', '/api/channels/device', { as: 'alice', body: { assistant: true } })).body.error.code).toBe('no_device');
  });

  it('labels a device by its browser and system alone', () => {
    expect(deviceLabel(IPHONE)).toBe('Safari (iPhone)');
    expect(deviceLabel(PIXEL)).toBe('Chrome (Android)');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0')).toBe('Edge (Windows)');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 15.2; rv:146.0) Gecko/20100101 Firefox/146.0')).toBe('Firefox (Mac)');
    expect(deviceLabel(undefined)).toBe('');
    expect(firstLine('\n\n  Rain at noon.  \nMore after.')).toBe('Rain at noon.');
  });
});

describe('what reaches a device', () => {
  it('a routine’s result: its tile’s name, or its own, the first line, the address, and the number of what waits, the same as the bell’s', async () => {
    const phone = await allow('alice', 'r1');
    // Something waits: a routine a builder proposed.
    const builder = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'build', conversation: 'builder' } });
    const bt = await triggerOf(builder.body.run.id);
    await world.answer('alice', bt.id, true);
    expect((await world.api('POST', '/api/routines', { headers: { authorization: `Bearer ${bt.runToken}` }, body: { title: 'Proposed', prompt: 'p', schedule: { kind: 'daily', times: ['09:00'] } } })).status).toBe(201);
    const notices = (await world.api<NoticesResponse>('GET', '/api/notices', { as: 'alice' })).body;
    expect(notices.waiting).toBe(1);
    expect(notices.notices.filter((n) => n.group === 'waiting')).toHaveLength(1);

    await routineSays('Rain at noon.\n\nTake the **umbrella**.');
    await vi.waitFor(() => expect(got(phone)).toHaveLength(1));
    expect(got(phone)[0]).toEqual({
      web_push: 8030,
      notification: { title: 'Morning', body: 'Rain at noon.', navigate: 'http://localhost:4400/', lang: 'en', dir: 'ltr', silent: false },
      app_badge: '1',
    });
    const request = push.pushed[0]!;
    expect(request.headers).toMatchObject({ ttl: '86400', urgency: 'normal' });
    expect(String(request.headers.topic)).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(String(request.headers.topic)).not.toContain('alice');
    verifyVapid(String(request.headers.authorization), new URL(phone.endpoint).origin, Date.now() + skew);

    // A routine that keeps a tile current goes by the tile's name and opens the tile, in German for a German account.
    server().accounts.setLanguage(idFor('alice'), 'de');
    await routineSays('Zwei Aufgaben offen.', { title: 'Tasks', widget: 'todo' });
    await vi.waitFor(() => expect(got(phone)).toHaveLength(2));
    expect(got(phone)[1]!.notification).toMatchObject({ title: 'Todo', body: 'Zwei Aufgaben offen.', navigate: 'http://localhost:4400/widget/todo', lang: 'de' });
    expect((await channels()).device!.sentToday).toBe(2);
  });

  it('what the assistant tells, when the switch is on: the board’s name as the title; never to another account’s device', async () => {
    const mine = await allow('alice', 't1');
    await ready('bob');
    const theirs = await allow('bob', 't2');
    await world.api('PATCH', '/api/channels/device', { as: 'bob', body: { assistant: true } });
    const assistant = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'remind me', conversation: 'assistant' } });
    const at = await triggerOf(assistant.body.run.id);
    await world.answer('alice', at.id, true);
    const tell = (body: unknown) => world.api('POST', `/api/workspace/runs/${at.run}/tell`, { headers: { authorization: `Bearer ${at.runToken}` }, body });
    expect((await tell({ text: 'Leave now.' })).body.error.code).toBe('no_channel');
    expect((await world.api('PATCH', '/api/channels/device', { as: 'alice', body: { assistant: true } })).body.device.assistant).toBe(true);
    expect((await tell({ text: 'Leave now.\nThe 17:12 is cancelled.' })).body).toEqual({ told: [{ channel: 'device', sent: true }] });
    await vi.waitFor(() => expect(got(mine)).toHaveLength(1));
    expect(got(mine)[0]!.notification).toMatchObject({ title: 'Ada’s board', body: 'Leave now.', navigate: 'http://localhost:4400/' });
    expect((await board()).find((m) => m.notice === 'told')).toMatchObject({ channel: 'device', run: at.run });
    expect(got(theirs)).toEqual([]);
  });

  it('a tile’s line goes to Telegram and to the device: the tile’s name and the line; one with an address to the device alone', async () => {
    const phone = await allow('alice', 'l1');
    // The switch is offered with a device alone.
    expect((await world.api('PUT', '/api/tile-phone/todo', { as: 'alice' })).status).toBe(200);
    const { code } = (await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: 'alice' })).body;
    telegram.text(91001, code);
    await telegram.waitFor(() => telegram.to(91001).find((m) => m.text.includes('paired with @alice')));
    const t = Date.now() + skew;
    const iso = (ms: number) => new Date(ms).toISOString();
    expect((await world.api('PUT', '/api/now-lines', { as: 'alice', body: { widget: 'todo', lines: [{ text: 'Fold at 15:49', from: iso(t + 5 * MINUTE), until: iso(t + 35 * MINUTE) }] } })).status).toBe(200);
    await server().lineTells.tick();
    skew += 6 * MINUTE;
    await server().lineTells.tick();
    await telegram.waitFor(() => telegram.to(91001).find((m) => m.text === 'Tile "Todo": Fold at 15:49'));
    await vi.waitFor(() => expect(got(phone)).toHaveLength(1));
    expect(got(phone)[0]!.notification).toMatchObject({ title: 'Todo', body: 'Fold at 15:49', navigate: 'http://localhost:4400/widget/todo' });
    // Counted once Telegram has answered, a moment after the message is there.
    await vi.waitFor(async () => {
      const state = await channels();
      expect(state.telegram!.sentToday).toBeGreaterThanOrEqual(2);
      expect(state.device!.sentToday).toBe(1);
    });
    // An address: Telegram would make a link of it, a notification does not.
    const u = Date.now() + skew;
    await world.api('PUT', '/api/now-lines', { as: 'alice', body: { widget: 'todo', lines: [{ text: 'See example.org now', from: iso(u + MINUTE), until: iso(u + 30 * MINUTE) }] } });
    await server().lineTells.tick();
    skew += 2 * MINUTE;
    await server().lineTells.tick();
    await vi.waitFor(() => expect(got(phone)).toHaveLength(2));
    expect(got(phone)[1]!.notification.body).toBe('See example.org now');
    expect(telegram.to(91001).some((m) => m.text.includes('example.org'))).toBe(false);
    // Telegram unpaired: the device keeps the switch.
    expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
    expect(server().lineTells.state(await world.records('alice')).on).toEqual(['todo']);
    // The last phone channel gone: the switch goes.
    await world.api('DELETE', `/api/channels/device/${phone.id}`, { as: 'alice' });
    expect(server().lineTells.state(await world.records('alice')).on).toEqual([]);
  });

  it('counts toward the day’s 40 for the account, however many devices; past them the board says so, and a removed device gets nothing', async () => {
    const one = await allow('alice', 'c1');
    const two = await allow('alice', 'c2', PIXEL);
    await routineSays('First.');
    await vi.waitFor(() => expect(got(one).length + got(two).length).toBe(2));
    expect((await channels()).device!.sentToday).toBe(1);
    const day = (server().db.prepare(`SELECT day FROM channel_days WHERE user_id = '${idFor('alice')}' AND channel = 'device'`).get() as { day: string }).day;
    server().db.prepare(`UPDATE channel_days SET sent = 40 WHERE user_id = '${idFor('alice')}' AND channel = 'device' AND day = ?`).run(day);
    await routineSays('Too many.');
    await vi.waitFor(async () => expect((await board()).find((m) => m.notice === 'channel' && m.channel === 'device')).toMatchObject({ textSaid: { code: 'channel.device.daily_limit' } }));
    expect(push.pushed).toHaveLength(2);
    // A removed device: nothing more.
    server().db.prepare(`DELETE FROM channel_days WHERE user_id = '${idFor('alice')}'`).run();
    await world.api('DELETE', `/api/channels/device/${two.id}`, { as: 'alice' });
    await routineSays('After.');
    await vi.waitFor(() => expect(got(one)).toHaveLength(2));
    expect(got(two)).toHaveLength(1);
  });
});

describe('when the hub ends every session of an account', () => {
  it('a new password and a reset take the account’s devices with them, and nothing more is sent there; another account’s stay', async () => {
    await ready('bob');
    const theirs = await allow('bob', 'b1');
    const first = await allow('alice', 'p1');
    await world.api('PATCH', '/api/channels/device', { as: 'alice', body: { assistant: true } });
    // Something waits to go out to it when the password changes.
    push.status.set(first.path, 500);
    await routineSays('Before.');
    await vi.waitFor(() => expect(push.pushed.filter((p) => p.path === first.path)).toHaveLength(1));
    expect(server().db.prepare(`SELECT COUNT(*) AS n FROM device_outbox WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 1 });
    server().accounts.setPassword(idFor('alice'), 'a new hash');
    world.session('alice');
    expect((await channels('alice')).device).toMatchObject({ devices: [], assistant: false });
    expect(server().db.prepare(`SELECT COUNT(*) AS n FROM device_outbox WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 0 });
    expect(server().db.prepare(`SELECT COUNT(*) AS n FROM channel_links WHERE user_id = '${idFor('alice')}' AND channel = 'device'`).get()).toEqual({ n: 0 });
    skew += 60_000;
    await server().devices!.pump();
    await routineSays('After the new password.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(push.pushed.filter((p) => p.path === first.path)).toHaveLength(1);

    // A reset by its link, likewise.
    const second = await allow('alice', 'p2');
    const code = server().accounts.createPasswordReset(idFor('alice'));
    expect(server().accounts.completePasswordReset(code, 'another hash')).not.toBeNull();
    world.session('alice');
    expect((await channels('alice')).device!.devices).toEqual([]);
    await routineSays('After the reset.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(got(second)).toEqual([]);
    // Bob's device was never touched.
    expect((await channels('bob')).device!.devices.map((d) => d.id)).toEqual([theirs.id]);
  });
});

describe('what the push service answers', () => {
  it('410 takes the device away and the board says so; 429 waits its Retry-After; 500 is tried again; 400 is refused and said', async () => {
    const gone = await allow('alice', 'gone');
    push.status.set(gone.path, 410);
    await routineSays('One.');
    await vi.waitFor(async () => expect((await channels()).device!.devices).toEqual([]));
    expect((await board()).find((m) => m.channel === 'device')).toMatchObject({ textSaid: { code: 'channel.device.gone', values: { label: 'Safari (iPhone)' } } });

    const busy = await allow('alice', 'busy');
    push.status.set(busy.path, { status: 429, retryAfter: 30 });
    await routineSays('Two.');
    await vi.waitFor(() => expect(push.pushed.filter((p) => p.path === busy.path)).toHaveLength(1));
    push.status.set(busy.path, 500);
    skew += 31_000;
    await server().devices!.pump();
    // After the 429's wait it went again; its 500 is tried again 10 s after it was queued, which had
    // passed, and once more a minute after it.
    expect(push.pushed.filter((p) => p.path === busy.path)).toHaveLength(3);
    await server().devices!.pump();
    expect(push.pushed.filter((p) => p.path === busy.path)).toHaveLength(3);
    push.status.delete(busy.path);
    skew += 30_000;
    await server().devices!.pump();
    expect(got(busy)).toHaveLength(4);
    expect(server().db.prepare('SELECT COUNT(*) AS n FROM device_outbox').get()).toEqual({ n: 0 });
    expect(server().db.prepare('SELECT last_ok FROM devices WHERE id = ?').get(busy.id)).toEqual({ last_ok: expect.any(String) });

    push.status.set(busy.path, 400);
    await routineSays('Three.');
    await vi.waitFor(async () => expect((await board()).some((m) => m.channel === 'device' && m.textSaid?.code === 'channel.device.refused')).toBe(true));
    expect((await channels()).device!.devices).toHaveLength(1);
  });
});

describe('switched off', () => {
  it('DEVICE_NOTIFICATIONS off: no block, no route, no key, and nothing is sent', async () => {
    await world.close();
    world = await startWorld(false);
    await ready('carol');
    expect(server().devices).toBeNull();
    expect((await channels('carol')).device).toBeNull();
    const device = makeDevice();
    expect((await world.api('POST', '/api/channels/device', { as: 'carol', body: { endpoint: push.endpoint('off'), keys: { p256dh: device.p256dh, auth: device.auth } } })).status).toBe(404);
    expect((await world.api('PATCH', '/api/channels/device', { as: 'carol', body: { assistant: true } })).status).toBe(404);
    expect((await world.api('DELETE', '/api/channels/device/dev_x', { as: 'carol' })).status).toBe(404);
    expect(fs.existsSync(path.join(world.dataDir, VAPID_KEY_FILE))).toBe(false);
    expect(server().channels.tellLine(idFor('carol'), { telegram: null, title: 'T', text: 'x', widget: 'todo' })).toBe(false);
    expect(push.pushed).toEqual([]);
  });
});

describe('the setting', () => {
  it('DEVICE_NOTIFICATIONS is on unless switched off, in server mode, and offered only where a browser gives push: https or this machine', () => {
    const config = (env: Record<string, string>) => loadConfig({ MODE: 'server', ...env }, []);
    expect(config({}).deviceNotifications).toBe(true);
    expect(config({ DEVICE_NOTIFICATIONS: 'off' }).deviceNotifications).toBe(false);
    expect(() => config({ DEVICE_NOTIFICATIONS: 'maybe' })).toThrow(/DEVICE_NOTIFICATIONS must be "on" or "off"/);
    expect(loadConfig({ MODE: 'local' }, []).deviceNotifications).toBe(false);
    const on = (origin: string, deviceNotifications = true) => devicePushOn({ mode: 'server', deviceNotifications, publicOrigin: origin });
    expect(on('https://board.example.org')).toBe(true);
    expect(on('http://localhost:4400')).toBe(true);
    expect(on('http://127.0.0.1:4400')).toBe(true);
    expect(on('http://board.example.org')).toBe(false);
    expect(on('http://192.168.1.20:4400')).toBe(false);
    expect(on('https://board.example.org', false)).toBe(false);
  });
});
