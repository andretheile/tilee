// A project's settings as its package's contract declares them: `[settings]` of the contract.toml in
// the package's wheel. The runner reads the file and checks its section with this file, the hub
// checks again what a runner sends with it (a runner may be a stranger's software), and the page will
// read the list with it. One file that all import (the workspace package @tilee/rules).
//
//   [settings]
//   no_dotenv_env = "COACH_NO_DOTENV"     # the package's switch that stops it reading a .env file
//   optional = [
//     { env = "COACH_SPORTS", type = "choices", default = "run",
//       label = { en = "Sports", de = "Sportarten" },
//       help  = { en = "The sports the coach coaches.", de = "Die Sportarten, die der Coach betreut." },
//       choices = [ { value = "run", label = { en = "Running", de = "Laufen" } },
//                   { value = "ride", label = { en = "Cycling", de = "Radfahren" } } ] },
//   ]
//
// - A setting is a named value that is no secret and belongs to one project; a program gets it as an
//   environment variable under the contract's own name (`env`).
// - Seven types, and the older names a contract may still use for four of them: `text` (`string`),
//   `number` (`int`), `switch` (`bool`), `choice`, `choices`, `time_zone` (`iana_timezone`),
//   `language`. A `time_zone` and a `language` are always the account's: the person never sets them
//   for a project.
// - `default`: an entry without one is required. `label` and `help`: a text (English) or a table by
//   language with `en` in it; `description`, the older name, is the English `help`.
// - `max_length` (text), `min` and `max` (number), `choices` (choice and choices), `consent = "health"`
//   (a switch whose default is off), `advanced = true` (shown under "More").
// - Nothing else: a key an entry does not have is a fault. Keys of the section other than
//   `optional` and `no_dotenv_env` are the package's notes and are not read.
//
// What this file gives back is the form it reads: read again, it is the same (the hub's second
// check reads what a runner sends with readSettings as well). Every refusal is one sentence that
// says where and what to write instead; a text of the contract's in it is cut and has no hidden
// characters.

import { hiddenCharacterIn } from './project-request.ts';

export const SETTING_TYPES = ['text', 'number', 'switch', 'choice', 'choices', 'time_zone', 'language'] as const;
export type SettingType = (typeof SETTING_TYPES)[number];
/** The older names of four types, as contracts of today write them. */
export const SETTING_TYPE_ALIASES: Readonly<Record<string, SettingType>> = { string: 'text', int: 'number', bool: 'switch', iana_timezone: 'time_zone' };

/** At most this many settings per project. */
export const SETTINGS_MAX = 32;
/** A label's and a help sentence's most characters. */
export const SETTING_LABEL_MAX = 60;
export const SETTING_HELP_MAX = 300;
/** A text setting's length: `max_length` when the contract gives one (1 to the most), else the default. */
export const SETTING_TEXT_DEFAULT_LENGTH = 120;
export const SETTING_TEXT_MAX_LENGTH = 200;
/** A number setting is an integer within these, whatever its `min` and `max`. */
export const SETTING_NUMBER_LIMIT = 999_999_999;
/** A choice has this many choices, at least and at most; a value is as a job's question's. */
export const SETTING_CHOICES_MIN = 2;
export const SETTING_CHOICES_MAX = 24;
export const SETTING_CHOICE_VALUE = /^[A-Za-z0-9._-]{1,64}$/;
/** All values of one project together, in bytes of UTF-8 (their defaults among them). */
export const SETTINGS_VALUES_MAX_BYTES = 4 * 1024;
/** The declared list as JSON, at most: what the hub keeps of it. */
export const SETTINGS_DECLARED_MAX_BYTES = 64 * 1024;
/** The languages a label or a help sentence may come in, at most so many; English always. */
const LANGUAGE_KEY = /^[a-z]{2}$/;
const LANGUAGES_MAX = 8;

/** A setting's name: the name of an environment variable, as a secret's. */
export const SETTING_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
/**
 * Names no setting has, so that no value of a person's can change where a program connects, which
 * code it runs or how the workspace's tools run: the secrets' reserved prefixes and names (as
 * runner/src/secrets.ts and hub/src/shared/types.ts have them; runner/test/project-settings.test.ts
 * holds them equal), the database's, Python's, the locale's and the project's own variables, and
 * those of the proxy and the certificates.
 */
