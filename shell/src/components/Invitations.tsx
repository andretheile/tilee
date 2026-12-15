// Server mode, administrators only: the settings' entry New accounts, under Admin. The places
// of the server as a bar and one sentence, a new invitation with a note only the administrators see,
// the link of the invitation just made (shown here once: the hub keeps only a hash of it), the
// workspaces of deleted accounts that wait to be removed on the server, with their command and
// "Removed", the waiting invitations with "Withdraw", the used ones with the
// account and its workspace, the ones that ended, folded away, and, where the server has terms of
// use, who has not accepted the current text. The list follows the
// `invitations` event.

import { useEffect, useId, useRef, useState } from 'react';
import { INVITATION_NOTE_MAX, type Invitation, type NewInvitationResponse, type Places, type WorkspaceRemoval } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatDate, t, tx } from '../i18n/index.ts';
import { CheckIcon, CopyIcon, LinkIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { initials } from './people.ts';
import { TermsMissing } from './Terms.tsx';

/** "4 people have a board, 1 invitation is waiting, 3 places are left". */
function placesText(places: Places): string {
  return t('{people}, {waiting}, {left}', {
    people: t('{n} person has a board|{n} people have a board', { n: places.used }),
    waiting: t('{n} invitation is waiting|{n} invitations are waiting', { n: places.held }),
    left: t('{n} place is left|{n} places are left', { n: places.left }),
  });
}

/** "4 December". */
function dayText(iso: string): string {
  return formatDate(iso, { day: 'numeric', month: 'long' });
}

function joinedText(iso: string, now: number): string {
  const day = new Date(iso);
  const today = new Date(now);
  if (day.toDateString() === today.toDateString()) return t('joined today');
  return t('joined {date}', { date: dayText(iso) });
}

function errorText(error: unknown): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'no_places_left':
        return t('No place is left: a waiting invitation must be withdrawn first.');
      case 'registration_closed':
        return t('Invitations are switched off on this server. People who have a board can still sign in.');
      case 'invitation_ended':
        return t('That invitation was used or ran out meanwhile.');
      case 'not_admin':
        return t('Only the administrators of this server can make invitations.');
      case 'workspace_still_listed':
        return stillListedText(error.details);
    }
  }
  return errorSentence(error);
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

