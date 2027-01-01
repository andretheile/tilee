// The page's keyboard shortcuts, and which keys are not meant for the page at all. On Apple
// systems Cmd+K opens and closes the chat. Ctrl+K is never taken: on Windows and Linux it is the
// browser's own key for a search from the address bar (Chrome, Edge, Firefox), and in a text field on
// an Apple system it deletes to the end of the line. "/" opens the list of all tiles, as it goes to the
// search in the settings. While the board is arranged, Cmd+Z or Ctrl+Z takes back the last change. No shortcut acts while the focus is in anything one types into (a field, the
// chat's input, an editable area), so a key meant for the text is never taken from it; and the chat
// keeps what was typed but not sent when it closes (parts/held.ts).

import { useEffect, useRef } from 'react';

type WithPlatform = Navigator & { userAgentData?: { platform?: string } };

/** Whether the page runs on an Apple system, where Cmd is the shortcut's key. */
function onApple(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = (navigator as WithPlatform).userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** What the chat button shows for the shortcut, or null where there is none. */
export function chatShortcutLabel(): string | null {
  return onApple() ? '⌘K' : null;
}

/** Anything one types into: a text field of any kind, a text area, a select, an editable area. */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(target.type);
}

/**
 * Whether the key belongs to an input method, with which Japanese or Chinese is typed: its Enter takes the word that it
 * proposes and is not meant for the page. Safari ends the word before it tells of the key, and then only the key's old
 * number says so.
 */
export const isOfInputMethod = (event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean => event.isComposing || event.keyCode === 229;

/** `run` for a key that `isIt` says is the shortcut, unless the focus is in something editable or `closedBy` is on the page. */
function useShortcut(enabled: boolean, isIt: (event: KeyboardEvent) => boolean, closedBy: string, run: () => void): void {
  const latest = useRef({ isIt, run });
  latest.current = { isIt, run };
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (!latest.current.isIt(event) || event.defaultPrevented || isOfInputMethod(event)) return;
      if (isEditable(event.target) || isEditable(document.activeElement)) return;
      if (document.querySelector(closedBy)) return;
      event.preventDefault();
      latest.current.run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, closedBy]);
}

/**
 * Cmd+K on Apple systems calls `toggle`, unless the focus is in something editable or a dialog is open.
 * An opened tile's window is no such dialog: the chat opens in it, and its button shows the shortcut.
 */
export function useChatShortcut(enabled: boolean, toggle: () => void): void {
  useShortcut(enabled && onApple(), ({ metaKey, ctrlKey, altKey, shiftKey, key }) => metaKey && !ctrlKey && !altKey && !shiftKey && key.toLowerCase() === 'k', 'dialog[open]:not(.tile-sheet)', toggle);
}

/** Cmd+Z on Apple systems, Ctrl+Z elsewhere, calls `undo`, unless the focus is in something editable or a dialog is open. */
export function useUndoShortcut(enabled: boolean, undo: () => void): void {
  useShortcut(enabled, ({ metaKey, ctrlKey, altKey, shiftKey, key }) => (onApple() ? metaKey && !ctrlKey : ctrlKey && !metaKey) && !altKey && !shiftKey && key.toLowerCase() === 'z', 'dialog[open]', undo);
}

/** "/" calls `find`, unless the focus is in something editable or a dialog is open. Shift may be held: a German keyboard has it there. */
export function useFindShortcut(enabled: boolean, find: () => void): void {
  useShortcut(enabled, ({ metaKey, ctrlKey, altKey, key }) => key === '/' && !metaKey && !ctrlKey && !altKey, 'dialog[open]', find);
}
