// The fonts of the looks (looks.ts, `fonts`): each file is loaded once, when a look that brings it
// first shows, and serves the page and every tile. The tiles get the bytes (`board:fonts`), since
// their policy lets them load no font from anywhere. A look without fonts loads nothing.
//
// The files are in looks/fonts/, beside the looks' styles; the build gives them a name with their hash.

import { STYLE_LOOKS, type ThemeStyle } from '../shared/index.ts';
import { fontStore, type FrameFont } from './font-store.ts';

const NONE: readonly FrameFont[] = [];

// A file each, also a small one, which the build would else write into the script as a `data:` address:
// the page's policy lets it fetch none.
const ADDRESSES = import.meta.glob<string>('../looks/fonts/*.woff2', { query: '?url&no-inline', import: 'default', eager: true });

const store = fontStore(
  async (file) => {
    const response = await fetch(ADDRESSES[`../looks/fonts/${file}`] ?? '');
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    return response.arrayBuffer();
  },
  (font) => document.fonts.add(new FontFace(font.family, font.data, { weight: font.weight })),
);

/** The fonts a style brings, once they are there; the page itself has them from then on. */
export function lookFonts(style: ThemeStyle): Promise<readonly FrameFont[]> {
  const fonts = STYLE_LOOKS[style].fonts;
  return fonts ? store(fonts) : Promise.resolve(NONE);
}

/** Hands a frame the fonts of the look it shows, when the look brings any. */
export function sendFonts(style: ThemeStyle, post: (message: { type: 'board:fonts'; fonts: readonly FrameFont[] }) => void): void {
  if (!STYLE_LOOKS[style].fonts) return;
  void lookFonts(style).then((fonts) => {
    if (fonts.length > 0) post({ type: 'board:fonts', fonts });
  });
}
