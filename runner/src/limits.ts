// Names, paths and limits of a workspace's widgets; a snapshot's are rules/snapshot.ts.

import { playbookOf } from '@tilee/rules/snapshot';

// A widget's name and how many a board may have: the board's rules, under the runner's names.
import { BOARD_MAX_WIDGETS as MAX_WIDGETS, WIDGET_NAME_PATTERN as WIDGET_NAME } from '@tilee/rules/board-rules';
export { MAX_WIDGETS, WIDGET_NAME };

export const MAX_HISTORY = 200;

/** The widget a path belongs to (its playbook's too), or null for board.json and theme.json. */
export function widgetOf(path: string): string | null {
  const parts = path.split('/');
  if (parts[0] === 'widgets' && parts.length === 3) return parts[1] ?? null;
  return playbookOf(path);
}
