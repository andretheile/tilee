// Names, paths and limits of a workspace's widgets and snapshots.

// A widget's name and how many a board may have: the board's rules, under the runner's names.
import { BOARD_MAX_WIDGETS as MAX_WIDGETS, WIDGET_NAME_PATTERN as WIDGET_NAME } from '@tilee/rules/board-rules';
export { MAX_WIDGETS, WIDGET_NAME };

/** 1 MB per file: 1,048,576 bytes. */
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
export const MAX_HISTORY = 200;

/** The files a widget contributes to a snapshot, in upload order. */
export const WIDGET_FILES = ['widget.json', 'index.html'] as const;
export const TOP_FILES = ['board.json', 'theme.json'] as const;

/** Allowed snapshot paths are exactly board.json, theme.json, widgets/<name>/index.html and widgets/<name>/widget.json. */
export function isAllowedPath(path: string): boolean {
  if ((TOP_FILES as readonly string[]).includes(path)) return true;
  const parts = path.split('/');
  return (
    parts.length === 3 &&
    parts[0] === 'widgets' &&
    WIDGET_NAME.test(parts[1] ?? '') &&
    (WIDGET_FILES as readonly string[]).includes(parts[2] ?? '')
  );
}

/**
 * A tile's playbook, `playbooks/<name>.md`: the draft snapshot carries it, so that the owner can read
 * what their assistant follows; a published snapshot never does.
 */
export function playbookOf(path: string): string | null {
  const match = /^playbooks\/([^/]+)\.md$/.exec(path);
  return match && WIDGET_NAME.test(match[1]!) ? match[1]! : null;
}

/** The widget a path belongs to (its playbook's too), or null for board.json and theme.json. */
export function widgetOf(path: string): string | null {
  const parts = path.split('/');
  if (parts[0] === 'widgets' && parts.length === 3) return parts[1] ?? null;
  return playbookOf(path);
}