export function InvitationsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const data = state.invitations;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<NewInvitationResponse | null>(null);
  const noteId = useId();
  const now = useNow(60_000);

  useEffect(() => {
    void client.loadInvitations().catch((failure: unknown) => setError(errorText(failure)));
  }, [client]);

  if (!data) {
    return <p className="share-hint settings-body">{error ?? t('Loading…')}</p>;
  }
  const { places, registration, invitations, removals } = data;
  const closed = registration === 'closed';
  const full = places.left < 1;
  const waiting = invitations.filter((i) => i.state === 'open');
  const used = invitations.filter((i) => i.state === 'used');
  const ended = invitations.filter((i) => i.state === 'withdrawn' || i.state === 'expired');

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  };

  const makeLink = () =>
    run('make', async () => {
      const answer = await client.makeInvitation(note);
      setMade(answer);
      setNote('');
    });

  return (
    <div className="settings-body invitations">
      <section className="settings-section" aria-labelledby={`${noteId}-places`}>
        <h3 className="settings-heading" id={`${noteId}-places`}>
          {t('Places')} <span className="settings-value">{t('{left} of {total} left', { left: places.left, total: places.total })}</span>
        </h3>
        <PlacesBar places={places} />
        <p className="field-hint" data-testid="places-text">
          {placesText(places)}
        </p>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('New invitation')}</h3>
        {closed ? (
          <p className="dialog-notice" role="status" data-testid="invitations-closed">
            {t('Invitations are switched off on this server. People who have a board can still sign in.')}
          </p>
        ) : (
          <form
            className="field"
            onSubmit={(event) => {
              event.preventDefault();
              if (!full && busy === null) void makeLink();
            }}
          >
            <label className="field-label" htmlFor={noteId}>
              {t('Who is it for?')}
            </label>
            <div className="inline-form">
              <input
                id={noteId}
                className="input"
                placeholder={t('For example: Anna, climbing club')}
                maxLength={INVITATION_NOTE_MAX}
                autoComplete="off"
                value={note}
                aria-describedby={`${noteId}-hint`}
                onChange={(event) => setNote(event.target.value)}
              />
              <button type="submit" className="button button-primary" disabled={full || busy !== null}>
                {busy === 'make' && <SpinnerIcon size={12} />}
                {t('Make a link')}
              </button>
            </div>
            <span className="field-hint" id={`${noteId}-hint`}>
              {t('Only you see this note. It helps you remember whom you sent the link to.')}
            </span>
            {full && (
              <p className="dialog-notice" role="status" data-testid="invitations-full">
                {t('All {total} places are taken. A place becomes free when a waiting invitation is withdrawn or runs out, or when the workspace of a deleted account is removed.', { total: places.total })}
              </p>
            )}
          </form>
        )}
        {made && <NewLink made={made} />}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </section>

      {removals.length > 0 && (
        <section className="settings-section" data-testid="workspace-removals">
          <h3 className="settings-heading">{t('Workspaces to remove')}</h3>
          <p className="field-hint">{t('These accounts were deleted, but no provisioner removed their workspaces. Remove each on the server with its command, then choose Removed.')}{' '}
            {t('Choose Removed only once its volumes are gone too: an account made later with the same handle would get them.')}</p>
          <ul className="inv-list" aria-label={t('Workspaces to remove')}>
            {removals.map((removal) => (
              <RemovalRow key={removal.handle} removal={removal} busy={busy === `removed:${removal.handle}`} onRemoved={() => run(`removed:${removal.handle}`, () => client.workspaceRemoved(removal.handle))} />
            ))}
          </ul>
        </section>
      )}

      {waiting.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Waiting')}</h3>
          <ul className="inv-list" aria-label={t('Waiting invitations')}>
            {waiting.map((invitation) => (
              <WaitingRow
                key={invitation.id}
                invitation={invitation}
                now={now}
                busy={busy === invitation.id}
                onWithdraw={() =>
                  run(invitation.id, async () => {
                    await client.withdrawInvitation(invitation.id);
                    if (made?.invitation.id === invitation.id) setMade(null);
                  })
                }
              />
            ))}
          </ul>
        </section>
      )}

      {used.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Used')}</h3>
          <ul className="inv-list" aria-label={t('Used invitations')}>
            {used.map((invitation) => (
              <UsedRow key={invitation.id} invitation={invitation} now={now} busy={busy === `retry:${invitation.id}`} onRetry={(handle) => run(`retry:${invitation.id}`, () => client.retryWorkspace(handle))} />
            ))}
          </ul>
        </section>
      )}

      {ended.length > 0 && (
        <details className="settings-section inv-ended">
          <summary className="dialog-link">{t('{n} invitation was withdrawn or ran out|{n} invitations were withdrawn or ran out', { n: ended.length })}</summary>
          <ul className="inv-list" aria-label={t('Invitations that ended')}>
            {ended.map((invitation) => (
              <li key={invitation.id} className="inv" data-state={invitation.state}>
                <span className="inv-mark" aria-hidden="true">
                  <LinkIcon size={14} />
                </span>
                <span className="inv-text">
                  <span className="inv-name">{invitation.note ?? t('No note')}</span>
                  <span className="inv-sub" title={invitation.endedAt ? fullTime(invitation.endedAt) : undefined}>
                    {endedText(invitation)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* Who has not accepted the current terms of use; only where the server has them. */}
      {data.terms && <TermsMissing terms={data.terms} />}
    </div>
  );
}

/** "Withdrawn on 4 December", "Ran out on 2 December". */
function endedText(invitation: Invitation): string {
  const withdrawn = invitation.state === 'withdrawn';
  if (!invitation.endedAt) return withdrawn ? t('Withdrawn') : t('Ran out');
  const date = dayText(invitation.endedAt);
  return withdrawn ? t('Withdrawn on {date}', { date }) : t('Ran out on {date}', { date });
}

function PlacesBar({ places }: { places: Places }) {
  const used = Math.min(places.used, Math.max(places.total, places.used));
  return (
    <div className="places" role="img" aria-label={placesText(places)}>
      {used > 0 && <i className="places-used" style={{ flex: used }} />}
      {places.held > 0 && <i className="places-held" style={{ flex: places.held }} />}
      {places.left > 0 && <i className="places-left" style={{ flex: places.left }} />}
    </div>
  );
}

function NewLink({ made }: { made: NewInvitationResponse }) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (copied !== 'yes') return;
    const timer = window.setTimeout(() => setCopied(null), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    void navigator.clipboard.writeText(made.link).then(
      () => setCopied('yes'),
      () => {
        // Without the clipboard (a browser that refuses it): the link is selected, to copy by hand.
        inputRef.current?.select();
        setCopied('failed');
      },
    );
  };
  return (
    <div className="newlink" role="status" data-testid="new-link">
      <p className="newlink-title">
        <CheckIcon size={14} />
        {made.invitation.note ? t('Link for {note}', { note: made.invitation.note }) : t('Your new link')}
      </p>
      <div className="newlink-row">
        <input ref={inputRef} className="input newlink-link" readOnly value={made.link} aria-label={t("The invitation's link")} onFocus={(event) => event.target.select()} />
        <button type="button" className="button" onClick={copy}>
          {copied === 'yes' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          {copied === 'yes' ? t('Copied') : t('Copy')}
        </button>
      </div>
      {copied === 'failed' && <p className="field-hint">{t('The link is selected: copy it with your keyboard or the menu.')}</p>}
      <p className="field-hint">
        {t("Send it yourself, for example in a message. It works once, until {date}. You'll only see it here now: if you lose it, withdraw the invitation and make a new one.", {
          date: dayText(made.invitation.expiresAt),
        })}
      </p>
    </div>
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
          {t('Deleted on {date}. {reason} Its person was told it is removed by {until}.', { date: dayText(removal.deletedAt), reason: removalReason(removal.reason), until: dayText(removal.until) })}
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

function WaitingRow({ invitation, now, busy, onWithdraw }: { invitation: Invitation; now: number; busy: boolean; onWithdraw: () => void }) {
  const [asking, setAsking] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) confirmRef.current?.focus();
  }, [asking]);
  const name = invitation.note ?? t('No note');
  return (
    <li className="inv" data-state="open" data-id={invitation.id}>
      <span className="inv-mark" aria-hidden="true">
        <LinkIcon size={14} />
      </span>
      <span className="inv-text">
        <span className="inv-name">{name}</span>
        <span className="inv-sub">
          {tx('Made {when} · works until {date}', {
            when: <span title={fullTime(invitation.createdAt)}>{relativeTime(invitation.createdAt, now)}</span>,
            date: dayText(invitation.expiresAt),
          })}
        </span>
        {asking && (
          <span className="inv-confirm" role="alertdialog" aria-label={t('Withdraw the invitation')}>
            <span className="inv-confirm-text">
              {invitation.note ? t('Withdraw the invitation for {note}?', { note: invitation.note }) : t('Withdraw this invitation?')} {t('The link stops working at once.')}
            </span>
            <span className="inv-confirm-actions">
              <button type="button" className="button button-small" onClick={() => setAsking(false)}>
                {t('Keep it')}
              </button>
              <button
                ref={confirmRef}
                type="button"
                className="button button-small button-danger"
                disabled={busy}
                onClick={() => {
                  onWithdraw();
                  setAsking(false);
                }}
              >
                {busy && <SpinnerIcon size={11} />}
                {t('Withdraw')}
              </button>
            </span>
          </span>
        )}
      </span>
      {!asking && (
        <button type="button" className="button button-small" disabled={busy} aria-label={t('Withdraw the invitation for {name}', { name })} onClick={() => setAsking(true)}>
          {t('Withdraw')}
        </button>
      )}
    </li>
  );
}

/** What the administrator reads about the workspace of an account an invitation made. */
function workspaceChip(invitation: Invitation): { tone: 'ok' | 'busy' | 'bad' | 'muted'; text: string } {
  const handle = invitation.account?.id ?? '';
  switch (invitation.workspace?.state) {
    case 'none':
      // Without a provisioner nothing makes it.
      return { tone: 'muted', text: t("This workspace isn't made automatically here. Make it on the server: {command}", { command: `scripts/add-workspace ${handle}` }) };
    case 'queued':
      return { tone: 'busy', text: t('Waiting to be made…') };
    case 'making':
      return { tone: 'busy', text: t('Setting up the workspace…') };
    case 'starting':
      return { tone: 'busy', text: t('Starting the workspace…') };
    case 'ready':
      return { tone: 'ok', text: invitation.agentConnected ? t('Workspace ready · AI connected') : t('Workspace ready · No AI connected yet') };
    case 'failed':
      return { tone: 'bad', text: t("The workspace couldn't be made") };
    default:
      return { tone: 'muted', text: '' };
  }
}

function UsedRow({ invitation, now, busy, onRetry }: { invitation: Invitation; now: number; busy: boolean; onRetry: (handle: string) => void }) {
  const account = invitation.account;
  if (!account) {
    return (
      <li className="inv" data-state="used">
        <span className="inv-mark" aria-hidden="true">
          <LinkIcon size={14} />
        </span>
        <span className="inv-text">
          <span className="inv-name">{invitation.note ?? t('No note')}</span>
          <span className="inv-sub">{t('Account deleted')}</span>
        </span>
      </li>
    );
  }
  const chip = workspaceChip(invitation);
  return (
    <li className="inv" data-state="used" data-account={account.id}>
      <span className="avatar" aria-hidden="true">
        {initials(account.name)}
      </span>
      <span className="inv-text">
        <span className="inv-name">
          <span className="inv-person">{account.name}</span>
          <span className="inv-handle">@{account.id}</span>
        </span>
        <span className="inv-sub">
          {invitation.note ? `${t('“{note}”', { note: invitation.note })} · ` : ''}
          {invitation.endedAt ? joinedText(invitation.endedAt, now) : ''}
        </span>
        {chip.text && (
          <span className="inv-chip" data-tone={chip.tone} data-testid="workspace-chip">
            {chip.text}
          </span>
        )}
      </span>
      {invitation.workspace?.state === 'failed' && (
        <button type="button" className="button button-small" disabled={busy} onClick={() => onRetry(account.id)}>
          {busy && <SpinnerIcon size={11} />}
          {t('Try again')}
        </button>
      )}
    </li>
  );
}
