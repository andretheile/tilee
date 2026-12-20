// A site taken into the repository as one commit: what a source publishes from outside with
// `PUT /api/publish/sites/:name` reaches the workspace this way, by the trigger `publish`. Nothing of
// the source is trusted: the files are checked by a site's rules before anything is written (the
// same rules as the upload, sites.ts), and the
// folder `sites/<name>/` is replaced whole, from git's objects, as a take of the library makes its
// commit (take.ts): HEAD's tree with the new folder in it, into the index and the working folder by
// a two-tree read-tree, which refuses to overwrite anything that changed meanwhile, and HEAD moved
// only if it still points where it did. A site's files are never executable.
//
// Whether this source may replace what is in `sites/<name>/` now (only what it published before) is
// the caller's to say, from that folder's site.json as HEAD has it.

import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';
import { folderChanged, siteTileName } from './publish.ts';
import { commitTree, placeLater, placeTile } from './take.ts';
import { SITE_MANIFEST, SITE_MANIFEST_MAX_BYTES, SITES_MAX } from '@tilee/rules/sites';
import { buildSite, siteFault, SITES_DIR, type SiteEntry } from './sites.ts';

interface SitePublish {
  name: string;
  manifestText: string;
  files: { path: string; bytes: Buffer }[];
  /** The commit's message, such as "Publish sites/simulator/ from budget-repo (9f2c1e7)". */
  message: string;
  /** Whether the folder may be replaced, given its site.json in HEAD (null: there is no such folder). */
  mayReplace: (existingManifest: string | null) => boolean;
  /**
   * On the site's first publish, when the source may place, a tile of kind
   * `site` (`widgets/<name>/widget.json`, or the first free name after it) on the board, in the same commit.
   */
  tile?: { title: string } | null;
  /** Asked right before the commit; false writes nothing (the publish was ended). */
  beforeCommit?: () => Promise<boolean>;
}

type SitePublishResult = { ok: true; commit: string } | { ok: false; code: 'invalid_site' | 'not_yours' | 'too_many_sites' | 'no_commits' | 'failed' | 'workspace_changes' | 'ended'; message: string };

interface TreeRecord {
  mode: string;
  type: string;
  oid: string;
  name: string;
}

async function readTree(git: Git, tree: string): Promise<TreeRecord[]> {
  const out = await git.text(['ls-tree', '-z', '--full-tree', tree]);
  const records: TreeRecord[] = [];
  for (const record of out.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode = '', type = '', oid = ''] = record.slice(0, tab).split(' ');
    records.push({ mode, type, oid, name: record.slice(tab + 1) });
  }
  return records;
}

async function mktree(git: Git, records: readonly TreeRecord[]): Promise<string> {
  const input = records.map((r) => `${r.mode} ${r.type} ${r.oid}\t${r.name}\0`).join('');
  return (await git.text(['mktree', '-z'], input)).trim();
}

/** The tree of a site's files, folder by folder, from blobs already written. */
async function siteTree(git: Git, files: { path: string; oid: string }[]): Promise<string> {
  const here: TreeRecord[] = [];
  const below = new Map<string, { path: string; oid: string }[]>();
  for (const file of files) {
    const slash = file.path.indexOf('/');
    if (slash < 0) here.push({ mode: '100644', type: 'blob', oid: file.oid, name: file.path });
    else {
      const folder = file.path.slice(0, slash);
      const list = below.get(folder) ?? [];
      list.push({ path: file.path.slice(slash + 1), oid: file.oid });
      below.set(folder, list);
    }
  }
  for (const [folder, list] of below) here.push({ mode: '040000', type: 'tree', oid: await siteTree(git, list), name: folder });
  // git mktree takes a name twice, as a file and as a folder or as two files, and the commit would
  // be one git keeps as corrupt: whatever the checks before say, such a tree is never made.
  const names = new Set<string>();
  for (const record of here) {
    if (names.has(record.name)) throw new Error(`"${record.name.slice(0, 100)}" is there twice in a folder of the site, as a file and a folder or as two files`);
    names.add(record.name);
  }
  return mktree(git, here);
}

