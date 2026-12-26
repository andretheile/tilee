// A tile's set-up card, in the place of the tile's own page while a step is not done. The page draws it; the tile's page
// never does. "Show the tile" shows that page before every step is done, and "Set-up" in the tile's menu brings the card
// back while a step is open. A tile too small for the list shows one line with the count, and its button opens the steps in
// a dialog.
//
// The page is read by people without technical knowledge: plain sentences, and "tile" for what the code calls a widget.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CloseButton } from '../parts/CloseButton.tsx';
import { t } from '../i18n/index.ts';
import { shownTitle } from '../tile/index.ts';
import { useWindow } from '../parts/windows.ts';
import { useCompact } from './compact.ts';
import { JobStrip } from './JobStrip.tsx';
import { SetupSteps, type SettingUp } from './SetupSteps.tsx';

export function SetupCard(props: Omit<SettingUp, 'level' | 'onConnect'>) {
  const { setup, tile, manifest } = props;
  const { ref, compact } = useCompact();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const [dialog, setDialog] = useState(false);
  const { asked, done, steps } = setup;
  // Asked for in the tile's menu: the card's heading, or its button where it is one line, takes the focus.
  useEffect(() => {
    if (asked === 0) return;
    (compact ? ref.current?.querySelector<HTMLElement>('.tile-setup-open') : headingRef.current)?.focus();
  }, [asked, compact, ref]);
  const body = (level: 3 | 4) => (
    <>
      <SetupSteps {...props} level={level} onConnect={() => setDialog(false)} />
      <p className="tile-setup-foot">
        <button type="button" className="link-button" onClick={setup.showTile} title={t('Set-up in the tile’s menu brings the steps back.')}>
          {t('Show the tile')}
        </button>
      </p>
    </>
  );
  if (compact) {
    return (
      <section className="tile-setup tile-setup-compact" ref={ref} aria-labelledby={headingId} data-testid="tile-setup">
        <h4 className="tile-setup-count" id={headingId}>
          {t('Set-up: {done} of {n} done', { done: done.size, n: steps.length })}
        </h4>
        <button type="button" className="button button-small button-primary tile-setup-open" aria-haspopup="dialog" onClick={() => setDialog(true)}>
          {t('Show the steps')}
        </button>
        {dialog && (
          <SetupDialog title={shownTitle(manifest)} onClose={() => setDialog(false)}>
            {/* What a job of the tile is doing, as the tile shows it above its body. */}
            {manifest.jobs && <JobStrip tile={tile} />}
            {body(3)}
          </SetupDialog>
        )}
      </section>
    );
  }
  return (
    <section className="tile-setup" ref={ref} aria-labelledby={headingId} data-testid="tile-setup">
      <h4 className="tile-setup-title" id={headingId} tabIndex={-1} ref={headingRef}>
        {t('Set-up')}
        <span className="tile-setup-progress">{t('{done} of {n} done', { done: done.size, n: steps.length })}</span>
      </h4>
      {body(4)}
    </section>
  );
}

function SetupDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useWindow(ref);
  return (
    <dialog ref={ref} className="dialog tile-setup-dialog" aria-labelledby={id} onClose={onClose}>
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id={id}>{t('Set-up of {title}', { title })}</h2>
          <CloseButton onClick={() => ref.current?.close()} />
        </header>
        <div className="tile-setup tile-setup-in-dialog">{children}</div>
      </div>
    </dialog>
  );
}
