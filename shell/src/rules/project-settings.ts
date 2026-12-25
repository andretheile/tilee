// A project's settings, as its package declares them (`[settings]` of its contract.toml): what the page
// says about a value before it is sent. The server decides (crates/rules/src/projects); both are held to
// the cases of docs/test-vectors/project-settings.json.
//
// A setting is a named value that is no secret and belongs to one project; a program gets it as an
// environment variable (`env`). A `time_zone` and a `language` are always the account's: the person never
// sets them for a project. An entry without a `default` is required.

import { codePoints, HIDDEN } from './text.ts';

const SETTING_TYPES = ['text', 'number', 'switch', 'choice', 'choices', 'time_zone', 'language'] as const;
type SettingType = (typeof SETTING_TYPES)[number];
/** A text setting's length: `max_length` when the contract gives one (1 to the most), else the default. */
const SETTING_TEXT_DEFAULT_LENGTH = 120;
/** A number setting is an integer within these, whatever its `min` and `max`. */
const SETTING_NUMBER_LIMIT = 999_999_999;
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

/** A text of the contract's as a refusal quotes it: no hidden character, at most 40 characters. */
function shown(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : Array.isArray(raw) ? 'a list' : raw === null || raw === undefined ? 'nothing' : 'a table';
  const clean = [...text].map((c) => (HIDDEN.test(c) ? ' ' : c)).join('');
  const cut = [...clean];
  return cut.length > 40 ? `${cut.slice(0, 39).join('')}…` : clean;
}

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
 * A value that the person sets for the entry, as the environment gets it, or why it is not one. `""` is
 * "not set", for an entry that is not required. A time zone and a language are the account's and are
 * never set for a project.
 */
export function checkValue(entry: DeclaredSetting, raw: unknown): { value: string } | { problem: string } {
  const required = entry.default === undefined;
  if (entry.type === 'time_zone' || entry.type === 'language') return { problem: `is the account's ${entry.type === 'time_zone' ? 'time zone' : 'language'}, which is not set for a project` };
  if (raw === '' || raw === undefined || raw === null) return required ? { problem: 'must be set: the package needs a value' } : { value: '' };
  switch (entry.type) {
    case 'text': {
      if (typeof raw !== 'string') return { problem: 'must be a text' };
      if (HIDDEN.test(raw)) return { problem: 'must be one line of plain text, without control or direction characters' };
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

/** Whether an entry must have a value the package does not give itself. */
export function settingRequired(entry: DeclaredSetting): boolean {
  return entry.default === undefined && entry.type !== 'time_zone' && entry.type !== 'language';
}
