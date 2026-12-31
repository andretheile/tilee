// What a tile's frame shows while its page is on its way: nothing until all of the page is there, then the page as it draws
// its data, see-through (the tile base), and from then on the page as it is. The styles are in tile.css, what Safari would show
// in their place too. The attribute is the page's own business with its frame: React sets it once and never looks at it again.

/** As a frame begins. */
export const PAGE_COMING = 'page';

/** All of its page is there: it said so (`board:ready`), or it loaded without a word, as an answer of the hub's in its place does. */
export function pageCame(frame: HTMLIFrameElement | null): void {
  if (frame?.dataset.coming === PAGE_COMING) frame.dataset.coming = 'data';
}

/** Its page has drawn its data. */
export function dataDrawn(frame: HTMLIFrameElement | null): void {
  if (frame) delete frame.dataset.coming;
}