export const SETTING_RESERVED_PREFIXES: readonly string[] = [
  'BOARD_', 'CLAUDE_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'CURSOR_', 'GROK_', 'XAI_', 'GEMINI_', 'GOOGLE_', 'AGY_', 'NODE_', 'NPM_', 'GIT_', 'LD_', 'DYLD_',
  'PG', 'PYTHON', 'LC_', 'PROJECT_', 'SSL_CERT_',
];
export const SETTING_RESERVED_NAMES: readonly string[] = ['PATH', 'HOME', 'USER', 'SHELL', 'TMPDIR', 'LANG', 'TZ', 'NO_PROXY'];
/** Parts of a name no setting has anywhere in it. */
export const SETTING_RESERVED_PARTS: readonly string[] = ['PROXY', 'CA_BUNDLE'];

const TIME_ZONE = /^(?:UTC|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2})$/;
const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,2}$/;
const INTEGER = /^-?(?:0|[1-9][0-9]{0,8})$/;

/** Texts by language: `en` always, the page falls back to it. */
export type SettingWords = Record<string, string>;

export interface SettingChoice {
  value: string;
  label?: SettingWords;
}

export interface DeclaredSetting {
  env: string;
  type: SettingType;
  /** As the environment gets it: `true`/`false` for a switch, a choices' values joined by commas. Absent: required. */
  default?: string;
  label?: SettingWords;
  help?: SettingWords;
  /** text */
  max_length?: number;
  /** number */
  min?: number;
  max?: number;
  /** choice and choices */
  choices?: SettingChoice[];
  /** A switch for special-category data (health): only the person turns it on. */
  consent?: 'health';
  advanced?: true;
}

export interface DeclaredSettings {
  /** The package's switch that stops it reading a .env file: never a setting. */
  no_dotenv_env?: string;
  optional: DeclaredSetting[];
}

/**
 * The contract's other variables, which no setting may be named: the name and where the contract
 * names it (such as `[secrets].env`).
 */
export type ContractNames = ReadonlyMap<string, string>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A text of the contract's as a refusal quotes it: no hidden character, at most 40 characters. */
export function shown(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : Array.isArray(raw) ? 'a list' : raw === null || raw === undefined ? 'nothing' : 'a table';
  const clean = [...text].map((c) => (hiddenCharacterIn(c) ? ' ' : c)).join('');
  const cut = [...clean];
  return cut.length > 40 ? `${cut.slice(0, 39).join('')}…` : clean;
}

const codePoints = (text: string) => [...text].length;
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/** Why `name` cannot be a setting's (or the contract's no_dotenv_env), or null. */
export function settingNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !SETTING_NAME.test(name)) return `"${shown(name)}" is not a name of an environment variable: capital letters, digits and _, starting with a letter, 2 to 64 characters`;
  const prefix = SETTING_RESERVED_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return `${name} starts with ${prefix}, which the workspace keeps for its own variables (the database's, Python's, the locale's, the project's, the tools'): give the setting a name of the package's own, such as one with its prefix`;
  if (SETTING_RESERVED_NAMES.includes(name)) return `${name} is a variable of the workspace's own (it changes how programs run): give the setting a name of the package's own`;
  const part = SETTING_RESERVED_PARTS.find((p) => name.includes(p));
  if (part) return `${name} holds ${part}: the proxy and the certificates are the workspace's to set, never a setting`;
  return null;
}

function wordsOf(raw: unknown, where: string, max: number): { words: SettingWords } | { problem: string } {
  const one = (text: unknown, at: string): string | { problem: string } => {
    if (typeof text !== 'string' || !text.trim()) return { problem: `${at} must be a short text` };
    if (hiddenCharacterIn(text)) return { problem: `${at} must be plain text on one line, without control or direction characters` };
    if (codePoints(text.trim()) > max) return { problem: `${at} must be at most ${max} characters` };
    return text.trim();
  };
  if (typeof raw === 'string') {
    const t = one(raw, where);
    return typeof t === 'string' ? { words: { en: t } } : t;
  }
  if (!isObject(raw)) return { problem: `${where} must be a text, or a table by language such as { en = "…", de = "…" }` };
  const keys = Object.keys(raw);
  if (!keys.includes('en')) return { problem: `${where} must have the English text, en = "…" (the page falls back to it)` };
  if (keys.length > LANGUAGES_MAX) return { problem: `${where} has more than ${LANGUAGES_MAX} languages` };
  const words: SettingWords = {};
  for (const key of keys.sort()) {
    if (!LANGUAGE_KEY.test(key)) return { problem: `${where} has "${shown(key)}", which is not a language (two lower-case letters, such as en or de)` };
    const t = one(raw[key], `${where}.${key}`);
    if (typeof t !== 'string') return t;
    words[key] = t;
  }
  return { words };
}

