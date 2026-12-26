// Loads the font files of the looks for fonts.ts, each once; apart from the browser's own parts, so
// that shell/test/looks.test.ts can run it.

import type { LookFont } from '../shared/index.ts';

/** One font file of a look, on its way to a frame. */
export interface FrameFont {
  family: string;
  weight: string;
  data: ArrayBuffer;
}

/**
 * A store of font files: `load` gets a file's bytes, `made` hears of each font once, when its bytes
 * are there. A file that does not come is left out, so that the next font of the stack shows, and
 * asked for again the next time.
 */
export function fontStore(load: (file: string) => Promise<ArrayBuffer>, made: (font: FrameFont) => void): (fonts: readonly LookFont[]) => Promise<readonly FrameFont[]> {
  const files = new Map<string, Promise<FrameFont | null>>();
  const one = (font: LookFont): Promise<FrameFont | null> => {
    const known = files.get(font.file);
    if (known) return known;
    const asked = load(font.file).then(
      (data) => {
        const loaded = { family: font.family, weight: font.weight, data };
        made(loaded);
        return loaded;
      },
      () => {
        files.delete(font.file);
        return null;
      },
    );
    files.set(font.file, asked);
    return asked;
  };
  return async (fonts) => (await Promise.all(fonts.map(one))).filter((font) => font !== null);
}
