// What every deletion of an account asks: the password and the handle typed again.

import { useId, useState } from 'react';
import { SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import type { ConfirmPlace } from '../server/index.ts';
import { confirmationFor, usePasswordAgain } from './password-again.tsx';

/** What a deletion's form keeps across a confirmation through a sign-in: which deletion, and the handle typed. */
export interface DeletionKept {
  typed: string;
  /** The account the form is for, where a place has several. */
  account: string;
  withPages: boolean;
}

/**
 * The password and the handle typed again, and the last button: what every deletion asks (an
 * administrator's too, admin/). An account without a password confirms through a sign-in
 * instead, at `back`'s place; the handle typed and `keep` stay across the trip. `onSubmit` answers
 * the failure, if any, so that a refused confirmation comes up again.
 */
export function Confirm({
  back,
  keep = {},
  handle,
  button,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  back: ConfirmPlace;
  keep?: Partial<DeletionKept>;
  handle: string;
  button: string;
  busy: boolean;
  error: string | null;
  onSubmit: (password: string, typed: string) => Promise<{ failure: unknown } | void>;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [typed, setTyped] = useState(() => (confirmationFor<DeletionKept>(back)?.remember.typed === handle ? handle : ''));
  const hint = useId();
  const matches = typed.trim().toLowerCase() === handle;
  const asked = usePasswordAgain(back, () => ({ ...keep, typed: typed.trim().toLowerCase() }));
  return (
    <form
      className="auth-form delete-confirm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!matches || !asked.ready(password) || busy) return;
        void onSubmit(password, typed.trim().toLowerCase()).then((answer) => (answer ? asked.refused(answer.failure) : asked.done()));
      }}
    >
      {asked.without ? (
        asked.field
      ) : (
        <label className="field">
          <span className="field-label">{t('Current password')}</span>
          <input className="input" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
      )}
      <label className="field">
        <span className="field-label">{t('Type the handle again')}</span>
        <input
          className="input"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          required
          autoFocus={asked.without}
          aria-describedby={hint}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <span className="field-hint" id={hint}>
          {t('Type {handle} to confirm.', { handle })}
        </span>
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="secret-form">
        <button type="submit" className="button button-danger" disabled={busy || !asked.ready(password) || !matches}>
          {busy ? <SpinnerIcon size={14} /> : <TrashIcon size={14} />}
          {button}
        </button>
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}
