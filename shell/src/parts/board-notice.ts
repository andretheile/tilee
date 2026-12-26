// One sentence over the board about something of the person's that was not done, or that still waits: there is one at a
// time, and the newest stands.

import type { Told } from '../i18n/said.ts';
import { whenSignedIn, whenSignedOut } from '../server/index.ts';
import { store } from './store.ts';

export interface BoardNotice {
  /** What it is about: whoever said it takes back only its own. */
  about: string;
  message: Told;
  /** Nothing went wrong. */
  tone?: 'info';
}

const said = store<BoardNotice | null>(null);
/** What is said while nobody is signed in, such as what was not saved before, stays until the person has their board again. */
let nobody = false;
whenSignedOut(() => {
  if (!nobody) said.set(null);
  nobody = true;
});
whenSignedIn(() => (nobody = false));

export const boardNotice = said.get;
/** The same in a component. */
export const useBoardNotice = said.use;

export const sayOverBoard = (notice: BoardNotice): void => said.set(notice);

/** Takes the sentence away, or, with `about`, only one about that. */
export function dropBoardNotice(about?: string): void {
  if (about === undefined || said.get()?.about === about) said.set(null);
}
