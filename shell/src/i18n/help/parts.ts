// The help's parts in their order, for the texts here and for the help's pages (help/).

/**
 * The parts in their groups, in the page's order. A part's id is its address: `/help#agent` in the
 * short help, `/help/agent` for its own page with everything about it (`/hilfe` alike). It is the same
 * in both languages, and never changed when its heading or its group is.
 */
export const HELP_GROUPS = [
  { id: 'board', parts: ['tiles', 'gallery', 'arranging', 'folders', 'look', 'wall'] },
  { id: 'day', parts: ['chats', 'now', 'notices', 'agent', 'own-computer'] },
  { id: 'others', parts: ['sharing', 'who-reads-what'] },
  { id: 'account', parts: ['account', 'keyboard', 'more-help'] },
] as const;

export type HelpGroupId = (typeof HELP_GROUPS)[number]['id'];
export type HelpPartId = (typeof HELP_GROUPS)[number]['parts'][number];

/** Every part, in the page's order. */
export const HELP_PARTS: readonly HelpPartId[] = HELP_GROUPS.flatMap((group): readonly HelpPartId[] => group.parts);
