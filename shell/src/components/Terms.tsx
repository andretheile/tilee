// The terms of use in the page, beside their own page (Notices.tsx) and their
// link at the foot of every page (Foot.tsx): the box of every way of making an account in
// the page, the step that accepts the text the server has now (opened from the notices panel),
// and the administrators' list of who has not. On a server without terms none of
// it shows. Each acceptance sends back the hash of the text the page has (useTermsHash), so that the
// hub keeps that text or nothing.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AdminAccountsResponse, SigninOptions, TermsResponse } from '../shared/index.ts';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { t, tx } from '../i18n/index.ts';
import { CloseIcon, SpinnerIcon } from './icons.tsx';
import { Markdown } from './Markdown.tsx';

/** The words "terms of use" as the link to them, opening apart from the page, so that nothing typed in it is lost. */
function TermsLink({ testId }: { testId: string }) {
  return (
    <a className="terms-link" href="/terms" target="_blank" rel="noopener" data-testid={testId}>
      {t('terms of use')}
    </a>
  );
}

/** The refusal the page shows before it sends, as the hub's `terms_required` is shown (i18n/errors.ts). */
export function termsRefused(): HubError {
  return new HubError('terms_required', 'terms_required', 400);
}

/**
 * Whether a form that makes an account shows the box: where the sign-in options say the server has terms, and
 * also where the hub refused for want of them before the page knew (`failed`). Once shown, it stays.
 */
export function useAsksTerms(options: SigninOptions | null, failed: unknown): boolean {
  const [seen, setSeen] = useState(false);
  const asks = seen || options?.terms === true || (failed instanceof HubError && failed.code === 'terms_required');
  // Kept from one render to the next (React's way for a value derived from earlier renders).
  if (asks && !seen) setSeen(true);
  return asks;
}

/** What the page holds of the terms for an acceptance: see useTermsHash. */
export interface ShownTerms {
  /** The hash to send; undefined where the server has no terms now (the hub then does not look). */
  current: () => Promise<string | undefined>;
  /** After `terms_changed`: the text the server has now is what the page holds from here on. */
  reload: () => void;
}

/**
 * The hash of the terms of use as the page loaded them, which an acceptance sends back:
 * loaded once the page shows the box (`shown`), so that a text
 * the operator changes afterwards is refused by the hub as `terms_changed` instead of being kept as
 * accepted. Not yet there when it is needed, it is loaded then.
 */
export function useTermsHash(client: BoardClient, shown: boolean): ShownTerms {
  const held = useRef<{ hash: string | null; load: number }>({ hash: null, load: 0 });
  const reload = useCallback(() => {
    const load = ++held.current.load;
    held.current.hash = null;
    client.termsHash().then(
      (hash) => {
        if (held.current.load === load) held.current.hash = hash;
      },
      () => {},
    );
  }, [client]);
  useEffect(() => {
    if (shown) reload();
  }, [shown, reload]);
  return useMemo(
    () => ({
      current: async () => {
        if (held.current.hash) return held.current.hash;
        try {
          return await client.termsHash();
        } catch (error) {
          if (error instanceof HubError && error.code === 'no_terms') return undefined;
          throw error;
        }
      },
      reload,
    }),
    [client, reload],
  );
}

/** Whether the hub refused because its terms changed since the page loaded them. */
export function termsChanged(error: unknown): boolean {
  return error instanceof HubError && error.code === 'terms_changed';
}

/** One box, never ticked beforehand, beside the sentence whose words "terms of use" are the link. */
export function TermsBox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="terms-box">
      <input type="checkbox" name="terms" checked={checked} onChange={(event) => onChange(event.target.checked)} data-testid="terms-box" />
      <span>{tx('I accept the {terms}.', { terms: <TermsLink testId="terms-box-link" /> })}</span>
    </label>
  );
}

/**
 * The step that shows the terms of use and accepts them, opened from the notices while the person
 * has not accepted the text the server has now: the text as its file has it, and "Accept", which
 * sends the hash of the text shown. When the text changed meanwhile, the hub refuses, and the step
 * shows the new one.
 */
export function TermsDialog({ client, onClose }: { client: BoardClient; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [terms, setTerms] = useState<TermsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    client.terms().then(setTerms, (failure: unknown) => setError(errorSentence(failure)));
  }, [client]);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    load();
  }, [load]);
  const accept = async (hash: string) => {
    setBusy(true);
    setError(null);
    try {
      await client.acceptTerms(hash);
      ref.current?.close();
    } catch (failure) {
      // Another text than the one shown: the step shows that one, and "Accept" accepts it.
      if (termsChanged(failure)) load();
      setError(errorSentence(failure));
    }
    setBusy(false);
  };
  return (
    <dialog
      ref={ref}
      className="dialog terms-dialog"
      aria-labelledby={titleId}
      data-testid="terms-dialog"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id={titleId}>{t('Terms of use')}</h2>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        {terms ? (
          <div className="terms-dialog-text">
            <Markdown text={terms.text} />
          </div>
        ) : (
          !error && (
            <p className="field-hint" role="status">
              <SpinnerIcon size={13} /> {t('Loading…')}
            </p>
          )
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('Not now')}
          </button>
          <button type="button" className="button button-primary" disabled={!terms || busy} aria-busy={busy} data-testid="terms-accept" onClick={() => terms && void accept(terms.hash)}>
            {busy && <SpinnerIcon size={12} />}
            {t('Accept')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

/** For the administrators, under their entry Accounts: who has not accepted the current text; the first ones by handle, and how many in all. */
export function TermsMissing({ terms }: { terms: NonNullable<AdminAccountsResponse['terms']> }) {
  const more = terms.count - terms.people.length;
  return (
    <section className="settings-section" data-testid="terms-missing">
      <h3 className="settings-heading">{t('Terms of use')}</h3>
      <p className="field-hint" data-testid="terms-missing-text">
        {terms.count === 0
          ? t('Everyone has accepted the current terms of use.')
          : t('{n} person has not accepted the current terms of use.|{n} people have not accepted the current terms of use.', { n: terms.count })}
      </p>
      {terms.people.length > 0 && (
        <ul className="terms-missing-list">
          {terms.people.map((person) => (
            <li key={person.handle}>
              <span className="terms-missing-name">{person.name}</span> <span className="terms-missing-handle">@{person.handle}</span>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="field-hint">{t('and {n} other person|and {n} other people', { n: more })}</p>}
    </section>
  );
}