const KEYS: Readonly<Record<SettingType, readonly string[]>> = {
  text: ['max_length'],
  number: ['min', 'max'],
  switch: ['consent'],
  choice: ['choices'],
  choices: ['choices'],
  time_zone: [],
  language: [],
};
const COMMON_KEYS = ['env', 'type', 'default', 'label', 'help', 'description', 'advanced'];

function integerOf(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && Math.abs(raw) <= SETTING_NUMBER_LIMIT) return raw;
  if (typeof raw === 'string' && INTEGER.test(raw)) return Number(raw);
  return null;
}

/** The choices' values of a `choices` text or list, in the order the choices list them; or why not. */
function choicesValue(raw: unknown, choices: readonly SettingChoice[]): string | { problem: string } {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? (raw === '' ? [] : raw.split(',')) : null;
  if (!parts) return { problem: 'must be the chosen values joined by commas, such as "run,ride", or "" for none' };
  const picked = new Set<string>();
  for (const part of parts) {
    const value = typeof part === 'string' ? part.trim() : part;
    if (typeof value !== 'string' || !choices.some((c) => c.value === value)) return { problem: `has "${shown(value)}", which is none of the choices' values` };
    if (picked.has(value)) return { problem: `has "${value}" twice` };
    picked.add(value);
  }
  return choices.filter((c) => picked.has(c.value)).map((c) => c.value).join(',');
}

/**
 * A value for the entry, as the environment gets it, or why it is not one: what the person sets
 * (a later round), the contract's `default` (here). `""` is "not set", for an entry that is not
 * required. A time zone and a language are the account's and are never set for a project.
 */
export function checkValue(entry: DeclaredSetting, raw: unknown): { value: string } | { problem: string } {
  const required = entry.default === undefined;
  if (entry.type === 'time_zone' || entry.type === 'language') return { problem: `is the account's ${entry.type === 'time_zone' ? 'time zone' : 'language'}, which is not set for a project` };
  if (raw === '' || raw === undefined || raw === null) return required ? { problem: 'must be set: the package needs a value' } : { value: '' };
  switch (entry.type) {
    case 'text': {
      if (typeof raw !== 'string') return { problem: 'must be a text' };
      if (hiddenCharacterIn(raw)) return { problem: 'must be one line of plain text, without control or direction characters' };
      const most = entry.max_length ?? SETTING_TEXT_DEFAULT_LENGTH;
      if (codePoints(raw) > most) return { problem: `must be at most ${most} characters` };
      return { value: raw };
    }
    case 'number': {
      const n = integerOf(raw);
      if (n === null) return { problem: `must be a whole number, such as 10 (at most ${SETTING_NUMBER_LIMIT} either way)` };
      if (entry.min !== undefined && n < entry.min) return { problem: `must be at least ${entry.min}` };
      if (entry.max !== undefined && n > entry.max) return { problem: `must be at most ${entry.max}` };
      return { value: String(n) };
    }
    case 'switch':
      if (raw === true || raw === 'true') return { value: 'true' };
      if (raw === false || raw === 'false') return { value: 'false' };
      return { problem: 'must be true or false' };
    case 'choice':
      return typeof raw === 'string' && (entry.choices ?? []).some((c) => c.value === raw) ? { value: raw } : { problem: `must be one of the choices' values (${(entry.choices ?? []).map((c) => c.value).join(', ')})` };
    case 'choices': {
      const v = choicesValue(raw, entry.choices ?? []);
      if (typeof v !== 'string') return v;
      if (v === '' && required) return { problem: 'must have at least one of the choices' };
      return { value: v };
    }
  }
}

/** Why the values together are more than a project keeps, or null. */
export function valuesSizeProblem(values: Readonly<Record<string, string>>): string | null {
  const bytes = Object.values(values).reduce((n, v) => n + utf8Bytes(v), 0);
  return bytes > SETTINGS_VALUES_MAX_BYTES ? `the values together are ${bytes} bytes, more than the ${SETTINGS_VALUES_MAX_BYTES} a project's settings hold` : null;
}

