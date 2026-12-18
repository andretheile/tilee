// The commands a project's package offers the person's assistant: `[assistant]` of the contract.toml
// in the package's wheel. The runner reads the file and checks the section with this file, the hub
// checks again what a runner sends with it (a runner may be a stranger's software). One file that
// all import (the workspace package @tilee/rules).
//
//   [assistant]
//   [[assistant.commands]]
//   name = "plan-add"                 # what bin/board names; a-z, 0-9 and -, starting with a letter, at most 32
//   argv = ["coach", "plan", "add"]   # fixed leading arguments; the assistant's own follow them
//   summary = "Adds a planned workout"  # the package's words, plain text, at most 120 characters
//   writes = true                     # false (the default): it only reads
//   tables = ["planned_workouts"]     # with writes: the tables of [database].tables it changes, shown to the person
//   timeout_s = 20                    # 1 to 60, default 30
//
// - At most 24 entries; names each once; no entry's argv is the start of another's (the free
//   arguments of the shorter would reach the longer).
// - argv: 1 to 6 tokens. The first is one of the main package's own console scripts, and never an
//   interpreter or a shell; the others are plain words or --options (letters, digits, . _ -, at most
//   40), never a placeholder. A token that names running text it is given (sql, eval, exec, shell,
//   …) is refused: a command on the list never runs what it is handed.
// - No entry is, or begins, or is the beginning of, a command the contract itself marks as one that
//   needs the network, secrets or changes the schema ([database].migrate, [commands].login_start,
//   login_code, sync_once, backfill).
// - `[commands.exit_codes]` goes with the list: what the package's exit codes mean (a name of
//   a-z, 0-9 and _ to a code from 0 to 255, at most 16).
// - Nothing else: a key an entry does not have is a fault.
//
// What a command on the list may never be is checked here only in part (by name): the platform's
// own containment holds whatever the list says. What this file gives back is the form it reads: read
// again, it is the same. Every refusal is one sentence; a text of the contract's in it is cut and has
// no hidden characters.

import { hiddenCharacterIn } from './project-request.ts';
import { shown } from './project-settings.ts';

