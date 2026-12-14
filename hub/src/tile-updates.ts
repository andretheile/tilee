// A taken tile and the newer versions of its source. A take keeps its source in the tile's
// widget.json, `from` with the files' hash (library.ts, withRecord); this reads that record, says
// whether the source has a newer version for it, and what an update to it changes.
//
// - A tile has a known source only with a record: `from` with `hash`, and for a starter its
//   language. A record that was removed or damaged is no known source; nothing is guessed from the
//   tile's name or its files.
// - Newer: an entry of this server that is not withdrawn or removed (nor its owner suspended) at a
//   higher version; an idea that a gallery lists at a higher version; a starter that is not hidden
//   whose rendering in the tile's language makes other files than the hash taken. Each is a lookup of
//   that one source: nothing walks the accounts or their tiles.
// - What changes is reckoned from the facts of the tile now (the runner's answer, rules/taken.ts) and
//   of the files the update writes: hashes, names and numbers, never what a file does.

import { scriptKind, takenHash, type TileFacts } from '@tilee/rules/taken';
import type { ServerParts } from './context.ts';
import type { LoadedStarter } from './library.ts';
import { ENTRY_ID_PATTERN, GALLERY_IDEA_ID_PATTERN, STARTER_ID_PATTERN, type Language, type TakenTile, type TileUpdate, type WidgetManifest } from './shared/types.ts';

/** A tile's record of its source. */
export interface TakenRecord {
  kind: 'entry' | 'starter' | 'idea';
  /** The entry's, the starter's or the idea's id. */
  id: string;
  /** The version taken (a starter's own number, which says nothing of its files). */
  version: number;
  /** The taken files' hash. */
  hash: string;
  /** A starter's language. */
  lang: Language | null;
}

/** The record of a tile's manifest, or null when it has none. */
export function recordOf(manifest: WidgetManifest): TakenRecord | null {
  const from = manifest.from;
  if (!from?.hash) return null;
  if (STARTER_ID_PATTERN.test(from.entry)) return from.lang ? { kind: 'starter', id: from.entry, version: from.version, hash: from.hash, lang: from.lang } : null;
  if (ENTRY_ID_PATTERN.test(from.entry)) return { kind: 'entry', id: from.entry, version: from.version, hash: from.hash, lang: null };
  if (GALLERY_IDEA_ID_PATTERN.test(from.entry)) return { kind: 'idea', id: from.entry, version: from.version, hash: from.hash, lang: null };
  return null;
}

/** Each starter's taken files' hash in each language, made once: a starter is read once at the hub's start. */
const starterHashes = new WeakMap<LoadedStarter, Partial<Record<Language, string>>>();

/** The hash of the files a take of `starter` in `lang` writes now. */
export function starterHash(server: Pick<ServerParts, 'library'>, starter: LoadedStarter, lang: Language): string {
  let known = starterHashes.get(starter);
  if (!known) {
    known = {};
    starterHashes.set(starter, known);
  }
  const kept = known[lang];
  if (kept) return kept;
  const hash = takenHash(server.library.gallery.take(starter, lang, null).files);
  known[lang] = hash;
  return hash;
}

/** Where the sources of some records stand: what is visible now, at which version. */
export interface SourcesNow {
  /** The newer version a record's source has: its number (null for a starter), or null when there is none or the source is gone. */
  newer(record: TakenRecord): { to: number | null } | null;
}

/** Looks up the sources of `records`: one query for the entries, one for the ideas, the starters from memory. */
export function sourcesNow(server: Pick<ServerParts, 'library' | 'galleries'>, records: readonly TakenRecord[]): SourcesNow {
  const entryIds = records.filter((r) => r.kind === 'entry').map((r) => r.id);
  const entries = entryIds.length > 0 ? server.library.visibleVersions(entryIds) : new Map<string, number>();
  const ideas = records.some((r) => r.kind === 'idea') ? new Map(server.galleries.store.visible().filter((i) => i.card).map((i) => [i.id, i.version])) : new Map<string, number>();
  return {
    newer(record) {
      if (record.kind === 'starter') {
        const starter = server.library.visibleStarter(record.id);
        return starter && record.lang && starterHash(server, starter, record.lang) !== record.hash ? { to: null } : null;
      }
      const now = (record.kind === 'entry' ? entries : ideas).get(record.id);
      return now !== undefined && now > record.version ? { to: now } : null;
    },
  };
}

/** What the dialog says changes, from the tile's facts now to those of the files the update writes. */
export function changesOf(now: TileFacts, next: TileFacts): Pick<TileUpdate, 'page' | 'scripts' | 'secretsAdded' | 'secretsRemoved' | 'hostsAdded' | 'dataVersion'> & { touched: string[] } {
  const scripts: TileUpdate['scripts'] = [];
  const paths = [...new Set([...Object.keys(now.scripts), ...Object.keys(next.scripts)])].sort();
  for (const path of paths) {
    const kind = scriptKind(path);
    if (!kind) continue;
    const before = now.scripts[path];
    const after = next.scripts[path];
    if (before === after) continue;
    scripts.push({ path, kind, change: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed' });
  }
  return {
    page: now.page !== next.page,
    scripts,
    secretsAdded: next.secrets.filter((s) => !now.secrets.includes(s)),
    secretsRemoved: now.secrets.filter((s) => !next.secrets.includes(s)),
    hostsAdded: next.hosts.filter((h) => !now.hosts.includes(h)),
    dataVersion: next.dataVersion > now.dataVersion ? { from: now.dataVersion, to: next.dataVersion } : null,
    // The scripts that come or change, which the dialog shows.
    touched: scripts.filter((s) => s.change !== 'removed').map((s) => s.path),
  };
}

/** Of a board's tiles, those whose source has a newer version, with its number (null for a starter). */
export function newerVersions(server: Pick<ServerParts, 'library' | 'galleries'>, widgets: Readonly<Record<string, { manifest: WidgetManifest }>>): Map<string, { to: number | null }> {
  const records = new Map<string, TakenRecord>();
  for (const [name, widget] of Object.entries(widgets)) {
    const record = recordOf(widget.manifest);
    if (record) records.set(name, record);
  }
  const out = new Map<string, { to: number | null }>();
  if (records.size === 0) return out;
  const sources = sourcesNow(server, [...records.values()]);
  for (const [name, record] of records) {
    const newer = sources.newer(record);
    if (newer) out.set(name, newer);
  }
  return out;
}

/**
 * The tiles of a board taken from each source, by the source's id: what the gallery's card of it says
 * ("On your board"), the tile's version and whether it can be updated.
 */
export function takenTiles(server: Pick<ServerParts, 'library' | 'galleries'>, widgets: Readonly<Record<string, { manifest: WidgetManifest }>>, updates: boolean): Map<string, TakenTile[]> {
  const records: Array<{ name: string; title: string; record: TakenRecord }> = [];
  for (const [name, widget] of Object.entries(widgets)) {
    const record = recordOf(widget.manifest);
    if (record) records.push({ name, title: widget.manifest.title, record });
  }
  const out = new Map<string, TakenTile[]>();
  if (records.length === 0) return out;
  const sources = updates ? sourcesNow(server, records.map((r) => r.record)) : null;
  for (const { name, title, record } of records.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const tiles = out.get(record.id) ?? [];
    tiles.push({ widget: name, title, version: record.kind === 'starter' ? null : record.version, newer: sources !== null && sources.newer(record) !== null });
    out.set(record.id, tiles);
  }
  return out;
}
