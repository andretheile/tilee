// The step that shows the terms of use and accepts them, opened from the notices while the person has not accepted the
// text the server has now.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { ask, type Terms } from '../server/index.ts';
import { useWindow } from '../windows.ts';
import { acceptTerms } from './account.ts';
import { termsChanged } from './signing-in/terms.tsx';

/**
 * The text as its file has it, and "Accept", which sends the hash of the text shown. When the text changed meanwhile, the
 * hub refuses, and the step shows the new one.
 */
export function TermsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [terms, setTerms] = useState<Terms | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    ask('GET /api/terms').then(setTerms, (failure: unknown) => setError(errorSentence(failure)));
  }, []);
  useWindow(ref);
  useEffect(() => {
    load();
  }, [load]);
  const accept = async (hash: string) => {
    setBusy(true);
    setError(null);
    try {
      await acceptTerms(hash);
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
          <CloseButton onClick={() => ref.current?.close()} />
        </header>
        {terms ? (
          <div className="terms-dialog-text">
            <Markdown text={terms.text} />
          </div>
        ) : (
          !error && (
            <LoadingRows />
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
