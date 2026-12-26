// The keys that the person's workspace keeps: their names, when each was set and which tiles use it. A value is typed on the
// page, sealed there for the runner that is connected now, and never comes back.

import { errorSentence, notWoken, notWokenSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { encryptSecretValue } from '../login-crypto.ts';
import { UnreachableError } from '../reach.ts';
import { HubError, RefusedError } from '../request.ts';
import { ask, askOnce, kept, type Secrets } from '../server/index.ts';
import { done, runnerKey, valueToStore } from './runner.ts';

export const secrets = kept('GET /api/secrets');

const noAnswer = () => t('There was no answer. Look at the list: it shows what is stored.');

const read = async (): Promise<Secrets> => {
  const now = await ask('GET /api/secrets');
  secrets.change(() => now);
  return now;
};

/** Resolves once the workspace stored it. Never sent again by itself: after a restart the runner has a new key. */
export async function setSecret(name: string, value: string, untilThere: () => Promise<boolean>): Promise<void> {
  const stored = valueToStore(name, value);
  const body = await encryptSecretValue(stored, name, await runnerKey(read, untilThere));
  await done(await askOnce('PUT /api/secrets/{name}', { name, body }), () => t('It could not be stored.'), noAnswer);
  void secrets.again();
}

/** Resolves once it is gone. */
export async function deleteSecret(name: string): Promise<void> {
  await done(await askOnce('DELETE /api/secrets/{name}', { name }), () => t('It could not be deleted.'), noAnswer);
  void secrets.again();
}

/**
 * What to tell the person when a key was not set, or with `deleting` not deleted. The runner's reason for refusing is its
 * own sentence, shown in the page's language.
 */
export function secretErrorText(error: unknown, deleting = false): string {
  if (error instanceof RefusedError) {
    const reason = saidText(error.message, error.said);
    return deleting ? t('Not deleted: {reason}', { reason }) : t('Not stored: {reason}', { reason });
  }
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return t('Your AI is offline. Enter the value again once it is back.');
      case 'workspace_starting':
        return t('Your AI is starting. Try again in a moment.');
      case 'workspace_not_protected':
        return t('This server needs an update before it can keep keys. Nothing was sent.');
      case 'too_many_secrets':
        return t('You can keep at most 50 keys. Delete one first.');
      case 'secret_too_large':
        return t('That value is larger than 8 KB, which is the most a key may have.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof Error) return error.message;
  return t("Can't reach the server. Check your connection.");
}

/** The one sentence every value field carries. */
export const valueNote = (): string => t('The value is encrypted on this page. The server passes it on and cannot read it, and nobody can see it here again.');

/**
 * What is the case with the workspace, and what to do; null when keys can be set now. `wakes`: it
 * sleeps or wakes, and what is set or deleted now waits for it. `noWorkspace`: the board is on the hub.
 */
export function secretsNotice({ available, reason, publicKey, workspace: { online, ownMachine } }: Secrets, wakes: boolean, noWorkspace: boolean): string | null {
  if (noWorkspace && !online) return t("Keys are for your tiles' scripts, and those need your own AI first.");
  if (!available) {
    // A workspace on its person's own computer has no administrator.
    const own = ownMachine === true;
    if (reason === 'not_protected') {
      return own
        ? t('Your AI runs on your own computer and has not said that keys are kept out of its reach there. They are only in the container of compose.workspace.yaml. Until then nothing can be set here.')
        : t('This server needs an update before it can keep keys: it does not keep them out of your AI’s reach yet. Ask your administrator. Until then nothing can be set here.');
    }
    if (own) return online ? t('Your own computer has not said yet whether it can keep keys. It says so when it connects.') : t('Your AI is offline. Your keys show here once it is back.');
    return online
      ? t('This server needs an update before it can keep keys. Ask your administrator.')
      : t('Your AI is offline. Your keys show here once it is back.');
  }
  if (!online && wakes) return t('Your AI is waking. The list may be a moment old; what you set or delete now waits until it is awake.');
  if (!online) return t('Your AI is offline. The list may be old; you can set or delete a key once it is back.');
  if (!publicKey) return t('Your AI is starting. You can set keys in a moment.');
  return null;
}
