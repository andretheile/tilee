// The mailbox that the assistant reads: which one is connected, and what the person does with it. Its user name and app
// password are sealed on this page for the runner that is connected now, with the server's name, and go nowhere else.

import { errorSentence, notWoken, notWokenSentence, offlineSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { saidText, type Told } from '../i18n/said.ts';
import { EncryptionError, encryptMailbox } from '../login-crypto.ts';
import { UnreachableError } from '../reach.ts';
import { HubError, RefusedError } from '../request.ts';
import { ask, askOnce, kept, type MailboxAnswer, type MailboxStands } from '../server/index.ts';
import { runnerKey } from './runner.ts';

export const mailbox = kept('GET /api/mailbox');

const read = async (): Promise<MailboxStands> => {
  const now = await ask('GET /api/mailbox');
  mailbox.change(() => now);
  return now;
};

/** The runner's answer, with which comes what the hub keeps now. `refused`: what to say where it gives no reason. */
function answered({ ok, message, messageSaid, mailbox: held }: MailboxAnswer, refused: () => string): Told | null {
  mailbox.change((now) => ({ ...now, mailbox: held }));
  if (!ok) throw new RefusedError(message || refused(), message ? messageSaid : null);
  return message ? { text: message, said: messageSaid } : null;
}

/**
 * Connects a mailbox, or puts it in the place of the one there; resolves to what the runner said. Never sent again by
 * itself: after a restart the runner has a new key.
 */
export async function connectMailbox(server: string, user: string, password: string, untilThere: () => Promise<boolean>): Promise<Told | null> {
  const sealed = await encryptMailbox(server, user, password, await runnerKey(read, untilThere));
  return answered(await askOnce('PUT /api/mailbox', { body: { server, ...sealed } }), () => t('It was not accepted.'));
}

/** One try of the mailbox in the workspace; resolves to what the runner said. */
export const testMailbox = async (): Promise<Told | null> => answered(await askOnce('POST /api/mailbox/test'), () => t('The reason is not known.'));

/** The workspace forgets it. */
export async function removeMailbox(): Promise<void> {
  answered(await askOnce('DELETE /api/mailbox'), () => t('It could not be removed.'));
}

/** What to tell the person when a mailbox's sign-in, its test or its removal did not work, or did not get to the runner. */
export function mailboxErrorText(error: unknown): string {
  if (error instanceof RefusedError) return saidText(error.message, error.said);
  if (error instanceof UnreachableError || error instanceof EncryptionError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return offlineSentence(error);
      case 'workspace_starting':
        return t('Your AI is starting. Try again in a moment.');
      case 'workspace_not_protected':
        return t('This server needs an update before it can keep a mailbox. Nothing was sent.');
      case 'no_workspace':
        return t('Your board has no AI of its own yet, and only your own AI reads a mailbox.');
      case 'mailbox_not_for_page_account':
        return t('A mailbox is for your own account only. Switch back to your own account first.');
      case 'no_mailbox':
        return t('No mailbox is connected.');
      case 'invalid_server':
        return t('The mail server is a host name, such as imap.example.org.');
      case 'mailbox_too_large':
        return t('The user name and the password may have at most 4 KB together.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof Error) return error.message;
  return t("Can't reach the server. Check your connection.");
}
