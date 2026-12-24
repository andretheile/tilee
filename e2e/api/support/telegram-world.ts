// A server with a bot of Telegram's, played by the stand-in (telegram-stand-in.ts), and people who
// have paired their chat with it.

import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { tempDir } from './folders.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, type TelegramStandIn } from './telegram-stand-in.ts';
import type { ChannelsResponse, TelegramPairingResponse } from './types.ts';
import { waitFor } from './wait.ts';
import type { World } from './world.ts';

/** The settings of a server whose bot is the stand-in's. */
export async function telegramEnv(telegram: TelegramStandIn): Promise<{ TELEGRAM_TOKEN_FILE: string; TELEGRAM_API_URL: string }> {
  const tokenFile = path.join(await tempDir('tilee-telegram-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
  return { TELEGRAM_TOKEN_FILE: tokenFile, TELEGRAM_API_URL: telegram.url };
}

/** Pairs a person's account with a chat, as they do: the code from Settings, sent to the bot. */
export async function pairTelegram(world: World, telegram: TelegramStandIn, handle: string, chat: number): Promise<void> {
  // The bot's name, which it has once the server reached Telegram.
  await waitFor(async () => ((await world.api<ChannelsResponse>('GET', '/api/channels', { as: handle })).body.telegram?.bot === STAND_IN_BOT ? true : undefined));
  const pairing = await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: handle });
  expect(pairing.status, pairing.text).toBe(201);
  telegram.text(chat, pairing.body.code);
  await telegram.waitFor(() => telegram.to(chat).find((message) => message.text.includes(`paired with @${handle}`)));
}

/** What the bot wrote to a chat after its pairing, once nothing that goes to Telegram is still on its way. */
export async function toldIn(world: World, telegram: TelegramStandIn, chat: number): Promise<string[]> {
  await waitFor(() => (world.db.prepare('SELECT COUNT(*) AS n FROM telegram_outbox').get() as { n: number }).n === 0);
  return telegram
    .to(chat)
    .map(({ text }) => text)
    .filter((text) => !text.includes('paired with') && !text.includes('verbunden'));
}
