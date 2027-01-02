// How a take or an update went, in the page's language.

import { formatNumber, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { errorSentence, HubError, notWoken, offlineSentence, type TakenTile, type TileUpdateScript, type TriggerOutcome } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';

/** Why it did not start or did not happen, by the hub's code; `own`: what the take, or the update, says of its own codes. */
function refusal(error: unknown, own: Readonly<Record<string, () => string>>): string {
  if (notWoken(error) || !(error instanceof HubError)) return errorSentence(error);
  if (error.status === 429) return t('You’ve added many tiles in the last hour. Try again later.');
  switch (error.code) {
    case 'workspace_offline':
      return offlineSentence(error);
    case 'take_pending':
      return t('Another tile is being added right now. Try again after that.');
    case 'project_in_the_way':
      return t('There’s already a project with this name. Remove or change it in {place} first.', { place: settingsPlace('projects') });
    case 'not_protected':
      return t('This tile doesn’t work here yet. An admin has to update this server first.');
    default:
      return own[error.code]?.() ?? errorSentence(error);
  }
}

export const takeErrorText = (error: unknown): string =>
  refusal(error, {
    unknown_entry: () => t('This is no longer in the gallery.'),
    changed: () => t('This has just changed. Take another look.'),
    too_many_projects: () => t('You can’t have more projects. Remove one in {place} first.', { place: settingsPlace('projects') }),
  });

export const updateErrorText = (error: unknown): string =>
  refusal(error, {
    no_source: () => t('This tile can’t be updated because its origin is unknown.'),
    nothing_newer: () => t('This tile is already up to date.'),
    source_gone: () => t('This tile’s original is no longer in the gallery.'),
    needs_workspace: () => t('You need an AI of your own to update.'),
  });

/** How it ended, when it did not happen: the runner's sentence, or the page's. */
export function outcomeText(outcome: TriggerOutcome): string {
  return outcome.message ? saidText(outcome.message, outcome.messageSaid) : t('No answer. Try again in a moment.');
}

/** "On your board: version 2", for one of the tiles taken from a card's source; with the tile's title when there are several. */
export function onBoardLine(tile: TakenTile, several: boolean): string {
  if (several) return tile.version === null ? t('On your board as “{title}”', { title: tile.title }) : t('On your board as “{title}”: version {n}', { title: tile.title, n: formatNumber(tile.version) });
  return tile.version === null ? t('On your board') : t('On your board: version {n}', { n: formatNumber(tile.version) });
}

/** One script that comes, changes or goes, in words. */
export function scriptLine({ kind, change, path: file }: TileUpdateScript): string {
  switch (`${kind}:${change}`) {
    case 'refresh:added':
      return t('New refresh script: {file}', { file });
    case 'refresh:changed':
      return t('Changed refresh script: {file}', { file });
    case 'refresh:removed':
      return t('Removed refresh script: {file}', { file });
    case 'connect:added':
      return t('New connect script: {file}', { file });
    case 'connect:changed':
      return t('Changed connect script: {file}', { file });
    case 'connect:removed':
      return t('Removed connect script: {file}', { file });
    case 'job:added':
      return t('New job script: {file}', { file });
    case 'job:changed':
      return t('Changed job script: {file}', { file });
    default:
      return t('Removed job script: {file}', { file });
  }
}
