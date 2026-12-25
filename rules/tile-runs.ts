// A tile's files for a connector: a tile whose widget.json names `runsAt` runs at that connector of
// the account. The workspace's runner sends its files (runner/src/tile-runs.ts), the hub checks them
// and keeps the digest the person says yes to (crates/workbench/src/connectors), and the connector runs the
// files of that digest only.
//
// Their digest: SHA-256 over the files sorted by path, each as `<path> NUL <x or -> NUL <bytes> NUL`
// and then its bytes, where the path is relative to the tile's folder and `x` marks an executable
// file; docs/test-vectors/tile-run.json is an example both sides are tested against.

import { createHash } from 'node:crypto';

/** At most this many bytes of one tile's files. */
export const TILE_RUN_MAX_BYTES = 5 * 1024 * 1024;
/** At most this many files in one tile's files. */
export const TILE_RUN_MAX_FILES = 500;

export interface TileRunFile {
  /** Relative to the tile's folder, such as `refresh.py` or `lib/plug.py`. */
  path: string;
  exec: boolean;
  bytes: Buffer;
}

/** The digest of a tile's files (the rule above). */
export function tileRunDigest(files: readonly TileRunFile[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(`${file.path}\u0000${file.exec ? 'x' : '-'}\u0000${file.bytes.length}\u0000`, 'utf8');
    hash.update(file.bytes);
  }
  return hash.digest('hex');
}