export const COMMANDS_MAX = 24;
export const COMMAND_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const COMMAND_ARGV_MAX = 6;
/** The first token: a console script's name, as the helper takes one. */
export const COMMAND_SCRIPT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Every other fixed token: a word or an option, never a placeholder or a path. */
export const COMMAND_TOKEN = /^(--)?[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const COMMAND_SUMMARY_MAX = 120;
export const COMMAND_TABLES_MAX = 16;
export const COMMAND_TABLE = /^[a-z_][a-z0-9_]{0,62}$/;
export const COMMAND_TIMEOUT_MIN_S = 1;
export const COMMAND_TIMEOUT_MAX_S = 60;
export const COMMAND_TIMEOUT_DEFAULT_S = 30;
export const EXIT_CODES_MAX = 16;
export const EXIT_CODE_NAME = /^[a-z][a-z0-9_]{0,31}$/;
/** The offer as JSON, at most: what the hub keeps of it. */
export const COMMANDS_OFFERED_MAX_BYTES = 32 * 1024;
/** The main package's console scripts the runner reports with the offer, at most (as the helper reads them). */
export const COMMAND_SCRIPTS_MAX = 20;
/** The contract's keys of commands that need the network, secrets or change the schema. */
export const FORBIDDEN_CONTRACT_COMMANDS = ['[database].migrate', '[commands].login_start', '[commands].login_code', '[commands].sync_once', '[commands].backfill'] as const;

/** A first token that is an interpreter, a shell or a program of the image's or the environment's. */
const INTERPRETER = /^(python|pip|pipx|uv|uvx|ipython|jupyter|node|nodejs|npm|npx|yarn|pnpm|corepack|deno|bun|perl|ruby|irb|php|lua|luajit|tclsh|wish|r|rscript|julia|osascript|awk|gawk|mawk|sed|xargs|busybox|git|board|sh|bash|dash|zsh|ksh|csh|tcsh|fish|env|sudo|su|exec|eval|activate|deactivate)([0-9._-].*)?$/i;
/** A fixed token that names running what it is handed. */
const RUNS_TEXT = /^(--)?(sql|psql|eval|exec|execute|shell|repl|console|run-sql|run-script|python|sh|bash)$/i;

export interface OfferedCommand {
  name: string;
  argv: string[];
  summary: string;
  writes: boolean;
  /** With writes: the tables it changes (may be empty: not said). */
  tables: string[];
  timeout_s: number;
}

export interface OfferedCommands {
  /** The main package's console scripts, as the helper read them from its installed metadata. */
  scripts: string[];
  commands: OfferedCommand[];
  exit_codes: Record<string, number>;
}

/** What the rest of the contract says that the list is checked against. */
export interface CommandsContext {
  /** The main package's console scripts. */
  scripts: readonly string[];
  /** [database].tables; null: the contract names none, and no entry may name a table. */
  tables: readonly string[] | null;
  /** The contract's commands that need the network, secrets or change the schema, as its argv. */
  forbidden: ReadonlyArray<{ key: string; argv: readonly string[] }>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ENTRY_KEYS = ['name', 'argv', 'summary', 'writes', 'tables', 'timeout_s'];

/** A command's words before its first option or placeholder: what is compared with a list's entries. */
export function leadingWords(argv: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const t of argv) {
    if (typeof t !== 'string' || t.startsWith('-') || t.includes('{')) break;
    out.push(t);
  }
  return out;
}

const startsWith = (a: readonly string[], b: readonly string[]) => b.length <= a.length && b.every((t, i) => a[i] === t);

/** The main package's console scripts as the runner reports them, checked; or why not. */
export function readScripts(raw: unknown): { scripts: string[] } | { problem: string } {
  if (!Array.isArray(raw) || raw.length > COMMAND_SCRIPTS_MAX || !raw.every((s) => typeof s === 'string' && COMMAND_SCRIPT.test(s))) {
    return { problem: `the package's console scripts must be a list of at most ${COMMAND_SCRIPTS_MAX} names` };
  }
  return { scripts: [...new Set(raw as string[])] };
}

/** `[commands.exit_codes]`, checked: name to code. */
export function readExitCodes(raw: unknown): { exitCodes: Record<string, number> } | { problem: string } {
  if (raw === undefined || raw === null) return { exitCodes: {} };
  if (!isObject(raw)) return { problem: '[commands.exit_codes] must be a table, name = code' };
  const keys = Object.keys(raw);
  if (keys.length > EXIT_CODES_MAX) return { problem: `[commands.exit_codes] has ${keys.length} codes; at most ${EXIT_CODES_MAX}` };
  const exitCodes: Record<string, number> = {};
  for (const key of keys.sort()) {
    if (!EXIT_CODE_NAME.test(key)) return { problem: `[commands.exit_codes] has "${shown(key)}", which is not a name (a-z, 0-9 and _, starting with a letter, at most 32)` };
    const code = raw[key];
    if (typeof code !== 'number' || !Number.isInteger(code) || code < 0 || code > 255) return { problem: `[commands.exit_codes].${key} must be an exit code, a whole number from 0 to 255` };
    exitCodes[key] = code;
  }
  return { exitCodes };
}

function readEntry(raw: unknown, at: string, ctx: CommandsContext): { command: OfferedCommand } | { problem: string } {
  const fail = (rule: string) => ({ problem: `${at}: ${rule}` });
  if (!isObject(raw)) return fail('must be a table, name = "…", argv = […], summary = "…"');
  if (typeof raw.name !== 'string' || !COMMAND_NAME.test(raw.name)) return fail(`"name" must be 1 to 32 of a-z, 0-9 and -, starting with a letter ("${shown(raw.name)}")`);
  const here = `${at} (${raw.name})`;
  const no = (rule: string) => ({ problem: `${here}: ${rule}` });
  const extra = Object.keys(raw).find((k) => !ENTRY_KEYS.includes(k));
  if (extra !== undefined) return no(`has "${shown(extra)}", which a command does not have (it takes ${ENTRY_KEYS.join(', ')})`);
  const argv = raw.argv;
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > COMMAND_ARGV_MAX) return no(`"argv" must be 1 to ${COMMAND_ARGV_MAX} words, the package's command and its fixed arguments, such as ["coach", "plan", "add"]`);
  const [first, ...rest] = argv as unknown[];
  if (typeof first !== 'string' || !COMMAND_SCRIPT.test(first)) return no(`"argv" starts with "${shown(first)}", which is not a command's name`);
  if (INTERPRETER.test(first)) return no(`"argv" starts with ${first}, an interpreter, a shell or a program of the workspace's: a command on the list is one of the package's own console scripts`);
  if (!ctx.scripts.includes(first)) return no(`"argv" starts with ${first}, which is none of the package's own console scripts (${ctx.scripts.length ? ctx.scripts.join(', ') : 'it has none'})`);
  for (const [i, t] of rest.entries()) {
    if (typeof t !== 'string' || !COMMAND_TOKEN.test(t)) return no(`"argv"[${i + 1}] is "${shown(t)}"; a fixed argument is a word or an --option of letters, digits, ".", "_" and "-", at most 40, never a placeholder or a path`);
    if (RUNS_TEXT.test(t)) return no(`"argv"[${i + 1}] is ${t}: a command on the list never runs a text, a query or a file it is given`);
  }
  const words = argv as string[];
  for (const f of ctx.forbidden) {
    const lead = leadingWords(f.argv);
    if (lead.length && (startsWith(words, lead) || startsWith(lead, words))) return no(`"argv" is, begins or is the beginning of ${f.key} (${lead.join(' ')}), which needs the network or secrets or changes the schema: such a command is never on the list`);
  }
  if (typeof raw.summary !== 'string' || !raw.summary.trim()) return no('"summary" must say in a short sentence what it does');
  if (hiddenCharacterIn(raw.summary)) return no('"summary" must be plain text on one line, without control or direction characters');
  if ([...raw.summary.trim()].length > COMMAND_SUMMARY_MAX) return no(`"summary" must be at most ${COMMAND_SUMMARY_MAX} characters`);
  if (raw.writes !== undefined && typeof raw.writes !== 'boolean') return no('"writes" must be true or false');
  const writes = raw.writes === true;
  let tables: string[] = [];
  if (raw.tables !== undefined) {
    if (!Array.isArray(raw.tables) || raw.tables.length > COMMAND_TABLES_MAX || !raw.tables.every((t) => typeof t === 'string' && COMMAND_TABLE.test(t))) {
      return no(`"tables" must be a list of at most ${COMMAND_TABLES_MAX} table names`);
    }
    tables = [...new Set(raw.tables as string[])];
    if (tables.length && !writes) return no('"tables" names what a command changes; one with writes = false changes nothing');
    const unknown = tables.find((t) => !(ctx.tables ?? []).includes(t));
    if (unknown !== undefined) return no(`"tables" names ${unknown}, which is not in [database].tables of the contract`);
  }
  let timeout = COMMAND_TIMEOUT_DEFAULT_S;
  if (raw.timeout_s !== undefined) {
    if (typeof raw.timeout_s !== 'number' || !Number.isInteger(raw.timeout_s) || raw.timeout_s < COMMAND_TIMEOUT_MIN_S || raw.timeout_s > COMMAND_TIMEOUT_MAX_S) {
      return no(`"timeout_s" must be a whole number of seconds from ${COMMAND_TIMEOUT_MIN_S} to ${COMMAND_TIMEOUT_MAX_S}`);
    }
    timeout = raw.timeout_s;
  }
  return { command: { name: raw.name, argv: [...words], summary: raw.summary.trim(), writes, tables, timeout_s: timeout } };
}

