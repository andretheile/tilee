// The name a secret may have, and how many and how large a workspace's secrets may be. A name becomes
// a variable in the environment of a script, so what it may be is a rule of safety: the hub refuses a
// name before anything is stored, the runner refuses it again before a value is kept or given to a
// script, and the page says it while the name is typed. One text that all import (the workspace
// package @tilee/rules); each makes its own sentence of a fault, for its own reader.
//
// workspace-template/bin/board has the same names once more, because it can import nothing from here
// (hub/test/shared-words.test.ts holds the two equal). A project's settings are variables too, and
// refuse these names and more (project-settings.ts).

/** A secret's name: 2 to 64 capital letters, digits and underscores, starting with a letter. */
export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Names a secret may not start with, so that it can never replace a login or change how a tool runs. */
export const SECRET_RESERVED_PREFIXES: readonly string[] = ['BOARD_', 'CLAUDE_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'CURSOR_', 'GROK_', 'XAI_', 'GEMINI_', 'GOOGLE_', 'AGY_', 'NODE_', 'NPM_', 'GIT_', 'LD_', 'DYLD_'];
/** Names a secret may not have. */
export const SECRET_RESERVED_NAMES: readonly string[] = ['PATH', 'HOME', 'USER', 'SHELL', 'TMPDIR', 'LANG'];
/** At most this many secrets per workspace. */
export const MAX_SECRETS = 50;
/** A value has at most 8 KB of UTF-8; encrypted, with its 16-byte tag, at most this plus 16. */
export const SECRET_VALUE_MAX_BYTES = 8 * 1024;

/** Why a name is no secret's: it does not have the form of one, it starts with a reserved prefix, or it is reserved itself. */
export type SecretNameFault = { why: 'form' } | { why: 'prefix'; prefix: string } | { why: 'reserved' };

/** What keeps `name` from being a secret's name, or null when it can be one. */
export function secretNameFault(name: unknown): SecretNameFault | null {
  if (typeof name !== 'string' || !SECRET_NAME_PATTERN.test(name)) return { why: 'form' };
  const prefix = SECRET_RESERVED_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return { why: 'prefix', prefix };
  return SECRET_RESERVED_NAMES.includes(name) ? { why: 'reserved' } : null;
}
