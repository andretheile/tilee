// The chat's keyboard shortcut, and which keys are not meant for the page at all. On Apple
// systems Cmd+K opens and closes the chat. Ctrl+K is never taken: on Windows and Linux it is the
// browser's own key for a search from the address bar (Chrome, Edge, Firefox), and in a text field on
// an Apple system it deletes to the end of the line. The shortcut never acts while the focus is in
// anything one types into (a field, the chat's input, an editable area), so a key meant for the text
// is never taken from it; and the chat keeps what was typed but not sent when it closes (parts/held.ts).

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
function isEditable(target: EventTarget | null): boolean {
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

/**
 * Cmd+K on Apple systems calls `toggle`, unless the focus is in something editable or a dialog is open.
 * An opened tile's window is no such dialog: the chat opens in it, and its button shows the shortcut.
 */
export function useChatShortcut(enabled: boolean, toggle: () => void): void {
  const latest = useRef(toggle);
  latest.current = toggle;
  useEffect(() => {
    if (!enabled || !onApple()) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      if (event.defaultPrevented || isOfInputMethod(event)) return;
      if (isEditable(event.target) || isEditable(document.activeElement)) return;
      if (document.querySelector('dialog[open]:not(.tile-sheet)')) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
