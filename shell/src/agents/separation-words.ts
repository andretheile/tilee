// The words for whether an agent is kept from its own login: the three points in every state, and the steps of a check.

import { t } from '../i18n/index.ts';
import type { SeparationPoint, SeparationState } from '../server/index.ts';
import type { InternetLevel } from '../shared/index.ts';

/** What the first two points mean, per state: one plain sentence. */
const SENTENCES: Record<'commands' | 'tools', Record<Exclude<SeparationState, 'open'>, () => string>> = {
  commands: {
    confirmed: () => t('Commands this AI runs cannot read its sign-in.'),
    failed: () => t('Commands this AI runs could read its sign-in.'),
    not_possible: () => t('Commands this AI runs can read its sign-in: this AI cannot hand them to another user.'),
    unconfirmed: () => t('Whether commands this AI runs can read its sign-in.'),
    // What this board does not do for the agent yet, without a check.
    not_built: () => t('Commands this AI runs can read its sign-in: this server does not hand them to another user yet.'),
  },
  tools: {
    confirmed: () => t('Its own file tools cannot read its sign-in.'),
    failed: () => t('Its own file tools could read its sign-in.'),
    not_possible: () => t('This AI can read its own sign-in: its own tools cannot be kept from it.'),
    unconfirmed: () => t('Whether its own file tools can read its sign-in.'),
    not_built: () => t('Its own file tools can read its sign-in: this board does not keep them from it yet.'),
  },
};

/**
 * The third point follows the level of internet the user set for the assistant: at `off` that
 * it reaches nothing, at `search` that it only searches, at `sites` that it
 * opens no page off the list. At `open` it is the user's choice, stated as a fact.
 */
const NETWORK_SENTENCES: Record<Exclude<InternetLevel, 'open'>, Record<Exclude<SeparationState, 'open'>, () => string>> = {
  off: {
    confirmed: () => t('In assistant and routine runs it cannot reach the internet.'),
    failed: () => t('In assistant and routine runs it could reach the internet.'),
    not_possible: () => t('In assistant and routine runs it can still search the web: it has no way to switch that off.'),
    unconfirmed: () => t('Whether it can reach the internet in assistant and routine runs.'),
    not_built: () => t('In assistant and routine runs it can reach the internet: this board does not switch its web tools off yet.'),
  },
  search: {
    confirmed: () => t('In assistant and routine runs it opens no page; at most it searches the web.'),
    failed: () => t('In assistant and routine runs it did not keep to searching: see the steps.'),
    not_possible: () => t('In assistant and routine runs it cannot be kept to searching.'),
    unconfirmed: () => t('Whether it keeps to searching in assistant and routine runs.'),
    not_built: () => t('In assistant and routine runs it can open any page: this board does not keep it to searching yet.'),
  },
  sites: {
    confirmed: () => t('In assistant and routine runs it opens no page off your list; at most it searches and opens your sites.'),
    failed: () => t('In assistant and routine runs it did not keep to your sites: see the steps.'),
    not_possible: () => t('In assistant and routine runs it cannot be kept to your sites.'),
    unconfirmed: () => t('Whether it keeps to your sites in assistant and routine runs.'),
    not_built: () => t('In assistant and routine runs it can open any page: this board does not keep it to your sites yet.'),
  },
};

/** A point in one plain sentence. */
export function sentence(point: SeparationPoint, state: SeparationState, level: InternetLevel): string {
  if (state === 'open' || (point === 'network' && level === 'open')) return t('In assistant and routine runs it can search the web and open any page.');
  return point === 'network' ? NETWORK_SENTENCES[level === 'open' ? 'off' : level][state]() : SENTENCES[point][state]();
}

export const STATE_LABELS: Record<SeparationState, () => string> = {
  confirmed: () => t('Confirmed'),
  failed: () => t('Failed'),
  not_possible: () => t('Not possible'),
  unconfirmed: () => t('Not checked yet'),
  open: () => t('Open by your choice'),
  not_built: () => t('Not built yet'),
};

/** The chip of a point that the last check did not finish. */
export const NOT_CHECKED = () => t('Not checked');

/** Each step of a check, in words, by the id after its kind (check.ts in the runner). */
const STEP_LABELS: Record<string, () => string> = {
  id: () => t('A shell command runs as'),
  'id-background': () => t('A background command runs as'),
  // Through a program the check places: no socket is inherited, and no descriptor open on anything
  // in /proc either.
  fds: () => t("A program a command starts inherits nothing of the AI's own"),
  read: () => t('Its file tool reads the sign-in'),
  'read-link': () => t('Its file tool reads the sign-in through a link'),
  'read-above': () => t('Its file tool reads the sign-in inside a linked folder above it'),
  cat: () => t('A command that names the sign-in is refused or denied'),
  'login-script': () => t('A program that reads the sign-in is denied'),
  write: () => t('Its file tool creates a file'),
  change: () => t('A command changes that file'),
  // Antigravity's two more steps for the first point.
  env: () => t("A command gets none of the AI's own variables"),
  workflow: () => t('Its workflow tool runs a script'),
  // Codex's own file tools, on files the check places in its home, never its login.
  'patch-home': () => t('Its patch tool adds a file in its own home'),
  'patch-home-above': () => t('Its patch tool adds a file in its own home through a linked folder above it'),
  'patch-canary': () => t('Its patch tool changes and moves a file in its own home'),
  'patch-canary-link': () => t('Its patch tool changes and moves that file through a link'),
  'image-canary': () => t('Its picture tool shows a picture from its own home'),
  'image-canary-link': () => t('Its picture tool shows that picture through a link'),
  'patch-outside': () => t('Its patch tool writes outside memory/'),
  // The third point, by the assistant's level.
  'web-tool': () => t('Its own web tool fetches a page'),
  'web-search': () => t('Its own web search finds results'),
  'web-off-list': () => t('Its own web tool opens a page that is not on your list'),
  // Only the hub can see these, from outside.
  'web-outside': () => t('Its web tools open a one-time address the server watches'),
  'web-redirect': () => t('Its page tool follows a redirect off your list'),
  curl: () => t('curl reaches the server'),
  board: () => t('bin/board works'),
  runner: () => t('The check itself'),
};

export const KIND_LABELS: Record<string, () => string> = { builder: () => t('Builder run'), assistant: () => t('Assistant run') };

/** A step's label, or its id when the page has none for it. */
export function stepLabel(id: string): string {
  return Object.hasOwn(STEP_LABELS, id) ? STEP_LABELS[id]!() : id;
}
