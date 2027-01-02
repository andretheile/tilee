/**
 * Whether the person can look at a tile now: the page is visible, at least half of the tile shows (or it fills half the
 * window), and nothing lies over the middle of what shows, be it a dialog, another tile's sheet or the chat on a phone.
 */
export function inView(tile: HTMLElement): boolean {
  if (document.visibilityState !== 'visible') return false;
  const box = tile.getBoundingClientRect();
  const [left, right] = [Math.max(box.left, 0), Math.min(box.right, window.innerWidth)];
  const [top, bottom] = [Math.max(box.top, 0), Math.min(box.bottom, window.innerHeight)];
  if (right <= left || bottom <= top) return false;
  if (bottom - top < Math.min(box.height, window.innerHeight) / 2 || right - left < box.width / 2) return false;
  return tile.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
}
