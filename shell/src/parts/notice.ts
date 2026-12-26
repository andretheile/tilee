// What an entry in the list behind the bell says and offers. Whoever knows its kind makes this (page/notices/); the bell
// shows it (day/NoticesBell.tsx) and knows no kind.

import type { ReactNode } from 'react';

/** What a button of an entry does: leads somewhere, and the list closes, or acts right here. */
export interface NoticeAction {
  label: string;
  run: () => void | Promise<void>;
  /** The list stays open while it runs, and says why when it fails. */
  stays?: boolean;
  disabled?: boolean;
}

/** What an entry's own answers may use of it: they wait with its buttons, and its line says what went wrong. */
export interface NoticeTools {
  busy: string | null;
  run: (action: () => Promise<unknown>, key: string) => void;
  /** Closes the list. */
  leave: () => void;
}

export interface NoticeWords {
  title: string;
  sentence: string | null;
  /** The sentence shows in full, however long it is. */
  isWhole?: boolean;
  /** A script's own words, under the sentence. */
  quote?: string | null;
  action: NoticeAction | null;
  /** A second way beside `action`, where something else is likelier to help. */
  also?: NoticeAction | null;
  /** The answers of an entry that is answered right here. */
  answers?: (tools: NoticeTools) => ReactNode;
  /** A problem that is normal: it stands in the list, but lights no dot and carries no red mark. */
  isQuiet?: boolean;
  /** How it is put away, where that is another way than for all; `name`: the button's, with the entry's title. */
  putAway?: { label: string; name: string; run: () => Promise<void> };
  /** Says an error of its buttons, where that takes more than the page's sentence for it. */
  errorText?: (failure: unknown) => string;
}

/** A problem that only the page knows. Its key begins with `page:`, then its kind, and names the occurrence. */
export interface PageProblem extends NoticeWords {
  key: string;
  /** What else goes when the person puts it away. */
  gone?: () => void;
}

/** Opens a window over the page, which stays when the list closes. */
export type OpensWindow = (window: (close: () => void) => ReactNode) => void;
