// The sentences of the administrators' list of accounts.

import { fullTime, relativeTime } from '../../parts/hooks.ts';
import { formatDate, t } from '../../i18n/index.ts';
import { errorSentence, HubError, type AdminAccount } from '../../server/index.ts';

export function cameText(account: AdminAccount): string {
  const came = account.came;
  if (came.how === 'registration') return t('Signed up themselves');
  if (came.how === 'page') return t('Created as a page account');
  if (!came.recorded) return t('Came by invitation');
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
        ? { tone: 'muted', text: t('Create this workspace on the server: {command}', { command: `scripts/add-workspace ${account.handle}` }) }
        : null;
    case 'queued':
      return { tone: 'busy', text: t('Waiting to be created…') };
    case 'making':
      return { tone: 'busy', text: t('Setting up the workspace…') };
    case 'starting':
      return { tone: 'busy', text: t('Starting the workspace…') };
    case 'failed':
      return { tone: 'bad', text: t('The workspace couldn’t be created') };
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
  if (machine === null) return t('The workspace is still on its machine. You can mark it as removed when it’s gone from there.');
  const reportedAt = typeof details.reportedAt === 'string' ? details.reportedAt : null;
  const listed = reportedAt
    ? t('The provisioner on {machine} still lists this workspace (last report: {when}). Wait until it no longer does.', { machine, when: fullTime(reportedAt) })
    : t('The provisioner on {machine} still lists this workspace. Wait until it no longer does.', { machine });
  if (details.connected !== false || typeof details.command !== 'string') return listed;
  return `${listed} ${t('This provisioner isn’t connected. If its machine is gone for good, run {command} on the server. Then choose Removed again.', { command: details.command })}`;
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
        return t('The handle doesn’t match. Nothing was deleted.');
      case 'unknown_account':
        return t('The account {handle} no longer exists.', { handle: `@${handle}` });
      case 'deleting':
        return t('{handle} is already being deleted.', { handle: `@${handle}` });
      case 'administrator':
        return administratorText(handle);
      case 'last_manager':
        return t('Only {handle} manages the page accounts {pages}. Delete them too, or give them another manager first.', { handle: `@${handle}`, pages });
      case 'page_accounts_changed':
        return t('The page accounts have changed ({pages}). Try again.', { pages });
    }
  }
  return errorSentence(error);
}

function administratorText(handle: string): string {
  return t('{handle} is an administrator. Take the handle out of ADMINS first, then restart the server.', { handle: `@${handle}` });
}
