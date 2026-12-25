// What a workspace's runner can do beyond what every runner does, said when it connects
// (`X-Board-Knows`, on GET /api/workspace/triggers). A server's hub and its workspaces are updated
// separately, so a hub asks for one of these only where the connected runner said it, and tells the
// person that their workspace needs an update otherwise. What every runner of the last release can do
// is no ability any more: with a release its word goes, and the question for it.

/** The abilities, oldest first. */
export const ABILITIES = [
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
