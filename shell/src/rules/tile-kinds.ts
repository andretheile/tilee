// What kind of tile a widget.json makes, what such a tile has and how far it may go, asked in one place:
// a kind that is added is described here, and every place of the page that asks then knows it. The server's
// table is in crates/rules/src/manifest; docs/test-vectors/tile-kinds.json holds the two together.

/**
 * How far a tile may go. `anyone`: to the people, lists, links and pages its owner chooses. `page`: onto
 * its owner's own page, and no other way. `owner`: nowhere; nobody else ever gets it, whatever a share
 * of its name says.
 */
export type TileReach = 'anyone' | 'page' | 'owner';

const KINDS = {
  /** A page of its own (index.html), and contents the hub keeps for it. */
  widget: { ownPage: true, refreshes: true, reach: 'anyone' },
  /** Another site in a frame. */
  embed: { ownPage: false, refreshes: false, reach: 'anyone' },
  /** A site of the account: `sites/<site>/`, at its public address on the owner's page. */
  site: { ownPage: false, refreshes: false, reach: 'page' },
  /** What the account's assistant knows. The page draws it from the notes, which stay in the workspace. */
  memory: { ownPage: false, refreshes: false, reach: 'owner' },
  /** A script of the person's own (tile-script.ts). The page draws what its last run printed. */
  script: { ownPage: false, refreshes: true, reach: 'owner' },
} as const satisfies Record<string, { ownPage: boolean; refreshes: boolean; reach: TileReach }>;

export type TileKind = keyof typeof KINDS;

/** A widget.json, checked or as somebody wrote it; or none, where there is nothing that says a kind. */
type Kinded = { readonly kind?: unknown } | null | undefined;

/** The kind a manifest names: a tile with a page of its own when it names none, or one nobody knows. */
export function tileKind(manifest: Kinded): TileKind {
  const named = manifest?.kind;
  return typeof named === 'string' && Object.hasOwn(KINDS, named) ? (named as TileKind) : 'widget';
}

/**
 * Whether the tile has a page of its own and contents that the hub keeps for it. Every other kind shows
 * something that is elsewhere: no document of it is served, uploaded or searched, and nothing is
 * stored, pushed or proposed for it.
 */
export const hasOwnPage = (manifest: Kinded): boolean => KINDS[tileKind(manifest)].ownPage;

/** Whether the workspace runs the tile's `refresh` on its schedule. */
export const refreshes = (manifest: Kinded): boolean => KINDS[tileKind(manifest)].refreshes;

export const tileReach = (manifest: Kinded): TileReach => KINDS[tileKind(manifest)].reach;
