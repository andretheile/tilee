// The terms of use in the page, beside their own page (Notices.tsx) and their
// link at the foot and in the account's menu (Foot.tsx): the box of every way of making an account in
// the page, the board's notice to a person who has not accepted the text the server has now,
// and the administrators' list of who has not. On a server without terms none of
// it shows. Each acceptance sends back the hash of the text the page has (useTermsHash), so that the
// hub keeps that text or nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InvitationsResponse, SigninOptions } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { t, tx } from '../i18n/index.ts';
import { CloseIcon, SpinnerIcon, TermsIcon } from './icons.tsx';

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
 * loaded once the page shows the box or the notice (`shown`), so that a text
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
 * The board tells the person who signed in, until they accept, that the server has terms of
 * use or that they changed, with the link and "Accept". Nothing of the board waits for it. Not while
 * the session acts for a page account: a page account accepts nothing, and the person is told on
 * their own board. "Dismiss" hides it until the page loads again.
 */
export function TermsNotice({ state, client }: { state: ClientState; client: BoardClient }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const shown = useTermsHash(client, Boolean(state.terms) && !state.actor);
  if (!state.terms || state.actor || hidden) return null;
  return (
    <div className="view-banner terms-banner" role="status" data-testid="terms-notice" data-terms={state.terms}>
      <TermsIcon size={15} />
      <p>
        {state.terms === 'changed'
          ? tx('The {terms} of this server have changed.', { terms: <TermsLink testId="terms-notice-link" /> })
          : tx('This server has {terms}.', { terms: <TermsLink testId="terms-notice-link" /> })}
        {error && (
          <span className="terms-banner-error" role="alert">
            {' '}
            {error}
          </span>
        )}
      </p>
      <button
        type="button"
        className="button button-small button-primary"
        disabled={busy}
        aria-busy={busy}
        data-testid="terms-accept"
        onClick={() => {
          setBusy(true);
          setError(null);
          void (async () => {
            try {
              const hash = await shown.current();
              // The server has no terms now: nothing to accept.
              if (hash === undefined) setHidden(true);
              else await client.acceptTerms(hash);
            } catch (failure) {
              // Another text than the one the link showed: the page takes it, and "Accept" accepts that one.
              if (termsChanged(failure)) shown.reload();
              setError(errorSentence(failure));
            }
            setBusy(false);
          })();
        }}
      >
        {busy && <SpinnerIcon size={12} />}
        {t('Accept')}
      </button>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => setHidden(true)}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}

/** For the administrators, in their Invitations tab: who has not accepted the current text; the first ones by handle, and how many in all. */
export function TermsMissing({ terms }: { terms: NonNullable<InvitationsResponse['terms']> }) {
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
            <li key={person.id}>
              <span className="terms-missing-name">{person.name}</span> <span className="terms-missing-handle">@{person.id}</span>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="field-hint">{t('and {n} other person|and {n} other people', { n: more })}</p>}
    </section>
  );
}
