// The sentences for what the hub refuses when somebody deletes an account of their own.

import { errorSentence } from '../../error-sentence.ts';
import { t } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';

/** The form's sentence for what the hub refused. */
export function refusalText(error: unknown, handle: string): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_credentials':
        return t('The password is wrong.');
      case 'handle_mismatch':
        return t('Type the handle exactly as it is shown: {handle}', { handle });
      case 'last_manager':
        return t('The page accounts that go with your account changed meanwhile. Look at the list again, then delete.');
      case 'acting_as_page':
        return t('Go back to your own board first, then delete.');
      case 'other_managers':
        return t('This page account has other managers now: it stays. Remove yourself from its managers instead.');
      case 'administrator':
        return administratorText();
    }
  }
  return errorSentence(error);
}

export function administratorText(): string {
  return t('An administrator’s account is not deleted here. The administrator’s guide says how.');
}
