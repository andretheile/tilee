// A project's settings, the values, the runner's side: what the person set comes from the hub (the
// trigger `project-settings`, a versioned list of each project's values, the whole list each time, at
// every connection and after every change). The runner keeps a copy in its state folder, beside
// projects-slots.json, so that a script starts with the person's values while the hub is away; a
// project that leaves the record leaves the copy.
//
// The layer a project's program gets (settingsLayer), from the declared list the runner read of the
// package's contract (project-contract.ts) and that copy:
// - every declared setting with a value that is not empty: the person's, checked again against its
//   entry (a value that does not fit is left for the default), else the contract's default;
// - a `time_zone` and a `language` setting: always the account's zone and language;
// - the contract's `no_dotenv_env`: always `1`;
// - never a name the script declares as a secret, nor one the platform sets itself.
// It is the first of three layers: then the secrets and the platform's own variables, then the
// project's place (layered), so that the platform's values always win. Refresh, connect and job
// scripts of every widget that names the project get it; never the assistant's own process, never
// the commands on its search path. A change takes effect at the next start of a program.
//
// A required setting (no default) without a value: the program is not started, with a sentence that
// names it (missingSentence). Nothing here logs a value: names only.

import { checkValue, settingRequired, type DeclaredSetting, type DeclaredSettings } from '@tilee/rules/project-settings';
import { PROJECT_NAME_PATTERN } from '@tilee/rules/project-request';
import { say, type Sentence } from './said.ts';

const SETTING_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
/** As the hub bounds a project's values (rules/project-settings.ts, 4 KB), with room; more is not taken. */
const VALUE_MAX = 4096;
const PROJECTS_MAX = 16;
const VALUES_MAX = 64;

/** The runner's copy of the hub's list: the person's values by project and name, with the list's version. */
export interface ValuesCopy {
  version: number;
  projects: Record<string, Record<string, string>>;
}

export const EMPTY_COPY: ValuesCopy = { version: 0, projects: {} };

/** The account's time zone and language, as the hub says them. */
export interface AccountValues {
  timeZone: string;
  language: string;
}

/**
 * The hub's list (the trigger's `version` and `projects`) or the copy's file, read as the runner keeps
 * it; null when it is not one. A project or a value outside the bounds makes the whole list none.
 */
export function readValues(raw: unknown): ValuesCopy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { version, projects } = raw as { version?: unknown; projects?: unknown };
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return null;
  // The trigger's list of { name, values }, or the file's map by name.
  const entries = Array.isArray(projects)
    ? projects.map((p) => [(p as { name?: unknown })?.name, (p as { values?: unknown })?.values] as const)
    : projects && typeof projects === 'object'
      ? Object.entries(projects)
      : null;
  if (!entries || entries.length > PROJECTS_MAX) return null;
  const out: ValuesCopy = { version, projects: {} };
  for (const [name, values] of entries) {
    if (typeof name !== 'string' || !PROJECT_NAME_PATTERN.test(name) || !values || typeof values !== 'object' || Array.isArray(values)) return null;
    const kept: Record<string, string> = {};
    const list = Object.entries(values as Record<string, unknown>);
    if (list.length > VALUES_MAX) return null;
    for (const [key, value] of list) {
      if (!SETTING_NAME.test(key) || typeof value !== 'string' || value.length > VALUE_MAX) return null;
      kept[key] = value;
    }
    out.projects[name] = kept;
  }
  return out;
}

const isAccountType = (s: DeclaredSetting) => s.type === 'time_zone' || s.type === 'language';

/** The layer of a project's settings for one program, and what is missing for it to start. */
export interface SettingsLayer {
  env: Record<string, string>;
  /** Required settings without a value: the program is not started. */
  missing: DeclaredSetting[];
  /** Names whose value from the person does not fit this version's entry, so the default is used. */
  unfit: string[];
}

/**
 * The first layer of a project's program: its settings, as the declared list and the person's values
 * give them. `leaveOut`: names the program gets from elsewhere (a secret it declares, a variable of the
 * platform's own), which no setting replaces.
 */
export function settingsLayer(declared: DeclaredSettings, values: Readonly<Record<string, string>> | undefined, account: AccountValues, leaveOut: (name: string) => boolean = () => false): SettingsLayer {
  const env: Record<string, string> = {};
  const missing: DeclaredSetting[] = [];
  const unfit: string[] = [];
  for (const entry of declared.optional) {
    if (leaveOut(entry.env)) continue;
    if (entry.type === 'time_zone') {
      env[entry.env] = account.timeZone;
      continue;
    }
    if (entry.type === 'language') {
      env[entry.env] = account.language;
      continue;
    }
    let value: string | undefined;
    const own = values?.[entry.env];
    if (own !== undefined) {
      const fits = checkValue(entry, own);
      if ('problem' in fits) unfit.push(entry.env);
      else value = fits.value;
    }
    value ??= entry.default;
    if (value) env[entry.env] = value;
    else if (settingRequired(entry)) missing.push(entry);
  }
  if (declared.no_dotenv_env && !leaveOut(declared.no_dotenv_env)) env[declared.no_dotenv_env] = '1';
  return { env, missing, unfit };
}

/** Where each setting's value comes from, for `bin/board project settings`: the person, the default, the account. */
export function valueSources(declared: DeclaredSettings, values: Readonly<Record<string, string>> | undefined, account: AccountValues): Map<string, { value: string; from: 'person' | 'default' | 'account' | 'unfit' | 'missing' }> {
  const out = new Map<string, { value: string; from: 'person' | 'default' | 'account' | 'unfit' | 'missing' }>();
  for (const entry of declared.optional) {
    if (isAccountType(entry)) {
      out.set(entry.env, { value: entry.type === 'time_zone' ? account.timeZone : account.language, from: 'account' });
      continue;
    }
    const own = values?.[entry.env];
    const fits = own === undefined ? null : checkValue(entry, own);
    if (fits && 'value' in fits) out.set(entry.env, { value: fits.value, from: 'person' });
    else if (entry.default !== undefined) out.set(entry.env, { value: entry.default, from: fits ? 'unfit' : 'default' });
    else out.set(entry.env, { value: '', from: 'missing' });
  }
  return out;
}

/** The sentence for a program that is not started: which required settings of which project are not set. */
export function missingSentence(project: string, missing: readonly DeclaredSetting[]): Sentence {
  const names = missing.map((s) => s.label?.en ?? s.env).join(', ');
  return say(missing.length === 1 ? 'project.setting_missing_one' : 'project.setting_missing_many', { project, names });
}

/**
 * A project's program's environment in its three layers: its settings first, then the secrets and the
 * platform's own variables, then the project's place, so that the platform's values always win.
 */
export function layered(settings: Readonly<Record<string, string>>, platform: NodeJS.ProcessEnv, place: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  return { ...settings, ...platform, ...place };
}
