// The terms of use where an account is made: the box, and the hash of the text the page has, which every acceptance sends
// back, so that the hub keeps that text or nothing. On a server without terms none of it shows.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t, tx } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import { ask, type SigninOptions } from '../../server/index.ts';

/** The words "terms of use" as the link to them, opening apart from the page, so that nothing typed in it is lost. */
function TermsLink({ testId }: { testId: string }) {
  return (
    <a className="terms-link" href="/terms" target="_blank" rel="noopener" data-testid={testId}>
      {t('terms of use')}
    </a>
  );
}

/** The refusal the page shows before it sends, as the hub's `terms_required` is shown (i18n/errors.ts). */
function termsRefused(): HubError {
  return new HubError('terms_required', 'terms_required', 400);
}

/**
 * Whether a form that makes an account shows the box: where the sign-in options say the server has terms, and
 * also where the hub refused for want of them before the page knew (`failed`). Once shown, it stays.
 */
function useAsksTerms(options: SigninOptions | null, failed: unknown): boolean {
  const [seen, setSeen] = useState(false);
  const asks = seen || options?.terms === true || (failed instanceof HubError && failed.code === 'terms_required');
  // Kept from one render to the next (React's way for a value derived from earlier renders).
  if (asks && !seen) setSeen(true);
  return asks;
}

/** What the page holds of the terms for an acceptance: see useTermsHash. */
interface ShownTerms {
  /** The hash to send; undefined where the server has no terms now (the hub then does not look). */
  current: () => Promise<string | undefined>;
  /** After `terms_changed`: the text the server has now is what the page holds from here on. */
  reload: () => void;
}

const hashNow = async (): Promise<string> => (await ask('GET /api/terms')).hash;

/**
 * The hash of the terms of use as the page loaded them, which an acceptance sends back:
 * loaded once the page shows the box (`shown`), so that a text
 * the operator changes afterwards is refused by the hub as `terms_changed` instead of being kept as
 * accepted. Not yet there when it is needed, it is loaded then.
 */
function useTermsHash(shown: boolean): ShownTerms {
  const held = useRef<{ hash: string | null; load: number }>({ hash: null, load: 0 });
  const reload = useCallback(() => {
    const load = ++held.current.load;
    held.current.hash = null;
    hashNow().then(
      (hash) => {
        if (held.current.load === load) held.current.hash = hash;
      },
      () => {},
    );
  }, []);
  useEffect(() => {
    if (shown) reload();
  }, [shown, reload]);
  return useMemo(
    () => ({
      current: async () => {
        if (held.current.hash) return held.current.hash;
        try {
          return await hashNow();
        } catch (error) {
          if (error instanceof HubError && error.code === 'no_terms') return undefined;
          throw error;
        }
      },
      reload,
    }),
    [reload],
  );
}

/** Whether the hub refused because its terms changed since the page loaded them. */
export function termsChanged(error: unknown): boolean {
  return error instanceof HubError && error.code === 'terms_changed';
}

/** The box of a form that makes an account, and what an acceptance sends. */
export interface Consent {
  /** Whether the form shows the box. */
  asked: boolean;
  accepted: boolean;
  accept: (on: boolean) => void;
  /** The hash to send, none on a server without terms; throws the refusal while the box is not ticked. */
  hash: () => Promise<string | undefined>;
  /**
   * The hub refused the form. Where the server has another text of the terms now, the page takes it and the box is to
   * be ticked again for it; the refusal's sentence says why, and everything typed stays.
   */
  refused: (error: unknown) => void;
}

/** `failed` is the form's last refusal, if any. */
export function useConsent(options: SigninOptions | null, failed: unknown): Consent {
  const [accepted, accept] = useState(false);
  const asked = useAsksTerms(options, failed);
  const shown = useTermsHash(asked);
  return {
    asked,
    accepted,
    accept,
    hash: async () => {
      if (!asked) return undefined;
      if (!accepted) throw termsRefused();
      return shown.current();
    },
    refused: (error) => {
      if (!termsChanged(error)) return;
      shown.reload();
      accept(false);
    },
  };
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
