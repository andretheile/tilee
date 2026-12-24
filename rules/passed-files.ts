// Files on their way between a person and their workspace: how large one may be and what it may be
// called. Whoever sends one keeps to these limits before it goes, and whoever takes it checks them
// again; a limit that only one of the two had changed would let a person send what is then refused.
// One text that the hub, the runner and the page import (the workspace package @tilee/rules).
//
// The programs that write the bytes in a workspace import nothing and hold their own limit as the
// last check: runner/exec/board-upload (MAX_SIZE), runner/exec/board-keep (NAME) and
// workspace-template/bin/board. runner/test/shared-words.test.ts compares them with these.

// --- attached to a chat message, from the person ----------------------------------------------

/** At most this much per file, and this many files per message. */
export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
export const UPLOADS_PER_MESSAGE = 5;
/** A picture's preview that the page made, at most this many characters as a data URL (64 KB). */
export const UPLOAD_PREVIEW_MAX_CHARS = 64 * 1024;

// --- given to the person by a run or a script -------------------------------------------------

/** At most 20 MB per file. */
export const GIVEN_FILE_MAX_BYTES = 20 * 1024 * 1024;
/** A widget picture's key (`--as <key>`): lowercase letters, digits, dots, hyphens, underscores. */
export const PICTURE_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// --- kept in the workspace, and named to the person -------------------------------------------

/** A kept original's name: one part of a path, no leading dot, no slash or control character, at most 180. */
export const KEPT_NAME_PATTERN = /^[^./\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]{0,179}$/;
/** A kept file as the page and its removal name it: "<widget>/<name>". */
export const KEPT_REF_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}\/[^./\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]{0,179}$/;

// --- published from outside into the workspace ------------------------------------------------

/**
 * The source's own word for what it publishes, such as a commit or a tag: at most 80
 * characters of letters, digits and `. _ + : @ / -`, starting with a letter or a digit. It stands in a
 * commit message and in a manifest that agents read, so it is a word and never a sentence.
 */
export const PUBLISH_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:@/-]{0,79}$/;
/** A file of a published widget is at most 1 MB (1,048,576 bytes of UTF-8). */
export const PUBLISH_FILE_MAX_BYTES = 1024 * 1024;
