// The ways to reach the person besides the board, as they have them switched on, and what they do with them in Settings.

import { t } from '../i18n/index.ts';
import { ask, kept, type ChannelName, type ChannelsResponse, type DeviceSwitches, type MailSwitches, type TelegramPairingResponse, type TelegramSwitches } from '../server/index.ts';
import { rememberDevice, subscribeHere, thisDevice, unsubscribeHere } from './this-device.ts';

export const CHANNEL_NAMES = ['telegram', 'mail', 'device'] as const satisfies readonly ChannelName[];

export const CHANNEL_TEXT: Record<ChannelName, () => string> = { telegram: () => t('Telegram'), mail: () => t('Mail'), device: () => t('My devices') };

export const channels = kept('GET /api/channels');

/** The channels the person can be told on: Telegram once paired, mail once switched on, their devices once one is allowed. */
export function usableChannels(known: ChannelsResponse | null): ChannelName[] {
  return CHANNEL_NAMES.filter((name) => (name === 'telegram' ? known?.telegram?.paired === true : name === 'mail' ? known?.mail?.on === true : (known?.device?.devices.length ?? 0) > 0));
}

/** The hub answers a change with how they all stand then. */
const stand = (now: ChannelsResponse): void => channels.change(() => now);

export const setTelegram = async (body: TelegramSwitches): Promise<void> => stand(await ask('PATCH /api/channels/telegram', { body }));

export const setMail = async (body: MailSwitches): Promise<void> => stand(await ask('PATCH /api/channels/mail', { body }));

export const setDevices = async (body: DeviceSwitches): Promise<void> => stand(await ask('PATCH /api/channels/device', { body }));

/** A code for the bot: shown this once, and kept nowhere but in the part of the page that shows it. */
export async function pairTelegram(): Promise<TelegramPairingResponse> {
  const code = await ask('POST /api/channels/telegram/pairing');
  await channels.load();
  return code;
}

export const unpairTelegram = async (): Promise<void> => stand(await ask('DELETE /api/channels/telegram'));

/** Allows notifications in this browser, from the person's press, for the account: the id that the hub gave it. */
export async function allowThisDevice(account: string, key: string): Promise<string> {
  const { device, channels: now } = await ask('POST /api/channels/device', { body: await subscribeHere(key) });
  stand(now);
  rememberDevice(account, device.id);
  return device.id;
}

export async function removeDevice(account: string, device: string): Promise<void> {
  const isHere = device === thisDevice(account);
  stand(await ask('DELETE /api/channels/device/{device}', { device }));
  if (!isHere) return;
  await unsubscribeHere();
  rememberDevice(account, null);
}
