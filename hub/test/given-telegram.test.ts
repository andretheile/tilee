// Files that go out through a channel, against the stand-in for Telegram (which speaks multipart)
// and the stand-in relay for mail: a file Telegram refuses or limits is told by its name and never
// makes the text go out twice; a picture beyond a photo's limits goes as a document; each file
// counts toward the day's 40; one account's large files hold up nobody's text; by mail a file is
// named, not attached.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { photoFits } from '../src/channels.ts';
import type { ChatMessage, ChatResponse, TelegramPairingResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, type EventStream } from './helpers.ts';
import { createMailWorld, type MailWorld } from './mail-world.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, TelegramStandIn } from './telegram-stand-in.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);
const TIMES = { pollSeconds: 1, backoffMs: [60, 120, 240], refusedMs: 400, conflictMs: 300, emptyMinMs: 250, requestMs: 1500, outboxEveryMs: 100 };

let telegram: TelegramStandIn;
let tokenFile: string;
let world: World;
const runners = new Map<string, EventStream>();

beforeAll(async () => {
  tokenFile = path.join(await tempDir('hub-telegram-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
});
beforeEach(async () => {
  telegram = await TelegramStandIn.start();
  world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 60_000, telegramTimes: TIMES, telegramOfflineWaitMs: 300, givenSweepMs: 0, config: { appName: 'Tilee', telegram: { tokenFile, apiUrl: telegram.url } } });
  world.hub.context.server!.channels.start();
  runners.clear();
});
afterEach(async () => {
  await world.close();
  await telegram.close();
});

const server = () => world.hub.context.server!;

/** An account with a workspace, its chat paired with `chat`, told by the assistant there. */
async function pairedAccount(handle: string, chat: number): Promise<void> {
  world.addUser(handle);
  await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
  await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
  await world.api('PUT', '/api/workspace/snapshot/draft', { token: handle, body: { commit: 'abc1234', files: boardFiles() } });
  runners.set(handle, await world.runner(handle));
  await vi.waitFor(() => expect(server().channels.state(idFor(handle)).telegram?.bot).toBe(STAND_IN_BOT), { timeout: 3000 });
  const { code } = (await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: handle })).body;
  telegram.text(chat, code);
  await telegram.waitFor(() => telegram.to(chat).find((m) => m.text.includes(`paired with @${handle}`)));
  expect((await world.api('PATCH', '/api/channels/telegram', { as: handle, body: { assistant: true } })).status).toBe(200);
}

async function assistantRun(handle: string): Promise<{ run: string; runToken: string }> {
  const sent = await world.api('POST', '/api/chat/messages', { as: handle, body: { text: 'make me a chart', conversation: 'assistant' } });
  const trigger = (await runners.get(handle)!.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
  await world.answer(handle, trigger.id!, true);
  return { run: trigger.run!, runToken: trigger.runToken! };
}

async function give(handle: string, bytes: Buffer, name: string): Promise<{ ref: string; id: string }> {
  const res = await world.api('POST', '/api/workspace/files', {
    token: handle,
    raw: bytes,
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), 'x-file-name': encodeURIComponent(name) },
  });
  expect(res.status, res.text).toBe(201);
  return { ref: res.body.ref, id: res.body.id };
}

const tell = (run: { run: string; runToken: string }, text: string, files: string[] = []) =>
  world.api('POST', `/api/workspace/runs/${run.run}/tell`, { headers: { authorization: `Bearer ${run.runToken}` }, body: { text, ...(files.length ? { files } : {}) } });
const board = async (handle = 'alice') => (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: handle })).body.messages as ChatMessage[];
const png = (width = 40, height = 30) => sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 200 } } }).png().toBuffer();
const texts = (chat: number, part: string) => telegram.to(chat).filter((m) => m.text.includes(part));

