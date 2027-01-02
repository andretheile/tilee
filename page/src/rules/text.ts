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

/**
 * Characters that hide text or change its direction, which a view of a file shows as their code
 * points: controls but the tab and line ends, the soft hyphen, the bidi marks,
 * embeddings, overrides and isolates, the zero-width ones, the separators of lines and paragraphs,
 * invisible operators, fillers that look like nothing, the byte order mark and the tag characters.
 */
const HIDING = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/g;

/** Text as it is, cut where such a character stands; each of those as `U+XXXX`. */
export function visibleSegments(text: string): (string | { code: string })[] {
  const out: (string | { code: string })[] = [];
  let last = 0;
  for (const match of text.matchAll(HIDING)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    out.push({ code: `U+${match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` });
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
