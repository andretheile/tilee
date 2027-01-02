// Where the keyboard's focus goes when the thing that has it goes away, by one rule for the whole page.
// A button that allows, hides, creates or takes off something is often gone with what it did; the
// browser then leaves the focus nowhere, and a person at the keyboard or with a screen reader has to
// find their place again from the top. So the page watches what is taken out of it. When that held the
// focus, and nothing put it elsewhere meanwhile (a component that knows better does so itself), it goes:
//
// - to the thing itself, when it is back (a button that could not be pressed while it was busy);
// - out of a dialog or a menu that closed: to what opened it, or where that would go by these rules;
// - else to what came in its place, to the same control of the next row, or of the one before;
// - else to the heading of the part of the page (or the dialog) it was in.
//
// Never to a button that does something of weight (`button-primary`, `button-danger`), so that a second
// press of Enter allows or removes nothing more, and to a text field only from a text field: on a
// phone its keyboard would come up. A press on a free spot of the page means the person left: then
// nothing moves. The focus comes without its ring after a press (focus.ts), and nothing scrolls.

import { focusByPage } from './focus.ts';

/** What closes as a whole and gives the focus back to what opened it. */
const LAYER = 'dialog, [role="dialog"], [role="menu"]';
/** A part of the page with a heading of its own. */
const PART = 'dialog, [role="dialog"], section, article, aside, main, [role="region"]';
const CONTROL = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const HEADING = 'h1, h2, h3, h4';
const WEIGHTY = '.button-primary, .button-danger';
const TEXT = 'textarea, select, input:not([type="button"], [type="submit"], [type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])';

/** Where a node that was taken out stood. */
interface Place {
  parent: Node;
  before: Node | null;
  after: Node | null;
}

/** What has or had the focus last; null once the person left it. */
let last: HTMLElement | null = null;
/** Each layer's opener: what had the focus before it came into the layer. */
const openers = new WeakMap<Element, HTMLElement>();
const places = new WeakMap<Node, Place>();
/** Enter is down: a press goes on, and repeats. */
let pressing = false;
let waiting = false;
let started = false;

const nowhere = (): boolean => document.activeElement === null || document.activeElement === document.body;

/** Takes the focus now: in the page, drawn, not disabled, and not behind an open dialog. */
function canTake(element: HTMLElement): boolean {
  if (!element.isConnected || element.matches(':disabled') || element.closest('[inert], [aria-hidden="true"]')) return false;
  if (element.getClientRects().length === 0 || getComputedStyle(element).visibility === 'hidden') return false;
  const top = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
  return !top || top.contains(element);
}

const usable = (element: Element): element is HTMLElement => element instanceof HTMLElement && canTake(element);

/** The control in `within` for one like `lost`: of the same make, or, unless `same`, the first (or last) there is. */
function controlIn(within: Node | null, lost: HTMLElement, same: boolean, fromEnd = false): HTMLElement | null {
  if (!(within instanceof Element)) return null;
  const all = [...(within.matches(CONTROL) ? [within] : []), ...within.querySelectorAll(CONTROL)].filter(
    (each): each is HTMLElement => usable(each) && !each.matches(WEIGHTY) && (!each.matches(TEXT) || lost.matches(TEXT)),
  );
  if (same) return all.find((each) => each.tagName === lost.tagName && each.className === lost.className) ?? null;
  return (fromEnd ? all.at(-1) : all[0]) ?? null;
}

/** `node`, or the nearest beside where it stood that is still there. */
function standing(node: Node | null, side: 'before' | 'after', parent: Node): Node | null {
  let at = node;
  for (let i = 0; at && at.parentNode !== parent && i < 50; i++) at = places.get(at)?.[side] ?? null;
  return at && at.parentNode === parent ? at : null;
}

function headingOf(part: Element): HTMLElement | null {
  const heading = [...part.querySelectorAll<HTMLElement>(HEADING)].find(usable);
  if (!heading) return null;
  if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
  return heading;
}

