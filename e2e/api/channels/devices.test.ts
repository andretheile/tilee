// Notifications on people's phones and computers: which device they allow in Settings, what reaches it and how it reads
// there, and what becomes of one whose push service does not take the message.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channelsOf, letTell, madeRoutine, messagesOf, remarks, withAssistant, type Assistant } from '../support/assistant.ts';
import { boardFiles, publish } from '../support/board.ts';
import { createDeviceWorld, PIXEL, type DeviceWorld } from '../support/device-world.ts';
import { verifyVapid } from '../support/push-stand-in.ts';
import { createTelegramWorld, pairTelegram } from '../support/telegram-world.ts';
import { NotStarted } from '../support/trial.ts';
import type { BoardResponse, ChannelsResponse, NoticesResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const NOON = '2026-12-01T12:00:00.000Z';
const MINUTE_MS = 60_000;
const KEY_FILE = 'vapid-key.pem';

let world: DeviceWorld;
let assistant: Assistant;
const start = async (on: DeviceWorld): Promise<void> => {
  world = on;
  await joined('alice');
  assistant = await withAssistant(world, 'alice');
};
beforeEach(async () => start(await createDeviceWorld({ at: NOON })));
afterEach(closeWorlds);

async function joined(handle: string): Promise<void> {
  await world.addUser(handle);
  await publish(world, handle, boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Ada’s board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }) }));
}
const ofDevices = async (handle = 'alice', on: World = world) => (await channelsOf(on, handle)).device!;
/** A routine of Alice's says this, which reaches her devices. */
const routineSays = async (text: string, title = 'Morning', more = {}): Promise<void> => assistant.reports(await madeRoutine(world, 'alice', title, { tell: ['device'], ...more }), text);
/** The time passes, and what waited for it goes. */
const later = async (ms: number): Promise<void> => {
  await world.pass(ms);
  await world.round('devices');
  await world.settled();
};

describe('Settings, Notifications', () => {
  it('a person allows a device from its own browser, which is named by its browser and system, and never told back with its address or keys', async () => {
    const before = await ofDevices();
    expect(before).toMatchObject({ devices: [], assistant: false, sentToday: 0, max: 10 });
    expect(Buffer.from(before.key, 'base64url')).toHaveLength(65);
    const phone = await world.device('alice');
    expect((await ofDevices()).devices).toEqual([{ id: phone.id, label: 'Safari (iPhone)', since: NOON }]);
    // The same browser again keeps its entry.
    const again = await phone.allowedBy(world, 'alice');
    expect(again.body.device.id).toBe(phone.id);
    const told = `${again.text}${JSON.stringify(await channelsOf(world, 'alice'))}`;
    for (const secret of [phone.endpoint, phone.keys.p256dh, phone.keys.auth]) expect(told).not.toContain(secret);

    const labels = {
      'Chrome (Android)': PIXEL,
      'Edge (Windows)': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
      'Firefox (Mac)': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15.2; rv:146.0) Gecko/20100101 Firefox/146.0',
      '': 'something else',
    };
    for (const userAgent of Object.values(labels)) {
      await world.pass(1000);
      await world.device('alice', userAgent);
    }
    expect((await ofDevices()).devices.map(({ label }) => label).slice(1)).toEqual(Object.keys(labels));
  });

  it('only a push service that is known, with keys that are keys, and only from the page; ten of them; each person removes their own', async () => {
    const { keys } = world.newDevice();
    const allow = (endpoint: string, more = {}) => world.api('POST', '/api/channels/device', { as: 'alice', body: { endpoint, keys: { ...keys, ...more } } });
    const refused = [
      'http://web.push.apple.com/x',
      'https://web.push.apple.com:8443/x',
      'https://push.apple.com.evil.example/x',
      'https://evilfcm.googleapis.com/x',
      'https://notify.windows.com/x',
      'https://127.0.0.1/x',
      'https://user:pw@web.push.apple.com/x',
      'not an address',
    ];
    for (const endpoint of refused) {
      const { status, body } = await allow(endpoint);
      expect([status, body.error.code], endpoint).toEqual([400, 'not_push_service']);
    }
    expect((await allow(`https://web.push.apple.com/${'a'.repeat(3000)}`)).status).toBe(400);
    for (const wrong of [{ auth: 'AAAA' }, { p256dh: Buffer.alloc(65, 4).toString('base64url') }, { p256dh: 'not base64!' }]) expect((await allow(world.newDevice().endpoint, wrong)).body.error.code).toBe('bad_keys');
    expect((await world.api('POST', '/api/channels/device', { token: 'alice', body: { endpoint: world.newDevice().endpoint, keys } })).status).toBe(403);

    const known = [
      'https://web.push.apple.com/QGw8abc',
      'https://api.push.apple.com/3/device/x',
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA',
      'https://web.push.apple.com:443/x',
    ];
    for (const endpoint of known) expect((await allow(endpoint)).status, endpoint).toBe(201);
    const mine = await world.device('alice');
    for (let count = known.length + 1; count < 10; count++) await world.device('alice');
    const eleventh = await world.newDevice().allowedBy(world, 'alice');
    expect([eleventh.status, eleventh.body.error.code]).toEqual([409, 'too_many_devices']);
    await world.addUser('bob');
    expect((await world.api('DELETE', `/api/channels/device/${mine.id}`, { as: 'bob' })).status).toBe(404);
    expect((await world.api<ChannelsResponse>('DELETE', `/api/channels/device/${mine.id}`, { as: 'alice' })).body.device!.devices).toHaveLength(9);
  });

  it('a browser that was another account’s is the one’s that allows it now; with the last device the switch for the assistant goes', async () => {
    const shared = await world.device('alice');
    await letTell(world, 'alice', 'device');
    await world.addUser('bob');
    expect((await shared.allowedBy(world, 'bob')).status).toBe(201);
    expect(await ofDevices()).toMatchObject({ devices: [], assistant: false });
    expect((await ofDevices('bob')).devices).toHaveLength(1);
    expect((await world.api('PATCH', '/api/channels/device', { as: 'alice', body: { assistant: true } })).body.error.code).toBe('no_device');
  });
});

