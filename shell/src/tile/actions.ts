// What the person's own tiles may do at services on the internet, as the hub has it: what each one's `widget.json` asks for,
// and what the person said to that. Only of the draft, whose files the workspace runs.

import { useEffect } from 'react';
import { askOnce, HubError, kept, useOf, type ActionsOfTile, type BoardResponse, type QueryParam } from '../server/index.ts';
import type { ActionsState } from './frame-messages.ts';

const actions = kept('GET /api/actions');

/** Has an action done. It is asked for once and never again by itself: whoever pressed waits for the answer. */
export async function runAction(tile: string, action: string, input: Record<string, QueryParam>): Promise<unknown> {
  try {
    return (await askOnce('POST /api/widgets/{tile}/actions/{action}/run', { tile, action, body: { input } })).answer;
  } catch (error) {
    // What the page knows of them is not true any more.
    if (error instanceof HubError && ['not_allowed', 'unknown_action', 'not_protected', 'needs_update'].includes(error.code)) void actions.again();
    throw error;
  }
}

function stateOf(its: ActionsOfTile | undefined, available: boolean, online: boolean): ActionsState {
  if (its && its.stand !== 'allowed') return its.stand;
  return its && available && online ? 'ready' : 'away';
}

/** The actions of a tile and how they stand, for its page; undefined where it has none that could be done. */
export function useTileActions(tile: string, board: BoardResponse) {
  const can = board.widgets[tile]?.manifest.actions?.can;
  const here = can !== undefined && board.mode === 'server' && (board.view ?? 'draft') === 'draft';
  const online = board.workspace?.online === true;
  const state = useOf(actions, ({ value }) => (here ? stateOf(value?.tiles.find((one) => one.widget === tile), value?.available === true, online) : undefined));
  useEffect(() => {
    if (here) void actions.need();
  }, [here]);
  return can && state && { state, can };
}
