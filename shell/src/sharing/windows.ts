// The windows of sharing, and what stands on the page of the lists, for whoever opens them. What is in them (opened.ts)
// comes soon after the board.

import { useEffect } from 'react';
import { chunk, loadSoon } from '../chunks.ts';
import { latePart, lateWindow } from '../parts/Late.tsx';

const load = chunk(() => import('./opened.ts'));

/** Has the page load them before anybody opens one. `there`: this page can. */
export function useSharingSoon(there: boolean): void {
  useEffect(() => (there ? loadSoon(load) : undefined), [there]);
}

export const AsksDialog = lateWindow(load, (opened) => opened.AsksDialog);
export const AskWindow = lateWindow(load, (opened) => opened.AskWindow);
export const FolderShareDialog = lateWindow(load, (opened) => opened.FolderShareDialog);
export const PreparedAskWindow = lateWindow(load, (opened) => opened.PreparedAskWindow);
export const ShareDialog = lateWindow(load, (opened) => opened.ShareDialog);
export const SharedFolderDialog = lateWindow(load, (opened) => opened.SharedFolderDialog);
export const ShareLikeFolderDialog = lateWindow(load, (opened) => opened.ShareLikeFolderDialog);
export const StopAsksDialog = lateWindow(load, (opened) => opened.StopAsksDialog);
export const Lists = latePart(load, (opened) => opened.Lists);
