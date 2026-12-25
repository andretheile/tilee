// What a snapshot of a board may hold: the files a workspace's runner uploads of its working folder
// (the draft) and of its latest commit (published), and the hub takes. The runner chooses the files
// by these rules (runner/src/snapshot.ts), the hub checks an upload by them again
// (crates/boards), and the stand-in hubs of the tests take what the hub takes.

import { lookOf, WIDGET_NAME_PATTERN } from './board-rules.ts';

/** 1 MB a file: 1,048,576 bytes. */
export const SNAPSHOT_MAX_FILE_BYTES = 1024 * 1024;
/** 8 MB a snapshot. */
export const SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;

/** The board's own files. */
export const SNAPSHOT_TOP_FILES = ['board.json', 'theme.json'] as const;
/** The files a widget contributes to a snapshot, in the order the runner uploads them. */
export const SNAPSHOT_WIDGET_FILES = ['widget.json', 'index.html'] as const;

/** So many looks of a person's own a board has at most, each a small file of values. */
export const SNAPSHOT_MAX_LOOKS = 12;
export const SNAPSHOT_MAX_LOOK_BYTES = 4 * 1024;

/** Whether `path` is one of a snapshot's files: exactly board.json, theme.json, looks/<name>.json, widgets/<name>/index.html or widgets/<name>/widget.json. */
export function isSnapshotPath(path: string): boolean {
  if ((SNAPSHOT_TOP_FILES as readonly string[]).includes(path) || lookOf(path) !== null) return true;
  const parts = path.split('/');
  return (
    parts.length === 3 &&
    parts[0] === 'widgets' &&
    WIDGET_NAME_PATTERN.test(parts[1] ?? '') &&
    (SNAPSHOT_WIDGET_FILES as readonly string[]).includes(parts[2] ?? '')
  );
}

/**
 * A tile's playbook, `playbooks/<name>.md`: its tile's name, or null for any other path. The draft
 * snapshot carries it, so that the owner can read what their assistant follows; a published
 * snapshot never does.
 */
export function playbookOf(path: string): string | null {
  const match = /^playbooks\/([^/]+)\.md$/.exec(path);
  return match && WIDGET_NAME_PATTERN.test(match[1]!) ? match[1]! : null;
}
