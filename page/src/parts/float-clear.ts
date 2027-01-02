// Parts of the page that float over the board (the dock, marked `data-floats`) never lie over the
// keyboard guard's "Press to use". The label sits at the lower edge of
// another account's tile and shows while the pointer or the keyboard is on that tile; a tile can be
// scrolled so that its lower edge is under the dock. While the label shows, it moves up inside its
// tile until it is clear of every floating part across its column; where the tile has no room for
// that above them, they give way: they fade until the label hides again. Their area stays theirs:
// they never let a press through to the tile under them (a press aimed at Chat would otherwise press
// "Press to use"), and one that the pointer comes onto shows again at once.

import { useEffect, type RefObject } from 'react';

/** Room kept between the label and what floats, and between the label and its tile's edge. */
const GAP = 6;
const PADDING = 10;

/** Where the label goes, from the boxes as they are now: how far it moves up, and what has to give way. */
function clearLabel(
  cover: DOMRect,
  label: { width: number; height: number },
  floats: readonly DOMRect[],
): { lift: number; giveWay: number[] } {
  const centre = cover.left + cover.width / 2;
  const half = label.width / 2 + GAP;
  const across = floats.map((r, i) => ({ r, i })).filter(({ r }) => r.width > 0 && r.height > 0 && r.left < centre + half && r.right > centre - half);
  // The label's lower edge: moved up past each floating part it would meet.
  let bottom = cover.bottom - PADDING;
  for (let moved = true; moved; ) {
    moved = false;
    for (const { r } of across) {
      if (bottom > r.top - GAP && bottom - label.height < r.bottom + GAP) {
        bottom = r.top - GAP;
        moved = true;
      }
    }
  }
  // It stays inside its tile.
  const most = Math.max(0, cover.height - label.height - 2 * PADDING);
  const lift = Math.min(Math.max(0, cover.bottom - PADDING - bottom), most);
  const low = cover.bottom - PADDING - lift;
  const top = low - label.height;
  const giveWay = across.filter(({ r }) => r.top < low + GAP && r.bottom > top - GAP).map(({ i }) => i);
  return { lift: Math.round(lift), giveWay };
}

/** Keeps the cover's label clear of what floats while `active` (another account's frame, not in use). */
export function useLabelClear(cover: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const button = cover.current;
    if (!active || !button) return;
    // A tile shown as tabs: its tab strip is its head and lies over the tile's top.
    const host = button.closest<HTMLElement>('.cell[data-tab-strip]') ?? button.closest<HTMLElement>('.tile') ?? button.parentElement ?? button;
    const gaveWay = new Set<HTMLElement>();
    let shown = false;
    let pending = 0;

    const release = () => {
      for (const el of gaveWay) delete el.dataset.giveWay;
      gaveWay.clear();
    };
    const place = () => {
      pending = 0;
      release();
      const label = button.firstElementChild;
      if (!shown || !(label instanceof HTMLElement)) {
        button.style.removeProperty('--cover-lift');
        return;
      }
      // What the pointer is on is what it is about to press: that one shows, and does not give way.
      const floats = [...document.querySelectorAll<HTMLElement>('[data-floats]')].filter((el) => !el.matches(':hover'));
      const { lift, giveWay } = clearLabel(
        button.getBoundingClientRect(),
        { width: label.offsetWidth, height: label.offsetHeight },
        floats.map((el) => el.getBoundingClientRect()),
      );
      button.style.setProperty('--cover-lift', `${lift}px`);
      for (const i of giveWay) {
        const el = floats[i]!;
        el.dataset.giveWay = '';
        gaveWay.add(el);
      }
    };
    const later = () => {
      if (shown && !pending) pending = window.requestAnimationFrame(place);
    };
    // The pointer coming onto a floating part, or leaving it, decides again whether it gives way.
    const crossing = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-floats]')) place();
    };
    const show = () => {
      shown = true;
      place();
    };
    const hide = () => {
      shown = host.matches(':hover') || button.matches(':focus');
      place();
    };

    host.addEventListener('pointerenter', show);
    host.addEventListener('pointerleave', hide);
    button.addEventListener('focus', show);
    button.addEventListener('blur', hide);
    window.addEventListener('scroll', later, { capture: true, passive: true });
    window.addEventListener('resize', later);
    document.addEventListener('pointerover', crossing, true);
    document.addEventListener('pointerout', crossing, true);
    if (host.matches(':hover') || button.matches(':focus')) show();
    return () => {
      host.removeEventListener('pointerenter', show);
      host.removeEventListener('pointerleave', hide);
      button.removeEventListener('focus', show);
      button.removeEventListener('blur', hide);
      window.removeEventListener('scroll', later, { capture: true });
      window.removeEventListener('resize', later);
      document.removeEventListener('pointerover', crossing, true);
      document.removeEventListener('pointerout', crossing, true);
      window.cancelAnimationFrame(pending);
      shown = false;
      release();
      button.style.removeProperty('--cover-lift');
    };
  }, [cover, active]);
}
