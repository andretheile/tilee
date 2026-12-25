// A note and its links as bin/board reads them out of a page.

import type { PageKind } from '../../../shell/src/server/api.ts';

export type { PageKind };

export interface NoteLink {
  /** A page's file name without `.md`, a page's or fact's id, `@handle/<id>`, or `tile:<name>`. */
  to: string;
  why: string;
  /** The fact depends on it. */
  needs: boolean;
}

export interface NoteFact {
  /** Null when the line has no mark, or one that a line further up has too. */
  id: string | null;
  date: string | null;
  /** Its words, without date, links and mark; a link inside them stands as its words. */
  text: string;
  links: NoteLink[];
  source: string | null;
  /** The first characters of the run that wrote it. */
  run: string | null;
  /** The mark says that somebody else wrote it. */
  other: boolean;
  /** The person said that these words, which somebody else wrote, are right. Left out: they did not. */
  confirmed?: true;
  /** Its lines in the file, exactly, without the last line break. */
  raw: string;
}
