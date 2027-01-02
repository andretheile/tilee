// The windows (modal dialogs) that are open. One stands on the page at a time: a window opened from
// another takes its place, and the one it came from is there again, as it was left, once it closes.
// The browser stacks them by itself and keeps what is under the top one out of reach; what this adds is
// that nobody sees two (`data-under` in parts.css), and that the upper one knows that something is
// behind it, so that its close button is a way back (parts/CloseButton.tsx).

import { useEffect } from 'react';
import { useWithoutOwnCss } from './own-css.ts';

const opened: HTMLDialogElement[] = [];
const listeners = new Set<() => void>();

/** Marks the open windows: all but the top one stand under another, all but the first over one. */
function settle(): void {
  const open = opened.filter((dialog) => dialog.open);
  for (const dialog of opened) {
    const at = open.indexOf(dialog);
    dialog.toggleAttribute('data-under', at !== -1 && at < open.length - 1);
    dialog.toggleAttribute('data-over', at > 0);
  }
  for (const listener of listeners) listener();
}

export function subscribeWindows(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens a window for as long as it is mounted, or while `open` says so. `isOfBoard`: it is a part of the board, which the person's own CSS may draw. */
export function useWindow(ref: React.RefObject<HTMLDialogElement | null>, open = true, isOfBoard = false): void {
  useWithoutOwnCss(open && !isOfBoard);
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    if (!dialog.open) dialog.showModal();
    opened.push(dialog);
    dialog.addEventListener('close', settle);
    settle();
    return () => {
      dialog.removeEventListener('close', settle);
      opened.splice(opened.indexOf(dialog), 1);
      dialog.removeAttribute('data-under');
      dialog.removeAttribute('data-over');
      settle();
    };
  }, [ref, open]);
}
