// Where a user's board comes from: the watched folder in local mode, the uploaded snapshots in
// server mode. The API and the widget server only talk to this interface.

import { hasOwnPage } from '@tilee/rules/tile-kinds';
import { problemOf, say } from './said.ts';
import type { HubConfig } from './config.ts';
import { workspaceFor } from './context.ts';
import { DEFAULT_THEME } from './shared/theme.ts';
import type { BoardView, ThemeFile } from './shared/types.ts';
import type { SnapshotStore } from './snapshots.ts';
import {
  emptySnapshot,
  loadTheme,
  loadWorkspace,
  readWidgetHtml,
  revisionOf,
  widgetExists,
  widgetRevision,
  type WorkspaceSnapshot,
} from './workspace.ts';

export interface BoardSource {
  /** The board, theme, widgets and problems. Never fails: what is missing shows up in problems. */
  load(user: string, view: BoardView): Promise<WorkspaceSnapshot>;
  /** A widget's index.html, or null. */
  html(user: string, name: string, view: BoardView): Promise<string | null>;
  theme(user: string, view: BoardView): Promise<ThemeFile>;
  /** Revision of a widget's index.html, or null when there is none. */
  revision(user: string, name: string, view: BoardView): Promise<string | null>;
  /** True when `widgets/<name>/` exists, in either view. Data belongs to both views. */
  widgetExists(user: string, name: string): Promise<boolean>;
}

/** Local mode: the folder in WORKSPACE_DIR. There is only one view of it. */
export function folderBoards(config: HubConfig): BoardSource {
  const dir = (user: string) => workspaceFor(config, user);
  return {
    async load(user) {
      const workspace = dir(user);
      if (workspace) return loadWorkspace(workspace);
      return emptySnapshot([{ level: 'error', file: '.', message: `no workspace for user "${user}"` }]);
    },
    async html(user, name) {
      const workspace = dir(user);
      return workspace ? readWidgetHtml(workspace, name) : null;
    },
    async theme(user) {
      const workspace = dir(user);
      return workspace ? loadTheme(workspace) : { ...DEFAULT_THEME };
    },
    async revision(user, name) {
      const workspace = dir(user);
      return workspace ? widgetRevision(workspace, name) : null;
    },
    async widgetExists(user, name) {
      const workspace = dir(user);
      return workspace ? widgetExists(workspace, name) : false;
    },
  };
}

export const NO_SNAPSHOT_MESSAGE = say('problem.no_snapshot').text;

/** Server mode: the snapshots the runner uploaded. */
export function snapshotBoards(snapshots: SnapshotStore): BoardSource {
  return {
    async load(user, view) {
      const loaded = await snapshots.get(user, view);
      if (loaded) return loaded.snapshot;
      return emptySnapshot([problemOf('warning', '.', say('problem.no_snapshot'))]);
    },
    async html(user, name, view) {
      const loaded = await snapshots.get(user, view);
      // An embed and a site have no document, even when a file of that name was uploaded.
      if (!hasOwnPage(loaded?.snapshot.widgets[name]?.manifest)) return null;
      return loaded?.html.get(name) ?? null;
    },
    async theme(user, view) {
      return (await snapshots.get(user, view))?.snapshot.theme ?? { ...DEFAULT_THEME };
    },
    async revision(user, name, view) {
      const html = (await snapshots.get(user, view))?.html.get(name);
      return html === undefined ? null : revisionOf(html);
    },
    async widgetExists(user, name) {
      const [draft, published] = await Promise.all([snapshots.get(user, 'draft'), snapshots.get(user, 'published')]);
      return Boolean(draft?.snapshot.widgetDirs.includes(name) || published?.snapshot.widgetDirs.includes(name));
    },
  };
}