function readEntry(raw: unknown, at: string, contractNames: ContractNames): { entry: DeclaredSetting } | { problem: string } {
  const fail = (rule: string) => ({ problem: `${at}: ${rule}` });
  if (!isObject(raw)) return fail('must be a table, { env = "…", type = "…", … }');
  const env = raw.env;
  const nameProblem = settingNameProblem(env);
  if (nameProblem) return fail(`"env" ${nameProblem}`);
  const name = env as string;
  const here = `${at} (${name})`;
  const no = (rule: string) => ({ problem: `${here}: ${rule}` });
  const where = contractNames.get(name);
  if (where) return no(`${name} is named in ${where} of the same contract; a setting is a variable of its own`);
  const typeName = raw.type;
  const type = typeof typeName === 'string' ? (SETTING_TYPE_ALIASES[typeName] ?? ((SETTING_TYPES as readonly string[]).includes(typeName) ? (typeName as SettingType) : null)) : null;
  if (!type) return no(`"type" is "${shown(typeName)}"; it must be one of ${SETTING_TYPES.join(', ')} (or the older string, int, bool, iana_timezone)`);
  const allowed = [...COMMON_KEYS, ...KEYS[type]];
  const extra = Object.keys(raw).find((k) => !allowed.includes(k));
  if (extra !== undefined) return no(`has "${shown(extra)}", which a setting of the type ${type} does not have (it takes ${allowed.join(', ')})`);
  const entry: DeclaredSetting = { env: name, type };
  if (raw.label !== undefined) {
    const label = wordsOf(raw.label, `${here}: "label"`, SETTING_LABEL_MAX);
    if ('problem' in label) return label;
    entry.label = label.words;
  }
  if (raw.help !== undefined && raw.description !== undefined) return no('has both "help" and "description"; keep "help" ("description" is its older name)');
  const helpRaw = raw.help ?? raw.description;
  if (helpRaw !== undefined) {
    const help = wordsOf(helpRaw, `${here}: "${raw.help !== undefined ? 'help' : 'description'}"`, SETTING_HELP_MAX);
    if ('problem' in help) return help;
    entry.help = help.words;
  }
  if (type === 'text') {
    if (raw.max_length !== undefined) {
      const n = integerOf(raw.max_length);
      if (n === null || typeof raw.max_length !== 'number' || n < 1 || n > SETTING_TEXT_MAX_LENGTH) return no(`"max_length" must be a whole number from 1 to ${SETTING_TEXT_MAX_LENGTH}`);
    }
    entry.max_length = (raw.max_length as number | undefined) ?? SETTING_TEXT_DEFAULT_LENGTH;
  }
  if (type === 'number') {
    for (const key of ['min', 'max'] as const) {
      if (raw[key] === undefined) continue;
      const n = typeof raw[key] === 'number' ? integerOf(raw[key]) : null;
      if (n === null) return no(`"${key}" must be a whole number, at most ${SETTING_NUMBER_LIMIT} either way`);
      entry[key] = n;
    }
    if (entry.min !== undefined && entry.max !== undefined && entry.min > entry.max) return no('"min" must not be more than "max"');
  }
  if (type === 'choice' || type === 'choices') {
    const list = raw.choices;
    if (!Array.isArray(list) || list.length < SETTING_CHOICES_MIN || list.length > SETTING_CHOICES_MAX) return no(`"choices" must be ${SETTING_CHOICES_MIN} to ${SETTING_CHOICES_MAX} choices, each { value = "…", label = "…" }`);
    const choices: SettingChoice[] = [];
    for (const [i, c] of list.entries()) {
      const cat = `"choices"[${i}]`;
      if (!isObject(c)) return no(`${cat} must be a table { value = "…", label = "…" }`);
      const more = Object.keys(c).find((k) => k !== 'value' && k !== 'label');
      if (more !== undefined) return no(`${cat} has "${shown(more)}"; a choice takes value and label`);
      if (typeof c.value !== 'string' || !SETTING_CHOICE_VALUE.test(c.value)) return no(`${cat}: "value" must be 1 to 64 letters, digits, ".", "_" or "-" ("${shown(c.value)}")`);
      if (choices.some((x) => x.value === c.value)) return no(`${cat}: "value" is "${c.value}" a second time`);
      const choice: SettingChoice = { value: c.value };
      if (c.label !== undefined) {
        const label = wordsOf(c.label, `${here}: ${cat}.label`, SETTING_LABEL_MAX);
        if ('problem' in label) return label;
        choice.label = label.words;
      }
      choices.push(choice);
    }
    entry.choices = choices;
  }
  if (raw.default !== undefined) {
    if (type === 'time_zone') {
      if (typeof raw.default !== 'string' || !TIME_ZONE.test(raw.default) || raw.default.length > 64) return no(`"default" must be a time zone's name, such as UTC or Europe/Berlin ("${shown(raw.default)}"); the account's is always taken`);
      entry.default = raw.default;
    } else if (type === 'language') {
      if (typeof raw.default !== 'string' || !LANGUAGE_TAG.test(raw.default)) return no(`"default" must be a language, such as en or de ("${shown(raw.default)}"); the account's is always taken`);
      entry.default = raw.default;
    } else {
      // A default is a value that fits, given as TOML writes it (false, 10) or as text ("false", "10").
      const checked = checkValue({ ...entry, default: '' }, raw.default);
      if ('problem' in checked) return no(`"default" ${checked.problem} ("${shown(raw.default)}")`);
      entry.default = checked.value;
    }
  }
  if (raw.consent !== undefined) {
    if (raw.consent !== 'health') return no(`"consent" must be "health" ("${shown(raw.consent)}")`);
    if (entry.default !== 'false') return no('a switch with consent = "health" must have default = false: only the person turns it on');
    entry.consent = 'health';
  }
  if (raw.advanced !== undefined) {
    if (typeof raw.advanced !== 'boolean') return no('"advanced" must be true or false');
    if (raw.advanced) entry.advanced = true;
  }
  return { entry };
}

