// A project's settings, the values: the hub is their one keeper.
//
// What a setting is, its package's contract declares (rules/project-settings.ts; the runner reads the
// contract, the hub checks the declared list again and keeps it in workspace_projects.settings_json).
// What a setting is set to, only the person says, on the page (GET and PUT
// /api/projects/:name/settings, a session's alone): each value is checked against its entry with the
// same rules, all of them together against the bounds of a project, and either all are kept or none.
// A `time_zone` and a `language` setting are never set: they are always the account's.
//
// A builder's or an assistant's run in a chat may propose a value (`bin/board project settings
// <project> --propose NAME=value`, with its run token): never a routine's run, a check's, a script or
// a job; never a consent switch, a time zone or a language; only a declared setting, with a value its
// entry takes and that is not the one in force. At most one proposal waits per setting (a new one
// replaces it), at most PROPOSALS_PER_HOUR are made an hour per workspace (kept in memory: a restart
// of the hub forgets the count). The person sets it with one press (setProposal, a session's), checked
// again with the rules at that moment, as their own act (`how` = `proposal:<who>`); "Not now" removes
// it. A proposal goes by itself when the person saves that setting, when an update takes the setting
// away or makes the value not fit any more (follow), and with its project.
//
// The values go to the runner as a list with a version that goes up with every change, the whole list
// each time (the trigger `project-settings`): at every connection and after every change. The runner
// keeps it in its state folder, so that a script starts with the person's values while the hub is away,
// and builds the layer of a project's programs from it (runner/src/project-values.ts).
//
// What each event does to the values:
// - an update of the package: once the runner has read the new version's contract, a setting it still
//   declares keeps its value when the value still fits its entry, else it goes back to its default and
//   its row says that the update did it ('reset', with the package and version); a setting it no
//   longer declares goes; a consent switch whose entry is new or changed starts off; a contract that
//   declares nothing any more takes all of them; one the rules refuse changes nothing;
// - the project removed: its values and proposals go with it (the tables refer to its record);
// - the account deleted: they go with it;
// - a backup and its restore on this server: kept, as the record is; an export, or a move to another
//   server, leaves them here with the project (workspace-archive.ts counts them in keptOnServer);
// - a board restore, a share, an offer to the library or the gallery: none touches them (they are in
//   no file).
// Nothing here writes a value into a log line.

import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { RateLimiter } from './limiter.ts';
import { checkValue, readSettings, settingRequired, valuesSizeProblem, type DeclaredSetting, type DeclaredSettings } from '@tilee/rules/project-settings';
import { packageKey, packageLock } from '@tilee/rules/project-request';
import type { Language, ProjectSettingHow, ProjectSettingProposal, ProjectSettingView, ProjectSettingsResponse } from './shared/types.ts';
import { projectTitle } from './shared/names.ts';
import { transaction } from './sqlite-db.ts';
import type { DirectTrigger, TriggerHub } from './triggers.ts';

/** What the runner is sent of one project: the values the person set, by name. */
export interface ProjectValues {
  name: string;
  values: Record<string, string>;
}

interface ValueRow {
  name: string;
  value: string | null;
  declared: string;
  how: ProjectSettingHow;
  set_at: string;
  reset_for: string | null;
}

interface ProjectRow {
  source: 'repository' | 'packages';
  package: string | null;
  lock: string | null;
  contract_json: string | null;
  settings_json: string | null;
  settings_saved_at: string | null;
}

/** Proposals a workspace's runs may make in an hour, all projects together. */
const PROPOSALS_PER_HOUR = 20;

interface ProposalRow {
  id: string;
  name: string;
  value: string;
  by_whom: 'builder' | 'assistant';
  run: string | null;
  proposed_at: string;
}

type Refused = { ok: false; status: 400 | 403 | 404 | 409 | 429; code: string; message: string; fields?: Record<string, string> };

const isAccountType = (s: DeclaredSetting) => s.type === 'time_zone' || s.type === 'language';

/** A refusal of the rules as the sentence under a field: capital first, a full stop. */
const sentence = (problem: string) => `${problem.charAt(0).toUpperCase()}${problem.slice(1)}${/[.!?]$/.test(problem) ? '' : '.'}`;

/** The declared list the hub keeps (checked again when it came), or null when there is none. */
function declaredOf(json: string | null): DeclaredSettings | null {
  if (!json) return null;
  try {
    const read = readSettings(JSON.parse(json));
    return 'problem' in read ? null : read.settings;
  } catch {
    return null;
  }
}