describe('files through Telegram', () => {
  it('the text goes once, then each file as a message of its own: a picture as a photo, encoded anew, a file as a document; each counts toward the day', async () => {
    await pairedAccount('alice', 81001);
    const run = await assistantRun('alice');
    // As the workspace made it: with a chunk of text of its own, which no re-encoded picture keeps.
    const made = await png();
    const text = Buffer.from('tEXtComment\0made by a script');
    const chunk = Buffer.alloc(12 + text.length - 4);
    chunk.writeUInt32BE(text.length - 4, 0);
    text.copy(chunk, 4);
    chunk.writeUInt32BE(zlib.crc32(text) >>> 0, 8 + text.length - 4);
    const picture = Buffer.concat([made.subarray(0, 33), chunk, made.subarray(33)]);
    const chart = await give('alice', picture, 'chart.png');
    const route = await give('alice', Buffer.from('<gpx><trk/></gpx>\n'), 'route.gpx');
    const told = await tell(run, 'Here is your week.', [chart.ref, route.ref]);
    expect(told.body).toEqual({ told: [{ channel: 'telegram', sent: true }] });
    await telegram.waitFor(() => telegram.filesTo(81001).length === 2);
    expect(texts(81001, 'Here is your week.')).toHaveLength(1);
    const [photo, document] = telegram.filesTo(81001);
    expect(photo).toMatchObject({ method: 'sendPhoto', field: 'photo', name: 'chart.png', type: 'image/png' });
    expect(photo!.bytes.equals(picture)).toBe(false);
    expect(photo!.bytes.includes(Buffer.from('made by a script'))).toBe(false);
    expect(await sharp(photo!.bytes).metadata()).toMatchObject({ format: 'png', width: 40, height: 30 });
    expect(document).toMatchObject({ method: 'sendDocument', field: 'document', name: 'route.gpx', type: 'application/octet-stream' });
    expect(document!.bytes.toString()).toBe('<gpx><trk/></gpx>\n');
    // The text after it, its files after the text: in that order, and three messages of the day.
    const order = telegram.seen.filter((s) => ['sendMessage', 'sendPhoto', 'sendDocument'].includes(s.method) && String(s.body.chat_id) === '81001').map((s) => s.method);
    expect(order.slice(-3)).toEqual(['sendMessage', 'sendPhoto', 'sendDocument']);
    expect(server().channels.state(idFor('alice')).telegram?.sentToday).toBe(1 + 3);
    // The board shows the told text with its files under it, and no raw reference stays in the channel's text.
    const notice = (await board()).find((m) => m.notice === 'told')!;
    expect(notice.files?.map((f) => f.name)).toEqual(['chart.png', 'route.gpx']);
  });

  it('Telegram refuses the file: the text went once, the file is named on the board with why, and nothing is sent again', async () => {
    await pairedAccount('alice', 81002);
    const run = await assistantRun('alice');
    const chart = await give('alice', await png(), 'chart.png');
    telegram.hostile('sendPhoto', { kind: 'refuse', status: 403, description: 'Forbidden: not enough rights to send photos to the chat' });
    await tell(run, 'Chart of the day.', [chart.ref]);
    await vi.waitFor(async () => expect((await board()).some((m) => m.notice === 'channel')).toBe(true), { timeout: 5000 });
    const notice = (await board()).find((m) => m.notice === 'channel')!;
    expect(notice.text).toBe('The text went to Telegram, but not the file chart.png: Telegram refused it (403, Forbidden: not enough rights to send photos to the chat). It is here on the board.');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(texts(81002, 'Chart of the day.')).toHaveLength(1);
    expect(telegram.count('sendPhoto')).toBe(1);
    expect(telegram.filesTo(81002)).toHaveLength(0);
  });

  it('Telegram answers 429 to the file: only the file is tried again, after its wait, and the text arrives once', async () => {
    await pairedAccount('alice', 81003);
    const run = await assistantRun('alice');
    const chart = await give('alice', await png(), 'chart.png');
    telegram.hostile('sendPhoto', { kind: 'refuse', status: 429, retryAfter: 1 });
    await tell(run, 'Chart again.', [chart.ref]);
    await telegram.waitFor(() => telegram.filesTo(81003).length === 1, 6000);
    expect(telegram.count('sendPhoto')).toBe(2);
    expect(texts(81003, 'Chart again.')).toHaveLength(1);
    expect((await board()).some((m) => m.notice === 'channel')).toBe(false);
  });

  it('a picture Telegram would not take as a photo goes as a document: beyond its limits (photoFits), a GIF, or one Telegram refuses as a photo', async () => {
    expect(photoFits({ picture: true, type: 'image/png', size: 1000, width: 4000, height: 3000, frames: 1 })).toBe(true);
    expect(photoFits({ picture: true, type: 'image/png', size: 1000, width: 9000, height: 1001, frames: 1 })).toBe(false);
    expect(photoFits({ picture: true, type: 'image/png', size: 1000, width: 2100, height: 100, frames: 1 })).toBe(false);
    expect(photoFits({ picture: true, type: 'image/png', size: 1000, width: 9500, height: 600, frames: 1 })).toBe(false);
    expect(photoFits({ picture: true, type: 'image/png', size: 11 * 1024 * 1024, width: 400, height: 300, frames: 1 })).toBe(false);
    expect(photoFits({ picture: true, type: 'image/gif', size: 1000, width: 40, height: 30, frames: 1 })).toBe(false);
    expect(photoFits({ picture: true, type: 'image/webp', size: 1000, width: 40, height: 30, frames: 4 })).toBe(false);
    await pairedAccount('alice', 81004);
    const run = await assistantRun('alice');
    const wide = await give('alice', await png(9500, 600), 'panorama.png');
    const gif = await give('alice', await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } }).gif().toBuffer(), 'spin.gif');
    const plain = await give('alice', await png(), 'plain.png');
    telegram.hostile('sendPhoto', { kind: 'refuse', status: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' });
    await tell(run, 'Three pictures.', [wide.ref, gif.ref, plain.ref]);
    await telegram.waitFor(() => telegram.filesTo(81004).length === 3, 8000);
    expect(telegram.filesTo(81004).map((f) => [f.method, f.name])).toEqual([
      ['sendDocument', 'panorama.png'],
      ['sendDocument', 'spin.gif'],
      ['sendDocument', 'plain.png'],
    ]);
    expect(telegram.count('sendPhoto')).toBe(1);
    expect((await board()).some((m) => m.notice === 'channel')).toBe(false);
  });

  it('each file is one of the day\'s 40: beyond them the answer and the board name the file that was not sent', async () => {
    await pairedAccount('alice', 81005);
    const run = await assistantRun('alice');
    const one = await give('alice', await png(), 'one.png');
    const two = await give('alice', await png(), 'two.png');
    const day = server().db.prepare(`SELECT day FROM channel_days WHERE user_id = '${idFor('alice')}' AND channel = 'telegram'`).get() as { day: string };
    server().db.prepare(`UPDATE channel_days SET sent = 38 WHERE user_id = '${idFor('alice')}' AND channel = 'telegram' AND day = ?`).run(day.day);
    const told = await tell(run, 'Two files.', [one.ref, two.ref]);
    expect(told.body).toEqual({ told: [{ channel: 'telegram', sent: true, filesNotSent: [{ ref: two.ref, reason: 'daily_limit' }] }] });
    expect(server().channels.state(idFor('alice')).telegram?.sentToday).toBe(40);
    await telegram.waitFor(() => telegram.filesTo(81005).length === 1);
    expect(telegram.filesTo(81005)[0]!.name).toBe('one.png');
    expect((await board()).find((m) => m.notice === 'channel')?.text).toBe('The file two.png was not sent to Telegram: 40 messages went there today, the most a day, and each file is one of them. It is here on the board.');
  });

  it('one account\'s large files hold up nobody\'s text: files go in a lane of their own, taking turns by account', async () => {
    await pairedAccount('alice', 81006);
    await pairedAccount('bob', 81007);
    const aliceRun = await assistantRun('alice');
    const bobRun = await assistantRun('bob');
    const bigs = [];
    for (const n of [1, 2, 3]) bigs.push(await give('alice', Buffer.alloc(2 * 1024 * 1024, 0x40 + n), `big-${n}.bin`));
    const small = await give('bob', Buffer.from('small\n'), 'small.txt');
    // Telegram takes 1.5 seconds for each of the next three documents.
    telegram.hostile('sendDocument', { kind: 'slow', ms: 1500 }, 3);
    await tell(aliceRun, 'Alice, three files.', bigs.map((b) => b.ref));
    await telegram.waitFor(() => telegram.seen.some((s) => s.method === 'sendDocument'));
    const asked = Date.now();
    await tell(bobRun, 'Bob, a text.', [small.ref]);
    await telegram.waitFor(() => texts(81007, 'Bob, a text.').length === 1, 1000);
    expect(Date.now() - asked).toBeLessThan(1000);
    // Bob's file takes its turn after alice's first, not after all three of hers.
    await telegram.waitFor(() => telegram.filesTo(81007).length === 1, 6000);
    expect(telegram.filesTo(81006).length).toBeLessThan(3);
    await telegram.waitFor(() => telegram.filesTo(81006).length === 3, 8000);
  }, 20_000);

  it('an answer to a message from Telegram that names a file sends the file after it, its reference read as the file\'s name', async () => {
    await pairedAccount('alice', 81008);
    const chart = await give('alice', await png(), 'chart.png');
    server().channels.runEnded(await world.records('alice'), { id: 'run_t1', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: `Done: ${chart.ref}`, failure: null, via: 'telegram' });
    await telegram.waitFor(() => telegram.filesTo(81008).length === 1);
    expect(texts(81008, 'Done: [chart.png]')).toHaveLength(1);
    expect(texts(81008, 'file:')).toHaveLength(0);
  });

  it('what a suspended account queued goes out no more, its text nor its files, and nothing new is queued for it', async () => {
    await pairedAccount('alice', 81009);
    const run = await assistantRun('alice');
    const chart = await give('alice', await png(), 'chart.png');
    // The text waits for Telegram's wait; meanwhile the administrator suspends the account.
    telegram.hostile('sendMessage', { kind: 'refuse', status: 429, retryAfter: 1 });
    expect((await tell(run, 'Your chart.', [chart.ref])).body).toEqual({ told: [{ channel: 'telegram', sent: true }] });
    await telegram.waitFor(() => telegram.count('sendMessage') >= 1);
    expect(server().accounts.setSuspended(idFor('alice'), true)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(texts(81009, 'Your chart.')).toHaveLength(0);
    expect(telegram.filesTo(81009)).toHaveLength(0);
    expect(server().db.prepare(`SELECT COUNT(*) AS n FROM telegram_outbox WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 0 });
    // An answer that names a file, while suspended: nothing is queued.
    server().channels.runEnded(await world.records('alice'), { id: 'run_t2', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: `Done: ${chart.ref}`, failure: null, via: 'telegram' });
    expect(server().db.prepare(`SELECT COUNT(*) AS n FROM telegram_outbox WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 0 });
  });
});

