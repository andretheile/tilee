// Who has the keyboard and the pointer in a frame of the board: another account's only once the person pressed it into
// use, and none that took the keyboard by itself. For a tile's own page (WidgetFrame.tsx), a page of another site
// (Embed.tsx) and a site's own files (Site.tsx).

import { useEffect, useRef, useState, type RefObject } from 'react';
import { ownWidgetVerdict, pressedToUse, takeKeyboard, type Evidence, type Verdict } from '../parts/focus-guard.ts';
import { useLabelClear } from '../parts/float-clear.ts';
import { t } from '../i18n/index.ts';
import { KeyboardIcon } from '../parts/icons.tsx';

/** In place of a frame that took the keyboard by itself: one line, and the person's way to bring it back. */
export function FrameStopped({ onShowAgain }: { onShowAgain: () => void }) {
  return (
    <div className="frame-stopped" role="status" data-testid="frame-stopped">
      <p>
        <KeyboardIcon size={13} /> {t('It took the keyboard by itself, so the board stopped it.')}
      </p>
      <button type="button" className="button button-small" onClick={onShowAgain}>
        {t('Show it again')}
      </button>
    </div>
  );
}

/**
 * Another account's frame in use: a layer over it takes the first press, which the page
 * sees; then the frame has the pointer and the keyboard until the person presses or types anywhere
 * else in the page, or moves the focus there. The layer says "Press to use" while the pointer or the
 * keyboard is on the tile; a widget only looked at looks unchanged. With the keyboard: the layer is
 * a button before the frame; Enter or Space opens it, and Tab goes on into the frame.
 */
export function useInUse(foreign: boolean, title: string, box: RefObject<HTMLElement | null>, frame: RefObject<HTMLIFrameElement | null>) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  // Nothing of the page that floats over the board lies over "Press to use".
  const coverRef = useRef<HTMLButtonElement>(null);
  useLabelClear(coverRef, foreign && !open);
  useEffect(() => {
    if (!foreign || !open) return;
    const elsewhere = (event: Event) => {
      if (!(event.target instanceof Node && box.current?.contains(event.target))) setOpen(false);
    };
    for (const type of ['pointerdown', 'keydown', 'focusin'] as const) document.addEventListener(type, elsewhere, true);
    return () => {
      for (const type of ['pointerdown', 'keydown', 'focusin'] as const) document.removeEventListener(type, elsewhere, true);
      if (frame.current) takeKeyboard(frame.current);
    };
  }, [foreign, open, box, frame]);
  const cover = foreign ? (
    <button
      ref={coverRef}
      type="button"
      className="frame-cover"
      aria-pressed={open}
      aria-label={t('Press to use: {title}', { title })}
      onClick={() => {
        // A press on this frame's own "Press to use" (focus-guard.ts).
        if (!openRef.current && frame.current) pressedToUse(frame.current);
        setOpen((was) => !was);
      }}
    >
      <span>{t('Press to use')}</span>
    </button>
  ) : null;
  /** What the keyboard arriving in the frame gets: another account's only while in use; one's own when the person's own way led into it. */
  const decide = (): ((evidence: Evidence) => Verdict) => {
    if (!foreign) return ownWidgetVerdict();
    return () => (openRef.current ? 'allow' : 'stop');
  };
  return { open, cover, decide, inert: foreign && !open };
}
