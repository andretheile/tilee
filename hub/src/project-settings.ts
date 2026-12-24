// A project's settings, the values: the hub is their one keeper.
//
// What a setting is, its package's contract declares (rules/project-settings.ts; the runner reads the
// contract, the hub checks the declared list again and keeps it with the project, projects.ts).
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
// - the project removed: its values and proposals go with it;
// - the account deleted: they go with it;
// - a backup and its restore on this server: kept, as the record is; an export, or a move to another
//   server, leaves them here with the project (workspace-archive.ts counts them in keptOnServer);
// - a board restore, a share, an offer to the library or the gallery: none touches them (they are in
//   no file).
// Nothing here writes a value into a log line.

import { randomUUID } from 'node:crypto';
import type { Kind, Records } from './account-records.ts';
import { RateLimiter } from './limiter.ts';
import { checkValue, settingRequired, valuesSizeProblem, type DeclaredSetting, type DeclaredSettings } from '@tilee/rules/project-settings';
import { packageKey, packageLock } from '@tilee/rules/project-request';
import type { Language, ProjectSettingHow, ProjectSettingProposal, ProjectSettingView, ProjectSettingsResponse } from './shared/types.ts';
import { PROJECT, type PackagesProject } from './projects.ts';
import { projectTitle } from './shared/names.ts';
import type { DirectTrigger, TriggerHub } from './triggers.ts';

/** What the runner is sent of one project: the values the person set, by name. */
export interface ProjectValues {
  name: string;
  values: Record<string, string>;
}

/** What a setting was set to: by the person, or back to its default by an update (`value` null, `package` the version that did). */
interface SetValue {
  value: string | null;
  /** The setting's entry as it was declared then. */
  declared: DeclaredSetting;
  how: ProjectSettingHow;
  at: string;
  package?: string;
}

/** A value that a run proposed for a setting. */
interface Proposal {
  id: string;
  value: string;
  by: 'builder' | 'assistant';
  run: string;
  at: string;
}

/** What is kept of one project's settings, each by its setting's name. */
interface ProjectSettings {
  project: string;
  /** When the person saved them first. */
  savedAt: string | null;
  values: Record<string, SetValue>;
  /** One per setting at most. */
  proposals: Record<string, Proposal>;
}

export const PROJECT_SETTINGS: Kind<ProjectSettings> = { name: 'project-settings', id: ({ project }) => project };

/** The version of the list the runner is sent: a single record, which an account has once it had a value. */
const VALUES_VERSION: Kind<{ version: number }> = { name: 'project-settings-version', id: () => '' };

/** Proposals a workspace's runs may make in an hour, all projects together. */
const PROPOSALS_PER_HOUR = 20;

type Refused = { ok: false; status: 400 | 403 | 404 | 409 | 429; code: string; message: string; fields?: Record<string, string> };

const isAccountType = (s: DeclaredSetting) => s.type === 'time_zone' || s.type === 'language';

/** A refusal of the rules as the sentence under a field: capital first, a full stop. */
const sentence = (problem: string) => `${problem.charAt(0).toUpperCase()}${problem.slice(1)}${/[.!?]$/.test(problem) ? '' : '.'}`;

/** The main package and its version, as the lock names them: `loanshelf 1.4.0`. */
function packageWords({ package: name, lock }: PackagesProject): string {
  const read = packageLock(lock);
  const main = 'error' in read ? undefined : read.packages.find((p) => packageKey(p.name) === packageKey(name));
  return main ? `${name} ${main.version}` : name;
}

const settingsOf = (own: Records, project: string): ProjectSettings => own.get(PROJECT_SETTINGS, project) ?? { project, savedAt: null, values: {}, proposals: {} };

const without = <T>(all: Record<string, T>, names: Iterable<string>): Record<string, T> => {
  const gone = new Set(names);
  return Object.fromEntries(Object.entries(all).filter(([name]) => !gone.has(name)));
};

/** Two entries say the same. */
const sameEntry = (a: DeclaredSetting, b: DeclaredSetting): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A proposed value as the setting `entry` takes it now; null when it does not, or when nobody may propose one for it. */
function proposable(entry: DeclaredSetting | undefined, value: string): string | null {
  if (!entry || isAccountType(entry) || entry.consent === 'health') return null;
  const checked = checkValue(entry, value);
  return 'problem' in checked ? null : checked.value;
}

/** How many values the person set, of all projects. */
export const setValues = (own: Records): number => own.all(PROJECT_SETTINGS).reduce((n, { values }) => n + Object.values(values).filter((v) => v.value !== null).length, 0);

export class ProjectSettingsHub {
  readonly #triggers: TriggerHub;
  readonly #account: (user: string) => { timeZone: string; language: Language };
  readonly #now: () => number;
  /** The proposals made in the last hour, per workspace. */
  readonly #proposed: RateLimiter;

