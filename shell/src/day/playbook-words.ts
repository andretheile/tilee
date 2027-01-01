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
    return playbook.pending ? t('Switching on.') : t('Your assistant follows this when it works with this tile.');
  }
  if (playbook.pending) {
    return reachable
      ? t('Off. Your assistant is forgetting them and continues after that.')
      : t('Off. Your assistant forgets them once your AI is back.');
  }
  return t('Off since {time}. Your assistant doesn’t read them.', { time: playbook.offSince ? fullTime(playbook.offSince) : '' });
}

/** Where instructions that came with a taken tile come from, and the person's word on them; null for the builder's own. */
export function takenSentence(playbook: PlaybookInfo): string | null {
  const taken = playbook.taken;
  if (!taken) return null;
  const from = t('From the gallery for everyone, reviewed there, version {version}.', { version: taken.version });
  if (taken.edited) return `${from} ${t('Your builder has changed them since.')}`;
  if (taken.stopped === 'hidden') return `${from} ${t('Off, because an administrator hid their tile.')}`;
  if (taken.stopped === 'dropped') return `${from} ${t('Off, because the gallery removed their tile.')}`;
  if (taken.agreedAt) return `${from} ${t('Allowed on {time}.', { time: fullTime(taken.agreedAt) })}`;
  return `${from} ${t('You said no. They stay off until you switch them on.')}`;
}

/** Why the switch cannot be turned on now, or null when it can. */
export function cannotSwitchOn(playbook: PlaybookInfo, reachable: boolean): string | null {
  if (playbook.taken?.hidden) return t('An administrator hid their tile, so you can’t switch them on.');
  if (playbook.text === null) return t('These instructions aren’t written correctly, so you can’t switch them on. Ask your builder to rewrite them.');
  if (!reachable) return t('Your AI is offline. Try again when it’s back.');
  return null;
}
