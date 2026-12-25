// The ways a routine's result can reach the person besides the board.

import { t } from '../i18n/index.ts';
import { CHANNEL_NAMES, type ChannelName, type ChannelsResponse } from '../shared/index.ts';

export const CHANNEL_TEXT: Record<ChannelName, () => string> = { telegram: () => t('Telegram'), mail: () => t('Mail'), device: () => t('My devices') };

/** The channels the person can be told on: Telegram once paired, mail once switched on, their devices once one is allowed. */
export function usableChannels(channels: ChannelsResponse | null): ChannelName[] {
  return CHANNEL_NAMES.filter((name) => (name === 'telegram' ? channels?.telegram?.paired === true : name === 'mail' ? channels?.mail?.on === true : (channels?.device?.devices.length ?? 0) > 0));
}
