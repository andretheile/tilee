// What the chat says of a message that did not go, or that waits.

import { errorSentence, notWoken } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { UnreachableError } from '../reach.ts';
import { HubError } from '../request.ts';

/** The most characters of a message. */
export const TEXT_MAX = 8000;

/** One line while a message waits, for the server or then for the workspace: calm, and never a status code. */
export const waitingFor = (what: 'server' | 'workspace'): string =>
  what === 'server' ? t('The server is restarting. Your message was not sent yet; it goes as soon as the server is back.') : t('The server is back. Your message goes as soon as your AI is back too.');

/** Why a message did not go; `agent` is the name of the AI that answers, null while none does. */
export function sendErrorText(error: unknown, agent: string | null): string {
  if (error instanceof UnreachableError) return waitingFor('server');
  // The message waited for the workspace's wake, which failed.
  if (notWoken(error)) return t('Your AI could not be woken, so your message was not sent. Try again in a moment.');
  if (!(error instanceof HubError)) return t("Can't reach the server. Check your connection.");
  switch (error.code) {
    case 'queue_full':
      return t('Five messages are already waiting. Send this one when your AI has caught up.');
    case 'workspace_offline':
      return t('Your AI is offline. Send the message again once it is back.');
    case 'no_active_agent':
      return t('Connect your AI first.');
    case 'not_signed_in':
      return agent ? t('Connect {agent} again first.', { agent }) : t('Connect your AI again first.');
    case 'agent_unavailable':
      // The hub says which: paused, or the time is up, and what to do, with its code.
      return error.said ? saidText(error.message, error.said) : errorSentence(error);
    case 'message_too_long':
      return t('A message may have at most {max} characters.', { max: TEXT_MAX });
    default:
      return errorSentence(error);
  }
}
