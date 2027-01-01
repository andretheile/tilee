// The sentences for what the hub refuses when somebody deletes an account of their own.

import { errorSentence, HubError } from '../../server/index.ts';
import { t } from '../../i18n/index.ts';

/** The form's sentence for what the hub refused. */
export function refusalText(error: unknown, handle: string): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_credentials':
        return t('The password is wrong.');
      case 'handle_mismatch':
        return t('Type exactly this: {handle}', { handle });
      case 'last_manager':
        return t('Your page accounts have changed. Check the list again.');
      case 'acting_as_page':
        return t('Go back to your own board first.');
      case 'other_managers':
        return t('This page account still has other managers, so it stays. Only remove yourself.');
      case 'administrator':
        return administratorText();
    }
  }
  return errorSentence(error);
}

export function administratorText(): string {
  return t('An administrator’s account can’t be deleted here. The guide for administrators says how.');
}
