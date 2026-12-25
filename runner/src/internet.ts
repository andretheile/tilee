// How much internet an assistant or routine run has. The hub's `agent-run`
// (and `agent-check`) carries `"internet": "off" | "search" | "sites" | "open"` and, at `sites`,
// `"sites": [...]`; no level, or one the runner does not know, is `off`. Each adapter lists the
// levels its CLI can really give (`internetLevels`); a level it cannot give becomes the next
// stricter one it can, and the run's start event says so. A level never ends up more open than
// asked: when not even `off` can be given, the run does not start.

import { INTERNET_LEVELS, type InternetLevel } from '@tilee/rules/agent-words';
import { plain, RUNNER_SAID, say, type RunnerCode, type Sentence } from './said.ts';
import type { Adapter } from './agents/types.ts';

export { INTERNET_LEVELS };
export type { InternetLevel };

/** What a run is asked for: a level and, at `sites`, the hosts (`*.` in front covers subdomains). */
export interface InternetAsk {
  level: InternetLevel;
  sites: string[];
}

/** What the run gets, as the start event carries it. */
export interface InternetGiven {
  asked: InternetLevel;
  given: InternetLevel;
  /** A plain sentence for the user when `given` differs from `asked`; at most 200 characters. */
  note?: string;
}

const SITES_MAX = 50;
const HOST = /^(\*\.)?(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** A host name as the hub sends it, normalized; null when it is not one. */
function siteName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  return HOST.test(host) ? host : null;
}

/**
 * The trigger's level: an unknown or missing level is `off`; `sites` keeps only valid host names
 * (at most 50). A builder run has none (null).
 */
export function internetOfTrigger(trigger: Record<string, unknown>): InternetAsk {
  const level = (INTERNET_LEVELS as readonly string[]).includes(String(trigger.internet)) ? (trigger.internet as InternetLevel) : 'off';
  const sites = level === 'sites' && Array.isArray(trigger.sites)
    ? [...new Set(trigger.sites.map(siteName).filter((s): s is string => s !== null))].slice(0, SITES_MAX)
    : [];
  return { level, sites };
}

/** Whether `host` is one of `sites`: exactly, or below a `*.` entry (the bare host included). */
export function siteAllows(sites: readonly string[], host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return sites.some((site) => (site.startsWith('*.') ? h === site.slice(2) || h.endsWith(`.${site.slice(2)}`) : h === site));
}

const rank = (level: InternetLevel) => INTERNET_LEVELS.indexOf(level);

const WHAT: Record<InternetLevel, string> = {
  off: 'has no web access',
  search: 'searches only',
  sites: 'searches and opens pages on your sites only',
  open: 'searches and opens any page',
};
const CANNOT: Record<InternetLevel, string> = {
  off: 'cannot switch its web tools off',
  search: 'cannot search without also opening pages',
  sites: 'cannot limit pages to your sites',
  open: 'cannot open pages',
};

/**
 * The level `adapter` gives for `asked`: the most open of its levels that is not more open than
 * asked. Null when it has none (not even `off`): then the run must not start.
 */
export function giveInternet(adapter: Pick<Adapter, 'label' | 'internetLevels'>, asked: InternetLevel): InternetGiven | null {
  const possible = adapter.internetLevels.filter((l) => rank(l) <= rank(asked));
  const given = possible.sort((a, b) => rank(b) - rank(a))[0];
  if (!given) return null;
  if (given === asked) return { asked, given };
  return { asked, given, note: reducedNote(adapter, asked, given).text.slice(0, 200) };
}

/**
 * The note of a run given a stricter level than asked, with its code:
 * `${label} ${CANNOT[asked]}; this run ${WHAT[given]}.`
 */
export function reducedNote(adapter: Pick<Adapter, 'label'>, asked: InternetLevel, given: InternetLevel): Sentence {
  const code = `internet.reduced.${asked}.${given}`;
  return Object.hasOwn(RUNNER_SAID, code) ? say(code as RunnerCode, { agent: adapter.label }) : plain(`${adapter.label} ${CANNOT[asked]}; this run ${WHAT[given]}.`);
}

/** The sentence for a run that cannot start because the CLI cannot keep to the level, with its code, by the level asked. */
export function impossibleSentence(adapter: Pick<Adapter, 'label' | 'internetLevels'>, asked: InternetLevel): Sentence {
  const lowest = adapter.internetLevels[0] ?? 'open';
  return say(`internet.impossible.${asked}`, { agent: adapter.label, lowest });
}