/** Where the focus of `lost`, which stood at `from`, goes in the page as it is now. */
function neighbour(lost: HTMLElement, from: Place): HTMLElement | null {
  let { parent } = from;
  // The place itself may be gone since: where that stood, then.
  let place: Place = from;
  for (let i = 0; !parent.isConnected && i < 50; i++) {
    let top: Node = parent;
    while (top.parentNode) top = top.parentNode;
    const next = places.get(top);
    if (!next) return null;
    place = next;
    parent = next.parent;
  }
  if (!parent.isConnected) return null;
  let before = standing(place.before, 'before', parent);
  let after = standing(place.after, 'after', parent);
  while (parent instanceof Element) {
    // A whole page that gave way to another one is no neighbourhood.
    const part = parent.closest(PART);
    if (!part) return null;
    const came: Node[] = [];
    for (let at = before ? before.nextSibling : parent.firstChild; at && at !== after; at = at.nextSibling) came.push(at);
    const next: Node[] = [];
    for (let at = after; at; at = at.nextSibling) next.push(at);
    const previous: Node[] = [];
    for (let at = before; at; at = at.previousSibling) previous.push(at);
    for (const same of [true, false]) {
      for (const each of [...came, ...next]) {
        const control = controlIn(each, lost, same);
        if (control) return control;
      }
      for (const each of previous) {
        const control = controlIn(each, lost, same, true);
        if (control) return control;
      }
    }
    if (parent === part) {
      const heading = headingOf(part);
      if (heading) return heading;
    }
    before = parent.previousSibling;
    after = parent.nextSibling;
    // What the part itself held is looked through; from here on, what is around it.
    const up: Node | null = parent.parentNode;
    if (!up) return null;
    parent = up;
  }
  return null;
}

/** Where the focus that `lost` had goes; null: nowhere better than where it is. */
function heir(lost: HTMLElement, depth = 0): HTMLElement | null {
  if (canTake(lost)) return lost;
  if (depth > 6) return null;
  const layer = lost.closest(LAYER);
  if (layer && (!layer.isConnected || layer.getClientRects().length === 0)) {
    const opener = openers.get(layer);
    const back = opener ? heir(opener, depth + 1) : null;
    if (back) return back;
    // The settings opened by their address: the button they are always under.
    return layer.matches('.settings-dialog') ? ([...document.querySelectorAll('.account > button')].find(usable) ?? null) : null;
  }
  // A tile's frame drawn anew, or stopped (focus-guard.ts), hands the keyboard to no button beside it.
  if (lost.isConnected || lost instanceof HTMLIFrameElement) return null;
  let top: Node = lost;
  while (top.parentNode) top = top.parentNode;
  const place = places.get(top);
  return place ? neighbour(lost, place) : null;
}

/** Looks, once what happened is drawn and whoever moves the focus by themselves has. */
function settle(): void {
  if (waiting) return;
  waiting = true;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      waiting = false;
      // Enter held down presses again and again: not on the neighbour.
      if (!last || !nowhere() || pressing) return;
      const next = heir(last);
      if (next) focusByPage(next, { preventScroll: true });
    }),
  );
}

/** Whether the focus was lost with what had it, and not by the person. */
const isLost = (): boolean => last !== null && nowhere() && !(last.isConnected && last.matches(':disabled'));

/** Watches the page from here on. */
export function keepFocus(): void {
  if (started) return;
  started = true;
  document.addEventListener(
    'focusin',
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const layer = target.closest(LAYER);
      if (layer && last && last !== target && !layer.contains(last)) openers.set(layer, last);
      last = target;
    },
    true,
  );
  document.addEventListener(
    'focusout',
    (event) => {
      if (event.relatedTarget) return;
      // Left for nothing while it still stands and can have the focus: the person's doing.
      window.setTimeout(() => {
        if (last === event.target && nowhere() && document.hasFocus() && canTake(last as HTMLElement)) last = null;
      }, 0);
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (nowhere() && !(event.target instanceof Element && event.target.closest(CONTROL))) last = null;
    },
    true,
  );
  document.addEventListener('keydown', (event) => (pressing = pressing || (event.isTrusted && event.key === 'Enter')), true);
  document.addEventListener(
    'keyup',
    (event) => {
      if (event.key !== 'Enter') return;
      pressing = false;
      if (isLost()) settle();
    },
    true,
  );
  window.addEventListener('blur', () => (pressing = false));
  new MutationObserver((records) => {
    for (const { target, removedNodes, previousSibling, nextSibling } of records) {
      for (const node of removedNodes) if (node instanceof Element) places.set(node, { parent: target, before: previousSibling, after: nextSibling });
    }
    if (isLost()) settle();
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'open'] });
}
