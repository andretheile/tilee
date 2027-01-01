// What the page says about addresses, codes and the room for new boards.

import { t } from '../i18n/index.ts';
import { HubError } from '../server/index.ts';
import { messageFor, PASSWORD_MIN } from './forms.tsx';

/** Where an error happened: the same code has other words on the address step and on the code step. */
type Where = 'address' | 'code' | 'details' | 'password' | 'account';

/** The page's sentence for an answer of the paths of mail and codes. */
export function mailMessage(error: unknown, where: Where, app: string): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'invalid_address':
        return t("That doesn't look like an e-mail address. Check it for typos.");
      case 'too_many_codes':
        // Which limit: the invitation's, the account's, the code's sends, or the address's.
        if (error.details.limit === 'invitation') return t('This invitation has sent as many codes as it may for now. Try again tomorrow, or ask the person who sent it for a new one.');
        if (error.details.limit === 'account') return t("You've asked for several codes for your address today. Try again tomorrow.");
        if (error.details.limit === 'sends') return t('The code was sent as often as it can be. Use the newest e-mail, or ask for a new code.');
        return t("We've already sent several codes to this address. Use the newest one, or wait an hour and try again.");
      case 'too_many_attempts':
        if (where === 'address' || where === 'account') return t('Too many codes were asked for from here. Wait an hour, then try again.');
        return t('Too many attempts from here. Wait 15 minutes, then try again.');
      case 'too_many_mails':
        // From everybody together, so nothing that the person did.
        return t('Many people are asking for a code right now, more than this server can send. Try again in {n} minute.|Many people are asking for a code right now, more than this server can send. Try again in {n} minutes.', { n: Number(error.details.minutes ?? 60) });
      case 'mail_unavailable':
        return t("We can't send e-mails right now. Please try again in a few minutes.");
      case 'busy':
        if (error.status === 503) return t('Too many codes are waiting to be used right now. Try again in a few minutes.');
        return t('The server is busy checking other sign-ins. Try again in a moment.');
      case 'too_soon':
        return t('Wait a moment before the code is sent again.');
      case 'codes_off':
        return t('This server sends no e-mails, so no code can be sent.');
      case 'no_challenge':
        return t('This page has expired. Enter your e-mail address again to get a new code.');
      case 'code_expired':
        return error.details.reason === 'tries'
          ? t('That code no longer works, because it was typed wrong too often. Ask for a new code.')
          : t('That code has expired. Ask for a new one: it only takes a moment.');
      case 'wrong_code': {
        const left = Number(error.details.triesLeft ?? 0);
        if (left <= 0) return t('That code no longer works, because it was typed wrong too often. Ask for a new code.');
        return t("That code isn't right. You have {n} more try.|That code isn't right. You have {n} more tries.", { n: left });
      }
      case 'already_verified':
        return t('This code was used already.');
      case 'address_taken':
        return where === 'account' ? t('This address already belongs to another account on {app}.', { app }) : t('This address already has an account. Sign in instead.');
      case 'same_address':
        return t('This is your address already.');
      case 'bad_credentials':
        if (where === 'account') return t("That password isn't right.");
        break;
      case 'invalid_password':
        return t('The password must have at least {n} characters.', { n: PASSWORD_MIN });
      case 'invalid_name':
        return t('That name cannot be used: up to 40 characters, without “@” or brackets.');
      // An open sign-up refused for lack of room (MAX_ACCOUNTS), at its
      // code or at its last step, says what the sign-in page says with none left.
      case 'accounts_full':
        return noBoardLeft();
    }
  }
  return messageFor(error);
}

/** Whether an answer means the code is over and a new one is needed. */
export function codeIsOver(error: unknown): boolean {
  return error instanceof HubError && (error.code === 'code_expired' || (error.code === 'wrong_code' && Number(error.details.triesLeft ?? 0) <= 0));
}

/** Fewer boards left than this, and the pages say how many. */
const FEW_BOARDS_LEFT = 20;

/**
 * How many boards are left on a server open to anyone, where the sign-in page offers "Create a board"
 * and on the sign-up's first screen: only when few are, as information for someone who is about to
 * make one; null otherwise.
 */
export function boardsLeft(n: number | null): string | null {
  return n !== null && n < FEW_BOARDS_LEFT ? t('{n} account is left on this server.|{n} accounts are left on this server.', { n }) : null;
}

/** The same with none left: the sign-in page, the sign-up page, and a sign-up refused for lack of room (`accounts_full`). */
export function noBoardLeft(): string {
  return t('No account is left on this server right now.');
}
