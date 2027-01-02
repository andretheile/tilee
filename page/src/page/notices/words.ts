// What the tables beside this file have in common. Each has the words and the buttons for the kinds of one area's entries
// behind the bell; Bell.tsx puts them together, and the compiler says when a kind has none.

import type { Session } from '../../entry/index.ts';
import { navigate } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import type { NoticeAction, NoticeWords, OpensWindow } from '../../parts/notice.ts';
import type { Jobs, NoticeEntry, ProposedContents, WorkspaceSetup, BoardResponse } from '../../server/index.ts';
import { openSettings as openWindow } from '../../parts/settings-window.ts';
import { toChat } from '../../parts/to-chat.ts';
import type { SettingsSpot } from '../../words/settings-place.ts';
import { folderOf } from '../../shared/index.ts';
import { askShare } from '../../sharing/index.ts';
import { openOnBoard } from '../../parts/sheet.ts';
import { showWhenThere } from '../../parts/show-place.ts';
import { shownTitle, tileNameOutside, type Task, type TileTrouble } from '../../tile/index.ts';

/** What words and buttons are made of, besides the entry's own facts. */
export interface Around {
  board: BoardResponse;
  session: Session;
  /** How far the server is with making the person's workspace; null until that is known. */
  making: WorkspaceSetup | null;
  /** What went wrong in the tiles' pages, what the workspace was asked to do with a tile, and what was proposed for one. */
  troubles: Readonly<Record<string, TileTrouble>>;
  tasks: readonly Task[];
  proposed: readonly ProposedContents[];
  /** Those of the person's tiles, once loaded. */
  jobs: Jobs | null;
  now: number;
  /** The sign-in to an AI goes on: there is one at a time. */
  signingIn: boolean;
  opens: OpensWindow;
}

export type NoticeKind = NoticeEntry['kind'];

/** An entry of one kind, with the facts that the hub sends of it. */
export type Notice<K extends NoticeKind> = Extract<NoticeEntry, { kind: K }>;

export type WordsOf<K extends NoticeKind> = { [kind in K]: (notice: Notice<kind>, around: Around) => NoticeWords };

/** Opens the settings at an entry or a part of one, over the board, and shows what `part` selects there. */
export function openSettings(spot: SettingsSpot, part?: string): void {
  openWindow(spot);
  if (part) showWhenThere(part);
}

/** Goes to a page and shows a part of it. */
export function goTo(path: string, part: string): void {
  navigate(path);
  showWhenThere(part);
}

/** Shows one of the person's tiles: on the board, or, for a tile in a folder, opened over its folder. */
export function showTile(board: BoardResponse, widget: string): void {
  if (folderOf(board.board.pinned, widget)) openOnBoard(board.board.pinned, widget);
  else goTo('/', `article.tile[data-widget="${CSS.escape(widget)}"]`);
}

/** The tile's Share dialog at its copies for others, over the board, or over the gallery that has it too. */
export function showCopies(widget: string): void {
  if (window.location.pathname !== '/gallery') navigate('/');
  askShare(widget, true);
}

/** A tile's title as an entry says it: the hub's, the board's, else its name; with its folder's name for a tile in one. */
export function tileTitle(board: BoardResponse, { widget, title }: { widget: string; title: string | null }): string {
  return tileNameOutside(board, widget, title ?? shownTitle(board.widgets[widget]?.manifest) ?? widget);
}

export const onTheTile = (board: BoardResponse, tile: { widget: string; title: string | null }): string => t('On the tile “{tile}”.', { tile: tileTitle(board, tile) });

/** The builder's chat on the board, with `request` in its input for the person to send; null for a person without a builder. */
export function askBuilder({ session }: Around, label: string, request: string): NoticeAction | null {
  if (session.noBuilder) return null;
  return {
    label,
    run: () => {
      toChat.askBuilder(request);
      navigate('/');
    },
  };
}