describe('files by mail: named, with where they are, never attached', () => {
  let mail: MailWorld;
  afterEach(async () => {
    await mail?.close();
  });

  it('a tell with files mails the text and the files\' names, and carries none of their bytes', async () => {
    mail = await createMailWorld({ hub: { triggerTimeoutMs: 60_000, givenSweepMs: 0 } });
    await mail.person('ann', 'ann@example.org');
    mail.session('ann');
    expect((await mail.api('PATCH', '/api/channels/mail', { as: 'ann', body: { on: true, assistant: true } })).status).toBe(200);
    await mail.api('PUT', '/api/workspace/agents', { token: 'ann', body: REPORT });
    await mail.api('PUT', '/api/agents/active', { as: 'ann', body: { agent: 'claude' } });
    const annRunner = await mail.runner('ann');
    const sent = await mail.api('POST', '/api/chat/messages', { as: 'ann', body: { text: 'chart please', conversation: 'assistant' } });
    const trigger = (await annRunner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
    await mail.answer('ann', trigger.id!, true);
    const bytes = await png();
    const given = await mail.api('POST', '/api/workspace/files', {
      token: 'ann',
      raw: bytes,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), 'x-file-name': 'week-chart.png' },
    });
    expect(given.status).toBe(201);
    const told = await mail.api('POST', `/api/workspace/runs/${trigger.run}/tell`, { headers: { authorization: `Bearer ${trigger.runToken}` }, body: { text: 'Your week, in a chart.', files: [given.body.ref] } });
    expect(told.body).toEqual({ told: [{ channel: 'mail', sent: true }] });
    const mails = await mail.mailsTo('ann@example.org');
    expect(mails).toHaveLength(1);
    const { raw, text } = mails[0]!;
    expect(text).toContain('Your week, in a chart.');
    expect(text).toContain("Files with it, on your board in the assistant's chat under this message: week-chart.png");
    expect(raw).not.toMatch(/Content-Disposition: attachment|multipart\/mixed|image\/png/i);
    expect(text).not.toContain('file:');
  });
});