/** Writes `sites/<name>/` whole as one commit. The caller holds the git lock and is the repository's writer. */
export async function publishSite(git: Git, publish: SitePublish): Promise<SitePublishResult> {
  if (!WIDGET_NAME.test(publish.name)) return { ok: false, code: 'invalid_site', message: 'a site name is lowercase letters, digits and hyphens, at most 40 characters' };
  const entries: SiteEntry[] = publish.files.map((f) => ({ path: f.path, kind: 'file', size: f.bytes.length }));
  if (publish.files.some((f) => f.path === SITE_MANIFEST)) return { ok: false, code: 'invalid_site', message: 'site.json is the manifest, given apart from the files' };
  const fault = siteFault(publish.name, entries, Buffer.byteLength(publish.manifestText));
  if (fault) return { ok: false, code: 'invalid_site', message: `${fault.file}: ${fault.reason}` };
  if (Buffer.byteLength(publish.manifestText) > SITE_MANIFEST_MAX_BYTES) return { ok: false, code: 'invalid_site', message: 'site.json has at most 16 KB' };
  const built = buildSite(publish.name, publish.manifestText, publish.files);
  if (!('hash' in built)) return { ok: false, code: 'invalid_site', message: `${built.file}: ${built.reason}` };
  const head = await git.head();
  if (!head) return { ok: false, code: 'no_commits', message: 'the repository has no commit yet' };
  try {
    const root = await readTree(git, (await git.text(['rev-parse', `${head}^{tree}`])).trim());
    const sitesEntry = root.find((r) => r.name === SITES_DIR && r.type === 'tree');
    const sites = sitesEntry ? await readTree(git, sitesEntry.oid) : [];
    const existing = sites.find((r) => r.name === publish.name);
    let existingManifest: string | null = null;
    if (existing?.type === 'tree') {
      const inside = await readTree(git, existing.oid);
      const manifest = inside.find((r) => r.name === SITE_MANIFEST && r.type === 'blob');
      existingManifest = manifest ? ((await git.readBlobs([manifest.oid])).get(manifest.oid)?.toString('utf8') ?? '') : '';
    } else if (existing) existingManifest = '';
    if (!publish.mayReplace(existingManifest)) return { ok: false, code: 'not_yours', message: `sites/${publish.name}/ holds a site this source did not publish` };
    // Never past files in the folder that are not committed: on a first publish
    // nothing at all may be there (a site the builder is making), on a later one nothing but HEAD's.
    if (!existing) {
      const [stat] = await git.files.batch([{ op: 'stat', path: `${SITES_DIR}/${publish.name}` }]);
      if (!(stat?.ok === true && stat.type === 'missing')) return { ok: false, code: 'not_yours', message: `sites/${publish.name} holds something that is not committed and that this source did not publish` };
    } else if (await folderChanged(git, `${SITES_DIR}/${publish.name}`)) {
      return { ok: false, code: 'workspace_changes', message: 'the folder has changes that are not committed yet; nothing was written' };
    }
    if (!existing && sites.filter((r) => r.type === 'tree' && WIDGET_NAME.test(r.name)).length >= SITES_MAX) {
      return { ok: false, code: 'too_many_sites', message: `an account has at most ${SITES_MAX} sites` };
    }
    const blobs: { path: string; oid: string }[] = [];
    for (const file of [{ path: SITE_MANIFEST, bytes: Buffer.from(publish.manifestText) }, ...built.files]) {
      blobs.push({ path: file.path, oid: (await git.text(['hash-object', '-w', '--stdin'], file.bytes)).trim() });
    }
    const folder = await siteTree(git, blobs);
    const sitesTree = await mktree(git, [...sites.filter((r) => r.name !== publish.name), { mode: '040000', type: 'tree', oid: folder, name: publish.name }]);
    let records = [...root.filter((r) => r.name !== SITES_DIR), { mode: '040000', type: 'tree', oid: sitesTree, name: SITES_DIR }];
    let later: { name: string } | null = null;
    if (!existing && publish.tile) {
      const tileName = await siteTileName(git, root, publish.name);
      if (tileName) {
        const manifest = `${JSON.stringify({ version: 1, title: publish.tile.title, kind: 'site', site: publish.name }, null, 2)}\n`;
        const blob = (await git.text(['hash-object', '-w', '--stdin'], manifest)).trim();
        const widgetsEntry = root.find((r) => r.name === 'widgets' && r.type === 'tree');
        const widgets = widgetsEntry ? await readTree(git, widgetsEntry.oid) : [];
        const tileTree = await mktree(git, [{ mode: '100644', type: 'blob', oid: blob, name: 'widget.json' }]);
        const widgetsTree = await mktree(git, [...widgets.filter((r) => r.name !== tileName), { mode: '040000', type: 'tree', oid: tileTree, name: tileName }]);
        records = records.filter((r) => r.name !== 'widgets').concat({ mode: '040000', type: 'tree', oid: widgetsTree, name: 'widgets' });
        const placed = await placeTile(git, root, records, tileName, { w: 12, h: 8 });
        records = placed.records;
        if (placed.later) later = { name: tileName };
      }
    }
    if (publish.beforeCommit && !(await publish.beforeCommit())) return { ok: false, code: 'ended', message: 'its source was ended; nothing was written' };
    const commit = await commitTree(git, head, records, publish.message, 'site');
    if (later) await placeLater(git, later.name, { w: 12, h: 8 });
    return { ok: true, commit };
  } catch (error) {
    const text = ((error as { stderr?: string }).stderr || (error as Error).message || String(error)).trim().slice(0, 300);
    return { ok: false, code: 'failed', message: text };
  }
}
