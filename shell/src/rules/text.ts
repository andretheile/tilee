// Plain text from someone else (an agent, a tile's author, a person): its length in characters, and the
// classes of the characters that it may not hold, or that are not shown as they are.

/** Its length as a person counts it: in code points, never UTF-16 units. */
export function codePoints(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

/**
 * The control characters (C0, DEL, C1), the line and paragraph separators (U+2028, U+2029) and the
 * marks that change the direction of text (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to
 * U+2069): what a text others read in one line may not hold (a tile's manifest, a gallery entry, a
 * suggestion, a site's publish), and what an address shown in a problem loses.
 */
export const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/**
 * What no text from a package shows as it is: the control characters, the format characters (those that
 * change the direction of text and the invisible ones), the line and paragraph separators, and the whole
 * block of tag characters.
 */
export const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u{e0000}-\u{e007f}]/u;
