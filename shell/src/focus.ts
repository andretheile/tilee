// The focus the page puts on a control by itself (a tile's title when its sheet closes, the settings'
// current entry when the window opens): with its ring only when the person's last act on the page was
// a key. After a press, an address or a reload the browser would show the ring as well, as a frame
// around something nobody went to. What no key reaches (tabindex -1) never shows a ring (styles.css).

let lastActWasKey = false;
document.addEventListener('keydown', () => (lastActWasKey = true), true);
document.addEventListener('pointerdown', () => (lastActWasKey = false), true);

/** Whether the person's last act on the page was a key. */
export const cameByKey = (): boolean => lastActWasKey;

/** The focus without its ring (styles.css), until the element loses it or the person uses a key. */
function focusQuietly(element: HTMLElement, options?: FocusOptions) {
  const loud = () => {
    element.removeAttribute('data-quiet-focus');
    element.removeEventListener('blur', loud);
    document.removeEventListener('keydown', loud, true);
  };
  element.setAttribute('data-quiet-focus', '');
  element.addEventListener('blur', loud);
  document.addEventListener('keydown', loud, true);
  element.focus(options);
}

/** Puts the focus on a control the page chose: its ring shows if the person came by a key. */
export function focusByPage(element: HTMLElement, options?: FocusOptions) {
  if (lastActWasKey) element.focus(options);
  else focusQuietly(element, options);
}
