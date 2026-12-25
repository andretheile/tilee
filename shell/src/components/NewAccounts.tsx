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
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatDate, t, tx } from '../i18n/index.ts';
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

/** How new accounts come, by REGISTRATION: its name, and what it means. */
function registrationText(registration: Registration): { name: string; sentence: string } {
  switch (registration) {
    case 'open':
      return { name: t('Open#registration'), sentence: t('Anyone can make an account here by themselves, and invitations work too.') };
    case 'invite':
      return { name: t('By invitation'), sentence: t('Only people with an invitation can make an account.') };
    case 'closed':
      return { name: t('Closed#registration'), sentence: t('Nobody can make a new account now, not even with an invitation. People who have a board can still sign in.') };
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
    return <p className="share-hint settings-body">{error ?? t('Loading…')}</p>;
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
      <section className="settings-section" data-testid="registration">
        <h3 className="settings-heading">
          {t('Registration')} <span className="settings-value">{how.name}</span>
        </h3>
        <p className="field-hint" data-testid={closed ? 'invitations-closed' : undefined}>
          {how.sentence} {t('Set on the server, with REGISTRATION.')}
        </p>
      </section>

      <section className="settings-section" aria-labelledby={`${noteId}-places`}>
        <h3 className="settings-heading" id={`${noteId}-places`}>
          {t('Places')} <span className="settings-value">{t('{left} of {total} left', { left: places.left, total: places.total })}</span>
        </h3>
        <PlacesBar places={places} />
        <p className="field-hint" data-testid="places-text">
          {placesText(places)}
        </p>
      </section>

      <section className="settings-section" data-testid="new-builder">
        <label className="page-switch">
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              aria-label={t('New accounts get the builder')}
              aria-describedby={`${noteId}-builder`}
              aria-busy={busy === 'builder' || undefined}
              checked={data.builder}
              onChange={(event) => {
                const on = event.target.checked;
                if (busy === 'builder') return;
                setBusy('builder');
                setBuilderError(null);
                client
                  .setNewAccountsBuilder(on)
                  .catch((failure: unknown) => setBuilderError(errorText(failure)))
                  .finally(() => setBusy(null));
              }}
            />
            <span />
          </span>
          <span className="page-switch-text">
            <span className="page-switch-name">{t('New accounts get the builder')}</span>
            <span className="field-hint" id={`${noteId}-builder`}>
              {t('Off: everyone who joins from now on starts with the assistant only. Existing accounts keep what they have.')}
            </span>
          </span>
        </label>
        {builderError && (
          <p className="form-error" role="alert">
            {builderError}
          </p>
        )}
      </section>

      {!closed && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('New invitation')}</h3>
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
          {invitation.note ? `${t('“{note}”', { note: invitation.note })} · ` : ''}
          {invitation.endedAt ? joinedText(invitation.endedAt, now) : ''}
        </span>
      </span>
    </li>
  );
}
