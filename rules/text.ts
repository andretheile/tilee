// Plain text from someone else (a runner, an agent, a tile's author, a person) as the hub and the
// runner take it: its length in characters, one line of it cut to a length, and the named classes of
// the characters it may not hold or that are not shown as they are.
//
// The classes differ, some on purpose and some for reasons nobody wrote down; each says which. A
// class changes here for all its users at once: one that ought to differ gets a name of its own.
// Elsewhere, a class stays where it is used, with why it differs: a job's question
// (rules/job-ask.ts), the mail helper's text (runner/src/mail.ts), a repository's text
// (HIDDEN_RANGES in rules/project-request.ts) and the board's own (shell/src/shared/types.ts,
// workspace-template/bin/board).

/** Its length as a person counts it: in code points, never UTF-16 units. */
export function codePoints(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

/** The control characters of ASCII: U+0000 to U+001F and U+007F. */
export const ASCII_CONTROL = /[\u0000-\u001f\u007f]/;
const ASCII_CONTROL_RUNS = /[\u0000-\u001f\u007f]+/g;

/** `text` as one line: each run of ASCII_CONTROL one space, trimmed, cut to `max` code points. */
export function oneLine(text: string, max: number): string {
  return [...text.replace(ASCII_CONTROL_RUNS, ' ').trim()].slice(0, max).join('');
}

/**
 * The control characters (C0, DEL, C1), the line and paragraph separators (U+2028, U+2029) and the
 * marks that change the direction of text (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to
 * U+2069): what a text others read in one line may not hold (a tile's manifest, a gallery entry, a
 * suggestion, a site's publish), and what an address shown in a problem loses.
 */
export const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/**
 * What a name in a tile's folder may not hold and the archive shows as `?`: CONTROL_OR_BIDI and also
 * what shows nothing (U+00AD, U+180E, U+200B to U+200D, U+2060 to U+2065, U+FEFF), since a file's
 * name must be read as it is.
 */
export const HIDDEN_IN_NAME = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u;

/**
 * What a title from the gallery or a tile's chat shows as a space: CONTROL_OR_BIDI and the zero-width
 * U+200B to U+200D, but not U+061C. Why it leaves U+061C, the Arabic letter mark, is not known.
 */
export const CONTROL_OR_INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;
