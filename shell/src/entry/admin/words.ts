// The sentences of the administrators' list of accounts.

import { errorSentence } from '../../error-sentence.ts';
import { fullTime, relativeTime } from '../../hooks.ts';
import { formatDate, t } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import type { AdminAccount } from '../../server/index.ts';

export function cameText(account: AdminAccount): string {
  const came = account.came;
  if (came.how === 'registration') return t('Registered by themselves');
  if (came.how === 'page') return t('Made as a page account');
  if (!came.recorded) return t('Came by an invitation (its record is gone after 90 days)');
  return came.by ? t('Invited by {handle}', { handle: `@${came.by}` }) : t('Invited with the admin command');
}

function sleepText(state: NonNullable<AdminAccount['workspace']['sleep']>): string {
  switch (state) {
    case 'awake':
      return t('awake');
    case 'falling_asleep':
      return t('falling asleep');
    case 'asleep':
      return t('asleep');
    case 'waking':
      return t('waking');
  }
}

export function workspaceText(account: AdminAccount, now: number): string {
  const { mode, sleep, runnerSeen } = account.workspace;
  const where = mode === 'provisioned' ? t('Workspace on the server') : mode === 'byo' ? t('Workspace on their own computer') : t('Board on the server');
  const parts = [sleep ? `${where} (${sleepText(sleep)})` : where];
  if (mode !== 'hub') parts.push(runnerSeen ? t('last heard from {when}', { when: relativeTime(runnerSeen, now) }) : t('never heard from'));
  return parts.join(', ');
}

/** Where making the account's workspace stands, while that is not done; null once it is ready, and for a board on the hub. */
export function setupChip(account: AdminAccount): { tone: 'busy' | 'bad' | 'muted'; text: string } | null {
  switch (account.workspace.setup?.state) {
    case 'none':
      // Without a provisioner nothing makes a workspace on the server; one on their own computer waits for its person.
      return account.workspace.mode === 'provisioned'
        ? { tone: 'muted', text: t("This workspace isn't made automatically here. Make it on the server: {command}", { command: `scripts/add-workspace ${account.handle}` }) }
        : null;
    case 'queued':
      return { tone: 'busy', text: t('Waiting to be made…') };
    case 'making':
      return { tone: 'busy', text: t('Setting up the workspace…') };
    case 'starting':
      return { tone: 'busy', text: t('Starting the workspace…') };
    case 'failed':
      return { tone: 'bad', text: t("The workspace couldn't be made") };
    default:
      return null;
  }
}

export function dayText(iso: string): string {
  return formatDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** "4 December". */
export function shortDay(iso: string): string {
  return formatDate(iso, { day: 'numeric', month: 'long' });
}

/**
 * Which machine still lists the workspace and when it last reported; when its provisioner is not
 * connected, the admin command that forgets that report.
 */
function stillListedText(details: Record<string, unknown>): string {
  const machine = typeof details.machine === 'string' ? details.machine : null;
  if (machine === null) return t('A provisioner still reports this workspace on its machine. It can be marked removed once its report no longer names it.');
  const reportedAt = typeof details.reportedAt === 'string' ? details.reportedAt : null;
  const listed = reportedAt
    ? t('The provisioner of the machine {machine} still lists this workspace (its last report: {when}). It can be marked removed once its report no longer names it.', { machine, when: fullTime(reportedAt) })
    : t('The provisioner of the machine {machine} still lists this workspace. It can be marked removed once its report no longer names it.', { machine });
  if (details.connected !== false || typeof details.command !== 'string') return listed;
  return `${listed} ${t('That provisioner is not connected. If its machine is gone for good and the workspace with it, forget its report on the server with the admin command {command}, then choose Removed again.', { command: details.command })}`;
}

/** What the hub refused of "Try again" or "Removed". */
export function actionText(error: unknown): string {
  if (error instanceof HubError && error.code === 'workspace_still_listed') return stillListedText(error.details);
  return errorSentence(error);
}

/** The page's sentence for what the hub refused; the hub's message is the admin command's, in English. */
export function refusalText(error: unknown, handle: string): string {
  if (error instanceof HubError) {
    const pages = Array.isArray(error.details.pageAccounts) ? (error.details.pageAccounts as string[]).join(', ') : '';
    switch (error.code) {
      case 'bad_credentials':
        return t('The password is wrong.');
      case 'handle_mismatch':
        return t('The handle did not match: nothing was deleted.');
      case 'unknown_account':
        return t('There is no account {handle} any more.', { handle: `@${handle}` });
      case 'deleting':
        return t('{handle} is being deleted already.', { handle: `@${handle}` });
      case 'administrator':
        return administratorText(handle);
      case 'last_manager':
        return t('Refused: {handle} is the last manager of the page accounts {pages}, which would be deleted with it. Choose to delete them too, or give them another manager first.', { handle: `@${handle}`, pages });
      case 'page_accounts_changed':
        return t('Refused: its page accounts changed meanwhile ({pages}); try again.', { pages });
    }
  }
  return errorSentence(error);
}

function administratorText(handle: string): string {
  return t('Refused: {handle} is an administrator of this server (ADMINS). Take it out there and restart the server first.', { handle: `@${handle}` });
}