/** The main package and its version, as the lock names them: `loanshelf 1.4.0`. */
export function packageWords(pkg: string | null, lock: string | null): string | null {
  if (!pkg) return null;
  const read = packageLock(lock);
  const main = 'error' in read ? undefined : read.packages.find((p) => packageKey(p.name) === packageKey(pkg));
  return main ? `${pkg} ${main.version}` : pkg;
}

/** What the reading of a contract says of the settings: declared (the list), none at all, or nothing to go by. */
export type SettingsReading = { kind: 'declared'; settings: DeclaredSettings } | { kind: 'none' } | { kind: 'unknown' };

/** The reading the hub keeps (contract_json and settings_json), as the values follow it. */
export function settingsReading(contractJson: string | null, settingsJson: string | null): SettingsReading {
  if (!contractJson) return { kind: 'unknown' };
  let contract: { found?: unknown; problem?: unknown; settingsProblem?: unknown };
  try {
    contract = JSON.parse(contractJson) as typeof contract;
  } catch {
    return { kind: 'unknown' };
  }
  // A contract the rules refuse, whole or in its settings, changes nothing of what the person set.
  if (contract.problem || contract.settingsProblem) return { kind: 'unknown' };
  const settings = declaredOf(settingsJson);
  if (settings) return { kind: 'declared', settings };
  return settingsJson === null ? { kind: 'none' } : { kind: 'unknown' };
}

export class ProjectSettingsStore {
  readonly #db: DatabaseSync;
  readonly #triggers: TriggerHub;
  readonly #account: (user: string) => { timeZone: string; language: Language };
  readonly #now: () => number;
  /** The proposals made in the last hour, per workspace. */
  readonly #proposed: RateLimiter;

  constructor(options: { db: DatabaseSync; triggers: TriggerHub; account: (user: string) => { timeZone: string; language: Language }; now?: () => number }) {
    this.#db = options.db;
    this.#triggers = options.triggers;
    this.#account = options.account;
    this.#now = options.now ?? Date.now;
    this.#proposed = new RateLimiter(PROPOSALS_PER_HOUR, 60 * 60_000, () => this.#now(), 10_000, 'forget');
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  #project(user: string, name: string): ProjectRow | undefined {
    return this.#db.prepare('SELECT source, package, lock, contract_json, settings_json, settings_saved_at FROM workspace_projects WHERE user_id = ? AND name = ?').get(user, name) as unknown as ProjectRow | undefined;
  }