  constructor(options: { triggers: TriggerHub; account: (user: string) => { timeZone: string; language: Language }; now?: () => number }) {
    this.#triggers = options.triggers;
    this.#account = options.account;
    this.#now = options.now ?? Date.now;
    this.#proposed = new RateLimiter(PROPOSALS_PER_HOUR, 60 * 60_000, () => this.#now(), 10_000, 'forget');
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  // ---------------------------------------------------------------- the page

  /** What the page shows of a project's settings; null when there is no such project. */
  view(own: Records, name: string): ProjectSettingsResponse | null {
    const project = own.get(PROJECT, name);
    if (!project) return null;
    const account = this.#account(own.account);
    const kept = settingsOf(own, name);
    const base = { project: name, package: project.source === 'packages' ? packageWords(project) : null, settings: [], missing: [], proposals: [], savedAt: kept.savedAt, account };
    if (project.source !== 'packages') return { ...base, state: 'repository', problem: null };
    const { contract } = project;
    if (!contract) return { ...base, state: 'not_read', problem: null };
    const problem = contract.problem ?? contract.settingsProblem;
    if (problem) return { ...base, state: 'refused', problem };
    if (!contract.settings) return { ...base, state: 'none', problem: null };
    const settings = contract.settings.optional.map((entry) => settingView(entry, kept.values[entry.env], account));
    // The waiting proposals, in the order the package lists the settings.
    const proposals = contract.settings.optional.flatMap((entry, i): ProjectSettingProposal[] => {
      const proposal = kept.proposals[entry.env];
      return proposal ? [{ ...proposal, project: name, projectTitle: projectTitle(name, project.package), setting: entry, current: settings[i]!.value }] : [];
    });
    return { ...base, state: 'declared', problem: null, settings, missing: settings.filter((s) => s.from === null).map((s) => s.env), proposals };
  }

  /** The proposals that wait, of every project, the newest first (the bell shows them, notices.ts). */
  proposals(own: Records): ProjectSettingProposal[] {
    return own
      .all(PROJECT)
      .flatMap(({ name }) => this.view(own, name)!.proposals)
      .sort((a, b) => b.at.localeCompare(a.at));
  }

  /** The declared list of a project of packages whose contract was read, or why there is none to set. */
  #declaredFor(own: Records, name: string): { declared: DeclaredSettings } | Refused {
    const project = own.get(PROJECT, name);
    if (!project) return { ok: false, status: 404, code: 'not_found', message: 'There is no such project.' };
    if (project.source !== 'packages') return { ok: false, status: 409, code: 'no_settings', message: 'A repository has no settings here: only a project of packages has its contract read.' };
    if (!project.contract) return { ok: false, status: 409, code: 'not_read', message: "The workspace reads this project's settings after it is installed; try again in a moment." };
    if (!project.contract.settings) return { ok: false, status: 409, code: 'no_settings', message: 'This project has no settings.' };
    return { declared: project.contract.settings };
  }

