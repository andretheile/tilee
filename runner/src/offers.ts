// Prepared offers. The builder prepares a widget for the library in `offers/<widget>/`: a copy of
// its files with made-up example data and nothing personal in it. The folder is committed like
// everything else and is never a widget: not on a board, not in a snapshot, never run. The runner
// uploads the copy of the latest commit to the hub, which shows it to its owner in the tile's Share dialog,
// judges it by its own list of faults and makes an entry of exactly those bytes when the owner
// offers it.
//
// What goes up is only the files a prepared copy may have (ENTRY_FILE_PATTERN), each within its limits, and
// never the value of a secret: a file that holds one goes up with the value replaced by the secret's
// name, and with a fault that names the secret and the line, so that it can never be offered as it
// is (the hub never sees a value). Everything else in the folder is named as a fault and left out.

import { createHash } from 'node:crypto';
import { ENTRY_FILE_PATTERN, OFFERS_MAX, TAKE_FILE_MAX_BYTES, TAKE_TOTAL_MAX_BYTES } from '@tilee/rules/board-rules';
import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';
import type { RepoFiles } from './repo-files.ts';

// Of the names a copy may have (ENTRY_FILE_PATTERN), the hub takes a job.* script only beside a project of
// packages of the owner's record (the runner cannot judge that, and does not), and judges playbook.md, the
// tile's instructions for the assistant, by the form of a playbook.
// A larger file, or a larger copy, is a fault: nobody could take it.
export { TAKE_FILE_MAX_BYTES as OFFER_FILE_MAX_BYTES, TAKE_TOTAL_MAX_BYTES as OFFER_TOTAL_MAX_BYTES };
/** At most this many prepared copies are uploaded per workspace (the first by name). */
export { OFFERS_MAX as MAX_OFFERS };
const OFFERS_DIR = 'offers';

type OfferProblemReason = 'not_allowed' | 'too_large' | 'too_large_total' | 'not_text' | 'link' | 'secret_value';

/** A fault the runner finds in a copy; the hub adds its own and says each in words. */
interface OfferProblem {
  file: string;
  line: number | null;
  reason: OfferProblemReason;
  /** `secret_value`: the secret whose value is in the file (its name only, never the value). */
  secret?: string;
}

interface OfferFile {
  path: string;
  content: string;
}

/** What `PUT /api/workspace/offers/:widget` carries, but the commit. */
interface PreparedCopy {
  files: OfferFile[];
  problems: OfferProblem[];
  /** SHA-256 of the JSON of `{ files, problems }`: what the hub has is compared with it. */
  hash: string;
}

/** One entry of the folder as it was found: a file with its bytes, or something else. */
export interface RawEntry {
  name: string;
  kind: 'file' | 'link' | 'dir' | 'other' | 'too_large';
  data?: Buffer;
}

/** Finds and replaces secrets' values; the runner's SecretStore. */
interface ValueFinder {
  valuesIn(text: string): Array<{ name: string; at: number }>;
  redactValues(text: string): string;
}

const lineAt = (text: string, at: number): number => {
  let line = 1;
  for (let i = 0; i < at && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
};

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** The copy that goes up, from the entries of `offers/<widget>/`. */
export function prepareCopy(entries: readonly RawEntry[], secrets: ValueFinder | null): PreparedCopy {
  const files: OfferFile[] = [];
  const problems: OfferProblem[] = [];
  for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.kind === 'dir') {
      problems.push({ file: `${entry.name}/`, line: null, reason: 'not_allowed' });
      continue;
    }
    if (entry.kind === 'link') {
      problems.push({ file: entry.name, line: null, reason: 'link' });
      continue;
    }
    if (entry.kind === 'other' || !ENTRY_FILE_PATTERN.test(entry.name)) {
      problems.push({ file: entry.name, line: null, reason: 'not_allowed' });
      continue;
    }
    if (entry.kind === 'too_large' || (entry.data?.length ?? 0) > TAKE_FILE_MAX_BYTES) {
      problems.push({ file: entry.name, line: null, reason: 'too_large' });
      continue;
    }
    let text: string;
    try {
      text = utf8.decode(entry.data ?? Buffer.alloc(0));
    } catch {
      problems.push({ file: entry.name, line: null, reason: 'not_text' });
      continue;
    }
    const found = secrets?.valuesIn(text) ?? [];
    for (const { name, at } of found) problems.push({ file: entry.name, line: lineAt(text, at), reason: 'secret_value', secret: name });
    files.push({ path: entry.name, content: found.length > 0 && secrets ? secrets.redactValues(text) : text });
  }
  const total = files.reduce((sum, f) => sum + Buffer.byteLength(f.content), 0);
  const kept = total > TAKE_TOTAL_MAX_BYTES ? [] : files;
  if (total > TAKE_TOTAL_MAX_BYTES) problems.push({ file: '.', line: null, reason: 'too_large_total' });
  const hash = createHash('sha256').update(JSON.stringify({ files: kept, problems })).digest('hex');
  return { files: kept, problems, hash };
}

