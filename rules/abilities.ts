// What a workspace's runner can do beyond what every runner does, said when it connects
// (`X-Board-Knows`, on GET /api/workspace/triggers). A server's hub and its workspaces are updated
// separately, so a hub asks for one of these only where the connected runner said it, and tells the
// person that their workspace needs an update otherwise.

/**
 * The abilities, oldest first. A new one goes to the end: a hub from before reads only the first
 * eight words of the header, and finds the ones it knows there.
 */
export const ABILITIES = [
  /** Tiles that stand in a folder of the board. */
  'folders',
  /** The tile Memory. */
  'memory',
  /** The assistant's notes, read and changed from the page. */
  'notes',
  /** Entries of notes that are linked and shared. */
  'notes-entries',
  /** The look over the notes that a routine does. */
  'notes-look',
  /** A tile's own reader of a file. */
  'intake',
  /** Tiles of a person's own scripts. */
  'scripts',
] as const;
export type Ability = (typeof ABILITIES)[number];

/** The header as a runner sends it. */
export const abilitiesHeader = (abilities: Iterable<Ability>): string => [...abilities].join(', ');

/** The abilities a header names. Any other word is one of a newer runner's, which this hub never asks about. */
export function abilitiesOf(header: string | undefined): ReadonlySet<Ability> {
  const said = new Set((header ?? '').split(',').map((word) => word.trim()));
  return new Set(ABILITIES.filter((ability) => said.has(ability)));
}
