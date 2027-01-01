// A server with a bot of Telegram's, played by the stand-in (telegram-stand-in.ts), and people who
// have paired their chat with it.

import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { channelsOf } from './assistant.ts';
import { tempDir } from './folders.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, TelegramStandIn, type SentMessage } from './telegram-stand-in.ts';
import type { TelegramPairingResponse } from './types.ts';
import { waitFor } from './wait.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** What the bot says to whoever is nobody's. */
export const STRANGER = 'This bot only answers people who connected it with their account';

/** The settings of a server whose bot is the stand-in's. */
export async function telegramEnv(telegram: TelegramStandIn): Promise<{ TELEGRAM_TOKEN_FILE: string; TELEGRAM_API_URL: string }> {
  const tokenFile = path.join(await tempDir('tilee-telegram-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
  return { TELEGRAM_TOKEN_FILE: tokenFile, TELEGRAM_API_URL: telegram.url };
}

/** Whether a person has a chat with the bot. */
export async function isPaired(world: World, handle: string): Promise<boolean | undefined> {
  return (await channelsOf(world, handle)).telegram?.paired;
}

/** A code for a chat, as Settings shows it, once the server has the bot's name. */
export async function pairingCode(world: World, handle: string): Promise<TelegramPairingResponse> {
  await waitFor(async () => (await channelsOf(world, handle)).telegram?.bot === STAND_IN_BOT);
  const pairing = await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: handle });
  expect(pairing.status, pairing.text).toBe(201);
  return pairing.body;
}

/** Pairs a person's account with a chat, as they do: the code from Settings, sent to the bot. */
export async function pairTelegram(world: World, telegram: TelegramStandIn, handle: string, chat: number): Promise<void> {
  const { code } = await pairingCode(world, handle);
  telegram.text(chat, code);
  await telegram.waitFor(() => telegram.to(chat).find((message) => message.text.includes(`connected to @${handle}`)));
}

/** What the bot wrote to a chat after its pairing, once nothing that goes to Telegram is still on its way. */
export async function toldIn(world: World, telegram: TelegramStandIn, chat: number): Promise<string[]> {
  await waitFor(() => (world.db.prepare('SELECT COUNT(*) AS n FROM telegram_outbox').get() as { n: number }).n === 0);
  return telegram
    .to(chat)
    .map(({ text }) => text)
    .filter((text) => !text.includes('connected to') && !text.includes('verbunden'));
}

export interface TelegramWorld extends World {
  telegram: TelegramStandIn;
  /** The first thing said to a chat that has `part` in it, once it is said. */
  said(chat: number, part: string): Promise<SentMessage>;
  /** What a person writes from their chat, at the time that the server's clock says. */
  writes(chat: number, text: string): Promise<number>;
  /** Waits until the server has what people wrote up to this update, and has done what it does of itself with it. */
  taken(update: number): Promise<void>;
}

/** A server with a bot, whose topics are on or not. What goes to Telegram is looked at often, so that nobody waits for a second try. */
export async function createTelegramWorld({ env, every, topics = false, ...options }: WorldOptions & { topics?: boolean } = {}): Promise<TelegramWorld> {
  const telegram = await TelegramStandIn.start();
  telegram.topicsOn = topics;
  let world: World;
  try {
    world = await createWorld({ ...options, every: { telegram: 100, ...every }, env: { APP_NAME: 'Example', ...(await telegramEnv(telegram)), ...env } });
  } catch (error) {
    await telegram.close();
    throw error;
  }
  const close = world.close.bind(world);
  return Object.assign(world, {
    telegram,
    said: (chat: number, part: string) => telegram.waitFor(() => telegram.to(chat).find((message) => message.text.includes(part))),
    writes: async (chat: number, text: string) => telegram.message(chat, { text, date: Math.floor((await world.now()) / 1000) }),
    async taken(update: number) {
      await telegram.waitFor(() => telegram.seen.some(({ method, body }) => method === 'getUpdates' && Number(body.offset) > update));
      await world.settled();
    },
    async close() {
      await close();
      await telegram.close();
    },
  });
}
