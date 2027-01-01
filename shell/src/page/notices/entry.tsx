// The person's account and the place of their AI.

import { goToFirstSteps, TermsDialog } from '../../entry/index.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import { wake } from '../../workspace/index.ts';
import { openSettings, type WordsOf } from './words.ts';

export const entryNotices: WordsOf<'terms' | 'address' | 'workspace-failed' | 'wake-failed' | 'workspace-offline'> = {
  terms: (notice, { opens }) => ({
    title: notice.state === 'changed' ? t('The terms of use of this server have changed') : t('This server has terms of use'),
    sentence: t('Read them, then accept them.'),
    action: { label: t('Read the terms'), run: () => opens((close) => <TermsDialog onClose={close} />) },
  }),
  address: () => ({
    title: t('Add e-mail address'),
    sentence: t('With one, you can set a new password yourself if you forget yours.'),
    action: { label: t('Add one'), run: () => openSettings('address') },
  }),
  'workspace-failed': (_, { making }) => ({
    title: t('Your AI’s place on this server couldn’t be set up'),
    sentence: making?.message ? saidText(making.message, making.messageSaid) : null,
    action: { label: t('Open First steps'), run: () => goToFirstSteps('ai') },
  }),
  'wake-failed': (notice) => ({
    title: t('Your AI couldn’t be woken'),
    sentence: notice.reason === 'full' ? t('The server is full at the moment.') : null,
    action: { label: t('Try again'), stays: true, run: wake },
  }),
  'workspace-offline': (notice) => ({
    title: t('Your AI is offline'),
    sentence: t('The board still works. Scripts, answers and restores have to wait until it is back.'),
    action: null,
    // A computer of the person's own that is switched off is normal; one the server made is not.
    isQuiet: notice.mode === 'byo',
  }),
};
