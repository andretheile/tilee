// Server mode, administrators only, from their own board: the settings' entry "Accounts", under
// Admin. Every account on the hub, newest first: its name and handle, its e-mail address, person or
// page account with its managers, how it came, when, its workspace and where making it stands, when
// it was last seen, whether it is suspended or being deleted, and for a person the switch "Builder"
// (off: they work with the assistant only; no confirmation, it can be undone). A filter by text above a long list,
// and the list shown 50 at a time. A workspace that could not be made has "Try again" in its row.
// "Delete" on a row asks the hub what goes with the account (its page accounts, its workspace, its
// shared tiles), then the administrator's password and the handle typed again; the hub deletes it as
// the admin command `delete-account` does, and refuses what that refuses. An account named in
// ADMINS, one's own among them, has no "Delete": the hub refuses it. Under the list: the workspaces
// of deleted accounts that wait to be removed on the server, with their command and "Removed", and,
// where the server has terms of use, who has not accepted the current text. It follows the
// `invitations` event, which the hub sends to administrators when any of this changes.

import { useEffect, useId, useRef, useState } from 'react';
import type { AdminAccount, AdminDeletionPreview, WorkspaceRemoval } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { Confirm, type DeletionKept } from './DeleteAccount.tsx';
import { confirmationFor } from './SignIns.tsx';
import { CheckIcon, CopyIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { initials } from './people.ts';
import { TermsMissing } from './Terms.tsx';

/** How many rows are shown at a time. */
const PAGE = 50;
/** From how many accounts on the filter is offered. */
const FILTER_FROM = 10;

function dayText(iso: string): string {
  return formatDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Letters without their marks, in lower case. */
function plain(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function matches(account: AdminAccount, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const text = plain([account.handle, account.name, account.address?.display ?? '', ...account.managers].join(' '));
  return words.every((word) => text.includes(word));
}

function cameText(account: AdminAccount): string {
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

function workspaceText(account: AdminAccount, now: number): string {
  const { mode, sleep, runnerSeen, setup, agentConnected } = account.workspace;
  const where = mode === 'provisioned' ? t('Workspace on the server') : mode === 'byo' ? t('Workspace on their own computer') : t('Board on the hub');
  const parts = [sleep ? `${where} (${sleepText(sleep)})` : where];
  if (mode !== 'hub') parts.push(runnerSeen ? t('last heard from {when}', { when: relativeTime(runnerSeen, now) }) : t('never heard from'));
  if (setup?.state === 'ready') parts.push(agentConnected ? t('AI connected') : t('no AI connected yet'));
  return parts.join(' · ');
}

/** Where making the account's workspace stands, while that is not done; null once it is ready, and for a board on the hub. */
function setupChip(account: AdminAccount): { tone: 'busy' | 'bad' | 'muted'; text: string } | null {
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

/** "4 December". */
function shortDay(iso: string): string {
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
function actionText(error: unknown): string {
  if (error instanceof HubError && error.code === 'workspace_still_listed') return stillListedText(error.details);
  return errorSentence(error);
}

/** The page's sentence for what the hub refused; the hub's message is the admin command's, in English. */
function refusalText(error: unknown, handle: string): string {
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
  return t('Refused: {handle} is named in ADMINS. Take it out of ADMINS and restart the hub first.', { handle: `@${handle}` });
}

export function AccountsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const data = state.adminAccounts;
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  // Back from confirming through a sign-in: the deletion that was open.
  const [open, setOpen] = useState<string | null>(() => confirmationFor<DeletionKept>('accounts')?.remember.account ?? null);
  const [done, setDone] = useState<string | null>(null);
  const filterId = useId();
  const builderHint = useId();
  const now = useNow(60_000);

  const load = async () => {
    try {
      await client.loadAdminAccounts();
      setError(null);
    } catch (failure) {
      setError(errorSentence(failure));
    }
  };

  useEffect(() => {
    void client.loadAdminAccounts().catch((failure: unknown) => setError(errorSentence(failure)));
  }, [client]);

  if (!data) return <p className="share-hint settings-body">{error ?? t('Loading…')}</p>;

  const words = plain(query).split(/\s+/).filter(Boolean);
  const found = data.accounts.filter((account) => matches(account, words));
  const visible = found.slice(0, shown);
  const me = state.me?.id ?? '';

  return (
    <div className="settings-body accounts">
      <section className="settings-section" data-testid="accounts">
        <h3 className="settings-heading">
          {t('Accounts')} <span className="settings-value">{t('{n} of {max}', { n: data.accounts.length, max: data.maxAccounts })}</span>
        </h3>
        <p className="field-hint">{t('Only administrators see this list and its e-mail addresses. Invitations and their notes are in {place}.', { place: settingsPlace('new-accounts', state) })}</p>
        <p className="field-hint" id={builderHint}>
          {t('With the builder off, a person works with the assistant only: nobody makes or changes tiles for them. Their tiles, data and the builder’s conversation stay.')}
        </p>
        {data.accounts.length > FILTER_FROM && (
          <div className="field">
            <label className="field-label" htmlFor={filterId}>
              {t('Find an account')}
            </label>
            <input
              id={filterId}
              className="input"
              type="search"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('Handle, name or e-mail address')}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShown(PAGE);
              }}
            />
          </div>
        )}
        {done && (
          <p className="dialog-notice" role="status" data-testid="account-deleted">
            {t('{handle} is being deleted. The server carries it out now.', { handle: `@${done}` })}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {found.length === 0 ? (
          <p className="field-hint">{t('No account matches.')}</p>
        ) : (
          <ul className="inv-list" aria-label={t('Accounts')}>
            {visible.map((account) => (
              <AccountRow
                key={account.handle}
                account={account}
                own={account.handle === me}
                now={now}
                open={open === account.handle}
                client={client}
                builderHint={builderHint}
                onRetry={() => client.retryWorkspace(account.handle)}
                onOpen={() => {
                  setDone(null);
                  setOpen(account.handle);
                }}
                onClose={() => setOpen(null)}
                onDeleted={() => {
                  setOpen(null);
                  setDone(account.handle);
                  void load();
                }}
              />
            ))}
          </ul>
        )}
        {found.length > visible.length && (
          <button type="button" className="button" onClick={() => setShown((n) => n + PAGE)}>
            {t('Show {n} more', { n: Math.min(PAGE, found.length - visible.length) })}
          </button>
        )}
      </section>

      {data.removals.length > 0 && <Removals removals={data.removals} client={client} />}

      {/* Who has not accepted the current terms of use; only where the server has them. */}
      {data.terms && <TermsMissing terms={data.terms} />}
    </div>
  );
}

/** The workspaces of deleted accounts that no provisioner removed: each with its command, and "Removed". */
function Removals({ removals, client }: { removals: WorkspaceRemoval[]; client: BoardClient }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const removed = async (handle: string) => {
    setBusy(handle);
    setError(null);
    try {
      await client.workspaceRemoved(handle);
    } catch (failure) {
      setError(actionText(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="settings-section" data-testid="workspace-removals">
      <h3 className="settings-heading">{t('Workspaces to remove')}</h3>
      <p className="field-hint">
        {t('These accounts were deleted, but no provisioner removed their workspaces. Remove each on the server with its command, then choose Removed.')}{' '}
        {t('Choose Removed only once its volumes are gone too: an account made later with the same handle would get them.')}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="inv-list" aria-label={t('Workspaces to remove')}>
        {removals.map((removal) => (
          <RemovalRow key={removal.handle} removal={removal} busy={busy === removal.handle} onRemoved={() => void removed(removal.handle)} />
        ))}
      </ul>
    </section>
  );
}

/** Why no provisioner removed the workspace of a deleted account. */
function removalReason(reason: string): string {
  if (reason === 'invalid_job') return t("The provisioner's removals are off (PROVISION_REMOVE).");
  if (reason === 'no_provisioner') return t('No provisioner removed it.');
  return t('The provisioner could not remove it ({code}).', { code: reason });
}

/** A workspace of a deleted account that waits for the administrator: its command, and "Removed". */
function RemovalRow({ removal, busy, onRemoved }: { removal: WorkspaceRemoval; busy: boolean; onRemoved: () => void }) {
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) confirmRef.current?.focus();
  }, [asking]);
  return (
    <li className="inv inv-removal" data-handle={removal.handle}>
      <span className="inv-mark" aria-hidden="true">
        <TrashIcon size={14} />
      </span>
      <span className="inv-text">
        <span className="inv-name">
          <span className="inv-handle">@{removal.handle}</span>
        </span>
        <span className="inv-sub">
          {t('Deleted on {date}. {reason} Its person was told it is removed by {until}.', { date: shortDay(removal.deletedAt), reason: removalReason(removal.reason), until: shortDay(removal.until) })}
        </span>
        <span className="newlink-row">
          <input className="input newlink-link" readOnly value={removal.command} aria-label={t('The command that removes the workspace of {handle}', { handle: `@${removal.handle}` })} onFocus={(event) => event.target.select()} />
          <button
            type="button"
            className="button button-small"
            onClick={() => {
              void navigator.clipboard?.writeText(removal.command).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            {copied ? t('Copied') : t('Copy')}
          </button>
        </span>
        {asking && (
          <span className="inv-confirm" role="alertdialog" aria-label={t('The workspace of {handle} is removed', { handle: `@${removal.handle}` })}>
            <span className="inv-confirm-text">{t('Is the workspace of {handle} removed on the server? The entry goes for good.', { handle: `@${removal.handle}` })}</span>
            <span className="inv-confirm-actions">
              <button type="button" className="button button-small" onClick={() => setAsking(false)}>
                {t('Not yet')}
              </button>
              <button
                ref={confirmRef}
                type="button"
                className="button button-small button-primary"
                disabled={busy}
                onClick={() => {
                  onRemoved();
                  setAsking(false);
                }}
              >
                {busy && <SpinnerIcon size={11} />}
                {t('Removed')}
              </button>
            </span>
          </span>
        )}
      </span>
      {!asking && (
        <button type="button" className="button button-small" disabled={busy} aria-label={t('The workspace of {handle} is removed', { handle: `@${removal.handle}` })} onClick={() => setAsking(true)}>
          {t('Removed')}
        </button>
      )}
    </li>
  );
}

function AccountRow({
  account,
  own,
  now,
  open,
  client,
  builderHint,
  onRetry,
  onOpen,
  onClose,
  onDeleted,
}: {
  account: AdminAccount;
  own: boolean;
  now: number;
  open: boolean;
  client: BoardClient;
  builderHint: string;
  onRetry: () => Promise<void>;
  onOpen: () => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const page = account.kind === 'page';
  const deletable = !own && !account.admin && account.state !== 'deleting';
  const chip = setupChip(account);
  const failed = account.workspace.setup?.state === 'failed' && account.state !== 'deleting';
  const [retrying, setRetrying] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const switchBuilder = async (on: boolean) => {
    setSwitching(true);
    setRowError(null);
    try {
      await client.setAccountBuilder(account.handle, on);
    } catch (failure) {
      setRowError(errorSentence(failure));
    } finally {
      setSwitching(false);
    }
  };
  const retry = async () => {
    setRetrying(true);
    setRowError(null);
    try {
      await onRetry();
    } catch (failure) {
      setRowError(actionText(failure));
    } finally {
      setRetrying(false);
    }
  };
  return (
    <li className="inv account-row" data-handle={account.handle} data-state={account.state}>
      <span className="avatar" aria-hidden="true">
        {initials(account.name)}
      </span>
      <div className="inv-text">
        <span className="inv-name">
          <span className="inv-person">{account.name}</span>
          <span className="inv-handle">@{account.handle}</span>
        </span>
        <span className="inv-sub" data-testid="account-address">
          {account.address
            ? `${account.address.display} · ${t('confirmed {date}', { date: dayText(account.address.confirmedAt) })}`
            : page
              ? t('A page account has no e-mail address')
              : t('No e-mail address')}
        </span>
        <span className="inv-sub">
          {page ? `${t('Page account')} · ${account.managers.length > 0 ? t('managed by {handles}', { handles: account.managers.map((m) => `@${m}`).join(', ') }) : t('no manager left')}` : t('Person')}
          {' · '}
          {cameText(account)}
          {' · '}
          <span title={fullTime(account.createdAt)}>{t('made {date}', { date: dayText(account.createdAt) })}</span>
        </span>
        <span className="inv-sub">
          {workspaceText(account, now)}
          {' · '}
          {account.lastSeen ? (
            <span title={fullTime(account.lastSeen)}>{t('last seen {when}', { when: relativeTime(account.lastSeen, now) })}</span>
          ) : (
            t('no session now')
          )}
        </span>
        <span className="account-chips">
          {own && <span className="inv-chip">{t('You')}</span>}
          {account.admin && <span className="inv-chip" data-tone="busy">{t('Administrator')}</span>}
          {account.state === 'suspended' && <span className="inv-chip" data-tone="bad">{t('Suspended')}</span>}
          {account.state === 'deleting' && <span className="inv-chip" data-tone="bad">{t('Being deleted')}</span>}
        </span>
        {account.builder !== undefined && (
          <label className="account-builder">
            <span className="switch">
              {/* Not disabled while it saves, which would take the focus from a keyboard. */}
              <input
                type="checkbox"
                role="switch"
                aria-label={t('Builder for {handle}', { handle: `@${account.handle}` })}
                aria-describedby={builderHint}
                aria-busy={switching || undefined}
                checked={account.builder}
                onChange={(event) => {
                  if (!switching) void switchBuilder(event.target.checked);
                }}
              />
              <span />
            </span>
            <span>{t('Builder')}</span>
          </label>
        )}
        {chip && (
          <span className="account-setup">
            <span className="inv-chip" data-tone={chip.tone} data-testid="workspace-chip">
              {chip.text}
            </span>
            {failed && (
              <button type="button" className="button button-small" disabled={retrying} aria-label={t('Try again to make the workspace of {handle}', { handle: `@${account.handle}` })} onClick={() => void retry()}>
                {retrying && <SpinnerIcon size={11} />}
                {t('Try again')}
              </button>
            )}
          </span>
        )}
        {rowError && (
          <span className="form-error" role="alert">
            {rowError}
          </span>
        )}
        {open && <DeletePanel account={account} client={client} onCancel={onClose} onDeleted={onDeleted} />}
      </div>
      {deletable && !open && (
        <button type="button" className="button button-small" aria-label={t('Delete the account {handle}', { handle: `@${account.handle}` })} onClick={onOpen}>
          <TrashIcon size={11} /> {t('Delete')}
        </button>
      )}
    </li>
  );
}

/** What goes with the account, then the password and the handle typed again. */
function DeletePanel({ account, client, onCancel, onDeleted }: { account: AdminAccount; client: BoardClient; onCancel: () => void; onDeleted: () => void }) {
  const [preview, setPreview] = useState<AdminDeletionPreview | null>(null);
  const [withPages, setWithPages] = useState(() => confirmationFor<DeletionKept>('accounts')?.remember.withPages === true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handle = account.handle;

  useEffect(() => {
    let live = true;
    client.adminDeletionPreview(handle).then(
      (answer) => live && setPreview(answer),
      (failure: unknown) => live && setError(refusalText(failure, handle)),
    );
    return () => {
      live = false;
    };
  }, [client, handle]);

  const remove = async (password: string, typed: string) => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      await client.adminDeleteAccount(handle, password, typed, withPages ? preview.pageAccounts : []);
      onDeleted();
    } catch (failure) {
      setError(refusalText(failure, handle));
      setBusy(false);
      return { failure };
    }
  };

  if (!preview) {
    return (
      <div className="account-delete" data-testid="account-delete">
        {error ? (
          <>
            <span className="form-error" role="alert">
              {error}
            </span>
            <button type="button" className="button button-small" onClick={onCancel}>
              {t('Cancel')}
            </button>
          </>
        ) : (
          <span className="field-hint">{t('Loading…')}</span>
        )}
      </div>
    );
  }
  if (preview.refusal) {
    return (
      <div className="account-delete" data-testid="account-delete">
        <span className="form-error" role="alert">
          {refusalText(new HubError(preview.refusal.message, preview.refusal.code, 409), handle)}
        </span>
        <button type="button" className="button button-small" onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    );
  }
  const managed = preview.workspaces.filter((w) => w.mode === 'provisioned');
  const ownComputer = preview.workspaces.filter((w) => w.mode === 'byo');
  return (
    <div className="account-delete" role="group" aria-label={t('Delete the account {handle}', { handle: `@${handle}` })} data-testid="account-delete">
      <p className="field-hint">
        {account.kind === 'page'
          ? t('Deleting the page account {handle} cannot be undone: its board, its tiles and their data, its page, sites and shares go. Its managers stay. Nobody can take the handle for 12 months.', { handle: `@${handle}` })
          : t('Deleting {handle} cannot be undone: the board, its tiles and their data, the chats, routines, shares and lists, the page and sites, the e-mail address and passkeys go. Nobody can take the handle for 12 months.', { handle: `@${handle}` })}
      </p>
      <ul className="delete-list">
        {managed.length > 0 && (
          <li>{t('The workspace on the server of {handles} is removed by the provisioner, or waits under “Workspaces to remove” in {place}.', { handles: managed.map((w) => `@${w.handle}`).join(', '), place: settingsPlace('new-accounts') })}</li>
        )}
        {ownComputer.length > 0 && <li>{t('The workspace on their own computer of {handles} is disconnected; its files stay on that computer.', { handles: ownComputer.map((w) => `@${w.handle}`).join(', ') })}</li>}
        {preview.sharedTiles > 0 && <li>{t('{n} tile shared with others goes for them too.|{n} tiles shared with others go for them too.', { n: preview.sharedTiles })}</li>}
        {account.address && account.kind === 'person' && <li>{t('{address} gets one mail that says the person who runs this server deleted the account.', { address: account.address.display })}</li>}
      </ul>
      {preview.pageAccounts.length > 0 && (
        <div className="dialog-notice delete-pages" role="note" data-testid="account-delete-pages">
          <p>{t('{handle} is the only manager of these page accounts:', { handle: `@${handle}` })}</p>
          <ul className="delete-list">
            {preview.pageAccounts.map((id) => (
              <li key={id}>@{id}</li>
            ))}
          </ul>
          <label className="account-delete-pages-choice">
            <input type="checkbox" checked={withPages} onChange={(event) => setWithPages(event.target.checked)} />
            <span>{t('Delete these page accounts too')}</span>
          </label>
        </div>
      )}
      <Confirm
        client={client}
        back="accounts"
        keep={{ account: handle, withPages }}
        handle={handle}
        button={t('Delete {handle} for good', { handle: `@${handle}` })}
        busy={busy}
        error={error}
        onSubmit={remove}
        onCancel={onCancel}
      />
    </div>
  );
}
