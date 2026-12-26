// The frame of the settings window until the window itself is there, which loads later (page/board.tsx), or with the word that
// it did not come.

import { useEffect, useRef } from 'react';
import { CloseIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { useWindow } from '../windows.ts';

export function SettingsWaits({ failed, onRetry, onClose }: { failed: boolean; onRetry: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useWindow(ref);
  // Nothing here is what the person came for: no button has the focus, and with it a ring.
  useEffect(() => heading.current?.focus(), []);
  const close = (className: string) => (
    <button type="button" className={`icon-button ${className}`} aria-label={t('Close')} onClick={onClose}>
      <CloseIcon size={14} />
    </button>
  );
  return (
    <dialog
      ref={ref}
      className="dialog settings-dialog"
      aria-label={t('Settings')}
      data-view="list"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="dialog-body settings-shell">
        <div className="settings-side">
          <header className="settings-side-head">
            <h2 ref={heading} tabIndex={-1}>
              {t('Settings')}
            </h2>
            {close('settings-side-close')}
          </header>
          <div className="settings-waits" role={failed ? 'alert' : undefined}>
            {failed ? (
              <>
                <p>{t('The settings could not be loaded. Check your connection, or reload the page.')}</p>
                <button type="button" className="button" onClick={onRetry}>
                  {t('Try again')}
                </button>
              </>
            ) : (
              <LoadingRows />
            )}
          </div>
        </div>
        <div className="settings-main">
          <header className="dialog-head">
            <span />
            {close('')}
          </header>
        </div>
      </div>
    </dialog>
  );
}
