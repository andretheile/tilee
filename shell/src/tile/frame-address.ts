// A tile frame's address, the one way every frame of a tile is made: the board's, a page's, a public
// link's and a preview's (WidgetFrame.tsx, Preview.tsx). A module of its own, so that a preview's
// frame needs nothing of frames.ts, which answers the person's own widgets.

import { language, locale } from '../i18n/index.ts';

/** The page's locale in a tile frame's address (`locale=`): one of the page's languages, perhaps with its region. */
const FRAME_LOCALE_PATTERN = /^(en|de)(-[A-Za-z0-9]{1,8}){0,3}$/;

/**
 * A tile frame's address: the document's address with the page's locale in its query (`locale=`,
 * from which the hub tells the tile `board.lang` and `board.locale` and fills its strings) and the
 * view the board shows it in after `#view=`. The query is outside the address's signature, so it
 * carries nothing else. Every tile frame is made with it; the frame loads again when the page's
 * language changes, as its callers key it by the language. `still`: the cover is on a slow device,
 * where the tile base lets nothing in it move by itself.
 */
export function frameAddress(url: string, view: 'cover' | 'open', still = false): string {
  const own = locale();
  const tag = FRAME_LOCALE_PATTERN.test(own) ? own : language();
  return `${url}${url.includes('?') ? '&' : '?'}locale=${encodeURIComponent(tag)}#view=${view}${still && view === 'cover' ? '&still' : ''}`;
}
