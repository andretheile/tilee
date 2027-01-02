// The levels of internet in the page's words: their names, what each
// lets a run that was steered do, and what the page says of a level an agent cannot give. The
// settings and the routines both show them.

import { internetFit, isInternetLevel, type InternetLevel } from '../shared/index.ts';
import { language, t } from '../i18n/index.ts';

// The levels of internet in the page's words. The hub's INTERNET_LEVEL_TEXT and
// cannotSentence say what each level lets a run do and what an agent does with a level it cannot
// give, in English; these say it in the page's language. Functions, so that each is read at
// render.

const LEVEL_NAMES: Record<InternetLevel, () => string> = {
  off: () => t('Off#internet level'),
  search: () => t('Search#internet level'),
  sites: () => t('Search and your sites'),
  open: () => t('Any page'),
};

/** Each level's short name. */
export function levelName(level: InternetLevel): string {
  return LEVEL_NAMES[level]();
}

const LEVEL_TEXT: Record<InternetLevel, () => string> = {
  off: () => t('No internet. Even if somebody tricks the AI, it can’t send anything out.'),
  search: () => t('Search only. If somebody tricks the AI, it could put words into a search. They’d only go to its provider’s search engine.'),
  sites: () => t('Search, and open the sites you list. If somebody tricks the AI, it could only send data to those sites.'),
  open: () => t('Search, and open any page. If somebody tricks the AI, it could send everything it can read anywhere.'),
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

/** What a routine's proposal says of its own level. */
export const ROUTINE_WANTS: Record<Exclude<InternetLevel, 'off'>, () => string> = {
  search: () => t('This routine wants to search the web.'),
  sites: () => t('This routine wants to open the sites you’ve listed.'),
  open: () => t('This routine wants to open any page on the internet.'),
};

/** An agent that cannot give a level and gives a stricter one, by the level asked and the one given. */
const STRICTER: Partial<Record<`${InternetLevel}>${InternetLevel}`, (agent: string) => string>> = {
  'search>off': (agent) => t('{agent} can’t do search only, so it will have no internet.', { agent }),
  'sites>off': (agent) => t('{agent} can’t stick to your sites, so it will have no internet.', { agent }),
  'sites>search': (agent) => t('{agent} can’t stick to your sites, so it will only search.', { agent }),
  'open>off': (agent) => t('{agent} can’t open just any page, so it will have no internet.', { agent }),
  'open>search': (agent) => t('{agent} can’t open just any page, so it will only search.', { agent }),
  'open>sites': (agent) => t('{agent} can’t open just any page, so it will search and open your sites only.', { agent }),
};

/** An agent that gives nothing as strict as the level: its runs do not start. */
const REFUSES: Record<InternetLevel, (agent: string, choose: string) => string> = {
  off: (agent, choose) => t('{agent} can’t switch off web search, so nothing starts at “off”: {choose}', { agent, choose }),
  search: (agent, choose) => t('{agent} can’t do search only, so nothing starts at “search”: {choose}', { agent, choose }),
  sites: (agent, choose) => t('{agent} can’t stick to your sites, so nothing starts at “sites”: {choose}', { agent, choose }),
  open: (agent, choose) => t('{agent} can’t open just any page, so nothing starts at “open”: {choose}', { agent, choose }),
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

/** What an agent does with a level it cannot give. */
export function cannotText(agentLabel: string, level: InternetLevel, levels: readonly InternetLevel[] | null | undefined): string | null {
  const fit = internetFit(level, levels);
  if (!fit || fit.kind === 'gives') return null;
  if (fit.kind === 'stricter') return STRICTER[`${level}>${fit.given}`]?.(agentLabel) ?? null;
  const choose =
    fit.can.length === 0
      ? t('choose another AI.')
      : fit.can.length === 1
        ? t('choose another AI, or the level {levels}.', { levels: quotedLevels(fit.can) })
        : t('choose another AI, or one of the levels {levels}.', { levels: quotedLevels(fit.can) });
  return REFUSES[level](agentLabel, choose);
}

