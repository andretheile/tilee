// Routines, the rules of what must fit, and the instructions for the assistant.

import { client } from '../../board-client.ts';
import { PlaybookDialog, repairRule, uncheckedText } from '../../day/index.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import type { NoticeAction } from '../../parts/notice.ts';
import { openSettings, tileTitle, type Notice, type WordsOf } from './words.ts';

function lookAtRoutine({ routine }: { routine: { id: string } }): NoticeAction {
  return { label: t('Look at it'), run: () => openSettings('routines', `.routine-row[data-routine="${CSS.escape(routine.id)}"]`) };
}

/** Who proposed a routine, where its run is still known. */
function proposedBy(by: Notice<'routine-proposed'>['by'], tile: string | null): string | null {
  switch (by) {
    case 'builder':
      return tile ? t('A routine the builder proposed for the tile “{tile}”.', { tile }) : t('A routine the builder proposed.');
    case 'assistant':
      return tile ? t('A routine the assistant proposed for the tile “{tile}”.', { tile }) : t('A routine the assistant proposed.');
    case null:
      return tile && t('A routine for the tile “{tile}”.', { tile });
  }
}

type Kind = 'routine-proposed' | 'routine-wants' | 'routine-change' | 'routine-failed' | 'routine-told' | 'rule-unchecked' | 'playbook-stopped';

export const dayNotices: WordsOf<Kind> = {
  'routine-proposed': (notice, { board }) => ({
    title: t('{routine} waits for your yes', { routine: notice.routine.title }),
    sentence: proposedBy(notice.by, notice.tile && tileTitle(board, notice.tile)),
    action: lookAtRoutine(notice),
  }),
  'routine-wants': (notice) => ({
    title: t('{routine} asks for more', { routine: notice.routine.title }),
    sentence: t('It was changed and waits for your yes again.'),
    action: lookAtRoutine(notice),
  }),
  'routine-change': (notice) => ({
    title: t('A change of {tile} waits for your yes', { tile: notice.routine.title }),
    sentence: t('The routine goes on as it is until then.'),
    action: lookAtRoutine(notice),
  }),
  'routine-failed': (notice) => ({
    title: notice.skipped ? t('{routine} was skipped', { routine: notice.routine.title }) : t('{routine} failed', { routine: notice.routine.title }),
    // Why: the hub's or the runner's sentence, as the routine's tile says it.
    sentence: notice.message ? saidText(notice.message, notice.messageSaid) : null,
    action: lookAtRoutine(notice),
  }),
  'routine-told': ({ routine, excerpt }) => ({
    title: excerpt ? t('{routine}: {excerpt}', { routine: routine.title, excerpt }) : t('{routine} has something for you', { routine: routine.title }),
    sentence: t('From a routine you chose to be told about.'),
    action: null,
  }),
  // A rule of the person's that says nothing any more: never as if all were well.
  'rule-unchecked': ({ rule, why, tile }, { board, state }) => {
    const look: NoticeAction = { label: t('Look at it'), run: () => openSettings('fits', `.routine-row[data-rule="${CSS.escape(rule.id)}"]`) };
    const repair = repairRule({ onHub: state.workspaceMode === 'hub', askAssistant: (text) => client.askAssistant(text) }, rule);
    return {
      title: t('{app} can no longer check “{rule}”', { app: board.appName, rule: rule.say }),
      sentence: uncheckedText({ why, tile: tileTitle(board, tile) }),
      action: repair ? { label: t('Have it repaired'), run: repair } : look,
      also: repair ? look : null,
    };
  },
  'playbook-stopped': (notice, { board, opens }) => {
    const title = tileTitle(board, notice.tile);
    return {
      title: t('The instructions for “{title}” are off', { title }),
      sentence:
        notice.why === 'hidden'
          ? t('An administrator of this server hid the tile they came with, so your assistant no longer follows them.')
          : t('The gallery took the tile they came with away, so your assistant no longer follows them. You can switch them on again.'),
      action: { label: t('Look at them'), run: () => opens((close) => <PlaybookDialog widget={notice.tile.widget} title={title} onClose={close} />) },
    };
  },
};
