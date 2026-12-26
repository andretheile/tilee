// The person's account and the place of their AI.

import { client } from '../../board-client.ts';
import { TermsDialog } from '../../components/Terms.tsx';
import { navigate } from '../../hooks.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import { openSettings, type WordsOf } from './words.ts';

export const entryNotices: WordsOf<'terms' | 'address' | 'workspace-failed' | 'wake-failed' | 'workspace-offline'> = {
  terms: (notice, { opens }) => ({
    title: notice.state === 'changed' ? t('The terms of use of this server have changed') : t('This server has terms of use'),
    sentence: t('Read them, then accept them.'),
    action: { label: t('Read the terms'), run: () => opens((close) => <TermsDialog client={client} onClose={close} />) },
  }),
  address: () => ({
    title: t('Add e-mail address'),
    sentence: t('So that you can set a new password yourself if you forget yours.'),
    action: { label: t('Add one'), run: () => openSettings('address') },
  }),
  'workspace-failed': (_, { state }) => {
    const workspace = state.onboarding?.workspace;
    return {
      title: t('Your AI’s place on this server could not be set up'),
      sentence: workspace?.message ? saidText(workspace.message, workspace.messageSaid) : null,
      action: {
        label: t('Open First steps'),
        run: () => {
          client.showFirstSteps('ai');
          navigate('/');
        },
      },
    };
  },
  'wake-failed': (notice) => ({
    title: t('Your AI could not be woken'),
    sentence: notice.reason === 'full' ? t('The server is full at the moment.') : null,
    action: { label: t('Try again'), stays: true, run: () => client.wakeWorkspace() },
  }),
  'workspace-offline': (notice) => ({
    title: t('Your AI is offline'),
    sentence: t('The board still works; scripts, answers and restores wait until it is back.'),
    action: null,
    // A computer of the person's own that is switched off is normal; one the server made is not.
    isQuiet: notice.mode === 'byo',
  }),
};