/**
 * `[settings]` of a contract, checked: the declared list in the form this file gives back, with
 * notes on what was left out and why; or the one reason the section counts as not declared.
 * `contractNames`: the contract's other variables ([secrets].env and the like), none of which a
 * setting may be named. An entry under the name `no_dotenv_env` names is the package's own switch,
 * which a contract of today also lists among its settings: it is left out, and a note says so.
 */
export function readSettings(raw: unknown, contractNames: ContractNames = new Map()): { settings: DeclaredSettings; notes: string[] } | { problem: string } {
  if (!isObject(raw)) return { problem: '[settings] must be a table' };
  const notes: string[] = [];
  const settings: DeclaredSettings = { optional: [] };
  if (raw.no_dotenv_env !== undefined) {
    const problem = settingNameProblem(raw.no_dotenv_env);
    if (problem) return { problem: `[settings].no_dotenv_env: ${problem}` };
    const where = contractNames.get(raw.no_dotenv_env as string);
    if (where) return { problem: `[settings].no_dotenv_env: ${String(raw.no_dotenv_env)} is named in ${where} of the same contract` };
    settings.no_dotenv_env = raw.no_dotenv_env as string;
  }
  const list = raw.optional ?? [];
  if (!Array.isArray(list)) return { problem: '[settings].optional must be a list of tables, [ { env = "…", type = "…", … }, … ]' };
  if (list.length > SETTINGS_MAX + (settings.no_dotenv_env ? 1 : 0)) return { problem: `[settings].optional has ${list.length} entries; a project has at most ${SETTINGS_MAX} settings` };
  for (const [i, item] of list.entries()) {
    const at = `[settings].optional[${i}]`;
    if (settings.no_dotenv_env !== undefined && isObject(item) && item.env === settings.no_dotenv_env) {
      notes.push(`${settings.no_dotenv_env} is the contract's no_dotenv_env, the package's switch for a .env file, which is never a setting: its entry in [settings].optional is left out`);
      continue;
    }
    const read = readEntry(item, at, contractNames);
    if ('problem' in read) return read;
    if (settings.optional.some((s) => s.env === read.entry.env)) return { problem: `${at}: ${read.entry.env} is declared a second time` };
    settings.optional.push(read.entry);
  }
  if (settings.optional.length > SETTINGS_MAX) return { problem: `[settings].optional has ${settings.optional.length} settings; a project has at most ${SETTINGS_MAX}` };
  const defaults = Object.fromEntries(settings.optional.filter((s) => s.default !== undefined && s.type !== 'time_zone' && s.type !== 'language').map((s) => [s.env, s.default!]));
  const size = valuesSizeProblem(defaults);
  if (size) return { problem: `[settings]: the defaults: ${size}` };
  const bytes = utf8Bytes(JSON.stringify(settings));
  if (bytes > SETTINGS_DECLARED_MAX_BYTES) return { problem: `[settings] is ${Math.ceil(bytes / 1024)} KB as declared, more than the ${SETTINGS_DECLARED_MAX_BYTES / 1024} KB a project's settings may take: shorten labels, help or choices` };
  return { settings, notes };
}

/** Whether an entry must have a value the package does not give itself. */
export function settingRequired(entry: DeclaredSetting): boolean {
  return entry.default === undefined && entry.type !== 'time_zone' && entry.type !== 'language';
}
