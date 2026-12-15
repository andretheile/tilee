// Brings a part of the page into view and gives it the keyboard's focus, once it is there: a button
// of the notices opens another page or the settings first, and what it names shows a moment later.

/** How long it waits for the element before it gives up. */
const WAIT_MS = 5000;

/** Shows the first element that matches `selector`, as soon as the page has it. */
export function showWhenThere(selector: string): void {
  const started = performance.now();
  const look = () => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) {
      if (performance.now() - started < WAIT_MS) window.requestAnimationFrame(look);
      return;
    }
    if (element.tabIndex < 0 && !element.hasAttribute('tabindex')) element.tabIndex = -1;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    element.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    element.focus({ preventScroll: true });
  };
  window.requestAnimationFrame(look);
}
