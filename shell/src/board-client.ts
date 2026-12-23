// The one client of this page: the board (BoardApp.tsx), the wall (components/Wall.tsx) and a signed-in
// visitor of somebody's page (components/VisitorBoard.tsx) look at the same board through it.

import { BoardClient } from './client.ts';

export const client = new BoardClient();
