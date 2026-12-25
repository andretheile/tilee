// A person's chat with the server's bot in Telegram: how a code from Settings makes it theirs, what strangers are told, and
// how far anybody comes by guessing. What becomes of the messages in it is in telegram.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { channelsOf } from '../support/assistant.ts';
import { STAND_IN_BOT } from '../support/telegram-stand-in.ts';
import { createTelegramWorld, isPaired, pairingCode, pairTelegram, STRANGER, type TelegramWorld } from '../support/telegram-world.ts';
import type { ChannelsResponse } from '../support/types.ts';
import { closeWorlds } from '../support/world.ts';

const MINUTE_MS = 60_000;

let world: TelegramWorld;
beforeEach(async () => {
  world = await createTelegramWorld();
  await world.addUsers('alice', 'bert');
});
afterEach(closeWorlds);

/** What the server has on its disk of all accounts, as bytes. */
const kept = () => Buffer.concat(['hub.sqlite', 'hub.sqlite-wal'].map((name) => path.join(world.dataDir, name)).filter((file) => fs.existsSync(file)).map((file) => fs.readFileSync(file)));
/** Codes of the right form that nobody was shown. */
const wrong = (chat: number, count = 5) => [...'EFGHJ'].slice(0, count).map((last) => world.telegram.text(chat, `WRNG-XYZA-BCD${last}`)).at(-1)!;

it('a code shown to a signed-in session pairs the chat that sends it, once', async () => {
  expect((await world.api('POST', '/api/channels/telegram/pairing', { token: 'alice' })).status).toBe(403);
  expect((await world.api('GET', '/api/channels', { token: 'alice' })).status).toBe(403);
  const { code, link, expiresAt } = await pairingCode(world, 'alice');
  const bare = code.replaceAll('-', '');
  expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  expect(link).toBe(`https://t.me/${STAND_IN_BOT}?start=${bare}`);
  const before = await channelsOf(world, 'alice');
  expect(before.telegram).toMatchObject({ paired: false, pairingUntil: expiresAt, bot: STAND_IN_BOT });
  // The code is shown once, in the answer that made it: not in what the page reads again, nor on the disk.
  expect(JSON.stringify(before)).not.toContain(bare);
  expect(kept().includes(bare)).toBe(false);
  world.telegram.text(70001, `/start ${bare.toLowerCase()}`);
  expect((await world.said(70001, 'paired with @alice on Example')).body).not.toHaveProperty('parse_mode');
  expect((await channelsOf(world, 'alice')).telegram).toMatchObject({ paired: true, pairingUntil: null });
  // Used up: another chat that sends it is a stranger, and the first chat stays alice's.
  world.telegram.text(70002, code);
  await world.said(70002, STRANGER);
  expect(await isPaired(world, 'alice')).toBe(true);
});

it('a wrong code, an expired code, an unknown chat and a group get the fixed sentence or nothing, and nothing of them is kept', async () => {
  const chat = 987_654_321_012;
  const answers = async (count: number) => (await world.telegram.waitFor(() => world.telegram.to(chat).length === count && world.telegram.to(chat))).at(-1)!.text;
  world.telegram.text(chat, 'ABCD-EFGH-JKLM');
  expect(await answers(1)).toContain(STRANGER);
  world.telegram.text(chat, 'hello there');
  expect(await answers(2)).toContain(STRANGER);
  const { code } = await pairingCode(world, 'alice');
  await world.pass(10 * MINUTE_MS + 1000);
  world.telegram.text(chat, code);
  expect(await answers(3)).toContain(STRANGER);
  expect(await isPaired(world, 'alice')).toBe(false);
  // A group with a good code: answered not at all, paired with nothing.
  const fresh = await pairingCode(world, 'alice');
  world.telegram.text(-100_222_333, fresh.code, 'group');
  world.telegram.text(-100_222_333, fresh.code, 'channel');
  await world.taken(world.telegram.text(70010, 'after the group'));
  expect(world.telegram.to(-100_222_333)).toEqual([]);
  expect(await isPaired(world, 'alice')).toBe(false);
  // Nothing of a stranger is kept: no row names it, and nothing on the disk holds its number.
  expect(kept().includes(String(chat))).toBe(false);
  for (const table of ['channel_links', 'telegram_inbox', 'telegram_outbox']) expect(world.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
});

it('wrong codes are limited per chat and in all: past the limit even the right code pairs nothing', async () => {
  const { code } = await pairingCode(world, 'alice');
  wrong(71000);
  world.telegram.text(71000, code);
  await world.taken(world.telegram.text(71001, 'marker'));
  expect(await isPaired(world, 'alice')).toBe(false);
  // Another chat with the same code pairs.
  world.telegram.text(71002, code);
  await world.said(71002, 'paired with @alice');
  // Twenty chats with five wrong codes each shut out nobody: a fresh chat with a right code pairs.
  expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
  const again = await pairingCode(world, 'alice');
  for (let chat = 0; chat < 20; chat++) wrong(72000 + chat);
  world.telegram.text(73000, again.code);
  await world.said(73000, 'paired with @alice');
  // The fixed sentence has a budget for the whole server: far fewer than a hundred answers went out.
  expect(world.telegram.sent.filter(({ text }) => text.includes(STRANGER)).length).toBeLessThanOrEqual(30);
});

it('after 5,000 wrong codes from all chats together in 10 minutes even a right code pairs nothing', async () => {
  const { code } = await pairingCode(world, 'alice');
  for (let chat = 0; chat < 1000; chat++) wrong(1_000_000 + chat);
  world.telegram.text(73100, code);
  const last = world.telegram.text(73101, 'marker');
  await world.telegram.waitFor(() => world.telegram.seen.some(({ method, body }) => method === 'getUpdates' && Number(body.offset) > last), 20_000);
  expect(await isPaired(world, 'alice')).toBe(false);
}, 40_000);

it('a paired chat stays its account’s, whatever code it sends', async () => {
  await pairTelegram(world, world.telegram, 'alice', 74002);
  // Another account's code, from a chat that is alice's (a link someone sent her): refused, naming alice; nothing moves.
  const bait = await pairingCode(world, 'bert');
  world.telegram.text(74002, `/start ${bait.code.replaceAll('-', '')}`);
  expect((await world.said(74002, 'This chat is paired with @alice on Example, so that code was not used')).text).toContain('unpair it first on the board of @alice, in Settings, Notifications');
  expect([await isPaired(world, 'alice'), await isPaired(world, 'bert')]).toEqual([true, false]);
  // Its own code pairs it again.
  world.telegram.text(74002, (await pairingCode(world, 'alice')).code);
  await world.telegram.waitFor(() => world.telegram.to(74002).filter(({ text }) => text.includes('paired with @alice')).length === 3);
  // Unpaired on the board, its number is forgotten, and it may be bert's.
  expect((await world.api<ChannelsResponse>('DELETE', '/api/channels/telegram', { as: 'alice' })).body.telegram?.paired).toBe(false);
  expect(world.db.prepare("SELECT COUNT(*) AS n FROM channel_links WHERE chat_id = '74002'").get()).toEqual({ n: 0 });
  world.telegram.text(74002, 'hello?');
  await world.said(74002, STRANGER);
  world.telegram.text(74002, bait.code);
  await world.said(74002, 'paired with @bert');
});

it('a paired chat whose code-shaped message finds its tries used up is told so', async () => {
  await pairTelegram(world, world.telegram, 'alice', 80201);
  wrong(80201);
  world.telegram.text(80201, 'WRNG-XYZA-BCDK');
  await world.said(80201, 'this chat has sent too many codes in the last 10 minutes');
});
