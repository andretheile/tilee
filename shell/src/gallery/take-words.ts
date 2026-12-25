// How a take or an update went, in the page's language.

import { errorSentence, notWoken, offlineSentence } from '../error-sentence.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { HubError } from '../request.ts';
import type { TakenTile, TileUpdateScript } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import type { TriggerOutcome } from '../shared/index.ts';

/** Why it did not start or did not happen, by the hub's code; `own`: what the take, or the update, says of its own codes. */
function refusal(error: unknown, own: Readonly<Record<string, () => string>>): string {
  if (notWoken(error) || !(error instanceof HubError)) return errorSentence(error);
  if (error.status === 429) return t('You took many tiles in the last hour, the most there may be. Try again later.');
  switch (error.code) {
    case 'workspace_offline':
      return offlineSentence(error);
    case 'take_pending':
      return t('Another tile is being added to your board right now. Try again once it is there.');
    case 'project_in_the_way':
      return t('You have a project of the same name already, or a request for one waits. Remove or change it in {place}, then take the tile again.', { place: settingsPlace('projects') });
    case 'not_protected':
      return t('This tile runs a project, and this server needs an update for that. Ask your administrator.');
    default:
      return own[error.code]?.() ?? errorSentence(error);
  }
}

export const takeErrorText = (error: unknown): string =>
  refusal(error, {
    unknown_entry: () => t('This is no longer in the gallery.'),
    changed: () => t('This changed since you looked at it. Look at it again, then take it.'),
    too_many_projects: () => t('There is no free place for this tile’s project. Remove a project in {place}, then take the tile again.', { place: settingsPlace('projects') }),
  });

export const updateErrorText = (error: unknown): string =>
  refusal(error, {
    no_source: () => t('This tile has no record of where it was taken from, so it cannot be updated.'),
    nothing_newer: () => t('This tile has the newest version already.'),
    source_gone: () => t('What this tile was taken from is no longer in the gallery.'),
    needs_workspace: () => t('Updating a tile needs an AI of your own; this board has none.'),
  });

/** How it ended, when it did not happen: the runner's sentence, or the page's. */
export function outcomeText(outcome: TriggerOutcome): string {
  return outcome.message ? saidText(outcome.message, outcome.messageSaid) : t('There was no answer. Try again in a moment.');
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
      return t('It gets a refresh script: {file}', { file });
    case 'refresh:changed':
      return t('Its refresh script changes: {file}', { file });
    case 'refresh:removed':
      return t('Its refresh script goes: {file}', { file });
    case 'connect:added':
      return t('It gets a connect script: {file}', { file });
    case 'connect:changed':
      return t('Its connect script changes: {file}', { file });
    case 'connect:removed':
      return t('Its connect script goes: {file}', { file });
    case 'job:added':
      return t('It gets a job script: {file}', { file });
    case 'job:changed':
      return t('Its job script changes: {file}', { file });
    default:
      return t('Its job script goes: {file}', { file });
  }
}
