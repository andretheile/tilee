// Brings a part of the page into view and gives it the keyboard's focus, once it is there: a button
// of the notices opens another page or the settings first, and what it names shows a moment later.

import { replaceSearch, searchWith } from './hooks.ts';
import { still } from './lite.ts';

/** How long it waits for the element before it gives up. */
const WAIT_MS = 5000;

/** Shows the first element that matches `selector`, as soon as the page has it; without `focus`, only into view. */
export function showWhenThere(selector: string, { focus = true }: { focus?: boolean } = {}): void {
  const started = performance.now();
  const look = () => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) {
      if (performance.now() - started < WAIT_MS) window.requestAnimationFrame(look);
      return;
    }
    // In the middle; one that is hardly lower than the screen from its top, where its name is.
    const tall = element.getBoundingClientRect().height > window.innerHeight * 0.7;
    element.scrollIntoView({ block: tall ? 'start' : 'center', behavior: still() ? 'auto' : 'smooth' });
    if (!focus) return;
    if (element.tabIndex < 0 && !element.hasAttribute('tabindex')) element.tabIndex = -1;
    element.focus({ preventScroll: true });
  };
  window.requestAnimationFrame(look);
}

/** Opens the list behind the bell, at the address by which a notification on a device opens it too (`/?notices`). */
export const openNotices = (): void => replaceSearch(searchWith('notices', ''));
