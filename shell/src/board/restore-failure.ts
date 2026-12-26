import { errorSentence, HubError, notWoken } from '../server/index.ts';
import { t } from '../i18n/index.ts';

/** Why a restore did not begin. */
export const restoreFailure = (error: unknown): string =>
  error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? t('Your AI went offline. Try again once it is back.') : errorSentence(error);
