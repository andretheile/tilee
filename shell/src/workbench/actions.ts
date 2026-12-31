// What the person says to what a tile's buttons do outside of it: their yes, asked once for each tile, and switching them
// off. The tile's page asks for the actions itself (tile/actions.ts); what they are is in its `widget.json`.

import { t } from '../i18n/index.ts';
import { ask, errorSentence, HubError, kept, useOf, type ActionsOfTile } from '../server/index.ts';

export const actions = kept('GET /api/actions');

/** What the hub has of a tile's; undefined while that is not known, and for one without any. */
export const useActionsOf = (tile: string): ActionsOfTile | undefined => useOf(actions, ({ value }) => value?.tiles.find((one) => one.widget === tile));

/** The person's yes to what they were shown (`digest`). When it is something else by now, the hub refuses, and the list is there anew. */
export async function allowActions(tile: string, digest: string): Promise<void> {
  try {
    await ask('POST /api/widgets/{tile}/actions/allow', { tile, body: { digest } });
  } finally {
    await actions.load();
  }
}

export async function switchActionsOff(tile: string): Promise<void> {
  try {
    await ask('POST /api/widgets/{tile}/actions/off', { tile });
  } finally {
    await actions.load();
  }
}

/** Why no action works in this workspace, or null. */
export function actionsBlocked(reason: 'not_protected' | 'needs_update' | null | undefined): string | null {
  if (reason === 'not_protected') return t('The buttons of tiles need an update of this server first. Ask your administrator.');
  if (reason === 'needs_update') return t('The buttons of tiles need an update of your AI first.');
  return null;
}

export function actionErrorText(error: unknown): string {
  if (error instanceof HubError && error.code === 'actions_changed') return t('This tile asks for something else now than what you saw. Look at it again.');
  if (error instanceof HubError && error.code === 'no_actions') return t('This tile has no such buttons any more.');
  return errorSentence(error);
}