/**
 * `[assistant]` of a contract, with `[commands.exit_codes]`, checked against the rest of the contract:
 * the offer in the form this file gives back, or the one reason the section counts as not offered.
 * Keys of `[assistant]` other than `commands` are not read.
 */
export function readCommands(assistant: unknown, exitCodes: unknown, ctx: CommandsContext): { offered: OfferedCommands } | { problem: string } {
  if (!isObject(assistant)) return { problem: '[assistant] must be a table' };
  const scripts = readScripts(ctx.scripts);
  if ('problem' in scripts) return scripts;
  const list = assistant.commands ?? [];
  if (!Array.isArray(list)) return { problem: '[assistant].commands must be a list of tables, [[assistant.commands]] name = "…" …' };
  if (list.length > COMMANDS_MAX) return { problem: `[assistant].commands has ${list.length} entries; at most ${COMMANDS_MAX}` };
  const commands: OfferedCommand[] = [];
  for (const [i, item] of list.entries()) {
    const read = readEntry(item, `[assistant].commands[${i}]`, { ...ctx, scripts: scripts.scripts });
    if ('problem' in read) return read;
    const c = read.command;
    if (commands.some((x) => x.name === c.name)) return { problem: `[assistant].commands[${i}]: the name ${c.name} is there a second time` };
    const other = commands.find((x) => startsWith(x.argv, c.argv) || startsWith(c.argv, x.argv));
    if (other) return { problem: `[assistant].commands[${i}] (${c.name}): its argv and that of ${other.name} begin alike (${(other.argv.length < c.argv.length ? other.argv : c.argv).join(' ')}), so the free arguments of the one would reach the other: list leaf commands` };
    commands.push(c);
  }
  const codes = readExitCodes(exitCodes);
  if ('problem' in codes) return codes;
  const offered: OfferedCommands = { scripts: scripts.scripts, commands, exit_codes: codes.exitCodes };
  const bytes = new TextEncoder().encode(JSON.stringify(offered)).length;
  if (bytes > COMMANDS_OFFERED_MAX_BYTES) return { problem: `[assistant] is ${Math.ceil(bytes / 1024)} KB as offered, more than the ${COMMANDS_OFFERED_MAX_BYTES / 1024} KB the list may take` };
  return { offered };
}

/**
 * The text of one entry that its digest is taken of (sha256 of its UTF-8, hex), its keys in one
 * order: the hub and the runner see by it exactly when an entry changes. Kept apart from the hash,
 * so that this file needs no module of Node's.
 */
export function commandDigestText(c: OfferedCommand): string {
  return JSON.stringify({ argv: c.argv, name: c.name, summary: c.summary, tables: c.tables, timeout_s: c.timeout_s, writes: c.writes });
}

/** The context the hub checks an offer in: the scripts the runner reported, the tables its entries name, nothing forbidden it could know. */
export function offeredContext(offered: { scripts?: unknown; commands?: unknown }): CommandsContext {
  const scripts = Array.isArray(offered.scripts) ? offered.scripts.filter((s): s is string => typeof s === 'string') : [];
  const tables = Array.isArray(offered.commands)
    ? offered.commands.flatMap((c) => (isObject(c) && Array.isArray(c.tables) ? c.tables.filter((t): t is string => typeof t === 'string') : []))
    : [];
  return { scripts, tables, forbidden: [] };
}
