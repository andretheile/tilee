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
/** "@" and its full-width and small forms. */
const AT = /[@＠﹫]/u;
/** Opening and closing brackets of every script (Ps, Pe), and the angle brackets that are not in those classes. */
const BRACKET = /[\p{Ps}\p{Pe}<>＜＞﹤﹥‹›«»]/u;
const FORBIDDEN = new RegExp(`${INVISIBLE.source}|${AT.source}|${BRACKET.source}`, 'gu');
const SPACES = /\p{Zs}+/gu;

export type NameCheck = { ok: true; name: string } | { ok: false; message: string };

/** The name as it is stored: NFC, one space for each run of spaces, nothing around it. */
function tidy(raw: string): string {
  return raw.normalize('NFC').replace(SPACES, ' ').trim();
}

/** A name as typed, checked: the tidied name, or why it cannot be one. */
export function checkDisplayName(raw: string): NameCheck {
  const name = tidy(raw);
  if (!name) return { ok: false, message: 'the name must not be empty' };
  if (AT.test(name)) return { ok: false, message: 'the name may not contain "@": that is how handles are written' };
  if (BRACKET.test(name)) return { ok: false, message: 'the name may not contain brackets' };
  if (INVISIBLE.test(name)) return { ok: false, message: 'the name may not contain control characters, invisible characters or direction marks' };
  if ([...name].length > DISPLAY_NAME_MAX) return { ok: false, message: `the name may have at most ${DISPLAY_NAME_MAX} characters` };
  return { ok: true, name };
}

/** An invitation's note has at most this many characters. */
export const NOTE_MAX = 80;

export type NoteCheck = { ok: true; note: string | null } | { ok: false; message: string };

/**
 * An invitation's note as an administrator typed it: NFC, one space for each
 * run of spaces, at most 80 characters, without control or invisible characters. Unlike a name it may
 * hold "@" and brackets: nobody but the administrators ever sees it. An empty note is null.
 */
export function checkInvitationNote(raw: string | null | undefined): NoteCheck {
  const note = tidy(raw ?? '');
  if (!note) return { ok: true, note: null };
  if (INVISIBLE.test(note)) return { ok: false, message: 'the note may not contain control characters, invisible characters or direction marks' };
  if ([...note].length > NOTE_MAX) return { ok: false, message: `the note may have at most ${NOTE_MAX} characters` };
  return { ok: true, note };
}

/** A passkey's name has at most this many characters. */
export const PASSKEY_NAME_MAX = 40;

export type PasskeyNameCheck = { ok: true; name: string } | { ok: false; message: string };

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
 * A stored name made to follow the rules: every character that may not be in a name is taken out,
 * spaces are tidied, and it is cut to 40 characters. A name with nothing left becomes `fallback`
 * (the handle).
 */
export function cleanDisplayName(raw: string, fallback: string): string {
  let name = tidy(raw.normalize('NFC').replace(FORBIDDEN, ''));
  name = tidy([...name].slice(0, DISPLAY_NAME_MAX).join(''));
  // Cutting can leave a combining mark first, or a lone half of a pair: checked once more.
  return checkDisplayName(name).ok ? name : fallback;
}

/**
 * How a person reads a project: by its main package's name for packages from PyPI, never by the
 * workspace's name for it (`coach_tool`); by that name for a repository, which has no package.
 */
export function projectTitle(name: string, pkg: string | null | undefined): string {
  return pkg || name;
}