  /** Why `values` in the place of what is kept would be too much: all together, the person's or else the default, as the programs would get them. */
  #tooMuch(declared: DeclaredSettings, values: Record<string, SetValue>, change: ReadonlyMap<string, string | null>): string | null {
    const effective: Record<string, string> = {};
    for (const entry of declared.optional) {
      if (isAccountType(entry)) continue;
      const value = (change.has(entry.env) ? change.get(entry.env) : values[entry.env]?.value) ?? entry.default;
      if (value) effective[entry.env] = value;
    }
    return valuesSizeProblem(effective);
  }

  // ---------------------------------------------------------------- proposals

  /**
   * A run proposes a value for one setting (the caller has made sure it is a builder's or an
   * assistant's run in a chat). Each refusal is a sentence the agent can act on.
   */
  propose(own: Records, project: string, name: string, raw: string, by: 'builder' | 'assistant', run: string): { ok: true; id: string; replaced: boolean; value: string; label: string } | Refused {
    const found = this.#declaredFor(own, project);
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
    const { value } = checked;
    const kept = settingsOf(own, project);
    const now = kept.values[name]?.value ?? entry.default ?? '';
    if (value === now) return { ok: false, status: 409, code: 'same_value', message: `${name} is ${now === '' ? 'not set' : `"${now}"`} already: nothing to propose.` };
    const size = this.#tooMuch(declared, kept.values, new Map([[name, value]]));
    if (size) return { ok: false, status: 400, code: 'invalid_value', message: `Nothing was proposed: ${size}.` };
    if (!this.#proposed.take(own.account)) {
      return { ok: false, status: 429, code: 'too_many_proposals', message: `This workspace proposed ${PROPOSALS_PER_HOUR} values in the last hour, the most it may; nothing was proposed. Tell the person what to set in Settings, Projects instead.` };
    }
    const id = randomUUID();
    own.put(PROJECT_SETTINGS, { ...kept, proposals: { ...kept.proposals, [name]: { id, value, by, run, at: this.#iso() } } });
    return { ok: true, id, replaced: name in kept.proposals, value, label: entry.label?.en ?? name };
  }

  /**
   * The person sets what a proposal says, with one press: checked again against the entry of now and
   * the bounds of the project, kept as their own act with who suggested it. Does not count as saving
   * the form (`savedAt`): the person saw one value, not the others.
   */
  setProposal(own: Records, project: string, id: string): { ok: true; view: ProjectSettingsResponse } | Refused {
    const kept = settingsOf(own, project);
    const [name, proposal] = Object.entries(kept.proposals).find(([, p]) => p.id === id) ?? [];
    if (name === undefined || !proposal) return { ok: false, status: 404, code: 'proposal_gone', message: 'This suggestion waits no longer: it was set, put away or replaced.' };
    const found = this.#declaredFor(own, project);
    if ('ok' in found) return found;
    const entry = found.declared.optional.find((s) => s.env === name);
    const value = proposable(entry, proposal.value);
    const proposals = without(kept.proposals, [name]);
    if (!entry || value === null) {
      own.put(PROJECT_SETTINGS, { ...kept, proposals });
      return { ok: false, status: 409, code: 'proposal_unfit', message: 'This suggestion no longer fits the setting, as the package declares it now: nothing was set.' };
    }
    const size = this.#tooMuch(found.declared, kept.values, new Map([[name, value]]));
    if (size) return { ok: false, status: 400, code: 'invalid_settings', message: `Nothing was set: ${size}.` };
    const set: SetValue = { value, declared: entry, how: `proposal:${proposal.by}`, at: this.#iso() };
    own.put(PROJECT_SETTINGS, { ...kept, values: { ...kept.values, [name]: set }, proposals });
    if ((kept.values[name]?.value ?? null) !== value) this.#listChanged(own);
    return { ok: true, view: this.view(own, project)! };
  }

  /** "Not now": the proposal goes; false when there is none such. */
  dropProposal(own: Records, project: string, id: string): boolean {
    const kept = settingsOf(own, project);
    const name = Object.keys(kept.proposals).find((n) => kept.proposals[n]!.id === id);
    if (name === undefined) return false;
    own.put(PROJECT_SETTINGS, { ...kept, proposals: without(kept.proposals, [name]) });
    return true;
  }

  /**
   * The person's values: each one checked against its entry, all together against the bounds of a
   * project; all are kept, or none. `null` sends a setting back to its default.
   */
  save(own: Records, project: string, values: Readonly<Record<string, unknown>>): { ok: true; view: ProjectSettingsResponse } | Refused {
    const found = this.#declaredFor(own, project);
    if ('ok' in found) return found;
    const { declared } = found;
    const fields: Record<string, string> = {};
    /** What each setting is to be; null for its default. */
    const change = new Map<string, string | null>();
    for (const [name, raw] of Object.entries(values)) {
      const entry = declared.optional.find((s) => s.env === name);
      if (!entry) {
        fields[name] = 'Is not a setting of this project.';
        continue;
      }
      if (raw === null && !isAccountType(entry)) {
        change.set(name, null);
        continue;
      }
      // A choices' list as the page sends it, as checkValue takes it.
      const checked = checkValue(entry, Array.isArray(raw) ? raw.join(',') : raw);
      if ('problem' in checked) fields[name] = sentence(checked.problem);
      else change.set(name, checked.value);
    }
    if (Object.keys(fields).length > 0) {
      return { ok: false, status: 400, code: 'invalid_settings', message: 'Nothing was saved: a value does not fit its setting.', fields };
    }
    const kept = settingsOf(own, project);
    const size = this.#tooMuch(declared, kept.values, change);
    if (size) return { ok: false, status: 400, code: 'invalid_settings', message: `Nothing was saved: ${size}.`, fields: {} };
    const now = this.#iso();
    const set = without(kept.values, [...change].flatMap(([name, value]) => (value === null ? [name] : [])));
    for (const [name, value] of change) {
      if (value === null) continue;
      const entry = declared.optional.find((s) => s.env === name)!;
      const before = kept.values[name];
      if (before?.value === value && before.how === 'person' && sameEntry(before.declared, entry)) continue;
      set[name] = { value, declared: entry, how: 'person', at: now };
    }
    // What the person set stands; a proposal for it waits no longer.
    own.put(PROJECT_SETTINGS, { project, savedAt: kept.savedAt ?? now, values: set, proposals: without(kept.proposals, change.keys()) });
    if ([...change].some(([name, value]) => (kept.values[name]?.value ?? null) !== value)) this.#listChanged(own);
    return { ok: true, view: this.view(own, project)! };
  }

  // ---------------------------------------------------------------- the events

  /**
   * The values follow what the runner read of the record's version of the package: a setting still
   * declared keeps its value when it still fits, else it goes back to its default and says which
   * update did it; one no longer declared goes, and with it a proposal for it; a consent switch
   * whose entry is new or changed starts off. A contract that was not read, or that the rules refuse,
   * whole or in its settings, changes nothing of what the person set. The runner is sent the list when
   * it changed.
   */
  follow(own: Records, project: PackagesProject): void {
    const kept = own.get(PROJECT_SETTINGS, project.name);
    const { contract } = project;
    if (!kept || !contract || contract.problem || contract.settingsProblem) return;
    const declared = contract.settings?.optional ?? [];
    const values: Record<string, SetValue> = {};
    for (const [name, set] of Object.entries(kept.values)) {
      const entry = declared.find((s) => s.env === name);
      if (!entry || isAccountType(entry)) continue;
      // One that says an update sent it back stays as that line, with the entry of now.
      if (set.value === null) {
        values[name] = { ...set, declared: entry };
        continue;
      }
      // The person turned a consent switch on for the entry they were shown; another entry starts off.
      const fits = entry.consent === 'health' && !sameEntry(set.declared, entry) ? null : checkValue(entry, set.value);
      values[name] = !fits || 'problem' in fits ? { value: null, declared: entry, how: 'reset', at: this.#iso(), package: packageWords(project) } : { ...set, value: fits.value, declared: entry };
    }
    // A proposal waits only for a setting that is declared, with a value that fits it.
    const proposals = Object.fromEntries(Object.entries(kept.proposals).filter(([name, { value }]) => proposable(declared.find((s) => s.env === name), value) !== null));
    own.put(PROJECT_SETTINGS, { ...kept, values, proposals });
    if (Object.entries(kept.values).some(([name, { value }]) => value !== (values[name]?.value ?? null))) this.#listChanged(own);
  }

  /** What is kept of a project's settings goes with it. */
  removed(own: Records, project: string): void {
    const kept = own.get(PROJECT_SETTINGS, project);
    if (!kept) return;
    own.delete(PROJECT_SETTINGS, project);
    if (Object.values(kept.values).some(({ value }) => value !== null)) this.#listChanged(own);
  }

  // ---------------------------------------------------------------- the runner

  /** What the runner is sent: the values the person set, project by project, with the list's version. */
  list(own: Records): { version: number; projects: ProjectValues[] } {
    const projects = own
      .all(PROJECT_SETTINGS)
      .map(({ project, values }) => ({ name: project, values: Object.fromEntries(Object.entries(values).flatMap(([name, { value }]) => (value === null ? [] : [[name, value]]))) }))
      .filter(({ values }) => Object.keys(values).length > 0)
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    return { version: own.get(VALUES_VERSION, '')?.version ?? 0, projects };
  }

  /** The list is another one: a new version, which goes to the runner, the empty list too (one that is not connected gets it at its next connection). */
  #listChanged(own: Records): void {
    own.put(VALUES_VERSION, { version: (own.get(VALUES_VERSION, '')?.version ?? 0) + 1 });
    this.#sendList(own);
  }

  #sendList(own: Records): void {
    this.#triggers.push(own.account, { type: 'project-settings', id: randomUUID(), ...this.list(own) });
  }

  /**
   * At a connection of the runner: the list, for every account that ever had one or has a project of
   * packages (a runner whose copy is older than a restored hub's is put right by it).
   */
  connected(own: Records): void {
    if (own.get(VALUES_VERSION, '') || own.all(PROJECT).some(({ source }) => source === 'packages')) this.#sendList(own);
  }
}

/** One setting as the page shows it: its entry, and what programs get for it and from where. */
function settingView(entry: DeclaredSetting, set: SetValue | undefined, account: { timeZone: string; language: Language }): ProjectSettingView {
  const required = settingRequired(entry);
  if (entry.type === 'time_zone') return { ...entry, required, value: account.timeZone, from: 'account', change: null };
  if (entry.type === 'language') return { ...entry, required, value: account.language, from: 'account', change: null };
  if (set && set.value !== null) return { ...entry, required, value: set.value, from: 'person', change: { how: set.how, at: set.at } };
  const change = set ? { how: set.how, at: set.at, ...(set.package ? { package: set.package } : {}) } : null;
  if (entry.default !== undefined) return { ...entry, required, value: entry.default, from: 'default', change };
  return { ...entry, required, value: '', from: null, change };
}
