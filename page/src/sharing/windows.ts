// The windows of sharing, and what stands on the page of the lists, for whoever opens them. What is in them (opened.ts)
// comes soon after the board.

import { chunk } from '../chunks.ts';
import { latePart, lateWindow } from '../parts/Late.tsx';
import { offers } from '../parts/offers.ts';

/** What the page loads together with them, as it stands in one: the Share window opens at a tile's copies for others. */
export const withWindows = offers<() => Promise<unknown>>();

export const loadSharing = chunk(async () => {
  const [opened] = await Promise.all([import('./opened.ts'), ...withWindows.all().map((other) => other())]);
  return opened;
});

export const AsksDialog = lateWindow(loadSharing, (opened) => opened.AsksDialog);
export const AskWindow = lateWindow(loadSharing, (opened) => opened.AskWindow);
export const FolderShareDialog = lateWindow(loadSharing, (opened) => opened.FolderShareDialog);
export const PreparedAskWindow = lateWindow(loadSharing, (opened) => opened.PreparedAskWindow);
export const ShareDialog = lateWindow(loadSharing, (opened) => opened.ShareDialog);
export const SharedFolderDialog = lateWindow(loadSharing, (opened) => opened.SharedFolderDialog);
export const ShareLikeFolderDialog = lateWindow(loadSharing, (opened) => opened.ShareLikeFolderDialog);
export const StopAsksDialog = lateWindow(loadSharing, (opened) => opened.StopAsksDialog);
export const WishesDialog = lateWindow(loadSharing, (opened) => opened.WishesDialog);
export const WishWindow = lateWindow(loadSharing, (opened) => opened.WishWindow);
export const Lists = latePart(loadSharing, (opened) => opened.Lists);