describe('what reaches a device', () => {
  it('a routine’s result: the title, the first line, where it leads, and the number of what waits, as the bell has it', async () => {
    const phone = await world.device('alice');
    const builder = await assistant.asked('build', 'builder');
    expect((await world.api('POST', '/api/routines', { token: builder.runToken, body: { title: 'Proposed', prompt: 'p', schedule: { kind: 'daily', times: ['09:00'] } } })).status).toBe(201);
    expect((await world.api<NoticesResponse>('GET', '/api/notices', { as: 'alice' })).body.waiting).toBe(1);
    await assistant.answers(builder, 'Proposed.');

    await routineSays('\n\n  Rain at noon.  \nTake the **umbrella**.');
    await phone.says(1);
    expect(phone.shown).toEqual([
      { web_push: 8030, notification: { title: 'Morning', body: 'Rain at noon.', navigate: `${world.origin}/`, lang: 'en', dir: 'ltr', silent: false }, app_badge: '1' },
    ]);
    const [{ headers }] = phone.came as [(typeof phone.came)[0]];
    expect(headers).toMatchObject({ ttl: '86400', urgency: 'normal', 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream' });
    expect(headers.topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // Nothing of the server but its key and its address.
    expect([headers.cookie, headers.referer]).toEqual([undefined, undefined]);
    const { key, sub } = verifyVapid(String(headers.authorization), new URL(phone.endpoint).origin, Date.parse(NOON));
    expect([key, sub]).toEqual([(await ofDevices()).key, expect.stringContaining('localhost')]);

    // One that keeps a tile goes by the tile's name and leads there; German for who reads German.
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);
    await routineSays('Zwei Aufgaben offen.', 'Tasks', { widget: 'todo' });
    await phone.says(2);
    expect(phone.shown[1]!.notification).toMatchObject({ title: 'Todo', body: 'Zwei Aufgaben offen.', navigate: `${world.origin}/widget/todo`, lang: 'de' });
    // The same token goes to the same push service for a while, as Apple asks for.
    expect(phone.came[1]!.headers.authorization).toBe(headers.authorization);
    expect((await ofDevices()).sentToday).toBe(2);
  });

  it('a long line is cut, so that a push service takes it', async () => {
    const phone = await world.device('alice');
    await routineSays('ä😀'.repeat(2500));
    const [[, body]] = (await phone.says(1)) as [[string, string]];
    expect(body).toMatch(/^ä😀.*…$/u);
    expect(body).not.toMatch(/\p{Surrogate}/u);
    expect(phone.came[0]!.body.length).toBeLessThanOrEqual(4096);
  });

  it('what the assistant tells by itself, once the person lets it: under the board’s name, and never on another’s device', async () => {
    const mine = await world.device('alice');
    await joined('bob');
    const theirs = await world.device('bob');
    await letTell(world, 'bob', 'device');
    const run = await assistant.asked('remind me');
    expect((await assistant.tells(run, 'Leave now.')).body.error.code).toBe('no_channel');
    await letTell(world, 'alice', 'device');
    expect((await assistant.tells(run, 'Leave now.\nThe 17:12 is cancelled.')).body).toEqual({ told: [{ channel: 'device', sent: true }] });
    expect(await mine.says(1)).toEqual([['Ada’s board', 'Leave now.']]);
    expect(mine.shown[0]!.notification.navigate).toBe(`${world.origin}/`);
    expect((await messagesOf(world, 'alice')).find(({ notice }) => notice === 'told')).toMatchObject({ channel: 'device', run: run.run });
    expect(theirs.came).toEqual([]);
  });

  it('one a message, however many devices, and forty a day; then the board says so. A removed device gets nothing more', async () => {
    const [one, two] = [await world.device('alice'), await world.device('alice', PIXEL)];
    await letTell(world, 'alice', 'device');
    await routineSays('First.');
    await Promise.all([one.says(1), two.says(1)]);
    expect((await ofDevices()).sentToday).toBe(1);
    await world.api('DELETE', `/api/channels/device/${two.id}`, { as: 'alice' });
    await assistant.tellsMany('device', 39);
    await one.says(40);
    await routineSays('Too many.');
    await waitFor(async () => (await remarks(world, 'alice')).length > 0);
    expect(await remarks(world, 'alice')).toEqual(['channel.device.daily_limit']);
    await world.pass(24 * 60 * MINUTE_MS);
    await routineSays('A new day.');
    expect((await one.says(41)).at(-1)).toEqual(['Morning', 'A new day.']);
    expect(two.came).toHaveLength(1);
  }, 30_000);
});

describe('a line that a tile shows', () => {
  const lineFor = async (text: string, inMinutes: number): Promise<void> => {
    const now = await world.now();
    const iso = (minutes: number) => new Date(now + minutes * MINUTE_MS).toISOString();
    expect((await world.api('PUT', '/api/now-lines', { as: 'alice', body: { widget: 'todo', lines: [{ text, from: iso(inMinutes), until: iso(inMinutes + 30) }] } })).status).toBe(200);
    await world.round('line-tells');
    await world.pass((inMinutes + 1) * MINUTE_MS);
    await world.round('line-tells');
  };
  /** The tiles whose lines go to her phone. */
  const isOn = async () => (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.phone?.on;

  it('goes to Telegram and to the devices of who wants it on their phone; one with an address to the devices alone, where nothing makes a link of it', async () => {
    const on = await createDeviceWorld({ at: NOON }, createTelegramWorld);
    await start(on);
    const phone = await world.device('alice');
    expect((await world.api('PUT', '/api/tile-phone/todo', { as: 'alice' })).status).toBe(200);
    await pairTelegram(on, on.telegram, 'alice', 91001);
    await lineFor('Fold at 15:49', 5);
    await on.said(91001, 'Tile "Todo": Fold at 15:49');
    expect(await phone.says(1)).toEqual([['Todo', 'Fold at 15:49']]);
    expect(phone.shown[0]!.notification.navigate).toBe(`${world.origin}/widget/todo`);
    await lineFor('See example.org now', 1);
    expect((await phone.says(2))[1]).toEqual(['Todo', 'See example.org now']);
    await on.settled();
    expect(on.telegram.to(91001).some(({ text }) => text.includes('example.org'))).toBe(false);
    // The switch stays as long as there is a phone.
    expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
    expect(await isOn()).toEqual(['todo']);
    await world.api('DELETE', `/api/channels/device/${phone.id}`, { as: 'alice' });
    expect(await isOn()).toBeUndefined();
    await world.device('alice');
    expect(await isOn()).toEqual([]);
  });
});

describe('what the push service says', () => {
  it('410: the device is gone, and the board says which', async () => {
    const phone = await world.device('alice');
    phone.answers(410);
    await routineSays('One.');
    await waitFor(async () => (await ofDevices()).devices.length === 0);
    expect((await messagesOf(world, 'alice')).find(({ channel }) => channel === 'device')).toMatchObject({ textSaid: { code: 'channel.device.gone', values: { label: 'Safari (iPhone)' } } });
  });

  it('429: again after the time it says; 500: again and again, each time later; 400: not again, and the board says so', async () => {
    const phone = await world.device('alice');
    phone.answers({ status: 429, retryAfter: 30 });
    await routineSays('Two.');
    await phone.says(1);
    phone.answers(500);
    await later(29_000);
    expect(phone.came).toHaveLength(1);
    // Its own time to try again, ten seconds after the first, is over by then: twice.
    await later(2000);
    expect(phone.came).toHaveLength(3);
    await later(0);
    expect(phone.came).toHaveLength(3);
    phone.answers(null);
    await later(30_000);
    expect(await phone.says(4)).toEqual(Array(4).fill(['Morning', 'Two.']));
    await later(60 * MINUTE_MS);
    expect(phone.came).toHaveLength(4);
    expect(await remarks(world, 'alice')).toEqual([]);

    phone.answers(400);
    await routineSays('Three.');
    await waitFor(async () => (await remarks(world, 'alice')).length > 0);
    expect(await remarks(world, 'alice')).toEqual(['channel.device.refused']);
    expect((await ofDevices()).devices).toHaveLength(1);
    await later(60 * MINUTE_MS);
    expect(phone.came).toHaveLength(5);
  });
});

it('a new password takes the account’s devices with it, and what waited for them; another account’s stay', async () => {
  await world.addUser('bob');
  await world.device('bob');
  const phone = await world.device('alice');
  await letTell(world, 'alice', 'device');
  phone.answers(500);
  await routineSays('Before.');
  await phone.says(1);
  const code = (await world.admin('reset-password', 'alice')).split('/').at(-1);
  expect((await world.api('POST', `/api/password-resets/${code}`, { body: { password: 'another long password 2' } })).status).toBe(200);
  await world.session('alice');
  phone.answers(null);
  expect(await ofDevices()).toMatchObject({ devices: [], assistant: false });
  await later(60 * MINUTE_MS);
  await routineSays('After.');
  const next = await world.device('alice');
  await routineSays('With a new device.');
  await next.says(1);
  expect(phone.came).toHaveLength(1);
  expect((await ofDevices('bob')).devices).toHaveLength(1);
});

describe('the server', () => {
  it('keeps its key in a file that it alone reads, the same from start to start; one that is damaged stops the start', async () => {
    const file = path.join(world.dataDir, KEY_FILE);
    const { key } = await ofDevices();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    await world.restart();
    expect((await ofDevices()).key).toBe(key);
    await expect(world.restart(() => fs.writeFileSync(file, 'garbage'))).rejects.toThrow(/damaged/);
  });

  it('switched off by its operator there is nothing of devices, neither route nor key', async () => {
    const off = await createWorld({ env: { DEVICE_NOTIFICATIONS: 'off' } });
    await off.addUser('carol');
    expect((await channelsOf(off, 'carol')).device).toBeNull();
    expect((await world.newDevice().allowedBy(off, 'carol')).status).toBe(404);
    expect((await off.api('PATCH', '/api/channels/device', { as: 'carol', body: { assistant: true } })).status).toBe(404);
    expect((await off.api('DELETE', '/api/channels/device/dev_x', { as: 'carol' })).status).toBe(404);
    expect(fs.existsSync(path.join(off.dataDir, KEY_FILE))).toBe(false);
    await expect(createWorld({ env: { DEVICE_NOTIFICATIONS: 'maybe' } })).rejects.toThrow(NotStarted);
    await expect(createWorld({ env: { DEVICE_NOTIFICATIONS: 'maybe' } })).rejects.toThrow(/DEVICE_NOTIFICATIONS must be "on" or "off"/);
  });

  it('offers them where a browser gives push: over https, or on this machine', async () => {
    const offered = async (origin: string | undefined): Promise<boolean> => {
      const on = await createWorld({ env: { DEVICE_NOTIFICATIONS: undefined, ...(origin ? { PUBLIC_ORIGIN: origin } : {}) } });
      await on.addUser('dora');
      return (await channelsOf(on, 'dora')).device !== null;
    };
    expect([await offered('https://board.example.org'), await offered(undefined)]).toEqual([true, true]);
    expect([await offered('http://board.example.org'), await offered('http://192.168.1.20:4400')]).toEqual([false, false]);
  });
});
