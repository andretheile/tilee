// An opened tile: a dialog over the page it was opened from, with the tile in its `open` view. Its
// head is the tile's own bar with a way out: a close button on a wide screen, a back arrow where the
// sheet is the whole screen (a phone). Escape, either of them and a press on the dimmed page close it,
// and the focus goes back to what opened it (the tile's title, or its line in Today), or to the tile's title
// when a link opened it. A press on the page closes it only where it began and ended on the dim, so a
// selection dragged out of the sheet does not close it.
//
// On a wider screen the sheet can be as large as the window (`full`), as it is on a phone: Escape then
// brings its normal size back first, and closes it at the next.
//
// In a look whose board is a list (looks.ts, `list`) the sheet stands beside the list, and a press on
// another line opens that tile in its place (`onBeside`).

import { useLayoutEffect, useRef } from 'react';
import { focusByPage } from '../parts/focus.ts';
import { useWindow } from '../parts/windows.ts';

/** The tile's title on the page under the sheet, where the focus goes when nothing else opened it. */
function titleOf(name: string): HTMLElement | null {
  const tile = `.tile[data-widget="${CSS.escape(name)}"]:not([data-zone="full"]) .tile-title-button`;
  const line = `.today :is([data-now-line="${CSS.escape(name)}"], [data-now-said="${CSS.escape(name)}"]) .today-line-open`;
  return document.querySelector<HTMLElement>(tile) ?? document.querySelector<HTMLElement>(line);
}

/** Where the sheet is the whole screen anyway (parts/small-screens.css): a phone. */
const WHOLE_SCREEN = '(max-width: 720px)';

/**
 * The tile whose sheet is in the page: the one `sheet` opens, and after it was closed the same one
 * while a change made in it waits for the hub (`waiting`). Its frame alone can make that change again
 * when somebody else changed the tile meanwhile, so it stays, closed and out of sight, until then.
 */
export function useHeldSheet(sheet: string | null, waiting: readonly string[]): string | null {
  const last = useRef<string | null>(null);
  if (sheet !== null || (last.current !== null && !waiting.includes(last.current))) last.current = sheet;
  return last.current;
}

export function TileSheet({
  name,
  open = true,
  labelledBy,
  full = false,
  wide = false,
  onLeaveFull,
  onBeside,
  onClose,
  children,
}: {
  name: string;
  /** False for one that is closed and only kept (useHeldSheet). */
  open?: boolean;
  labelledBy: string;
  /** As large as the window. */
  full?: boolean;
  /** Its normal size is a wide one: a picture with its text beside it, or a tile that asks for the room. */
  wide?: boolean;
  /** Its normal size again. */
  onLeaveFull?: () => void;
  /** A press beside the sheet, at this place of the window: whether it did something else than close it. */
  onBeside?: (x: number, y: number) => boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOnDim = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!open) return;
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
      // What had it may be another tile's title: this tile was opened in that one's place (`onBeside`).
      const other = opener?.closest<HTMLElement>('.tile[data-widget]')?.dataset.widget;
      const back = opener?.isConnected && !(opener instanceof HTMLIFrameElement) && (other === undefined || other === name) ? opener : (titleOf(name) ?? (opener?.isConnected ? opener : null));
      if (back) focusByPage(back);
    };
  }, [name, open]);
  useWindow(ref, open, true);
  return (
    <dialog
      ref={ref}
      className="dialog tile-sheet"
      aria-labelledby={labelledBy}
      tabIndex={-1}
      data-full={full ? '' : undefined}
      data-wide={wide ? '' : undefined}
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
        if (event.target === ref.current && pressedOnDim.current && !onBeside?.(event.clientX, event.clientY)) close.current();
      }}
    >
      {children}
    </dialog>
  );
}