/**
 * The prepared folders of a commit: `offers/<widget>/…` of its tree, by widget, with their entries
 * as git has them (regular blobs with their bytes, a link or a submodule as what it is, a deeper
 * path as a folder). A folder whose name is not a widget's is left out and named in `skipped`.
 */
export async function offersAt(git: Git, commit: string): Promise<{ offers: Map<string, RawEntry[]>; skipped: string[] }> {
  const out = await git.text(['ls-tree', '-r', '-z', '-l', '--full-tree', commit, '--', OFFERS_DIR], undefined, { GIT_LITERAL_PATHSPECS: '1' });
  const byWidget = new Map<string, Array<{ name: string; mode: string; type: string; oid: string; size: number }>>();
  const skipped = new Set<string>();
  for (const record of out.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode = '', type = '', oid = '', size = ''] = record.slice(0, tab).trim().split(/\s+/);
    const parts = record.slice(tab + 1).split('/');
    if (parts[0] !== OFFERS_DIR || parts.length < 3) continue; // a file directly in offers/ belongs to no widget
    const widget = parts[1] ?? '';
    if (!WIDGET_NAME.test(widget)) {
      skipped.add(widget);
      continue;
    }
    const list = byWidget.get(widget) ?? [];
    list.push({ name: parts[2] ?? '', mode: parts.length > 3 ? 'dir' : mode, type, oid, size: size === '-' ? 0 : Number(size) });
    byWidget.set(widget, list);
  }
  const offers = new Map<string, RawEntry[]>();
  const toRead: string[] = [];
  const pending: Array<{ widget: string; entries: RawEntry[]; oids: Array<{ i: number; oid: string }> }> = [];
  for (const [widget, list] of [...byWidget].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const entries: RawEntry[] = [];
    const oids: Array<{ i: number; oid: string }> = [];
    const seen = new Set<string>();
    for (const item of list) {
      if (item.mode === 'dir') {
        if (!seen.has(`${item.name}/`)) entries.push({ name: item.name, kind: 'dir' });
        seen.add(`${item.name}/`);
        continue;
      }
      if (item.type === 'blob' && (item.mode === '100644' || item.mode === '100755')) {
        // A name a prepared copy may not have is a fault whatever it holds, and one over the limit too:
        // neither is read.
        if (!ENTRY_FILE_PATTERN.test(item.name)) {
          entries.push({ name: item.name, kind: 'file' });
          continue;
        }
        if (item.size > TAKE_FILE_MAX_BYTES) {
          entries.push({ name: item.name, kind: 'too_large' });
          continue;
        }
        oids.push({ i: entries.length, oid: item.oid });
        toRead.push(item.oid);
        entries.push({ name: item.name, kind: 'file' });
        continue;
      }
      entries.push({ name: item.name, kind: item.mode === '120000' ? 'link' : 'other' });
    }
    pending.push({ widget, entries, oids });
  }
  const blobs = toRead.length ? await git.readBlobs(toRead) : new Map<string, Buffer>();
  for (const { widget, entries, oids } of pending) {
    for (const { i, oid } of oids) entries[i] = { ...entries[i]!, data: blobs.get(oid) ?? Buffer.alloc(0) };
    offers.set(widget, entries);
  }
  return { offers, skipped: [...skipped] };
}

/**
 * `offers/<widget>/` of the working folder (for `bin/board library prepare --check`), read through
 * the repo's helper, so that no link is followed. Null when the folder is not there.
 */
export async function offerInFolder(files: RepoFiles, widget: string): Promise<RawEntry[] | null> {
  const folder = `${OFFERS_DIR}/${widget}`;
  const [found] = await files.batch([{ op: 'stat', path: folder }]);
  if (!found?.ok || found.type === 'missing') return null;
  if (found.type !== 'dir') return [{ name: '.', kind: found.type === 'link' ? 'link' : 'other' }];
  const listed = await files.list(folder);
  const reads = listed.filter((e) => e.type === 'file' && ENTRY_FILE_PATTERN.test(e.name));
  const results = await files.batch(reads.map((e) => ({ op: 'read', path: `${folder}/${e.name}`, max: TAKE_FILE_MAX_BYTES })));
  const byName = new Map(reads.map((e, i) => [e.name, results[i]]));
  return listed.map((e): RawEntry => {
    if (e.type === 'dir') return { name: e.name, kind: 'dir' };
    if (e.type === 'link') return { name: e.name, kind: 'link' };
    if (e.type !== 'file') return { name: e.name, kind: 'other' };
    if (!ENTRY_FILE_PATTERN.test(e.name)) return { name: e.name, kind: 'file' };
    const r = byName.get(e.name);
    if (r && !r.ok && r.code === 'EFBIG') return { name: e.name, kind: 'too_large' };
    if (!r?.ok || r.type !== 'file') return { name: e.name, kind: r?.ok && r.type === 'link' ? 'link' : 'other' };
    return { name: e.name, kind: 'file', data: Buffer.from(String(r.data ?? ''), 'base64') };
  });
}
