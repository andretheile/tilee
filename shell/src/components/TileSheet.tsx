// An opened tile: a dialog over the page it was opened from, with the tile in its `open` view. Its
// head is the tile's own bar with a way out: a close button on a wide screen, a back arrow where the
// sheet is the whole screen (a phone). Escape, either of them and a press on the dimmed page close it,
// and the focus goes back to what opened it (the tile's title, or its line in Today), or to the tile's title
// when a link opened it. A press on the page closes it only where it began and ended on the dim, so a
// selection dragged out of the sheet does not close it.
//
// On a wider screen the sheet can be as large as the window (`full`), as it is on a phone: Escape then
// brings its normal size back first, and closes it at the next.

import { useLayoutEffect, useRef } from 'react';

/** The tile's title on the page under the sheet, where the focus goes when nothing else opened it. */
function titleOf(name: string): HTMLElement | null {
  const tile = `.tile[data-widget="${CSS.escape(name)}"]:not([data-zone="full"]) .tile-title-button`;
  const line = `.today :is([data-now-line="${CSS.escape(name)}"], [data-now-said="${CSS.escape(name)}"]) .today-line-open`;
  return document.querySelector<HTMLElement>(tile) ?? document.querySelector<HTMLElement>(line);
}

// Whether the person's last act on the page was a key. The focus that goes back to the tile's title
// when the sheet closes shows its ring only then: after a press beside the sheet or the browser's
// Back, the browser would show the ring as well, as a frame around the title that nobody asked for.
let lastActWasKey = false;
document.addEventListener('keydown', () => (lastActWasKey = true), true);
document.addEventListener('pointerdown', () => (lastActWasKey = false), true);

/** The focus without its ring (styles.css), until the element loses it or the person uses a key. */
function focusQuietly(element: HTMLElement) {
  const loud = () => {
    element.removeAttribute('data-quiet-focus');
    element.removeEventListener('blur', loud);
    document.removeEventListener('keydown', loud, true);
  };
  element.setAttribute('data-quiet-focus', '');
  element.addEventListener('blur', loud);
  document.addEventListener('keydown', loud, true);
  element.focus();
}

/** Where the sheet is the whole screen anyway (styles.css): a phone. */
const WHOLE_SCREEN = '(max-width: 720px)';

export function TileSheet({
  name,
  labelledBy,
  full = false,
  onLeaveFull,
  onClose,
  children,
}: {
  name: string;
  labelledBy: string;
  /** As large as the window. */
  full?: boolean;
  /** Its normal size again. */
  onLeaveFull?: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOnDim = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const active = document.activeElement;
    const opener = active instanceof HTMLElement && active !== document.body ? active : null;
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    dialog?.focus();
    return () => {
      // The page under the sheet takes the focus only once the sheet has left the top layer.
      if (dialog?.open) dialog.close();
      // Opened by a press in the tile's frame, the frame had the keyboard: it goes to the tile's title,
      // never back into a frame by itself (the board would stop the tile for it, focus-guard.ts).
      const back = opener?.isConnected && !(opener instanceof HTMLIFrameElement) ? opener : titleOf(name);
      if (back && lastActWasKey) back.focus();
      else if (back) focusQuietly(back);
    };
  }, [name]);
  return (
    <dialog
      ref={ref}
      className="dialog tile-sheet"
      aria-labelledby={labelledBy}
      tabIndex={-1}
      data-full={full ? '' : undefined}
      // Escape as large as the window: the normal size first. The key's own default is what would
      // close the dialog, so the key, not the dialog's cancel, is where that is decided.
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !full || !onLeaveFull || window.matchMedia(WHOLE_SCREEN).matches) return;
        // A window inside the sheet and the chat in it take their own Escape first.
        const target = event.target as Element;
        if (target.closest('dialog') !== event.currentTarget || target.closest('#chat-panel')) return;
        event.preventDefault();
        onLeaveFull();
      }}
      onCancel={(event) => {
        // React passes a window's cancel inside the sheet (History, Offer…) up to here too: Escape
        // there closes that window only.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close.current();
      }}
      onPointerDown={(event) => (pressedOnDim.current = event.target === ref.current)}
      onClick={(event) => {
        if (event.target === ref.current && pressedOnDim.current) close.current();
      }}
    >
      {children}
    </dialog>
  );
}
