// A tile's set-up steps: `setup` in its widget.json, and where the page reads which are done.
//
// widget.json names at most six steps in order, each with an id, a title in the tile's own words, and
// what it does: `connect` (the tile's connect script), `job:<name>` (a job the same widget.json
// declares), `secret:<NAME>` (a secret it declares, which the person enters) or `settings` (the
// settings of the project the widget names, which the person sets). The hub's check (validate.ts)
// and bin/board's check say the same of a step that is not one.
//
// Which steps are done comes from the tile's own data, the key `setup`: an object from a step's id to
// true, which the tile's scripts write. The page reads it as data from outside: anything that is not
// exactly such an object means that nothing is done. A `settings` step is the exception: it is done
// only as the hub knows it (every required setting has a value, and the person saved them once),
// never by the tile's data.

import type { ProjectSettingsSummary } from './types.ts';

/** The most steps a tile names. */
export const SETUP_STEPS_MAX = 6;
/** A step's id: a short lower-case name. */
export const SETUP_ID_PATTERN = /^[a-z][a-z0-9-]{0,23}$/;
/** The most characters of a step's title. */
export const SETUP_TITLE_MAX = 80;

/** What a step does, as widget.json writes it. */
export type SetupDoes = 'connect' | `job:${string}` | `secret:${string}` | 'settings';

export interface WidgetSetupStep {
  id: string;
  title: string;
  does: SetupDoes;
}

/** What a step starts: the tile's connect script, one of its jobs, the field of one of its secrets, or its project's settings. */
export type SetupAction = { kind: 'connect' } | { kind: 'job'; job: string } | { kind: 'secret'; name: string } | { kind: 'settings' };

/** What `does` names, or null when it names none of the four. Whether the tile declares it is checked where widget.json is. */
export function setupAction(does: unknown): SetupAction | null {
  if (does === 'connect') return { kind: 'connect' };
  if (does === 'settings') return { kind: 'settings' };
  if (typeof does !== 'string') return null;
  if (does.startsWith('job:') && does.length > 4) return { kind: 'job', job: does.slice(4) };
  if (does.startsWith('secret:') && does.length > 7) return { kind: 'secret', name: does.slice(7) };
  return null;
}

/** The most keys `setup` in a tile's data may have and still be read. */
const DONE_KEYS_MAX = 50;

/**
 * The ids of the steps the tile's data says are done. `setup` must be a plain object whose every key
 * is a step's id and whose every value is exactly true; anything else (another type, a value that is
 * not true, a key that is no id, an array, a missing key) is read as nothing done, never as an error.
 */
export function setupDone(data: unknown): ReadonlySet<string> {
  const none = new Set<string>();
  if (!isPlain(data)) return none;
  const setup = Object.prototype.hasOwnProperty.call(data, 'setup') ? (data as Record<string, unknown>).setup : undefined;
  if (!isPlain(setup)) return none;
  const keys = Object.keys(setup);
  if (keys.length > DONE_KEYS_MAX) return none;
  const done = new Set<string>();
  for (const key of keys) {
    if (!SETUP_ID_PATTERN.test(key) || (setup as Record<string, unknown>)[key] !== true) return none;
    done.add(key);
  }
  return done;
}

function isPlain(value: unknown): value is object {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Whether a tile's `settings` step is done, as the hub knows it: every required setting has a value
 * and the person saved them once. A project whose contract declares none (or none that count, or a
 * repository) leaves nothing to set. Never from the tile's data.
 */
export function settingsStepDone(summary: ProjectSettingsSummary | undefined): boolean {
  if (!summary) return false;
  if (summary.state === 'not_read') return false;
  if (summary.state !== 'declared' || summary.count === 0) return true;
  return summary.missing.length === 0 && summary.savedAt !== null;
}
