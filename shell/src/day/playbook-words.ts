// How a tile's instructions for the assistant stand, in words.

import { fullTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { PlaybookInfo } from '../server/index.ts';

/** The state in a word: what the list and the dialog say beside the switch. */
export function stateWord(playbook: PlaybookInfo): string {
  if (playbook.state === 'on') return playbook.pending ? t('Switching on…') : t('Followed');
  return t('Off');
}

/** What is the case, in a sentence, and what follows from it. */
export function stateSentence(playbook: PlaybookInfo, reachable: boolean): string {
  if (playbook.state === 'on') {
    return playbook.pending ? t('They are being switched on.') : t('Your assistant follows these instructions when it works with this tile.');
  }
  if (playbook.pending) {
    return reachable
      ? t('Off. They are being put aside; your assistant waits for that before it starts.')
      : t('Off. They are put aside as soon as your AI is back; your assistant waits for that before it starts.');
  }
  return t('Off since {time}. Your assistant does not read them; the text stays here, so you can switch them on again.', { time: playbook.offSince ? fullTime(playbook.offSince) : '' });
}

/** Where instructions that came with a taken tile come from, and the person's word on them; null for the builder's own. */
export function takenSentence(playbook: PlaybookInfo): string | null {
  const taken = playbook.taken;
  if (!taken) return null;
  const from = t('From the gallery shared with everyone, reviewed there, version {version}.', { version: taken.version });
  if (taken.edited) return `${from} ${t('Changed by your builder since: your own now.')}`;
  if (taken.stopped === 'hidden') return `${from} ${t('An administrator of this server hid the tile they came with, so they were switched off.')}`;
  if (taken.stopped === 'dropped') return `${from} ${t('The gallery took the tile they came with away, so they were switched off.')}`;
  if (taken.agreedAt) return `${from} ${t('You let your assistant follow them on {time}.', { time: fullTime(taken.agreedAt) })}`;
  return `${from} ${t('You said no to them, so they stay off until you switch them on.')}`;
}

/** Why the switch cannot be turned on now, or null when it can. */
export function cannotSwitchOn(playbook: PlaybookInfo, reachable: boolean): string | null {
  if (playbook.taken?.hidden) return t('An administrator of this server hides the tile they came with, so they cannot be switched on.');
  if (playbook.text === null) return t('These instructions do not have the form instructions for the assistant must have, so they cannot be switched on. Ask your builder to write them again.');
  if (!reachable) return t('Your AI is offline. You can switch them on again once it is back.');
  return null;
}
