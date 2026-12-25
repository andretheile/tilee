// Files that go out to a person's phone with what is told them. In Telegram the text goes first and once, then each file as a
// message of its own, whatever becomes of the others; what did not go is named on the board, where all of them stand. A mail
// names its files and carries none.

import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { channelsOf, letTell, messagesOf, remarks, withAssistant, type Assistant } from '../support/assistant.ts';
import { give } from '../support/given.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { plainPicture } from '../support/pictures.ts';
import { createTelegramWorld, pairTelegram, type TelegramWorld } from '../support/telegram-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

const CHAT = 81001;
const MB = 1024 * 1024;

let world: TelegramWorld;
let assistant: Assistant;
beforeEach(async () => {
  world = await createTelegramWorld();
  assistant = await joined('alice', CHAT);
});
afterEach(closeWorlds);

/** Somebody whose assistant tells them things in this chat. */
async function joined(handle: string, chat: number): Promise<Assistant> {
  await world.addUser(handle);
  const assistant = await withAssistant(world, handle);
  await pairTelegram(world, world.telegram, handle, chat);
  await letTell(world, handle);
  return assistant;
}
/** The reference by which an agent names a file that its workspace gave. */
async function given(bytes: Uint8Array, name: string, handle = 'alice', on: World = world): Promise<string> {
  const { status, text, body } = await give(on, handle, bytes, { name });
  expect(status, text).toBe(201);
  return body.ref;
}
const gone = (chat = CHAT) => world.telegram.filesTo(chat);
const arrived = (count: number, chat = CHAT) => world.telegram.waitFor(() => gone(chat).length === count && gone(chat), 8000);
const texts = (part: string, chat = CHAT) => world.telegram.to(chat).filter(({ text }) => text.includes(part));
const sentToday = async () => (await channelsOf(world, 'alice')).telegram!.sentToday;
/** What the board says of what did not go; it is waited for. */
const remark = async (): Promise<string> => {
  const said = await waitFor(async () => (await messagesOf(world, 'alice')).find(({ notice }) => notice === 'channel'));
  return said!.text;
};

it('the text goes once, then its files: a picture as a photo, encoded anew, anything else as a document; each is one message of the day, and all stand on the board', async () => {
  // As a script made it: with a text of its own inside, which no picture that is encoded anew keeps.
  const made = await plainPicture(40, 30);
  const text = Buffer.from('tEXtComment\0made by a script');
  const chunk = Buffer.alloc(8 + text.length);
  chunk.writeUInt32BE(text.length - 4, 0);
  text.copy(chunk, 4);
  chunk.writeUInt32BE(zlib.crc32(text) >>> 0, 4 + text.length);
  const files = [await given(Buffer.concat([made.subarray(0, 33), chunk, made.subarray(33)]), 'chart.png'), await given(Buffer.from('<gpx><trk/></gpx>\n'), 'route.gpx')];
  const before = await sentToday();
  const told = await assistant.tells(await assistant.asked('make me a chart'), 'Here is your week.', files);
  expect(told.body).toEqual({ told: [{ channel: 'telegram', sent: true }] });

  const [photo, document] = await arrived(2);
  expect(photo).toMatchObject({ method: 'sendPhoto', field: 'photo', name: 'chart.png', type: 'image/png' });
  expect(photo!.bytes.includes('made by a script')).toBe(false);
  expect(await sharp(photo!.bytes).metadata()).toMatchObject({ format: 'png', width: 40, height: 30 });
  expect(document).toMatchObject({ method: 'sendDocument', field: 'document', name: 'route.gpx', type: 'application/octet-stream' });
  expect(document!.bytes.toString()).toBe('<gpx><trk/></gpx>\n');
  expect(texts('Here is your week.')).toHaveLength(1);
  const order = world.telegram.seen.map(({ method }) => method).filter((method) => method.startsWith('send'));
  expect(order.slice(-3)).toEqual(['sendMessage', 'sendPhoto', 'sendDocument']);
  expect(await sentToday()).toBe(before + 3);
  const onBoard = (await messagesOf(world, 'alice')).find(({ notice }) => notice === 'told');
  expect(onBoard?.files?.map(({ name }) => name)).toEqual(['chart.png', 'route.gpx']);
});

it('an answer that names a file sends it after itself, and has its name where it named it', async () => {
  const chart = await given(await plainPicture(), 'chart.png');
  world.telegram.text(CHAT, 'make me a chart');
  await assistant.answers(await assistant.run(0), `Done: ${chart}`);
  await arrived(1);
  expect(texts('Done: [chart.png]')).toHaveLength(1);
  expect(texts('file:')).toEqual([]);
});

it('a file that Telegram refuses is named on the board with the reason; the text went once, and the file is not sent again', async () => {
  const chart = await given(await plainPicture(), 'chart.png');
  world.telegram.hostile('sendPhoto', { kind: 'refuse', status: 403, description: 'Forbidden: not enough rights to send photos to the chat' });
  const run = await assistant.asked('make me a chart');
  await assistant.tells(run, 'Chart of the day.', [chart]);
  expect(await remark()).toBe('The text went to Telegram, but not the file chart.png: Telegram refused it (403, Forbidden: not enough rights to send photos to the chat). It is here on the board.');
  await assistant.tells(run, 'And the route.', [await given(Buffer.from('<gpx/>\n'), 'route.gpx')]);
  expect((await arrived(1)).map(({ name }) => name)).toEqual(['route.gpx']);
  expect([texts('Chart of the day.').length, world.telegram.count('sendPhoto')]).toEqual([1, 1]);
});

