// The scripts of the person's own, without an AI (a widget.json of kind "script"). They are in the workspace only: the page
// asks for one when its form opens, and sends it when it is saved (crates/workbench).

import { t } from '../i18n/index.ts';
import { RefusedError } from '../request.ts';
import { ask, outcomeOf, type OwnScript, type ShownScript, type Trigger } from '../server/index.ts';

/** The name of the tile, once the workspace wrote its script. */
async function written({ trigger }: Trigger): Promise<string> {
  const outcome = await outcomeOf(trigger);
  if (outcome?.ok && outcome.widget) return outcome.widget;
  const message = outcome ? outcome.message : t('There was no answer. Copy what you wrote, and look at the board: the script may be there in a moment.');
  throw new RefusedError(message || t('The script could not be saved.'), message ? (outcome?.messageSaid ?? null) : null);
}

/** Puts a script on the board, as a tile of its own. */
export const addScript = async (script: OwnScript): Promise<string> => written(await ask('POST /api/scripts', { body: { script } }));

/** The script of a tile as it is in the workspace now, to change it. */
export const readScript = (tile: string): Promise<ShownScript> => ask('GET /api/scripts/{tile}', { tile });

/** `script` in place of the one that came with `base`; refused when that changed meanwhile. */
export const changeScript = async (tile: string, script: OwnScript, base: string): Promise<string> => written(await ask('PUT /api/scripts/{tile}', { tile, body: { script, base } }));
