// Names, paths and limits of a workspace's widgets; a snapshot's are rules/snapshot.ts.

import { playbookOf } from '@tilee/rules/snapshot';

// A widget's name and how many a board may have: the board's rules, under the runner's names.
import { BOARD_MAX_WIDGETS as MAX_WIDGETS, WIDGET_NAME_PATTERN as WIDGET_NAME } from '@tilee/rules/board-rules';
export { MAX_WIDGETS, WIDGET_NAME };

export const MAX_HISTORY = 200;

/** An id the hub gives: a trigger's, a run's, a conversation's, a job's, an upload's. */
export const HUB_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** The widget a path belongs to (its playbook's too), or null for board.json and theme.json. */
export function widgetOf(path: string): string | null {
  const parts = path.split('/');
  if (parts[0] === 'widgets' && parts.length === 3) return parts[1] ?? null;
  return playbookOf(path);
}