it('a file that Telegram puts off with 429 is tried again alone; its text arrives once', async () => {
  const chart = await given(await plainPicture(), 'chart.png');
  world.telegram.hostile('sendPhoto', { kind: 'refuse', status: 429, retryAfter: 1 });
  await assistant.tells(await assistant.asked('make me a chart'), 'Chart again.', [chart]);
  await arrived(1);
  expect([texts('Chart again.').length, world.telegram.count('sendPhoto')]).toEqual([1, 2]);
  expect(await remarks(world, 'alice')).toEqual([]);
});

it('a picture that Telegram would not take as a photo goes as a document: too wide, one that moves, one it refuses as a photo', async () => {
  const files = [
    await given(await plainPicture(9500, 600), 'panorama.png'),
    await given(await sharp({ create: { width: 20, height: 20, channels: 3, background: '#010203' } }).gif().toBuffer(), 'spin.gif'),
    await given(await plainPicture(), 'plain.png'),
  ];
  world.telegram.hostile('sendPhoto', { kind: 'refuse', status: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' });
  await assistant.tells(await assistant.asked('make me pictures'), 'Three pictures.', files);
  expect((await arrived(3)).map(({ method, name }) => [method, name])).toEqual([
    ['sendDocument', 'panorama.png'],
    ['sendDocument', 'spin.gif'],
    ['sendDocument', 'plain.png'],
  ]);
  expect(world.telegram.count('sendPhoto')).toBe(1);
  expect(await remarks(world, 'alice')).toEqual([]);
});

it('each file is one of the day’s 40: the agent and the board are told which one had no more room', async () => {
  const [one, two] = [await given(await plainPicture(), 'one.png'), await given(await plainPicture(), 'two.png')];
  await assistant.tellsMany('telegram', 38 - (await sentToday()));
  const told = await assistant.tells(await assistant.asked('make me two'), 'Two files.', [one, two]);
  expect(told.body).toEqual({ told: [{ channel: 'telegram', sent: true, filesNotSent: [{ ref: two, reason: 'daily_limit' }] }] });
  expect(await sentToday()).toBe(40);
  expect(await remark()).toBe('The file two.png was not sent to Telegram: 40 messages went there today, the most a day, and each file is one of them. It is here on the board.');
  expect((await arrived(1)).map(({ name }) => name)).toEqual(['one.png']);
}, 20_000);

it('one person’s large files hold up nobody: another’s text goes at once, and their file takes its turn after the first of them', async () => {
  const bobs = await joined('bob', 81007);
  const large = [];
  for (const n of [1, 2, 3]) large.push(await given(Buffer.alloc(2 * MB, 0x40 + n), `large-${n}.bin`));
  const small = await given(Buffer.from('small\n'), 'small.txt', 'bob');
  const [run, bobsRun] = [await assistant.asked('send me all'), await bobs.asked('send me one')];
  world.telegram.hostile('sendDocument', { kind: 'slow', ms: 1000 }, 3);
  await assistant.tells(run, 'Alice, three files.', large);
  await world.telegram.waitFor(() => world.telegram.count('sendDocument') === 1);
  await bobs.tells(bobsRun, 'Bob, a text.', [small]);
  await world.telegram.waitFor(() => texts('Bob, a text.', 81007).length === 1);
  expect(gone()).toEqual([]);
  await arrived(1, 81007);
  expect(gone().length).toBeLessThan(3);
  await arrived(3);
}, 20_000);

it('what waits for a suspended account goes out no more, neither its text nor its files, also when the suspension ends', async () => {
  const chart = await given(await plainPicture(), 'chart.png');
  world.telegram.hostile('sendMessage', { kind: 'refuse', status: 429, retryAfter: 1 });
  expect((await assistant.tells(await assistant.asked('make me a chart'), 'Your chart.', [chart])).body).toEqual({ told: [{ channel: 'telegram', sent: true }] });
  await world.telegram.waitFor(() => world.telegram.seen.some(({ hostile }) => hostile === 'refuse'));
  await world.admin('suspend', 'alice');
  await waitFor(() => (world.db.prepare('SELECT COUNT(*) AS n FROM telegram_outbox').get() as { n: number }).n === 0);
  await world.admin('unsuspend', 'alice');
  await world.session('alice');
  world.telegram.text(CHAT, '/start');
  await world.said(CHAT, 'This chat is paired with @alice');
  expect([texts('Your chart.'), gone()]).toEqual([[], []]);
});

it('a mail has the text and the names of its files, and none of their bytes', async () => {
  const mail = await createMailWorld();
  await mail.person('ann', 'ann@example.org');
  expect((await mail.api('PATCH', '/api/channels/mail', { as: 'ann', body: { on: true, assistant: true } })).status).toBe(200);
  const anns = await withAssistant(mail, 'ann');
  const chart = await given(await plainPicture(), 'week-chart.png', 'ann', mail);
  const told = await anns.tells(await anns.asked('chart please'), 'Your week, in a chart.', [chart]);
  expect(told.body).toEqual({ told: [{ channel: 'mail', sent: true }] });
  const mails = await mail.mailsTo('ann@example.org');
  expect(mails).toHaveLength(1);
  const { raw, text } = mails[0]!;
  expect(text).toContain('Your week, in a chart.');
  expect(text).toContain("Files with it, on your board in the assistant's chat under this message: week-chart.png");
  expect(text).not.toContain('file:');
  expect(raw).not.toMatch(/Content-Disposition: attachment|multipart\/mixed|image\/png/i);
});
