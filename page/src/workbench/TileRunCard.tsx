// A tile that waits for the person's yes to run at home: a card in the place of its page, also when its files changed since
// the yes. Where the tile is small, and later from its menu ("At home") or Settings, Connectors, it is a dialog. Only on the
// person's own board (OnTile.tsx).

import { useId, useRef, useState } from 'react';
import { CloseButton } from '../parts/CloseButton.tsx';
import { t } from '../i18n/index.ts';
import { useWindow } from '../parts/windows.ts';
import { useCompact } from './compact.ts';
import { TileRunBody, type AtHome } from './TileRunBody.tsx';

interface CardProps extends AtHome {
  title: string;
  /** The files changed since the yes. */
  changed: boolean;
  /** The person chose to see the tile before saying yes. */
  onNotNow: () => void;
}

export function TileRunCard({ title, changed, onNotNow, ...at }: CardProps) {
  const { ref, compact } = useCompact();
  const headingId = useId();
  const [dialog, setDialog] = useState(false);
  const heading = changed ? t('Changed: allow it at home again') : t('Allow this tile to run at home?');
  const data = { 'aria-labelledby': headingId, 'data-testid': 'tile-run', 'data-state': changed ? 'changed' : 'waits' };
  if (compact) {
    return (
      <section className="tile-setup tile-setup-compact" ref={ref} {...data}>
        <h4 className="tile-setup-count" id={headingId}>
          {heading}
        </h4>
        <button type="button" className="button button-small button-primary tile-setup-open" aria-haspopup="dialog" onClick={() => setDialog(true)}>
          {t('Look and allow')}
        </button>
        {dialog && <TileRunDialog {...at} title={title} onClose={() => setDialog(false)} />}
      </section>
    );
  }
  return (
    <section className="tile-setup tile-run" ref={ref} {...data}>
      <h4 className="tile-setup-title" id={headingId}>
        {heading}
      </h4>
      <TileRunBody {...at} />
      <p className="tile-setup-foot">
        <button type="button" className="link-button" onClick={onNotNow} title={t('You’ll find this again under “At home” in the tile’s menu.')}>
          {t('Not now')}
        </button>
      </p>
    </section>
  );
}

/** The card in a dialog. */
export function TileRunDialog({ title, onClose, ...at }: AtHome & { title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useWindow(ref);
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className="dialog tile-setup-dialog" aria-labelledby={id} onClose={onClose} data-testid="tile-run-dialog">
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id={id}>{t('{title} at home', { title })}</h2>
          <CloseButton onClick={close} />
        </header>
        <div className="tile-setup tile-setup-in-dialog tile-run">
          <TileRunBody {...at} onTakenBack={close} />
        </div>
      </div>
    </dialog>
  );
}
