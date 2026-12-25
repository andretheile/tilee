// Server mode, administrators only: the settings' entry New accounts, under Admin. How new accounts
// come (registration, read only: the server's environment sets it), the places of the server as a
// bar and one sentence, whether new accounts get the builder (a switch), a new invitation with a note only the administrators see, the link of the
// invitation just made (shown here once: the hub keeps only a hash of it), the waiting invitations
// with "Withdraw", the used ones with the account they made, and the ones that ended, folded away.
// Nothing about the accounts that exist: that is Accounts.tsx. The list follows the `invitations`
// event.

import { useEffect, useId, useRef, useState } from 'react';
import { INVITATION_NOTE_MAX, type Invitation, type NewInvitationResponse, type Places, type Registration } from '../shared/index.ts';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, useNow } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { littleLeft, WithHint } from './Hint.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { SwitchRow } from './SwitchRow.tsx';
import { CheckIcon, CopyIcon, LinkIcon, SpinnerIcon } from './icons.tsx';
import { initials } from './people.ts';
import { useUnsaved } from './settings-foot.tsx';

/** "4 people have a board, 1 invitation is waiting, 3 places are left". */
function placesText(places: Places): string {
  return t('{people}, {waiting}, {left}', {
    people: t('{n} person has a board|{n} people have a board', { n: places.used }),
    waiting: t('{n} invitation is waiting|{n} invitations are waiting', { n: places.held }),
    left: t('{n} place is left|{n} places are left', { n: places.left }),
  });
}

/** How new accounts come, by REGISTRATION. */
function registrationText(registration: Registration): string {
  switch (registration) {
    case 'open':
      return t('Anyone can make an account here by themselves, and invitations work too.');
    case 'invite':
      return t('Only people with an invitation can make an account.');
    case 'closed':
      return t('Nobody can make a new account now, not even with an invitation. People who have a board can still sign in.');
  }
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
    }
  }
  return errorSentence(error);
}

export function NewAccountsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const data = state.newAccounts;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useUnsaved(!busy && note !== '');
  const [error, setError] = useState<string | null>(null);
  const [builderError, setBuilderError] = useState<string | null>(null);
  const [made, setMade] = useState<NewInvitationResponse | null>(null);
  const noteId = useId();
  const now = useNow(60_000);

  useEffect(() => {
    void client.loadNewAccounts().catch((failure: unknown) => setError(errorText(failure)));
  }, [client]);

  if (!data) {
    return error ? <p className="share-hint settings-body">{error}</p> : <LoadingRows />;
  }
  const { places, registration, invitations } = data;
  const how = registrationText(registration);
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
    <div className="settings-body new-accounts">
      {closed && (
        <p className="dialog-notice" role="status" data-testid="invitations-closed">
          {how}
        </p>
      )}

      <section className="settings-section" data-testid="new-builder">
        <SwitchRow
          label={t('New accounts get the builder')}
          hint={t('Off: everyone who joins from now on starts with the assistant only. Existing accounts keep what they have.')}
          checked={data.builder}
          busy={busy === 'builder'}
          onChange={(on) => {
            if (busy === 'builder') return;
            setBusy('builder');
            setBuilderError(null);
            client
              .setNewAccountsBuilder(on)
              .catch((failure: unknown) => setBuilderError(errorText(failure)))
              .finally(() => setBusy(null));
          }}
        />
        {builderError && (
          <p className="form-error" role="alert">
            {builderError}
          </p>
        )}
      </section>

      {!closed && (
        <section className="settings-section">
          <WithHint
            about={t('New invitation')}
            hint={
              <>
                <p>{how}</p>
                <p data-testid="places-text">{placesText(places)}</p>
                <p>{t('Only you see this note. It helps you remember whom you sent the link to.')}</p>
              </>
            }
          >
            <h3 className="settings-heading">{t('New invitation')}</h3>
          </WithHint>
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
                onChange={(event) => setNote(event.target.value)}
              />
              <button type="submit" className="button button-primary" disabled={full || busy !== null}>
                {busy === 'make' && <SpinnerIcon size={12} />}
                {t('Create invitation')}
              </button>
            </div>
            {!full && littleLeft(places.total - places.left, places.total) && <p className="field-hint">{t('{left} of {total} left', { left: places.left, total: places.total })}</p>}
            {full && (
              <p className="dialog-notice" role="status" data-testid="invitations-full">
                {t('All {total} places are taken. A place becomes free when a waiting invitation is withdrawn or runs out, or when the workspace of a deleted account is removed.', { total: places.total })}
              </p>
            )}
          </form>
          {made && <NewLink made={made} />}
        </section>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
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
              <UsedRow key={invitation.id} invitation={invitation} now={now} />
            ))}
          </ul>
        </section>
      )}

      {ended.length > 0 && (
        <details className="fold fold-plain inv-ended">
          <summary>{t('{n} invitation was withdrawn or ran out|{n} invitations were withdrawn or ran out', { n: ended.length })}</summary>
          <div className="fold-body">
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
          </div>
        </details>
      )}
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
          <span title={t('Made {when}', { when: fullTime(invitation.createdAt) })}>{t('Works until {date}', { date: dayText(invitation.expiresAt) })}</span>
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

function UsedRow({ invitation, now }: { invitation: Invitation; now: number }) {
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
  return (
    <li className="inv" data-state="used" data-account={account.handle}>
      <span className="avatar" aria-hidden="true">
        {initials(account.name)}
      </span>
      <span className="inv-text">
        <span className="inv-name">
          <span className="inv-person">{account.name}</span>
          <span className="inv-handle">@{account.handle}</span>
        </span>
        <span className="inv-sub">
          {invitation.note && <span>{t('“{note}”', { note: invitation.note })}</span>}
          {invitation.endedAt && <span>{joinedText(invitation.endedAt, now)}</span>}
        </span>
      </span>
    </li>
  );
}
