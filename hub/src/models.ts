// The model and thinking level per kind of run: what the user chose, the
// defaults, and the choices the settings offer. The lists below follow the runner's adapters
// (runner/src/agents/), which confirmed each CLI's flags against its `--help`; correct them here.

import type { Kind, Records } from './account-records.ts';
import { isModelName, modelNameProblem, modelNameText } from '@tilee/rules/model-names';
import {
  AGENT_LABELS,
  AGENT_NAMES,
  INTERNET_SITES_MAX,
  isAgentName,
  isInternetLevel,
  RUN_KINDS,
  type AgentName,
  type AgentRunSettings,
  type InternetKind,
  type InternetLevel,
  type InternetSettings,
  type ModelChoices,
  type RunKind,
  type RunSetting,
} from './shared/types.ts';

/**
 * Whether a name is one `agent` takes. The rule is shared with the runner (rules/model-names.ts).
 */
export { isModelName } from '@tilee/rules/model-names';

/** Suggestions for the model, and the thinking levels each CLI documents, lowest first. */
const MODEL_CHOICES: Record<AgentName, ModelChoices> = {
  claude: { models: ['opus', 'sonnet', 'haiku', 'fable'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  codex: { models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  // Grok Build's thinking levels as its configuration reference names them; a model takes only those
  // its own menu lists, and the CLI says so and ignores another.
  grok: { models: [], efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
  antigravity: { models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  // `auto` lets Copilot choose; the catalog that `copilot help config` lists at 1.0.116.
  copilot: {
    models: [
      'auto', 'claude-sonnet-5.5', 'claude-sonnet-5', 'claude-fable-5.2', 'claude-fable-5.1', 'claude-fable-5', 'claude-opus-5.5',
      'claude-opus-4.8', 'claude-opus-4.8-fast', 'claude-sonnet-4.6', 'claude-haiku-5.5', 'claude-haiku-4.5', 'gpt-6.2-sol',
      'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-luna',
      'gpt-5.3-codex', 'mai-code-2', 'mai-code-2-flash', 'mai-code-1.1-flash', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon',
      'gemini-4-argon', 'gemini-3.8-flash', 'grok-4.7', 'grok-4.6', 'kimi-k3',
    ],
    efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  },
  // OpenCode uses `provider/model` IDs and `--variant` thinking levels.
  opencode: { models: [], efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
};

/**
 * The choices for `agent` in a workspace: the models its CLI listed for the account there first
 * (the agents report, checked by cleanAgentState), then the suggestions above, each once.
 */
export function choicesFor(agent: AgentName, listed: readonly string[]): ModelChoices {
  const base = MODEL_CHOICES[agent];
  return { models: [...new Set([...listed, ...base.models])], efforts: base.efforts };
}

/** choicesFor for every agent, from a workspace's agents report. */
export function allChoices(report: Partial<Record<AgentName, { models: readonly string[] }>>): Record<AgentName, ModelChoices> {
  return Object.fromEntries(AGENT_NAMES.map((agent) => [agent, choicesFor(agent, report[agent]?.models ?? [])])) as Record<AgentName, ModelChoices>;
}

const NONE: RunSetting = { model: null, effort: null };
const noSettings = (): AgentRunSettings => ({ builder: { ...NONE }, assistant: { ...NONE }, routine: { ...NONE } });

/**
 * Used until the user chooses otherwise. Claude Code never uses the account's largest model unless
 * the user picks it; every other agent uses its CLI's own default. The thinking level is the CLI's own.
 */
export const MODEL_DEFAULTS: Record<AgentName, AgentRunSettings> = {
  claude: { builder: { model: 'opus', effort: null }, assistant: { model: 'opus', effort: null }, routine: { model: 'haiku', effort: null } },
  codex: noSettings(),
  grok: noSettings(),
  antigravity: noSettings(),
  copilot: noSettings(),
  opencode: noSettings(),
};

/** The levels used until the user chooses: search for the assistant, none for routines. */
export const INTERNET_DEFAULTS: Record<InternetKind, InternetLevel> = { assistant: 'search', routine: 'off' };

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/**
 * A site in the list: a host name in lower case, of at least two labels whose
 * last one is not all digits (so no address literal), or `*.` and such a name for the host and its
 * subdomains. No scheme, path, port, user or brackets; at most 253 characters.
 */
const SITE_PATTERN = new RegExp(`^(?:\\*\\.)?(?:${LABEL}\\.)+(?=[a-z0-9-]*[a-z])${LABEL}$`);

type SiteCheck = { ok: true; site: string } | { ok: false; message: string };

/** One site as the page sends it: checked strictly, never tidied, so that what is stored is what was asked. */
function checkSite(raw: unknown): SiteCheck {
  if (typeof raw !== 'string') return { ok: false, message: 'a site is a host name such as "example.org", or "*.example.org" for it and its subdomains' };
  const shown = JSON.stringify(raw.slice(0, 80));
  if (raw.length === 0 || raw.length > 253) return { ok: false, message: `${shown} is not a host name: 1 to 253 characters` };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || raw.includes('/')) return { ok: false, message: `${shown} is an address; give only its host name, such as "example.org"` };
  if (/[:[\]@]/.test(raw)) return { ok: false, message: `${shown} has a port, a user or an address in brackets; give only the host name` };
  if (raw !== raw.toLowerCase()) return { ok: false, message: `${shown} must be in lower case` };
  if (/^[\d.]+$/.test(raw)) return { ok: false, message: `${shown} is an IP address; give the site's host name` };
  if (!SITE_PATTERN.test(raw)) {
    return { ok: false, message: `${shown} is not a host name: letters, digits and hyphens in parts of at most 63, at least two parts, and "*." only at the start` };
  }
  return { ok: true, site: raw };
}

type InternetCheck = { ok: true; patch: Partial<InternetSettings> } | { ok: false; code: 'invalid_internet' | 'invalid_site'; message: string };

/** `internet` of PUT /api/agents/models: any of the levels and the whole list of sites. */
export function checkInternet(raw: unknown): InternetCheck {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, code: 'invalid_internet', message: 'internet is { "assistant", "routine", "sites" }' };
  }
  const value = raw as Record<string, unknown>;
  const extra = Object.keys(value).find((key) => !['assistant', 'routine', 'sites'].includes(key));
  if (extra !== undefined) return { ok: false, code: 'invalid_internet', message: `internet.${extra.slice(0, 40)} is not a setting: assistant, routine or sites` };
  const patch: Partial<InternetSettings> = {};
  for (const kind of ['assistant', 'routine'] as const) {
    if (value[kind] === undefined) continue;
    if (!isInternetLevel(value[kind])) return { ok: false, code: 'invalid_internet', message: `internet.${kind} is "off", "search", "sites" or "open"` };
    patch[kind] = value[kind];
  }
  if (value.sites !== undefined) {
    if (!Array.isArray(value.sites)) return { ok: false, code: 'invalid_site', message: 'internet.sites is a list of host names' };
    if (value.sites.length > INTERNET_SITES_MAX) return { ok: false, code: 'invalid_site', message: `at most ${INTERNET_SITES_MAX} sites` };
    const sites: string[] = [];
    for (const raw of value.sites) {
      const check = checkSite(raw);
      if (!check.ok) return { ok: false, code: 'invalid_site', message: check.message };
      if (!sites.includes(check.site)) sites.push(check.site);
    }
    patch.sites = sites;
  }
  return { ok: true, patch };
}

/** What a run is started with: its level, and the sites when it is `sites`. */
interface RunInternetSetting {
  internet: InternetLevel;
  sites?: string[];
}

export const RUN_SETTINGS: Kind<{ agent: AgentName; settings: AgentRunSettings }> = { name: 'agent-settings', id: ({ agent }) => agent };
export const INTERNET: Kind<InternetSettings> = { name: 'internet', id: () => '' };

/** What the person chose for every agent, with null where they chose nothing. */
export function runSettings(own: Records): Record<AgentName, AgentRunSettings> {
  const all = {} as Record<AgentName, AgentRunSettings>;
  for (const agent of AGENT_NAMES) {
    all[agent] = own.get(RUN_SETTINGS, agent)?.settings ?? noSettings();
  }
  return all;
}

/** Replaces the settings of the kinds given; the caller has checked them. */
export function setRunSettings(own: Records, agent: AgentName, kinds: Partial<Record<RunKind, RunSetting>>): void {
  own.put(RUN_SETTINGS, { agent, settings: { ...runSettings(own)[agent], ...kinds } });
}

/** The person's levels of internet and sites, the defaults where nothing was chosen. */
export const internetSettings = (own: Records): InternetSettings => own.get(INTERNET, '') ?? { ...INTERNET_DEFAULTS, sites: [] };

/** Changes the levels and the list given; the caller has checked them. */
export function setInternet(own: Records, patch: Partial<InternetSettings>): InternetSettings {
  const next = { ...internetSettings(own), ...patch };
  own.put(INTERNET, next);
  return next;
}

/**
 * The one place that decides how much internet a run has: a routine's own
 * level, which its user allowed with the rest of it, else the user's level for that kind of run;
 * the sites only with `sites`. A builder run has no level: it always has the internet.
 */
export function internetForRun(own: Records, kind: InternetKind, routineLevel: InternetLevel | null = null): RunInternetSetting {
  const settings = internetSettings(own);
  const internet = kind === 'routine' && routineLevel !== null ? routineLevel : settings[kind];
  return internet === 'sites' ? { internet, sites: [...settings.sites] } : { internet };
}

/** What a run of this kind is started with: the person's choice, else the default. */
export function settingForRun(own: Records, agent: string, kind: RunKind): RunSetting {
  if (!isAgentName(agent)) return { ...NONE };
  const chosen = runSettings(own)[agent][kind];
  const fallback = MODEL_DEFAULTS[agent][kind];
  return { model: chosen.model ?? fallback.model, effort: chosen.effort ?? fallback.effort };
}

type SettingCheck = { ok: true; setting: RunSetting } | { ok: false; code: 'invalid_model' | 'invalid_effort'; message: string };

/** One kind's setting as the page or a command sends it. */
export function checkSetting(agent: AgentName, kind: RunKind, raw: unknown): SettingCheck {
  if (raw === null) return { ok: true, setting: { ...NONE } };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'invalid_model', message: `${kind} is { "model", "effort" } or null` };
  }
  const { model = null, effort = null } = raw as { model?: unknown; effort?: unknown };
  if (model !== null) {
    const problem = typeof model === 'string' ? modelNameProblem(agent, model) : 'form';
    if (problem) return { ok: false, code: 'invalid_model', message: `${kind}.model is not a model name for ${AGENT_LABELS[agent]}: ${modelNameText(agent, problem)}` };
  }
  const efforts = MODEL_CHOICES[agent].efforts;
  if (effort !== null && (typeof effort !== 'string' || !efforts.includes(effort))) {
    return {
      ok: false,
      code: 'invalid_effort',
      message: efforts.length > 0 ? `${kind}.effort is one of ${efforts.join(', ')}, or null` : `${kind}.effort must be null: this agent has no thinking level`,
    };
  }
  return { ok: true, setting: { model: model as string | null, effort: effort as string | null } };
}
