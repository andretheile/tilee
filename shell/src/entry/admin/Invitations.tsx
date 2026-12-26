// The rows of the invitations: the link just made, the waiting ones, the used ones, and the ones that ended.

import { useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon, LinkIcon, SpinnerIcon } from '../../components/icons.tsx';
import { initials } from '../../components/people.ts';
import { fullTime } from '../../hooks.ts';
import { t } from '../../i18n/index.ts';
import type { Invitation, NewInvitation } from '../../server/index.ts';
import { dayText, endedText, joinedText } from './invitation-words.ts';

export function NewLink({ made }: { made: NewInvitation }) {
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

export function WaitingRow({ invitation, now, busy, onWithdraw }: { invitation: Invitation; now: number; busy: boolean; onWithdraw: () => void }) {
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

export function UsedRow({ invitation, now }: { invitation: Invitation; now: number }) {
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

/** Folded away. */
export function Ended({ invitations }: { invitations: readonly Invitation[] }) {
  return (
    <details className="fold fold-plain inv-ended">
      <summary>{t('{n} invitation was withdrawn or ran out|{n} invitations were withdrawn or ran out', { n: invitations.length })}</summary>
      <div className="fold-body">
        <ul className="inv-list" aria-label={t('Invitations that ended')}>
          {invitations.map((invitation) => (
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
  );
}
