// The settings' dialog, which stays from the moment it opens: what is in it, the list and the entries, loads later than the
// page (page/settings.tsx). Until that is there, or when it does not come, the frame says so and closes by itself.

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { CloseIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { useWindow } from '../windows.ts';

/** What the window does, once it is there, with what comes to its dialog. */
export interface FrameActs {
  onEscape: () => void;
  /** A press beside the window. */
  onBeside: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

export interface Frame {
  /** The id for the title of the list. */
  side: string;
  acts: RefObject<FrameActs | null>;
  /** Which part shows where there is room for one only, and the id of the title that names the window then. */
  show: (view: 'list' | 'entry', title: string) => void;
}

export function SettingsFrame({ onClose, children }: { onClose: () => void; children: (frame: Frame) => ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const acts = useRef<FrameActs>(null);
  const side = useId();
  // What is in it can take the focus only once the dialog is open.
  const [isOpen, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    setOpen(true);
  }, []);
  useWindow(ref);
  // Written at the dialog itself: what is in it shows, and can take the focus, before anything is drawn again.
  const show = (view: 'list' | 'entry', title: string) => {
    ref.current?.setAttribute('data-view', view);
    ref.current?.setAttribute('aria-labelledby', title);
  };
  return (
    <dialog
      ref={ref}
      className="dialog settings-dialog"
      aria-labelledby={side}
      data-view="list"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        (acts.current?.onEscape ?? onClose)();
      }}
      onClick={(event) => {
        if (event.target === ref.current) (acts.current?.onBeside ?? onClose)();
      }}
      onKeyDown={(event) => acts.current?.onKeyDown(event)}
    >
      {isOpen && children({ side, acts, show })}
    </dialog>
  );
}

/** In the frame until the window is there: that it loads or, `failed`, that it did not come. */
export function SettingsWaits({ frame, failed, onRetry, onClose }: { frame: Frame; failed: boolean; onRetry: () => void; onClose: () => void }) {
  const close = (className: string) => (
    <button type="button" className={`icon-button ${className}`} aria-label={t('Close')} onClick={onClose}>
      <CloseIcon size={14} />
    </button>
  );
  return (
    <div className="dialog-body settings-shell">
      <div className="settings-side">
        <header className="settings-side-head">
          <h2 id={frame.side}>{t('Settings')}</h2>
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
  );
}
