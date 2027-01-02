// The owner's consent to a site shown in a tile (Embed.tsx), asked on the board only.

import { useRef, useState } from 'react';
import { CloseButton } from '../parts/CloseButton.tsx';
import { FrameIcon, SpinnerIcon } from '../parts/icons.tsx';
import { t, tx } from '../i18n/index.ts';
import { ask, errorSentence, type EmbedInfo } from '../server/index.ts';
import { useWindow } from '../parts/windows.ts';

/** Allows embeds from `host` for this account. The page then loads again, so that its policy lets the frame in. */
async function allowHost(host: string): Promise<void> {
  const { hosts } = await ask('GET /api/me/embed-hosts');
  if (!hosts.includes(host)) await ask('PUT /api/me/embed-hosts', { body: { hosts: [...hosts, host] } });
  window.location.reload();
}

/** Asks before an account allows a host: the site sees everyone who sees the tile. */
export function EmbedConsentDialog({ embed, onClose }: { embed: EmbedInfo; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useWindow(ref);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await allowHost(embed.host);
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
            <p className="dialog-lead">{t('One of your tiles shows a page from another site.')}</p>
          </div>
          <CloseButton onClick={() => ref.current?.close()} />
        </header>
        <p className="embed-address">
          <FrameIcon size={14} />
          <span>{embed.url}</span>
        </p>
        <ul className="embed-facts">
          <li>
            {tx('{host} will see the IP address of everyone who sees this tile: you, the people you share it with, and visitors to your page.', {
              host: <strong>{embed.host}</strong>,
            })}
          </li>
          <li>{t('The site can run its own scripts and store cookies inside the tile. It can’t reach your board, your data or your other tiles.')}</li>
          <li>{t('The builder can make a tile like this, but only you can allow the site. You can take that back here too.')}</li>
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
