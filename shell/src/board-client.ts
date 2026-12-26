// The one client of this page: the board (BoardApp.tsx), the wall (components/Wall.tsx) and a signed-in
// visitor of somebody's page (components/VisitorBoard.tsx) look at the same board through it. Each of them may have
// somebody signed in, so what follows from that begins here.

import { BoardClient } from './client.ts';
import { followAccount, followFirstVisit } from './entry/index.ts';

export const client = new BoardClient();
followAccount();
followFirstVisit();
