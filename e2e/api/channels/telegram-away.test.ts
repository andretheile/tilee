// Telegram that is away, refuses, or answers what nobody asked for: the server asks again after a while, takes what it can
// read, and says what it had to pass over. And the bot's token, which is a secret: it stands in one file, and nowhere else.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { channelsOf } from '../support/assistant.ts';
import { tempDir } from '../support/folders.ts';
import { STAND_IN_TOKEN } from '../support/telegram-stand-in.ts';
import { createTelegramWorld, pairingCode, pairTelegram, telegramEnv, type TelegramWorld } from '../support/telegram-world.ts';
import { NotStarted } from '../support/trial.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

const CHAT = 76001;
/** A tenth of the server's own, and with it every time it waits: 100 ms after a first failure, 200 after a second, 500 after a third. */
const PATIENCE_MS = 2000;
const MB = 1024 * 1024;
/** The one sentence that has no language, as nobody knows yet whose chat it is. */
const TOO_LARGE =
  'Example: this message was too large to take, so it was passed over. Send it again in smaller parts.\nExample: Diese Nachricht war zu groß, um sie anzunehmen, deshalb wurde sie übergangen. Schick sie in kleineren Teilen noch einmal.';

let world: TelegramWorld;
beforeEach(async () => {
  world = await createTelegramWorld({ waits: { patience: PATIENCE_MS } });
  await world.addUser('alice');
});
afterEach(closeWorlds);

const polls = () => world.telegram.seen.filter(({ method }) => method === 'getUpdates');

it('it asks again later and later after a failure, waits as long as Telegram says, and gets over garbage and an answer without end', async () => {
  const { telegram } = world;
  telegram.hostile('getUpdates', { kind: 'refuse', status: 502 }, 3);
  // The request that waits now is ended by a word from a stranger.
  telegram.text(CHAT, 'hello');
  const tries = await telegram.waitFor(() => {
    const from = polls().findIndex(({ hostile }) => hostile);
    return from >= 0 && polls().length >= from + 4 && polls().slice(from, from + 4);
  });
  expect(tries.map(({ hostile }) => hostile)).toEqual(['refuse', 'refuse', 'refuse', undefined]);
  [100, 200, 500].forEach((pause, n) => expect(tries[n + 1]!.at - tries[n]!.at).toBeGreaterThanOrEqual(pause - 10));

  telegram.hostile('getUpdates', { kind: 'refuse', status: 429, retryAfter: 1 });
  telegram.text(CHAT, 'hello again');
  const limited = await telegram.waitFor(() => polls().filter(({ hostile }) => hostile)[3]);
  const next = await telegram.waitFor(() => polls().find(({ at }) => at > limited.at));
  expect(next.at - limited.at).toBeGreaterThanOrEqual(990);

  telegram.hostile('getUpdates', { kind: 'garbage' });
  telegram.hostile('getUpdates', { kind: 'huge' });
  await pairTelegram(world, telegram, 'alice', CHAT);
  // Too large together: asked for again one update at a time, not counted as a failure.
  await waitFor(async () => {
    await world.settled();
    return world.logged('telegram.answer-too-large').length === 1;
  });
  expect(world.logged('telegram.poll-failed').some((line) => line.includes('invalid'))).toBe(true);
});

it('an answer that comes at once with nothing new in it is followed by a wait', async () => {
  world.telegram.repeat = true;
  await world.taken(world.telegram.text(CHAT, 'hello'));
  const from = polls().length;
  const four = await world.telegram.waitFor(() => (polls().length >= from + 4 ? polls().slice(from, from + 4) : undefined));
  for (const [n, poll] of four.slice(1).entries()) expect(poll.at - four[n]!.at).toBeGreaterThanOrEqual(90);
  expect(world.telegram.to(CHAT)).toHaveLength(1);
});

it('an update too large alone is passed over with one line in the log and one sentence to its chat, whatever the order of its fields; what comes after it is taken', async () => {
  await pairTelegram(world, world.telegram, 'alice', CHAT);
  world.telegram.message(CHAT, { text: 'x'.repeat(9 * MB) });
  world.telegram.raw({
    message: { message_id: 9, from: { id: CHAT, is_bot: false, first_name: 'Ann' }, chat: { type: 'private', first_name: 'Ann {"x":1} }', id: CHAT }, date: Math.floor(Date.now() / 1000), text: 'y'.repeat(9 * MB) },
  });
  world.telegram.text(CHAT, '/unpair');
  await world.said(CHAT, 'This chat is no longer paired with @alice');
  const tooLarge = () => world.telegram.to(CHAT).filter(({ text }) => text === TOO_LARGE);
  await world.telegram.waitFor(() => tooLarge().length === 2);
  await world.settled();
  expect(world.logged('telegram.update-too-large')).toHaveLength(2);
}, 30_000);

it('the token is in no line of the log, no answer, nothing the operator is told and no file of the server', async () => {
  const { telegram } = world;
  telegram.hostile('getUpdates', { kind: 'refuse', status: 400, description: `Bad Request: see ${telegram.url}/bot${STAND_IN_TOKEN}/getUpdates for token ${STAND_IN_TOKEN}` }, 2);
  await pairTelegram(world, telegram, 'alice', CHAT);
  telegram.hostile('sendMessage', { kind: 'refuse', status: 403, description: `Forbidden: bot${STAND_IN_TOKEN} was blocked` });
  await world.taken(telegram.text(CHAT, (await pairingCode(world, 'alice')).code));
  await telegram.waitFor(() => telegram.seen.find(({ method, hostile }) => method === 'sendMessage' && hostile));
  // The server starts with a bot that Telegram does not know (any more).
  telegram.hostile('getMe', { kind: 'refuse', status: 401 });
  await world.restart();
  await telegram.waitFor(() => telegram.seen.some(({ method, hostile }) => method === 'getMe' && hostile));
  await world.settled();
  for (const said of ['Bad Request', 'Forbidden']) expect(world.log.some((line) => line.includes(said) && line.includes('[token]')), said).toBe(true);

  const secret = STAND_IN_TOKEN.split(':')[1]!;
  const told = [...world.log, JSON.stringify(await channelsOf(world, 'alice'))];
  for (const command of ['load', 'mail-status']) {
    const { out, err } = await world.tryAdmin(command);
    told.push(...out, ...err);
  }
  for (const text of told) expect(text).not.toContain(secret);
  const files = fs.readdirSync(world.dataDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  expect(files.length).toBeGreaterThan(1);
  for (const { parentPath, name } of files) expect(fs.readFileSync(path.join(parentPath, name)).includes(secret), name).toBe(false);
});

it('the token comes from a file alone, and the bot from Telegram or this machine: anything else stops the start, with the reason and without the token', async () => {
  const env = await telegramEnv(world.telegram);
  const secret = STAND_IN_TOKEN.split(':')[1]!;
  const refused = async (more: Record<string, string>): Promise<string> => {
    const failed = await createWorld({ env: { ...env, ...more } }).then(
      () => 'it started',
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(NotStarted);
    expect((failed as Error).message).not.toContain(secret);
    return (failed as Error).message;
  };
  expect(await refused({ TELEGRAM_TOKEN: STAND_IN_TOKEN })).toMatch(/never in the environment/);
  const bad = path.join(await tempDir('tilee-telegram-secret-'), 'telegram-token');
  fs.writeFileSync(bad, `not-a-token ${secret}`);
  expect(await refused({ TELEGRAM_TOKEN_FILE: bad })).toMatch(/holds no bot token/);
  expect(await refused({ TELEGRAM_API_URL: 'https://evil.example' })).toMatch(/TELEGRAM_API_URL must be/);
});
