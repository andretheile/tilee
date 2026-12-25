// Display names. Names are not unique, so the shell always shows the
// handle next to a name; a name must therefore never be able to look like a handle or push the real
// one out of sight. A name is normalised (NFC), runs of spaces become one, and it has at most 40
// characters and none of: control characters, invisible characters (Unicode's default-ignorable
// code points, format characters, private-use, unassigned and lone surrogate code points, line and
// paragraph separators, and the braille blank, which draws nothing), direction marks, "@" in any
// form, or brackets of any kind. The same rules hold wherever a name is set.

export const DISPLAY_NAME_MAX = 40;

/** Characters that draw nothing, change the direction of text, or cannot be shown. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀]/u;
const SPACES = /\p{Zs}+/gu;

/** The name as it is stored: NFC, one space for each run of spaces, nothing around it. */
function tidy(raw: string): string {
  return raw.normalize('NFC').replace(SPACES, ' ').trim();
}

/** An invitation's note has at most this many characters. */
export const NOTE_MAX = 80;

export type NoteCheck = { ok: true; note: string | null } | { ok: false; message: string };

/** A passkey's name has at most this many characters. */
export const PASSKEY_NAME_MAX = 40;

type PasskeyNameCheck = { ok: true; name: string } | { ok: false; message: string };

/**
 * A passkey's name as the person typed it: NFC, one space for each run
 * of spaces, 1 to 40 characters, without control or invisible characters or direction marks, so that
 * it is shown as the text it is wherever it appears (the page, the admin CLI). Unlike a display name it
 * may hold "@" and brackets ("Anna's phone (work)"): it never stands next to a handle for others.
 */
export function checkPasskeyName(raw: string): PasskeyNameCheck {
  const name = tidy(raw);
  if (!name) return { ok: false, message: 'the name must not be empty' };
  if (INVISIBLE.test(name)) return { ok: false, message: 'the name may not contain control characters, invisible characters or direction marks' };
  if ([...name].length > PASSKEY_NAME_MAX) return { ok: false, message: `the name may have at most ${PASSKEY_NAME_MAX} characters` };
  return { ok: true, name };
}

/**
 * How a person reads a project: by its main package's name for packages from PyPI, never by the
 * workspace's name for it (`coach_tool`); by that name for a repository, which has no package.
 */
export function projectTitle(name: string, pkg: string | null | undefined): string {
  return pkg || name;
}
