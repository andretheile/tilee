// The window with a tile's history, for whoever opens it. It is the largest thing of a tile that is seldom looked at, and
// comes soon after the board.

import { chunk } from '../chunks.ts';
import { lateWindow } from '../parts/Late.tsx';

export const loadHistory = chunk(() => import('./WidgetHistory.tsx'));

export const WidgetHistoryDialog = lateWindow(loadHistory, (history) => history.WidgetHistoryDialog);