  #rows(user: string, name: string): Map<string, ValueRow> {
    const rows = this.#db.prepare('SELECT name, value, declared, how, set_at, reset_for FROM project_settings WHERE user_id = ? AND project = ?').all(user, name) as unknown as ValueRow[];
    return new Map(rows.map((r) => [r.name, r]));
  }

  // ---------------------------------------------------------------- the page

  /** What the page shows of a project's settings; null when there is no such project. */
  view(user: string, name: string): ProjectSettingsResponse | null {
    const p = this.#project(user, name);
    if (!p) return null;
    const account = this.#account(user);
    const base = { project: name, package: p.source === 'packages' ? packageWords(p.package, p.lock) : null, settings: [], missing: [], proposals: [], savedAt: p.settings_saved_at, account };
    if (p.source !== 'packages') return { ...base, state: 'repository', problem: null };
    if (!p.contract_json) return { ...base, state: 'not_read', problem: null };
    const contract = JSON.parse(p.contract_json) as { found?: boolean; problem?: string | null; settingsProblem?: string | null };
    const problem = contract.problem ?? contract.settingsProblem ?? null;
    if (problem) return { ...base, state: 'refused', problem };
    const declared = declaredOf(p.settings_json);
    if (!declared) return { ...base, state: 'none', problem: null };
    const rows = this.#rows(user, name);
    const settings = declared.optional.map((entry) => settingView(entry, rows.get(entry.env), account));
    // The waiting proposals, in the order the package lists the settings.
    const proposals: ProjectSettingProposal[] = [];
    const waiting = this.#proposalRows(user, name);
    declared.optional.forEach((entry, i) => {
      const row = waiting.find((r) => r.name === entry.env);
      if (row) proposals.push({ id: row.id, project: name, projectTitle: projectTitle(name, p.package), setting: entry, value: row.value, current: settings[i]!.value, by: row.by_whom, run: row.run, at: row.proposed_at });
    });
    return { ...base, state: 'declared', problem: null, settings, missing: settings.filter((s) => s.from === null).map((s) => s.env), proposals };
  }

  #proposalRows(user: string, project: string): ProposalRow[] {
    return this.#db.prepare('SELECT id, name, value, by_whom, run, proposed_at FROM project_setting_proposals WHERE user_id = ? AND project = ?').all(user, project) as unknown as ProposalRow[];
  }

  /** The declared list of a project of packages whose contract was read, or why there is none to set. */
  #declaredFor(user: string, name: string): { p: ProjectRow; declared: DeclaredSettings } | Refused {
    const p = this.#project(user, name);
    if (!p) return { ok: false, status: 404, code: 'not_found', message: 'There is no such project.' };
    if (p.source !== 'packages') return { ok: false, status: 409, code: 'no_settings', message: 'A repository has no settings here: only a project of packages has its contract read.' };
    if (!p.contract_json) return { ok: false, status: 409, code: 'not_read', message: "The workspace reads this project's settings after it is installed; try again in a moment." };
    const declared = declaredOf(p.settings_json);
    if (!declared) return { ok: false, status: 409, code: 'no_settings', message: 'This project has no settings.' };
    return { p, declared };
  }

  /** What the programs get for each setting not of the account, with `override` in place: the person's value, else the default. */
  #effective(declared: DeclaredSettings, rows: Map<string, ValueRow>, override: ReadonlyMap<string, string> = new Map()): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of declared.optional) {
      if (isAccountType(entry)) continue;
      const value = override.has(entry.env) ? override.get(entry.env)! : (rows.get(entry.env)?.value ?? entry.default ?? '');
      if (value) out[entry.env] = value;
    }
    return out;
  }

  // ---------------------------------------------------------------- proposals

  /**
   * A run proposes a value for one setting (the caller has made sure it is a builder's or an
   * assistant's run in a chat). Each refusal is a sentence the agent can act on.
   */
  propose(user: string, project: string, name: string, raw: string, by: 'builder' | 'assistant', run: string): { ok: true; id: string; replaced: boolean; value: string; label: string } | Refused {
    const found = this.#declaredFor(user, project);
    if ('ok' in found) {
      if (found.code === 'not_found') return { ...found, message: `There is no project ${project}: bin/board project list names them.` };
      return found.code === 'not_read'
        ? { ...found, message: `The workspace has not read the contract of ${project} yet: propose again once bin/board project settings ${project} lists its settings.` }
        : { ...found, message: `${project} has no settings to propose a value for (bin/board project settings ${project} says why).` };
    }
    const { declared } = found;
    const entry = declared.optional.find((s) => s.env === name);
    if (!entry) return { ok: false, status: 404, code: 'unknown_setting', message: `${project} declares no setting ${name}: bin/board project settings ${project} lists them.` };
    if (entry.consent === 'health') {
      return { ok: false, status: 403, code: 'consent_setting', message: `${name} lets ${project} fetch and keep health data: only the person turns it on, themselves, in Settings, Projects. Never propose it; if they ask, tell them where it is.` };
    }
    if (isAccountType(entry)) {
      const what = entry.type === 'time_zone' ? ['time zone', 'Settings, Time zone'] : ['language', 'Settings, Language'];
      return { ok: false, status: 409, code: 'account_setting', message: `${name} is always the account's ${what[0]}, never set for the project: the person changes it in ${what[1]}, for everything at once. Tell them so.` };
    }
    const checked = checkValue(entry, raw);
    if ('problem' in checked) return { ok: false, status: 400, code: 'invalid_value', message: `${name}: ${sentence(checked.problem)} Nothing was proposed.` };
    const rows = this.#rows(user, project);
    const now = rows.get(name)?.value ?? entry.default ?? '';
    if (checked.value === now) return { ok: false, status: 409, code: 'same_value', message: `${name} is ${now === '' ? 'not set' : `"${now}"`} already: nothing to propose.` };
    const size = valuesSizeProblem(this.#effective(declared, rows, new Map([[name, checked.value]])));
    if (size) return { ok: false, status: 400, code: 'invalid_value', message: `Nothing was proposed: ${size}.` };
    if (!this.#proposed.take(user)) {
      return { ok: false, status: 429, code: 'too_many_proposals', message: `This workspace proposed ${PROPOSALS_PER_HOUR} values in the last hour, the most it may; nothing was proposed. Tell the person what to set in Settings, Projects instead.` };
    }
    const id = randomUUID();
    let replaced = false;
    transaction(this.#db, () => {
      const gone = this.#db.prepare('DELETE FROM project_setting_proposals WHERE user_id = ? AND project = ? AND name = ?').run(user, project, name);
      replaced = Number(gone.changes) > 0;
      this.#db
        .prepare('INSERT INTO project_setting_proposals (id, user_id, project, name, value, by_whom, run, proposed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, user, project, name, checked.value, by, run, this.#iso());
    });
    return { ok: true, id, replaced, value: checked.value, label: entry.label?.en ?? name };
  }

  /**
   * The person sets what a proposal says, with one press: checked again against the entry of now and
   * the bounds of the project, kept as their own act with who suggested it. Does not count as saving
   * the form (settings_saved_at): the person saw one value, not the others.
   */
  setProposal(user: string, project: string, id: string): { ok: true; view: ProjectSettingsResponse } | Refused {
    const row = this.#proposalRows(user, project).find((r) => r.id === id);
    if (!row) return { ok: false, status: 404, code: 'proposal_gone', message: 'This suggestion waits no longer: it was set, put away or replaced.' };
    const drop = () => this.#db.prepare('DELETE FROM project_setting_proposals WHERE id = ?').run(id);
    const found = this.#declaredFor(user, project);
    if ('ok' in found) return found;
    const entry = found.declared.optional.find((s) => s.env === row.name);
    const checked = entry && !isAccountType(entry) && entry.consent !== 'health' ? checkValue(entry, row.value) : null;
    if (!entry || !checked || 'problem' in checked) {
      drop();
      return { ok: false, status: 409, code: 'proposal_unfit', message: 'This suggestion no longer fits the setting, as the package declares it now: nothing was set.' };
    }
    const rows = this.#rows(user, project);
    const size = valuesSizeProblem(this.#effective(found.declared, rows, new Map([[row.name, checked.value]])));
    if (size) return { ok: false, status: 400, code: 'invalid_settings', message: `Nothing was set: ${size}.` };
    const before = rows.get(row.name)?.value ?? null;
    const how: ProjectSettingHow = row.by_whom === 'builder' ? 'proposal:builder' : 'proposal:assistant';
    transaction(this.#db, () => {
      this.#db
        .prepare(
          `INSERT INTO project_settings (user_id, project, name, value, declared, how, set_at, reset_for) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (user_id, project, name) DO UPDATE SET value = excluded.value, declared = excluded.declared, how = excluded.how, set_at = excluded.set_at, reset_for = NULL`,
        )
        .run(user, project, row.name, checked.value, JSON.stringify(entry), how, this.#iso());
      drop();
      if (before !== checked.value) this.#bump(user);
    });
    if (before !== checked.value) this.sendList(user);
    return { ok: true, view: this.view(user, project)! };
  }

  /** "Not now": the proposal goes; false when there is none such. */
  dropProposal(user: string, project: string, id: string): boolean {
    return Number(this.#db.prepare('DELETE FROM project_setting_proposals WHERE user_id = ? AND project = ? AND id = ?').run(user, project, id).changes) > 0;
  }

  /**
   * The person's values: each one checked against its entry, all together against the bounds of a
   * project; all are kept, or none. `null` sends a setting back to its default.
   */
  save(user: string, name: string, values: Readonly<Record<string, unknown>>): { ok: true; view: ProjectSettingsResponse } | Refused {
    const p = this.#project(user, name);
    if (!p) return { ok: false, status: 404, code: 'not_found', message: 'There is no such project.' };
    if (p.source !== 'packages') return { ok: false, status: 409, code: 'no_settings', message: 'A repository has no settings here: only a project of packages has its contract read.' };
    if (!p.contract_json) return { ok: false, status: 409, code: 'not_read', message: "The workspace reads this project's settings after it is installed; try again in a moment." };
    const declared = declaredOf(p.settings_json);
    if (!declared) return { ok: false, status: 409, code: 'no_settings', message: 'This project has no settings.' };
    const rows = this.#rows(user, name);
    const fields: Record<string, string> = {};
    const set = new Map<string, string>();
    const unset = new Set<string>();
    for (const [key, raw] of Object.entries(values)) {
      const entry = declared.optional.find((s) => s.env === key);
      if (!entry) {
        fields[key] = 'Is not a setting of this project.';
        continue;
      }
      if (raw === null && !isAccountType(entry)) {
        unset.add(key);
        continue;
      }
      // A choices' list as the page sends it, as checkValue takes it.
      const checked = checkValue(entry, Array.isArray(raw) ? raw.join(',') : raw);
      if ('problem' in checked) fields[key] = sentence(checked.problem);
      else set.set(key, checked.value);
    }
    if (Object.keys(fields).length > 0) {
      return { ok: false, status: 400, code: 'invalid_settings', message: 'Nothing was saved: a value does not fit its setting.', fields };
    }
    // All values together, the person's or else the default, as the programs would get them.
    const effective: Record<string, string> = {};
    for (const entry of declared.optional) {
      if (isAccountType(entry)) continue;
      const row = rows.get(entry.env);
      const value = set.has(entry.env) ? set.get(entry.env)! : unset.has(entry.env) ? entry.default : row?.value ?? entry.default;
      if (value) effective[entry.env] = value;
    }
    const size = valuesSizeProblem(effective);
    if (size) return { ok: false, status: 400, code: 'invalid_settings', message: `Nothing was saved: ${size}.`, fields: {} };
    const now = this.#iso();
    let changed = false;
    transaction(this.#db, () => {
      for (const [key, value] of set) {
        const entry = declared.optional.find((s) => s.env === key)!;
        const row = rows.get(key);
        if (row && row.value === value && row.declared === JSON.stringify(entry) && row.how === 'person') continue;
        this.#db
          .prepare(
            `INSERT INTO project_settings (user_id, project, name, value, declared, how, set_at, reset_for) VALUES (?, ?, ?, ?, ?, 'person', ?, NULL)
             ON CONFLICT (user_id, project, name) DO UPDATE SET value = excluded.value, declared = excluded.declared, how = 'person', set_at = excluded.set_at, reset_for = NULL`,
          )
          .run(user, name, key, value, JSON.stringify(entry), now);
        if (row?.value !== value) changed = true;
      }
      for (const key of unset) {
        const gone = this.#db.prepare('DELETE FROM project_settings WHERE user_id = ? AND project = ? AND name = ?').run(user, name, key);
        if (Number(gone.changes) > 0 && rows.get(key)?.value !== null) changed = true;
      }
      // What the person set stands; a proposal for it waits no longer.
      for (const key of [...set.keys(), ...unset]) this.#db.prepare('DELETE FROM project_setting_proposals WHERE user_id = ? AND project = ? AND name = ?').run(user, name, key);
      this.#db.prepare('UPDATE workspace_projects SET settings_saved_at = COALESCE(settings_saved_at, ?) WHERE user_id = ? AND name = ?').run(now, user, name);
      if (changed) this.#bump(user);
    });
    if (changed) this.sendList(user);
    return { ok: true, view: this.view(user, name)! };
  }

  // ---------------------------------------------------------------- the events

  /**
   * What the runner read of the record's version of the package, as the values follow it: a setting
   * still declared keeps its value when it still fits, else it goes back to its default and its row
   * says which update did it; one no longer declared goes, and with it a proposal for it; a consent
   * switch whose entry is new or changed starts off. Inside the caller's transaction; whether the
   * list the runner gets changed (then `listChanged` after it).
   */
  follow(user: string, project: string, reading: SettingsReading, packageText: string | null): boolean {
    if (reading.kind === 'unknown') return false;
    const rows = this.#rows(user, project);
    const now = this.#iso();
    let changed = false;
    const drop = (name: string) => {
      this.#db.prepare('DELETE FROM project_settings WHERE user_id = ? AND project = ? AND name = ?').run(user, project, name);
      if (rows.get(name)?.value !== null) changed = true;
    };
    const reset = (name: string, entry: DeclaredSetting) => {
      this.#db
        .prepare("UPDATE project_settings SET value = NULL, declared = ?, how = 'reset', set_at = ?, reset_for = ? WHERE user_id = ? AND project = ? AND name = ?")
        .run(JSON.stringify(entry), now, packageText, user, project, name);
      changed = true;
    };
    const declared = reading.kind === 'declared' ? reading.settings.optional : [];
    for (const [name, row] of rows) {
      const entry = declared.find((s) => s.env === name);
      if (!entry || isAccountType(entry)) {
        drop(name);
        continue;
      }
      // A row that says an update sent it back stays as that line, with the entry of now.
      if (row.value === null) {
        if (row.declared !== JSON.stringify(entry)) this.#db.prepare('UPDATE project_settings SET declared = ? WHERE user_id = ? AND project = ? AND name = ?').run(JSON.stringify(entry), user, project, name);
        continue;
      }
      // The person turned a consent switch on for the entry they were shown; another entry starts off.
      if (entry.consent === 'health' && row.declared !== JSON.stringify(entry)) {
        reset(name, entry);
        continue;
      }
      const fits = checkValue(entry, row.value);
      if ('problem' in fits) {
        reset(name, entry);
        continue;
      }
      if (fits.value !== row.value || row.declared !== JSON.stringify(entry)) {
        this.#db.prepare('UPDATE project_settings SET value = ?, declared = ? WHERE user_id = ? AND project = ? AND name = ?').run(fits.value, JSON.stringify(entry), user, project, name);
        if (fits.value !== row.value) changed = true;
      }
    }
    // A proposal waits only for a setting that is declared, with a value that fits it.
    const proposals = this.#db.prepare('SELECT id, name, value FROM project_setting_proposals WHERE user_id = ? AND project = ?').all(user, project) as Array<{ id: string; name: string; value: string }>;
    for (const p of proposals) {
      const entry = declared.find((s) => s.env === p.name);
      if (!entry || isAccountType(entry) || entry.consent === 'health' || 'problem' in checkValue(entry, p.value)) this.#db.prepare('DELETE FROM project_setting_proposals WHERE id = ?').run(p.id);
    }
    if (changed) this.#bump(user);
    return changed;
  }

  /** Whether a project has a value the runner is sent (before it is removed). */
  hasValues(user: string, project: string): boolean {
    return this.#db.prepare('SELECT 1 FROM project_settings WHERE user_id = ? AND project = ? AND value IS NOT NULL LIMIT 1').get(user, project) !== undefined;
  }

  /** The list changed outside this store (a project removed with its values): a new version, sent. */
  listChanged(user: string): void {
    this.#bump(user);
    this.sendList(user);
  }

  // ---------------------------------------------------------------- the runner

  #bump(user: string): void {
    this.#db.prepare('INSERT INTO project_settings_versions (user_id, version) VALUES (?, 1) ON CONFLICT (user_id) DO UPDATE SET version = version + 1').run(user);
  }

  version(user: string): number {
    return (this.#db.prepare('SELECT version FROM project_settings_versions WHERE user_id = ?').get(user) as { version: number } | undefined)?.version ?? 0;
  }

  /** What the runner is sent: the values the person set, project by project, with the list's version. */
  list(user: string): { version: number; projects: ProjectValues[] } {
    const rows = this.#db
      .prepare(
        `SELECT s.project, s.name, s.value FROM project_settings s JOIN workspace_projects p ON p.user_id = s.user_id AND p.name = s.project
         WHERE s.user_id = ? AND s.value IS NOT NULL AND p.source = 'packages' ORDER BY s.project, s.name`,
      )
      .all(user) as Array<{ project: string; name: string; value: string }>;
    const projects = new Map<string, Record<string, string>>();
    for (const r of rows) projects.set(r.project, { ...(projects.get(r.project) ?? {}), [r.name]: r.value });
    return { version: this.version(user), projects: [...projects].map(([name, values]) => ({ name, values })) };
  }

  /** The list goes to the runner, the empty one too; false when it is not connected (it gets it at its next connection). */
  sendList(user: string): boolean {
    const { version, projects } = this.list(user);
    return this.#triggers.push(user, { type: 'project-settings', id: randomUUID(), version, projects } satisfies DirectTrigger);
  }

  /**
   * At a connection of the runner: the list, for every account that ever had one or has a project of
   * packages (a runner whose copy is older than a restored hub's is put right by it).
   */
  connected(user: string): void {
    const any = this.#db.prepare("SELECT 1 FROM project_settings_versions WHERE user_id = ? UNION ALL SELECT 1 FROM workspace_projects WHERE user_id = ? AND source = 'packages' LIMIT 1").get(user, user);
    if (any) this.sendList(user);
  }
}

/** One setting as the page shows it: its entry, and what programs get for it and from where. */
function settingView(entry: DeclaredSetting, row: ValueRow | undefined, account: { timeZone: string; language: Language }): ProjectSettingView {
  const required = settingRequired(entry);
  if (entry.type === 'time_zone') return { ...entry, required, value: account.timeZone, from: 'account', change: null };
  if (entry.type === 'language') return { ...entry, required, value: account.language, from: 'account', change: null };
  if (row && row.value !== null) return { ...entry, required, value: row.value, from: 'person', change: { how: row.how, at: row.set_at } };
  const change = row ? { how: row.how, at: row.set_at, ...(row.reset_for ? { package: row.reset_for } : {}) } : null;
  if (entry.default !== undefined) return { ...entry, required, value: entry.default, from: 'default', change };
  return { ...entry, required, value: '', from: null, change };
}
