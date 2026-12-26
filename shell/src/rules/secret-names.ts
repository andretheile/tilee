// The name a secret may have, and how many and how large a workspace's secrets may be: the page says it
// while the name is typed. A name becomes a variable in the environment of a script, so the server and the
// runner refuse it again (crates/rules/src/secrets.rs); docs/test-vectors/secret.json has cases for both.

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
