// What the chat knows of the rest of the page, and what the page does for it (page/chat.tsx says both). It is for what the
// chat draws and for what goes on while the chat is closed: a message that waits goes as soon as the workspace is there.

import { held, useHeld } from '../parts/held.ts';
import { doneElsewhere } from '../parts/offers.ts';
import type { ShownEntry } from '../settings-place.ts';
import type { BoardResponse, Language } from '../shared/index.ts';

export interface Around {
  /** As the page shows it; null until it is there. */
  board: BoardResponse | null;
  /** The board is on the hub: there is no workspace, and so nobody to answer. */
  onHub: boolean;
  /** An administrator switched the builder off for this person. */
  noBuilder: boolean;
  /** This server writes down what somebody says. */
  hears: boolean;
  /** Why the workspace is not there yet although it is meant to be (notThereSentence); null once it has been. */
  notThere: 'making' | 'failed' | 'waiting' | null;
  /** The look of the person's own that they try on the board now. */
  tryingLook: string | null;
}

const NOTHING: Around = { board: null, onHub: false, noBuilder: false, hears: false, notThere: null, tryingLook: null };

export const around = held(NOTHING);
export const useAround = (): Around => useHeld(around);

export const page = doneElsewhere<{
  /** Shows a look of the person's own on their board to try it, or the board's own again (null). */
  tryLook: (name: string | null) => void;
  /** The words of a phrase that somebody said; empty when there are none in it. */
  spokenWords: (sound: Int16Array<ArrayBuffer>) => Promise<string>;
  /** What a page of the settings is called and how it opens; null where this person has none of that name. */
  settingsPage: (name: string) => { entry: ShownEntry; title: string; open: () => void } | null;
  setTimezone: (timezone: string) => Promise<void>;
  setSleep: (on: boolean) => Promise<void>;
  setChannel: (channel: 'telegram' | 'mail' | 'device', to: Record<string, boolean>) => Promise<void>;
  setLanguage: (language: Language) => Promise<void>;
  /** The person's notices are read again, as something that they said is dealt with. */
  answered: () => void;
}>();
