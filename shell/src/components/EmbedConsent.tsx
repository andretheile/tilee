// The owner's consent to a site shown in a tile (Embed.tsx), asked on the board only.

import { useEffect, useRef, useState } from 'react';
import type { EmbedInfo } from '../shared/index.ts';
import { errorSentence } from '../error-sentence.ts';
import { t, tx } from '../i18n/index.ts';
import { CloseIcon, FrameIcon, SpinnerIcon } from './icons.tsx';

/** Asks before an account allows a host: the site sees everyone who sees the tile. */
export function EmbedConsentDialog({ embed, allow, onClose }: { embed: EmbedInfo; allow: (host: string) => Promise<void>; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await allow(embed.host);
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className="dialog embed-dialog"
      aria-labelledby="embed-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="embed-title">{t('Show {host} on your board?', { host: embed.host })}</h2>
            <p className="dialog-lead">{t('A tile of yours shows a page of another site.')}</p>
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        <p className="embed-address">
          <FrameIcon size={14} />
          <span>{embed.url}</span>
        </p>
        <ul className="embed-facts">
          <li>
            {tx('{host} sees the address of everyone who sees this tile: you, the people you share it with, and the visitors of your page when it is on your page.', {
              host: <strong>{embed.host}</strong>,
            })}
          </li>
          <li>{t('It runs its own scripts inside the tile and can keep its own cookies there. It cannot reach your board, your data or your other tiles.')}</li>
          <li>{t('Your agent can add embeds, but only you can allow a site. You can take it back in the same way.')}</li>
        </ul>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('Cancel')}
          </button>
          <button type="button" className="button button-primary" disabled={busy} onClick={() => void confirm()}>
            {busy && <SpinnerIcon size={13} />}
            {t('Allow {host}', { host: embed.host })}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
