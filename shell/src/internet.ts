// The levels of internet in the page's words: their names, what each
// lets a run that was steered do, and what the page says of a level an agent cannot give. The
// settings and the routines both show them.

import { internetFit, isInternetLevel, type InternetLevel } from '@tilee/hub/shared';
import { language, t } from './i18n/index.ts';

// The levels of internet in the page's words. The hub's shared constants
// (INTERNET_LEVEL_NAMES, INTERNET_LEVEL_TEXT, ROUTINE_INTERNET_WANTS, internetCannotText) say the
// same in English; these say it in the page's language. Functions, so that each is read at render.

const LEVEL_NAMES: Record<InternetLevel, () => string> = {
  off: () => t('Off#internet level'),
  search: () => t('Search#internet level'),
  sites: () => t('Search and your sites'),
  open: () => t('Any page'),
};

/** Each level's short name: INTERNET_LEVEL_NAMES. */
export function levelName(level: InternetLevel): string {
  return LEVEL_NAMES[level]();
}

const LEVEL_TEXT: Record<InternetLevel, () => string> = {
  off: () => t('No web tools: a run that was steered could send nothing out.'),
  search: () => t('Web search: a run that was steered could put words into a search query, which goes to the search its vendor uses, not to an address of its choosing.'),
  sites: () => t('Web search, and pages on the sites you list: a run that was steered could send data to those sites only.'),
  open: () => t('Web search and any page: a run that was steered could send what it can read anywhere.'),
};

/** What each level lets a run that was steered do: INTERNET_LEVEL_TEXT. */
export function levelText(level: InternetLevel): string {
  return LEVEL_TEXT[level]();
}

/** The level's word in a sentence such as "will not start at “off”". */
const LEVEL_WORDS: Record<InternetLevel, () => string> = {
  off: () => t('off#internet level word'),
  search: () => t('search#internet level word'),
  sites: () => t('sites#internet level word'),
  open: () => t('open#internet level word'),
};

/** A level's word inside a sentence ("aus", "suchen"); anything that is not a level, as it is. */
export function levelWord(level: string): string {
  return isInternetLevel(level) ? LEVEL_WORDS[level]() : level;
}

/** What a routine's proposal says of its own level: ROUTINE_INTERNET_WANTS. */
export const ROUTINE_WANTS: Record<Exclude<InternetLevel, 'off'>, () => string> = {
  search: () => t('This routine wants to search the web.'),
  sites: () => t('This routine wants to open pages on your listed sites.'),
  open: () => t('This routine wants to open any page on the internet.'),
};

/** An agent that cannot give a level and gives a stricter one, by the level asked and the one given. */
const STRICTER: Partial<Record<`${InternetLevel}>${InternetLevel}`, (agent: string) => string>> = {
  'search>off': (agent) => t('{agent} cannot be kept to searching; it will have no web tools.', { agent }),
  'sites>off': (agent) => t('{agent} cannot limit pages to your sites; it will have no web tools.', { agent }),
  'sites>search': (agent) => t('{agent} cannot limit pages to your sites; it will search only.', { agent }),
  'open>off': (agent) => t('{agent} cannot open any page; it will have no web tools.', { agent }),
  'open>search': (agent) => t('{agent} cannot open any page; it will search only.', { agent }),
  'open>sites': (agent) => t('{agent} cannot open any page; it will search and open pages on your sites only.', { agent }),
};

/** An agent that gives nothing as strict as the level: its runs do not start. */
const REFUSES: Record<InternetLevel, (agent: string, choose: string) => string> = {
  off: (agent, choose) => t('{agent} cannot switch its web search off, so its runs will not start at “off”: {choose}', { agent, choose }),
  search: (agent, choose) => t('{agent} cannot be kept to searching, so its runs will not start at “search”: {choose}', { agent, choose }),
  sites: (agent, choose) => t('{agent} cannot limit pages to your sites, so its runs will not start at “sites”: {choose}', { agent, choose }),
  open: (agent, choose) => t('{agent} cannot open any page, so its runs will not start at “open”: {choose}', { agent, choose }),
};

/** A level's name inside a sentence: lowercase in English, as it is in German, where nouns keep their capital. */
export function inlineLevelName(level: InternetLevel): string {
  const name = levelName(level);
  return language() === 'en' ? name.toLowerCase() : name;
}

/** "“search”", "“search” or “open”", "“off”, “search” or “open”". */
function quotedLevels(levels: readonly InternetLevel[]): string {
  const quoted = levels.map((level) => t('“{level}”', { level: LEVEL_WORDS[level]() }));
  if (quoted.length === 1) return quoted[0]!;
  return t('{list} or {last}', { list: quoted.slice(0, -1).join(', '), last: quoted.at(-1)! });
}

/** internetCannotText, in the page's language: what an agent does with a level it cannot give. */
export function cannotText(agentLabel: string, level: InternetLevel, levels: readonly InternetLevel[] | null | undefined): string | null {
  const fit = internetFit(level, levels);
  if (!fit || fit.kind === 'gives') return null;
  if (fit.kind === 'stricter') return STRICTER[`${level}>${fit.given}`]?.(agentLabel) ?? null;
  const choose =
    fit.can.length === 0
      ? t('choose another agent.')
      : fit.can.length === 1
        ? t('choose another agent, or the level {levels}.', { levels: quotedLevels(fit.can) })
        : t('choose another agent, or one of the levels {levels}.', { levels: quotedLevels(fit.can) });
  return REFUSES[level](agentLabel, choose);
}

