// The lines that tiles say in Today (`nowLines` of the board): which line is which, and whether it shows.

import type { NowLine } from '../shared/index.ts';

/** How the page names a line to the hub: whose it is and what it says. */
export interface LineName {
  widget: string;
  text: string;
}

/** Whether both are the line of one tile with one text. */
export const sameLine = (a: LineName, b: LineName): boolean => a.widget === b.widget && a.text === b.text;

/** Whether a line shows at `now`: its time has come and is not over, and nobody put it off or away. */
export const lineShows = (line: NowLine, now: number): boolean =>
  !line.dismissed && line.tick !== 'made' && (!line.from || Date.parse(line.from) <= now) && Date.parse(line.until) > now && !(line.later && Date.parse(line.later) > now);
