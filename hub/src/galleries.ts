// The galleries a hub follows: what it has of each, how it gets it, and what
// it shows.
//
// - The build's copy of the product's gallery (gallery/shared) is read at the hub's start;
//   each idea is judged in a worker and kept (`build`). A hub that never reaches the internet lists
//   these all the same.
// - A gallery with an address is fetched from time to time: GALLERY_LIMITS.firstMs after the
//   start, then every GALLERY_LIMITS.everyMs, and when an administrator asks (`hub admin galleries
//   fetch`, which the hub notices within POLL_MS). One gallery after the other, each within its
//   deadline; its index, then the files of each project and then of each idea that is new or changed
//   (at projects/<name>/ and tiles/<name>/), each judged in a worker and kept (`fetch`); an idea that
//   names a project is judged with what the hub has of the gallery's projects then. What the gallery
//   no longer lists goes; one the hub could not fetch now keeps
//   what the hub had; a gallery that fails keeps everything, and its state says why. The rounds run
//   from the hub's start to its end (`start`, hub.ts).
// - An idea the hub has from its build and from a fetch of the same gallery is listed once, in the
//   higher version, and so is a project. One that failed is never listed, and the administrator sees
//   why. An idea that names a project is shown only while the hub lists that project of its gallery
//   and it is not hidden; the administrator sees why one is left out.
// - An administrator hides an idea, a project (and so every idea that names it) or a whole gallery:
//   `gallery_marks` and `gallery_project_marks`, which no fetch and no build touches.
//
// Everything an idea brings is a stranger's material: it is kept as data, shown as text,
// served only as a preview's document, and taken only through a take, which judges the copy again.

import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { GALLERY_DIR } from '../../gallery/render.mjs';
import { fetchBounded, FetchFailure } from './gallery-fetch.ts';
import { LOCK_TXT, PROJECT_JSON, projectPath, type IndexProject, type ProjectCard, type ProjectInput, type ProjectVerdict } from './gallery-project.ts';
import {
  GALLERY_LIMITS,
  IDEA_JSON,
  IDEA_JUDGE_VERSION,
  ideaPath,
  INDEX_JSON,
  type IdeaCard,
  type IdeaFile,
  type IdeaInput,
  type IdeaVerdict,
  type IndexAnswer,
  type IndexIdea,
} from './gallery-idea.ts';
import type { GallerySetting } from './gallery-settings.ts';
import { PUBLIC_ONLY, systemLookup, type AddressPolicy, type Lookup } from './net-guard.ts';
import { say } from './said.ts';
import { GALLERY_IDEA_ID_PATTERN, galleryIdeaId, galleryProjectId, PLAYBOOK_FILE, PRODUCT_GALLERY, type LibraryFile, type LibraryProblem } from './shared/types.ts';
import { BusyError, type HubWorkers } from './workers.ts';

/** The build's copy of the product's gallery. */
const BUILD_GALLERY_DIR = path.join(GALLERY_DIR, 'shared');
/** How often the hub looks whether an administrator asked for a round. */
const POLL_MS = 30_000;

export type IdeaSource = 'build' | 'fetch';

/** One idea as the hub lists it. */
export interface IdeaRecord {
  /** `gi_<gallery>_<name>`. */
  id: string;
  gallery: string;
  name: string;
  source: IdeaSource;
  version: number;
  digest: string;
  entry: IndexIdea | null;
  card: IdeaCard | null;
  /** Every file, idea.json among them; empty in a list. */
  files: LibraryFile[];
  hasScript: boolean;
  /** Its files hold instructions for the assistant (playbook.md), which no take writes. */
  hasPlaybook: boolean;
  contacts: string[];
  wantsSecrets: string[];
  /** The project of its gallery it names; null for none. */
  project: string | null;
  size: number;
  judgedAt: string;
}

/** One project of a gallery as the hub lists it. */
export interface ProjectRecord {
  /** `gj_<gallery>_<name>`. */
  id: string;
  gallery: string;
  name: string;
  source: IdeaSource;
  version: number;
  digest: string;
  entry: IndexProject | null;
  card: ProjectCard;
  /** The main package as the lock names it. */
  package: string;
  lock: string;
  lockSha256: string;
  projectJson: string;
  judgedAt: string;
}

/** Why an idea that names a project is left out: the project is hidden, failed, or the gallery has none of that name. */
export type LeftOut = { project: string; why: 'hidden' | 'failed' | 'missing' };

/**
 * What the hub did not take of an idea: one
 * that failed, a newer version that failed while an older one stays listed, a version lower than the
 * one listed, one that could not be judged in its time. Kept apart from what is listed, for the
 * administrator to read and to hide.
 */
interface IdeaRefusal {
  id: string;
  gallery: string;
  name: string;
  source: IdeaSource;
  /** 0 when the index did not say one that could be read. */
  version: number;
  title: string;
  problems: LibraryProblem[];
  judgedAt: string;
}

interface IdeaRow {
  gallery: string;
  name: string;
  source: string;
  version: number;
  digest: string;
  judged_by: number;
  entry: string;
  card: string;
  files: string;
  has_script: number;
  /** Not a column: whether the index entry names playbook.md (HAS_PLAYBOOK). */
  has_playbook: number;
  contacts: string;
  wants_secrets: string;
  project: string | null;
  size: number;
  bytes: number;
  judged_at: string;
}

/** Whether an idea's index entry names its instructions for the assistant, read in SQL so that a list needs no files. */
const HAS_PLAYBOOK = `EXISTS (SELECT 1 FROM json_each(entry, '$.files') WHERE json_extract(value, '$.path') = '${PLAYBOOK_FILE}') AS has_playbook`;

interface ProjectRow {
  gallery: string;
  name: string;
  source: string;
  version: number;
  digest: string;
  judged_by: number;
  entry: string;
  card: string;
  package: string;
  lock: string;
  lock_sha256: string;
  project_json: string;
  bytes: number;
  judged_at: string;
}

interface RefusalRow {
  gallery: string;
  name: string;
  source: string;
  version: number;
  title: string;
  problems: string;
  judged_at: string;
}

function parsed<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function recordOf(row: IdeaRow): IdeaRecord {
  return {
    id: galleryIdeaId(row.gallery, row.name),
    gallery: row.gallery,
    name: row.name,
    source: row.source === 'build' ? 'build' : 'fetch',
    version: row.version,
    digest: row.digest,
    entry: parsed<IndexIdea | null>(row.entry, null),
    card: parsed<IdeaCard | null>(row.card, null),
    files: parsed<LibraryFile[]>(row.files, []).filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string'),
    hasScript: row.has_script === 1,
    hasPlaybook: row.has_playbook === 1,
    contacts: parsed<string[]>(row.contacts, []),
    wantsSecrets: parsed<string[]>(row.wants_secrets, []),
    project: row.project,
    size: row.size,
    judgedAt: row.judged_at,
  };
}

function projectRecordOf(row: ProjectRow): ProjectRecord {
  return {
    id: galleryProjectId(row.gallery, row.name),
    gallery: row.gallery,
    name: row.name,
    source: row.source === 'build' ? 'build' : 'fetch',
    version: row.version,
    digest: row.digest,
    entry: parsed<IndexProject | null>(row.entry, null),
    card: parsed<ProjectCard>(row.card, { version: row.version, package: row.package, hosts: [], purpose: { en: '', de: null } }),
    package: row.package,
    lock: row.lock,
    lockSha256: row.lock_sha256,
    projectJson: row.project_json,
    judgedAt: row.judged_at,
  };
}

function refusalOf(row: RefusalRow): IdeaRefusal {
  return {
    id: galleryIdeaId(row.gallery, row.name),
    gallery: row.gallery,
    name: row.name,
    source: row.source === 'build' ? 'build' : 'fetch',
    version: row.version,
    title: row.title,
    problems: parsed<LibraryProblem[]>(row.problems, []),
    judgedAt: row.judged_at,
  };
}

/** What the hub keeps of one idea of one source, to decide whether its index entry is new to it. */
interface KeptIdea {
  /** The listed version, if one is listed. */
  listed: { version: number; digest: string; judgedBy: number; bytes: number } | null;
  /** The last refusal, if there is one. */
  refused: { digest: string; judgedBy: number } | null;
}

/** A gallery's state as the administrator reads it. */
interface GalleryState {
  id: string;
  url: string | null;
  host: string | null;
  askedAt: string | null;
  answeredAt: string | null;
  failedAt: string | null;
  failure: string | null;
  requestedAt: string | null;
  hidden: boolean;
  listed: number;
  failed: number;
}

/** What the hub keeps of galleries, in its database: read by the routes, the index and the administrator's commands. */
export class GalleryStore {
  readonly #db: DatabaseSync;
  readonly settings: readonly GallerySetting[];
  readonly #now: () => number;

  constructor(db: DatabaseSync, settings: readonly GallerySetting[], now: () => number = Date.now) {
    this.#db = db;
    this.settings = settings;
    this.#now = now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  setting(gallery: string): GallerySetting | null {
    return this.settings.find((g) => g.id === gallery) ?? null;
  }

  // --- what the hub has of an idea ----------------------------------------------------------------

  /**
   * An idea that passed: listed with its files, and what was refused of it before goes. One that
   * failed: refused (refuse), and what is listed of it stays.
   */
  keep(gallery: string, source: IdeaSource, entry: IndexIdea, verdict: IdeaVerdict): void {
    if (!verdict.ok) {
      this.refuse(gallery, source, entry.name, { version: entry.version, digest: verdict.digest, title: verdict.card?.en.title ?? entry.en.title, problems: verdict.problems });
      return;
    }
    const files: LibraryFile[] = [{ path: IDEA_JSON, content: verdict.ideaJson }, ...verdict.files];
    const bytes = files.reduce((sum, f) => sum + Buffer.byteLength(f.content, 'utf8'), 0);
    this.#db
      .prepare(
        `INSERT INTO gallery_ideas (gallery, name, source, version, digest, judged_by, entry, card, files, has_script, contacts, wants_secrets, project, size, bytes, judged_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (gallery, name, source) DO UPDATE SET version = excluded.version, digest = excluded.digest, judged_by = excluded.judged_by,
           entry = excluded.entry, card = excluded.card, files = excluded.files, has_script = excluded.has_script, contacts = excluded.contacts,
           wants_secrets = excluded.wants_secrets, project = excluded.project, size = excluded.size, bytes = excluded.bytes, judged_at = excluded.judged_at`,
      )
      .run(
        gallery,
        entry.name,
        source,
        entry.version,
        verdict.digest,
        IDEA_JUDGE_VERSION,
        JSON.stringify(entry),
        JSON.stringify(verdict.card),
        JSON.stringify(files),
        verdict.hasScript ? 1 : 0,
        JSON.stringify(verdict.contacts),
        JSON.stringify(verdict.wantsSecrets),
        verdict.project,
        verdict.size,
        bytes,
        this.#iso(),
      );
    this.#db.prepare('DELETE FROM gallery_refusals WHERE gallery = ? AND name = ? AND source = ?').run(gallery, entry.name, source);
  }

  /**
   * Keeps what was not taken of an idea, with its faults. `digest` is the index entry it was for, so
   * that the same entry is not fetched and judged again; '' to try again at the next round.
   */
  refuse(gallery: string, source: IdeaSource, name: string, refusal: { version: number; digest: string; title: string; problems: readonly LibraryProblem[] }): void {
    this.#db
      .prepare(
        `INSERT INTO gallery_refusals (gallery, name, source, version, digest, judged_by, title, problems, judged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (gallery, name, source) DO UPDATE SET version = excluded.version, digest = excluded.digest, judged_by = excluded.judged_by,
           title = excluded.title, problems = excluded.problems, judged_at = excluded.judged_at`,
      )
      .run(gallery, name, source, refusal.version, refusal.digest, IDEA_JUDGE_VERSION, refusal.title.slice(0, 200), JSON.stringify(refusal.problems), this.#iso());
  }

  /** A listed idea that fails now (judged again by the rules of now, at a take or in a round): no longer listed, refused with its faults. */
  unlist(gallery: string, name: string, source: IdeaSource, refusal: { version: number; digest: string; title: string; problems: readonly LibraryProblem[] }): void {
    this.#db.prepare('DELETE FROM gallery_ideas WHERE gallery = ? AND name = ? AND source = ?').run(gallery, name, source);
    this.refuse(gallery, source, name, refusal);
  }

  /** What the hub keeps of a gallery's ideas from one source: what is listed and what was refused, by name. */
  kept(gallery: string, source: IdeaSource): Map<string, KeptIdea> {
    const out = new Map<string, KeptIdea>();
    const listed = this.#db.prepare('SELECT name, version, digest, judged_by, bytes FROM gallery_ideas WHERE gallery = ? AND source = ?').all(gallery, source) as { name: string; version: number; digest: string; judged_by: number; bytes: number }[];
    for (const r of listed) out.set(r.name, { listed: { version: r.version, digest: r.digest, judgedBy: r.judged_by, bytes: r.bytes }, refused: null });
    const refused = this.#db.prepare('SELECT name, digest, judged_by FROM gallery_refusals WHERE gallery = ? AND source = ?').all(gallery, source) as { name: string; digest: string; judged_by: number }[];
    for (const r of refused) out.set(r.name, { listed: out.get(r.name)?.listed ?? null, refused: { digest: r.digest, judgedBy: r.judged_by } });
    return out;
  }

  /** Drops what is listed and refused of a gallery's source but `names`; how many listed ones went. */
  dropOthers(gallery: string, source: IdeaSource, names: ReadonlySet<string>): number {
    const keep = JSON.stringify([...names]);
    this.#db.prepare('DELETE FROM gallery_refusals WHERE gallery = ? AND source = ? AND name NOT IN (SELECT value FROM json_each(?))').run(gallery, source, keep);
    return this.#db.prepare('DELETE FROM gallery_ideas WHERE gallery = ? AND source = ? AND name NOT IN (SELECT value FROM json_each(?))').run(gallery, source, keep).changes as number;
  }

  // --- what the hub has of a project -------------------------------------------------------------

  /** A project that passed: listed with its files, and what was refused of it before goes. One that failed: refused, and what is listed of it stays. */
  keepProject(gallery: string, source: IdeaSource, entry: IndexProject, verdict: ProjectVerdict): void {
    if (!verdict.ok || !verdict.card) {
      this.refuseProject(gallery, source, entry.name, { version: entry.version, digest: verdict.digest, problems: verdict.problems });
      return;
    }
    const bytes = Buffer.byteLength(verdict.projectJson, 'utf8') + Buffer.byteLength(verdict.lock, 'utf8');
    this.#db
      .prepare(
        `INSERT INTO gallery_projects (gallery, name, source, version, digest, judged_by, entry, card, package, lock, lock_sha256, project_json, bytes, judged_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (gallery, name, source) DO UPDATE SET version = excluded.version, digest = excluded.digest, judged_by = excluded.judged_by,
           entry = excluded.entry, card = excluded.card, package = excluded.package, lock = excluded.lock, lock_sha256 = excluded.lock_sha256,
           project_json = excluded.project_json, bytes = excluded.bytes, judged_at = excluded.judged_at`,
      )
      .run(gallery, entry.name, source, entry.version, verdict.digest, IDEA_JUDGE_VERSION, JSON.stringify(entry), JSON.stringify(verdict.card), verdict.package, verdict.lock, verdict.lockSha256, verdict.projectJson, bytes, this.#iso());
    this.#db.prepare('DELETE FROM gallery_project_refusals WHERE gallery = ? AND name = ? AND source = ?').run(gallery, entry.name, source);
  }

  refuseProject(gallery: string, source: IdeaSource, name: string, refusal: { version: number; digest: string; problems: readonly LibraryProblem[] }): void {
    this.#db
      .prepare(
        `INSERT INTO gallery_project_refusals (gallery, name, source, version, digest, judged_by, problems, judged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (gallery, name, source) DO UPDATE SET version = excluded.version, digest = excluded.digest, judged_by = excluded.judged_by,
           problems = excluded.problems, judged_at = excluded.judged_at`,
      )
      .run(gallery, name, source, refusal.version, refusal.digest, IDEA_JUDGE_VERSION, JSON.stringify(refusal.problems), this.#iso());
  }

  /** A listed project that fails now: no longer listed, refused with its faults (its ideas are left out with it). */
  unlistProject(gallery: string, name: string, source: IdeaSource, refusal: { version: number; digest: string; problems: readonly LibraryProblem[] }): void {
    this.#db.prepare('DELETE FROM gallery_projects WHERE gallery = ? AND name = ? AND source = ?').run(gallery, name, source);
    this.refuseProject(gallery, source, name, refusal);
  }

  keptProjects(gallery: string, source: IdeaSource): Map<string, KeptIdea> {
    const out = new Map<string, KeptIdea>();
    const listed = this.#db.prepare('SELECT name, version, digest, judged_by, bytes FROM gallery_projects WHERE gallery = ? AND source = ?').all(gallery, source) as { name: string; version: number; digest: string; judged_by: number; bytes: number }[];
    for (const r of listed) out.set(r.name, { listed: { version: r.version, digest: r.digest, judgedBy: r.judged_by, bytes: r.bytes }, refused: null });
    const refused = this.#db.prepare('SELECT name, digest, judged_by FROM gallery_project_refusals WHERE gallery = ? AND source = ?').all(gallery, source) as { name: string; digest: string; judged_by: number }[];
    for (const r of refused) out.set(r.name, { listed: out.get(r.name)?.listed ?? null, refused: { digest: r.digest, judgedBy: r.judged_by } });
    return out;
  }

  dropOtherProjects(gallery: string, source: IdeaSource, names: ReadonlySet<string>): number {
    const keep = JSON.stringify([...names]);
    this.#db.prepare('DELETE FROM gallery_project_refusals WHERE gallery = ? AND source = ? AND name NOT IN (SELECT value FROM json_each(?))').run(gallery, source, keep);
    return this.#db.prepare('DELETE FROM gallery_projects WHERE gallery = ? AND source = ? AND name NOT IN (SELECT value FROM json_each(?))').run(gallery, source, keep).changes as number;
  }

  /**
   * A project of a gallery as the hub lists it, in the higher version of its two sources (the build's
   * when both have the same); null when it lists none. With `visibleOnly`, also null when it, or its
   * gallery, is hidden.
   */
  project(gallery: string, name: string, visibleOnly = true): ProjectRecord | null {
    if (visibleOnly && (this.#hidden().galleries.has(gallery) || this.projectHidden(gallery, name))) return null;
    const row = this.#db.prepare("SELECT * FROM gallery_projects WHERE gallery = ? AND name = ? ORDER BY version DESC, CASE source WHEN 'build' THEN 0 ELSE 1 END LIMIT 1").get(gallery, name) as ProjectRow | undefined;
    return row ? projectRecordOf(row) : null;
  }

  /** The projects of a gallery for judging its ideas: `ok` for one listed, `failed` for one only refused. Hidden ones count as they are: hiding is not judging. */
  projectStandings(gallery: string): Record<string, 'ok' | 'failed'> {
    const out: Record<string, 'ok' | 'failed'> = {};
    for (const r of this.#db.prepare('SELECT DISTINCT name FROM gallery_project_refusals WHERE gallery = ?').all(gallery) as { name: string }[]) out[r.name] = 'failed';
    for (const r of this.#db.prepare('SELECT DISTINCT name FROM gallery_projects WHERE gallery = ?').all(gallery) as { name: string }[]) out[r.name] = 'ok';
    return out;
  }

  /** The projects shown with their ideas: listed, of a gallery followed and not hidden, the project not hidden; by `<gallery>/<name>`. */
  #visibleProjects(): Set<string> {
    const hidden = this.#hidden();
    const marks = new Set((this.#db.prepare('SELECT gallery, name FROM gallery_project_marks').all() as { gallery: string; name: string }[]).map((r) => `${r.gallery}/${r.name}`));
    const rows = this.#db.prepare('SELECT DISTINCT gallery, name FROM gallery_projects').all() as { gallery: string; name: string }[];
    return new Set(rows.filter((r) => !hidden.galleries.has(r.gallery) && !marks.has(`${r.gallery}/${r.name}`)).map((r) => `${r.gallery}/${r.name}`));
  }

  /** Why an idea that names a project is not shown; null when it is (or names none). */
  #leftOut(gallery: string, project: string | null, visible: ReadonlySet<string>): LeftOut | null {
    if (project === null || visible.has(`${gallery}/${project}`)) return null;
    if (this.projectHidden(gallery, project)) return { project, why: 'hidden' };
    const listed = this.#db.prepare('SELECT 1 FROM gallery_projects WHERE gallery = ? AND name = ? LIMIT 1').get(gallery, project) !== undefined;
    if (listed) return { project, why: 'hidden' };
    const refused = this.#db.prepare('SELECT 1 FROM gallery_project_refusals WHERE gallery = ? AND name = ? LIMIT 1').get(gallery, project) !== undefined;
    return { project, why: refused ? 'failed' : 'missing' };
  }

  knownProject(gallery: string, name: string): boolean {
    return (
      this.#db.prepare('SELECT 1 FROM gallery_projects WHERE gallery = ? AND name = ? LIMIT 1').get(gallery, name) !== undefined ||
      this.#db.prepare('SELECT 1 FROM gallery_project_refusals WHERE gallery = ? AND name = ? LIMIT 1').get(gallery, name) !== undefined
    );
  }

  /** Hides a project, and so every idea of its gallery that names it; it stays hidden across fetches and builds. */
  hideProject(gallery: string, name: string): void {
    this.#db.prepare('INSERT INTO gallery_project_marks (gallery, name, hidden_at) VALUES (?, ?, ?) ON CONFLICT (gallery, name) DO NOTHING').run(gallery, name, this.#iso());
    const ideas = this.#db.prepare('SELECT DISTINCT name FROM gallery_ideas WHERE gallery = ? AND project = ?').all(gallery, name) as { name: string }[];
    for (const idea of ideas) this.#db.prepare('DELETE FROM library_vectors WHERE entry_id = ?').run(galleryIdeaId(gallery, idea.name));
  }

  showProject(gallery: string, name: string): void {
    this.#db.prepare('DELETE FROM gallery_project_marks WHERE gallery = ? AND name = ?').run(gallery, name);
  }

  projectHidden(gallery: string, name: string): boolean {
    return this.#db.prepare('SELECT 1 FROM gallery_project_marks WHERE gallery = ? AND name = ?').get(gallery, name) !== undefined;
  }

  /** Every project listed of a gallery the hub follows, with whether it is hidden and which ideas name it, for the administrator. */
  allProjects(): (ProjectRecord & { hidden: boolean; ideas: string[] })[] {
    const order = this.settings.map((g) => g.id);
    const rows = this.#db.prepare('SELECT * FROM gallery_projects WHERE gallery IN (SELECT value FROM json_each(?))').all(JSON.stringify(order)) as unknown as ProjectRow[];
    const hidden = this.#hidden();
    return rows
      .map((row) => ({
        ...projectRecordOf(row),
        hidden: hidden.galleries.has(row.gallery) || this.projectHidden(row.gallery, row.name),
        ideas: (this.#db.prepare('SELECT DISTINCT name FROM gallery_ideas WHERE gallery = ? AND project = ? ORDER BY name').all(row.gallery, row.name) as { name: string }[]).map((r) => r.name),
      }))
      .sort((a, b) => order.indexOf(a.gallery) - order.indexOf(b.gallery) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.source < b.source ? -1 : 1));
  }

  /** Everything refused of a gallery's projects, with its faults, for the administrator. */
  projectRefusals(): { id: string; gallery: string; name: string; source: IdeaSource; version: number; problems: LibraryProblem[]; judgedAt: string; besideListed: boolean }[] {
    const order = this.settings.map((g) => g.id);
    const rows = this.#db.prepare('SELECT gallery, name, source, version, problems, judged_at FROM gallery_project_refusals WHERE gallery IN (SELECT value FROM json_each(?))').all(JSON.stringify(order)) as { gallery: string; name: string; source: string; version: number; problems: string; judged_at: string }[];
    return rows.map((row) => ({
      id: galleryProjectId(row.gallery, row.name),
      gallery: row.gallery,
      name: row.name,
      source: row.source === 'build' ? 'build' : 'fetch',
      version: row.version,
      problems: parsed<LibraryProblem[]>(row.problems, []),
      judgedAt: row.judged_at,
      besideListed: this.#db.prepare('SELECT 1 FROM gallery_projects WHERE gallery = ? AND name = ? AND source = ?').get(row.gallery, row.name, row.source) !== undefined,
    }));
  }

  /**
   * At the start: what the hub has of galleries it no longer follows goes (what an administrator hid
   * stays); and of a followed gallery whose address was taken away or changed, what was fetched from
   * the old one goes, its state with it: the product's own is then its build's copy alone.
   * Returns how many listed ideas went.
   */
  forgetUnfollowed(): number {
    const followed = JSON.stringify(this.settings.map((g) => g.id));
    let gone = this.#db.prepare('DELETE FROM gallery_ideas WHERE gallery NOT IN (SELECT value FROM json_each(?))').run(followed).changes as number;
    this.#db.prepare('DELETE FROM gallery_refusals WHERE gallery NOT IN (SELECT value FROM json_each(?))').run(followed);
    this.#db.prepare('DELETE FROM gallery_projects WHERE gallery NOT IN (SELECT value FROM json_each(?))').run(followed);
    this.#db.prepare('DELETE FROM gallery_project_refusals WHERE gallery NOT IN (SELECT value FROM json_each(?))').run(followed);
    this.#db.prepare('DELETE FROM gallery_sources WHERE gallery NOT IN (SELECT value FROM json_each(?))').run(followed);
    for (const setting of this.settings) {
      const before = this.#db.prepare('SELECT url FROM gallery_sources WHERE gallery = ?').get(setting.id) as { url: string } | undefined;
      if (setting.url === null || before?.url !== setting.url) {
        gone += this.#db.prepare("DELETE FROM gallery_ideas WHERE gallery = ? AND source = 'fetch'").run(setting.id).changes as number;
        this.#db.prepare("DELETE FROM gallery_refusals WHERE gallery = ? AND source = 'fetch'").run(setting.id);
        this.#db.prepare("DELETE FROM gallery_projects WHERE gallery = ? AND source = 'fetch'").run(setting.id);
        this.#db.prepare("DELETE FROM gallery_project_refusals WHERE gallery = ? AND source = 'fetch'").run(setting.id);
        this.#db.prepare('DELETE FROM gallery_sources WHERE gallery = ?').run(setting.id);
      }
      if (setting.url) this.#db.prepare('INSERT INTO gallery_sources (gallery, url) VALUES (?, ?) ON CONFLICT (gallery) DO NOTHING').run(setting.id, setting.url);
    }
    return gone;
  }

  // --- what is shown ---------------------------------------------------------------

  #hidden(): { galleries: Set<string>; ideas: Set<string> } {
    const rows = this.#db.prepare('SELECT gallery, name FROM gallery_marks WHERE hidden_at IS NOT NULL').all() as { gallery: string; name: string }[];
    return { galleries: new Set(rows.filter((r) => r.name === '').map((r) => r.gallery)), ideas: new Set(rows.filter((r) => r.name !== '').map((r) => `${r.gallery}/${r.name}`)) };
  }

  /**
   * The ideas everyone sees: listed, of a gallery the hub follows, not hidden, each once in its higher
   * version (the build's when both have the same), in the order of GALLERIES and by name; one that
   * names a project only while that project is shown. Without their files, unless `withFiles`.
   */
  visible(withFiles = false, only?: { gallery: string; name: string }): IdeaRecord[] {
    const order = this.settings.map((g) => g.id);
    if (order.length === 0) return [];
    // A list needs neither the files nor the index entry: they are read for one idea only.
    const columns = withFiles ? `*, ${HAS_PLAYBOOK}` : `gallery, name, source, version, digest, judged_by, 'null' AS entry, card, '[]' AS files, has_script, ${HAS_PLAYBOOK}, contacts, wants_secrets, project, size, bytes, judged_at`;
    const where = only ? ' AND gallery = ? AND name = ?' : '';
    const rows = this.#db
      .prepare(`SELECT ${columns} FROM gallery_ideas WHERE gallery IN (SELECT value FROM json_each(?))${where}`)
      .all(JSON.stringify(order), ...(only ? [only.gallery, only.name] : [])) as unknown as IdeaRow[];
    const hidden = this.#hidden();
    const best = new Map<string, IdeaRow>();
    for (const row of rows) {
      if (hidden.galleries.has(row.gallery) || hidden.ideas.has(`${row.gallery}/${row.name}`)) continue;
      const key = `${row.gallery}/${row.name}`;
      const other = best.get(key);
      if (!other || row.version > other.version || (row.version === other.version && row.source === 'build')) best.set(key, row);
    }
    const projects = [...best.values()].some((row) => row.project !== null) ? this.#visibleProjects() : new Set<string>();
    return [...best.values()]
      .filter((row) => row.project === null || projects.has(`${row.gallery}/${row.project}`))
      .sort((a, b) => order.indexOf(a.gallery) - order.indexOf(b.gallery) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(recordOf);
  }

  /** One idea everyone sees, with its files; null when there is none (or it is hidden, failed, of a gallery not followed). */
  idea(id: string): IdeaRecord | null {
    const match = GALLERY_IDEA_ID_PATTERN.exec(id);
    if (!match) return null;
    return this.visible(true, { gallery: match[1]!, name: match[2]! })[0] ?? null;
  }

  /**
   * Where an idea stands for whoever took it: listed now; hidden by an administrator (the idea, the
   * project it names, or its gallery); or gone otherwise (the gallery no longer lists it, it failed its
   * check, its gallery is followed no more).
   */
  standing(id: string): 'listed' | 'hidden' | 'gone' {
    const match = GALLERY_IDEA_ID_PATTERN.exec(id);
    if (!match) return 'gone';
    const [, gallery = '', name = ''] = match;
    const hidden = this.#hidden();
    if (hidden.galleries.has(gallery) || hidden.ideas.has(`${gallery}/${name}`)) return 'hidden';
    const projects = this.#db.prepare('SELECT DISTINCT project FROM gallery_ideas WHERE gallery = ? AND name = ? AND project IS NOT NULL').all(gallery, name) as { project: string }[];
    if (projects.some((p) => this.projectHidden(gallery, p.project))) return 'hidden';
    return this.visible(false, { gallery, name }).length > 0 ? 'listed' : 'gone';
  }

  /** The keys of what the index embeds: each visible idea in each language its card has. */
  slots(): { id: string; lang: string; key: string }[] {
    const out: { id: string; lang: string; key: string }[] = [];
    for (const idea of this.visible()) {
      for (const lang of ['en', 'de'] as const) if (lang === 'en' || idea.card?.de) out.push({ id: idea.id, lang, key: `${idea.version}:${idea.digest}` });
    }
    return out;
  }

  // --- the administrator's marks and the takes --------------------------------------------

  /** Whether the hub has this idea at all (listed or refused), for the administrator. */
  known(gallery: string, name: string): boolean {
    return (
      this.#db.prepare('SELECT 1 FROM gallery_ideas WHERE gallery = ? AND name = ? LIMIT 1').get(gallery, name) !== undefined ||
      this.#db.prepare('SELECT 1 FROM gallery_refusals WHERE gallery = ? AND name = ? LIMIT 1').get(gallery, name) !== undefined
    );
  }

  /** Hides an idea, or with `name` '' a whole gallery; it stays hidden across fetches and builds. */
  hide(gallery: string, name: string): void {
    this.#db
      .prepare('INSERT INTO gallery_marks (gallery, name, hidden_at, taken) VALUES (?, ?, ?, 0) ON CONFLICT (gallery, name) DO UPDATE SET hidden_at = COALESCE(hidden_at, excluded.hidden_at)')
      .run(gallery, name, this.#iso());
    // Its vectors go now; the index's next round would take them too.
    if (name) this.#db.prepare('DELETE FROM library_vectors WHERE entry_id = ?').run(galleryIdeaId(gallery, name));
    else this.#db.prepare("DELETE FROM library_vectors WHERE entry_id LIKE ? ESCAPE '\\'").run(`gi\\_${gallery}\\_%`);
  }

  show(gallery: string, name: string): void {
    this.#db.prepare('UPDATE gallery_marks SET hidden_at = NULL WHERE gallery = ? AND name = ?').run(gallery, name);
  }

  hidden(gallery: string, name: string): boolean {
    const row = this.#db.prepare('SELECT hidden_at FROM gallery_marks WHERE gallery = ? AND name = ?').get(gallery, name) as { hidden_at: string | null } | undefined;
    return (row?.hidden_at ?? null) !== null;
  }

  /** How often each idea was taken, by `<gallery>/<name>`: one read for a whole list. */
  takenCounts(): Map<string, number> {
    const rows = this.#db.prepare("SELECT gallery, name, taken FROM gallery_marks WHERE name <> '' AND taken > 0").all() as { gallery: string; name: string; taken: number }[];
    return new Map(rows.map((r) => [`${r.gallery}/${r.name}`, r.taken]));
  }

  taken(gallery: string, name: string): number {
    return (this.#db.prepare('SELECT taken FROM gallery_marks WHERE gallery = ? AND name = ?').get(gallery, name) as { taken: number } | undefined)?.taken ?? 0;
  }

  noteTaken(gallery: string, name: string): void {
    this.#db.prepare('INSERT INTO gallery_marks (gallery, name, hidden_at, taken) VALUES (?, ?, NULL, 1) ON CONFLICT (gallery, name) DO UPDATE SET taken = taken + 1').run(gallery, name);
  }

  // --- the state of each gallery, which the administrator sees --------------------------------

  asked(gallery: string): void {
    this.#db.prepare('UPDATE gallery_sources SET asked_at = ? WHERE gallery = ?').run(this.#iso(), gallery);
  }

  answered(gallery: string, failure: string | null): void {
    this.#db.prepare('UPDATE gallery_sources SET answered_at = ?, failed_at = CASE WHEN ? IS NULL THEN NULL ELSE ? END, failure = ? WHERE gallery = ?').run(this.#iso(), failure, this.#iso(), failure, gallery);
  }

  failed(gallery: string, failure: string): void {
    this.#db.prepare('UPDATE gallery_sources SET failed_at = ?, failure = ? WHERE gallery = ?').run(this.#iso(), failure, gallery);
  }

  /** An administrator asks for a round now (`hub admin galleries fetch`); the hub that fetches notices it. */
  request(): number {
    return this.#db.prepare('UPDATE gallery_sources SET requested_at = ?').run(this.#iso()).changes as number;
  }

  /** Whether an administrator asked for a round since the last one began. */
  requested(): boolean {
    return this.#db.prepare("SELECT 1 FROM gallery_sources WHERE requested_at IS NOT NULL AND requested_at > COALESCE(asked_at, '')").get() !== undefined;
  }

  states(): GalleryState[] {
    const hidden = this.#hidden();
    return this.settings.map((setting) => {
      const row = this.#db.prepare('SELECT asked_at, answered_at, failed_at, failure, requested_at FROM gallery_sources WHERE gallery = ?').get(setting.id) as
        | { asked_at: string | null; answered_at: string | null; failed_at: string | null; failure: string | null; requested_at: string | null }
        | undefined;
      const listed = (this.#db.prepare('SELECT COUNT(DISTINCT name) AS n FROM gallery_ideas WHERE gallery = ?').get(setting.id) as { n: number }).n;
      const failed = (this.#db.prepare('SELECT COUNT(*) AS n FROM gallery_refusals WHERE gallery = ?').get(setting.id) as { n: number }).n;
      return {
        id: setting.id,
        url: setting.url,
        host: setting.host,
        askedAt: row?.asked_at ?? null,
        answeredAt: row?.answered_at ?? null,
        failedAt: row?.failed_at ?? null,
        failure: row?.failure ?? null,
        requestedAt: row?.requested_at ?? null,
        hidden: hidden.galleries.has(setting.id),
        listed,
        failed,
      };
    });
  }

  /**
   * Every idea listed of a gallery the hub follows, with whether it is hidden, why it is left out for
   * its project, and how often it was taken, for the administrator.
   */
  all(): (IdeaRecord & { hidden: boolean; leftOut: LeftOut | null; taken: number })[] {
    const order = this.settings.map((g) => g.id);
    const rows = this.#db.prepare(`SELECT gallery, name, source, version, digest, judged_by, entry, card, '[]' AS files, has_script, ${HAS_PLAYBOOK}, contacts, wants_secrets, project, size, bytes, judged_at FROM gallery_ideas WHERE gallery IN (SELECT value FROM json_each(?))`).all(JSON.stringify(order)) as unknown as IdeaRow[];
    const hidden = this.#hidden();
    const projects = this.#visibleProjects();
    return rows
      .map((row) => ({ ...recordOf(row), hidden: hidden.galleries.has(row.gallery) || hidden.ideas.has(`${row.gallery}/${row.name}`), leftOut: this.#leftOut(row.gallery, row.project, projects), taken: this.taken(row.gallery, row.name) }))
      .sort((a, b) => order.indexOf(a.gallery) - order.indexOf(b.gallery) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.source < b.source ? -1 : 1));
  }

  /** Everything refused of a gallery the hub follows, with its faults, for the administrator. */
  refusals(): (IdeaRefusal & { hidden: boolean; besideListed: boolean })[] {
    const order = this.settings.map((g) => g.id);
    const rows = this.#db.prepare('SELECT gallery, name, source, version, title, problems, judged_at FROM gallery_refusals WHERE gallery IN (SELECT value FROM json_each(?))').all(JSON.stringify(order)) as unknown as RefusalRow[];
    const hidden = this.#hidden();
    return rows
      .map((row) => ({
        ...refusalOf(row),
        hidden: hidden.galleries.has(row.gallery) || hidden.ideas.has(`${row.gallery}/${row.name}`),
        besideListed: this.#db.prepare('SELECT 1 FROM gallery_ideas WHERE gallery = ? AND name = ? AND source = ?').get(row.gallery, row.name, row.source) !== undefined,
      }))
      .sort((a, b) => order.indexOf(a.gallery) - order.indexOf(b.gallery) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.source < b.source ? -1 : 1));
  }
}

/** The bounds of a round that tests may make smaller. */
type RoundLimit = 'requestMs' | 'galleryMs' | 'everyMs' | 'firstMs' | 'galleryBytes';

/** How the hub fetches (tests give their own policy, lookup, authority and times, in code). */
export interface GalleryFetchOptions {
  policy?: AddressPolicy;
  lookup?: Lookup;
  ca?: string | Buffer | (string | Buffer)[];
  limits?: Partial<Record<RoundLimit, number>>;
  pollMs?: number;
}

interface GalleryHubOptions {
  db: DatabaseSync;
  settings: readonly GallerySetting[];
  workers: HubWorkers;
  /** The build's copy of the product's gallery (tests give their own). */
  buildDir?: string;
  fetch?: GalleryFetchOptions;
  /** What the hub logs: codes, galleries' ids and ideas' names, never a file's text. */
  log: (line: string) => void;
  /** The library changed: events to every page, and the index looks again. */
  changed: () => void;
  now?: () => number;
}

/** What one round of one gallery did. */
interface RoundOutcome {
  gallery: string;
  ok: boolean;
  failure: string | null;
  /** Ideas judged in this round, those that passed, those that failed, and those that went. */
  judged: number;
  listed: number;
  failed: number;
  dropped: number;
}

const failureText = (error: unknown): string => (error instanceof FetchFailure ? `${error.code}: ${error.message}` : `failed: ${(error as Error)?.name ?? 'Error'}`).slice(0, 300);

/** The galleries the hub follows, at work: the build's copy, the rounds, and the judgments of a take and a contribution. */
export class GalleryHub {
  readonly store: GalleryStore;
  readonly #workers: HubWorkers;
  readonly #buildDir: string;
  readonly #log: (line: string) => void;
  readonly #changed: () => void;
  readonly #policy: AddressPolicy;
  readonly #lookup: Lookup;
  readonly #ca: GalleryFetchOptions['ca'];
  readonly #limits: Record<RoundLimit, number>;
  readonly #pollMs: number;
  readonly #closing = new AbortController();
  readonly #timers: NodeJS.Timeout[] = [];
  #round: Promise<RoundOutcome[]> | null = null;
  /** The signal the rounds run until (start). */
  #lease: AbortSignal | null = null;

  constructor(options: GalleryHubOptions) {
    this.store = new GalleryStore(options.db, options.settings, options.now);
    this.#workers = options.workers;
    this.#buildDir = options.buildDir ?? BUILD_GALLERY_DIR;
    this.#log = options.log;
    this.#changed = options.changed;
    // The hub's own wiring: public addresses only, the name server's answers, the system's authorities.
    this.#policy = options.fetch?.policy ?? PUBLIC_ONLY;
    this.#lookup = options.fetch?.lookup ?? systemLookup();
    this.#ca = options.fetch?.ca;
    this.#limits = {
      requestMs: GALLERY_LIMITS.requestMs,
      galleryMs: GALLERY_LIMITS.galleryMs,
      everyMs: GALLERY_LIMITS.everyMs,
      firstMs: GALLERY_LIMITS.firstMs,
      galleryBytes: GALLERY_LIMITS.galleryBytes,
      ...options.fetch?.limits,
    };
    this.#pollMs = options.fetch?.pollMs ?? POLL_MS;
    this.store.forgetUnfollowed();
  }

  get settings(): readonly GallerySetting[] {
    return this.store.settings;
  }

  #judge(input: IdeaInput): Promise<IdeaVerdict> {
    return this.#workers.run<IdeaVerdict>('gallery', { op: 'idea', input });
  }

  /**
   * A judgment in a worker, and what became of it: its verdict; or the idea could not be judged in
   * its time (the worker ended it, or the judgment threw), which is that idea's failure alone;
   * or the workers had no room for it now, which is nobody's failure.
   */
  async #judged(input: IdeaInput): Promise<{ verdict: IdeaVerdict } | { notJudged: LibraryProblem } | { notNow: string }> {
    return this.#inWorker(() => this.#judge(input));
  }

  /** A project's judgment in a worker, as an idea's (#judged). */
  async #judgedProject(input: ProjectInput): Promise<{ verdict: ProjectVerdict } | { notJudged: LibraryProblem } | { notNow: string }> {
    return this.#inWorker(() => this.#workers.run<ProjectVerdict>('gallery', { op: 'project', input }));
  }

  async #inWorker<V>(run: () => Promise<V>): Promise<{ verdict: V } | { notJudged: LibraryProblem } | { notNow: string }> {
    try {
      return { verdict: await run() };
    } catch (error) {
      if (error instanceof BusyError && (error.reason === 'waiting' || error.reason === 'closed')) return { notNow: error.message };
      return { notJudged: notJudgedProblem() };
    }
  }

  /**
   * Keeps a judgment of one idea of one source: one that passed is listed; one that
   * failed is refused, and the version listed before stays, unless the version that failed is the
   * one listed (judged again by the rules of now), which then goes. Returns whether it passed.
   */
  #keepJudged(gallery: string, source: IdeaSource, entry: IndexIdea, digest: string, before: KeptIdea | undefined, result: { verdict: IdeaVerdict } | { notJudged: LibraryProblem }, standings: Readonly<Record<string, 'ok' | 'failed'>>): boolean {
    if ('verdict' in result) {
      const verdict = result.verdict;
      if (verdict.ok) {
        this.store.keep(gallery, source, entry, verdict);
        return true;
      }
      // One that fails with a project it names is kept with how that project stood (judgedDigest):
      // judged again when the idea or that standing changes, not at every round.
      const forProject = verdict.namedProject !== null && verdict.problems.some((p) => p.reason === 'project');
      const refusal = { version: entry.version, digest: forProject ? judgedDigest(digest, verdict.namedProject!, standings) : digest, title: verdict.card?.en.title ?? entry.en.title, problems: verdict.problems };
      if (before?.listed && before.listed.digest === digest) this.store.unlist(gallery, entry.name, source, refusal);
      else this.store.refuse(gallery, source, entry.name, refusal);
      this.#log(`gallery.idea-failed ${gallery} ${entry.name}${source === 'build' ? ' (build)' : ''} ${reasons(verdict.problems)}`);
      return false;
    }
    // Not judged in its time: tried again at the next round (or start), never fetched as if judged.
    this.store.refuse(gallery, source, entry.name, { version: entry.version, digest: '', title: entry.en.title, problems: [result.notJudged] });
    this.#log(`gallery.idea-failed ${gallery} ${entry.name}${source === 'build' ? ' (build)' : ''} not_judged`);
    return false;
  }

  /** A project's judgment kept, as an idea's (#keepJudged). */
  #keepJudgedProject(gallery: string, source: IdeaSource, entry: IndexProject, digest: string, before: KeptIdea | undefined, result: { verdict: ProjectVerdict } | { notJudged: LibraryProblem }): boolean {
    if ('verdict' in result) {
      const verdict = result.verdict;
      if (verdict.ok) {
        this.store.keepProject(gallery, source, entry, verdict);
        return true;
      }
      const refusal = { version: entry.version, digest, problems: verdict.problems };
      if (before?.listed && before.listed.digest === digest) this.store.unlistProject(gallery, entry.name, source, refusal);
      else this.store.refuseProject(gallery, source, entry.name, refusal);
      this.#log(`gallery.project-failed ${gallery} ${entry.name}${source === 'build' ? ' (build)' : ''} ${reasons(verdict.problems)}`);
      return false;
    }
    this.store.refuseProject(gallery, source, entry.name, { version: entry.version, digest: '', problems: [result.notJudged] });
    this.#log(`gallery.project-failed ${gallery} ${entry.name}${source === 'build' ? ' (build)' : ''} not_judged`);
    return false;
  }

  /**
   * Whether an index entry is new to the hub: neither the version listed nor the last refusal was of
   * this entry, judged by the rules of now. A version lower than the one listed is refused at once:
   * the hub keeps the higher one; the index can drop the idea, and a later lower version
   * is then a new idea. The same for a project (`project`).
   */
  #isNew(gallery: string, source: IdeaSource, entry: { name: string; version: number; en?: { title: string } }, digest: string, before: KeptIdea | undefined, project = false, standings: Readonly<Record<string, 'ok' | 'failed'>> = {}): boolean {
    if (before?.listed && before.listed.digest === digest && before.listed.judgedBy === IDEA_JUDGE_VERSION) return false;
    if (before?.refused && before.refused.digest === digest && before.refused.judgedBy === IDEA_JUDGE_VERSION) return false;
    // Refused with the project it names standing as it stands now: nothing to judge again.
    const named = before?.refused && before.refused.judgedBy === IDEA_JUDGE_VERSION ? standingIn(before.refused.digest, digest) : null;
    if (named && judgedDigest(digest, named, standings) === before!.refused!.digest) return false;
    if (before?.listed && entry.version < before.listed.version) {
      const sentence = say(project ? 'gallery.problem.project_version_lower' : 'gallery.problem.version_lower', { version: entry.version, listed: before.listed.version });
      // The file that says the version: project.json of a project, idea.json of an idea.
      const problems: LibraryProblem[] = [{ file: project ? PROJECT_JSON : IDEA_JSON, line: null, reason: 'version', message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) }];
      if (project) this.store.refuseProject(gallery, source, entry.name, { version: entry.version, digest, problems });
      else this.store.refuse(gallery, source, entry.name, { version: entry.version, digest, title: entry.en?.title ?? entry.name, problems });
      this.#log(`gallery.${project ? 'project' : 'idea'}-failed ${gallery} ${entry.name}${source === 'build' ? ' (build)' : ''} version`);
      return false;
    }
    return true;
  }

  /**
   * Reads the build's copy and judges each idea whose index entry changed since the hub
   * judged it, in a worker; what the copy no longer has goes. Only while the product's gallery is
   * followed. A copy that cannot be read leaves what the hub had, and says so in the log; an idea
   * that cannot be judged in its time is that idea's failure, and the next goes on.
   */
  async loadBuild(): Promise<void> {
    if (!this.settings.some((g) => g.id === PRODUCT_GALLERY)) return;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await fsp.readFile(path.join(this.#buildDir, INDEX_JSON)));
    } catch {
      this.#log('gallery.build-none the build has no copy of the product\'s gallery');
      if (this.store.dropOthers(PRODUCT_GALLERY, 'build', new Set()) > 0) this.#changed();
      return;
    }
    let changed = false;
    try {
      const index = await this.#workers.run<IndexAnswer>('gallery', { op: 'index', bytes });
      if (!index.ok) {
        this.#log(`gallery.build-skipped ${index.error}`);
        return;
      }
      // The projects first: the ideas that name one are judged with them.
      const keptProjects = this.store.keptProjects(PRODUCT_GALLERY, 'build');
      const projectNames = new Set<string>();
      for (const item of index.projects) {
        if (this.#closing.signal.aborted) return;
        if (!item.ok) {
          if (item.name) {
            projectNames.add(item.name);
            this.store.refuseProject(PRODUCT_GALLERY, 'build', item.name, { version: 0, digest: '', problems: [indexProblem(item.problem, true)] });
            this.#log(`gallery.project-failed product ${item.name} (build) index`);
            changed = true;
          }
          continue;
        }
        const entry = item.entry;
        const digest = item.digest ?? '';
        projectNames.add(entry.name);
        const before = keptProjects.get(entry.name);
        if (!this.#isNew(PRODUCT_GALLERY, 'build', entry, digest, before, true)) continue;
        const files = await readBuildFiles(this.#buildDir, entry.files, (file) => projectPath(entry.name, file));
        const result = await this.#judgedProject({ name: entry.name, entry, files });
        if ('notNow' in result) {
          this.#log(`gallery.build-later ${entry.name}`);
          continue;
        }
        this.#keepJudgedProject(PRODUCT_GALLERY, 'build', entry, digest, before, result);
        changed = true;
      }
      if (this.store.dropOtherProjects(PRODUCT_GALLERY, 'build', projectNames) > 0) changed = true;
      const standings = this.store.projectStandings(PRODUCT_GALLERY);
      const kept = this.store.kept(PRODUCT_GALLERY, 'build');
      const names = new Set<string>();
      for (const item of index.ideas) {
        if (this.#closing.signal.aborted) return;
        if (!item.ok) {
          if (item.name) {
            names.add(item.name);
            this.store.refuse(PRODUCT_GALLERY, 'build', item.name, { version: 0, digest: '', title: item.name, problems: [indexProblem(item.problem)] });
            this.#log(`gallery.idea-failed product ${item.name} (build) index`);
            changed = true;
          }
          continue;
        }
        const entry = item.entry;
        const digest = item.digest ?? '';
        names.add(entry.name);
        const before = kept.get(entry.name);
        if (!this.#isNew(PRODUCT_GALLERY, 'build', entry, digest, before, false, standings)) continue;
        const files = await readBuildFiles(this.#buildDir, entry.files, (file) => ideaPath(entry.name, file));
        const result = await this.#judged({ name: entry.name, entry, files, product: true, projects: standings });
        if ('notNow' in result) {
          // The workers have no room now: what the hub had of this idea stays, and the next start tries again.
          this.#log(`gallery.build-later ${entry.name}`);
          continue;
        }
        this.#keepJudged(PRODUCT_GALLERY, 'build', entry, digest, before, result, standings);
        changed = true;
      }
      if (this.store.dropOthers(PRODUCT_GALLERY, 'build', names) > 0) changed = true;
    } catch (error) {
      this.#log(`gallery.build-failed ${(error as Error).name}`);
    } finally {
      if (changed) this.#changed();
    }
  }

  /**
   * Starts asking by itself: the first round after GALLERY_LIMITS.firstMs, then every everyMs, and
   * whenever an administrator asked. Until `signal` is aborted (when the hub closes, hub.ts), which
   * also ends a round that is going.
   */
  start(signal: AbortSignal): void {
    if (!this.settings.some((g) => g.url)) return;
    this.#lease = signal;
    const stop = () => {
      for (const timer of this.#timers.splice(0)) clearTimeout(timer);
    };
    signal.addEventListener('abort', stop, { once: true });
    const go = () => {
      if (!signal.aborted) void this.round();
    };
    this.#timers.push(setTimeout(go, this.#limits.firstMs), setInterval(go, this.#limits.everyMs), setInterval(() => this.store.requested() && go(), this.#pollMs));
    for (const timer of this.#timers) timer.unref?.();
  }

  /** One round: every gallery with an address, one after the other. A round that is going is joined, never doubled. */
  round(): Promise<RoundOutcome[]> {
    if (this.#round) return this.#round;
    this.#round = (async () => {
      const outcomes: RoundOutcome[] = [];
      try {
        for (const setting of this.settings) {
          if (!setting.url || this.#closing.signal.aborted || this.#lease?.aborted) continue;
          outcomes.push(await this.fetchGallery(setting));
        }
      } finally {
        this.#round = null;
      }
      return outcomes;
    })();
    return this.#round;
  }

  /**
   * Fetches one gallery within its deadline: its index, then the files of each idea that is
   * new or changed, judged in a worker. What the gallery no longer lists goes; what could not be
   * fetched now keeps what the hub had; an idea that fails, or cannot be judged in its time, is that
   * idea's failure alone, and the next goes on. Never throws.
   */
  async fetchGallery(setting: GallerySetting): Promise<RoundOutcome> {
    const outcome: RoundOutcome = { gallery: setting.id, ok: false, failure: null, judged: 0, listed: 0, failed: 0, dropped: 0 };
    if (!setting.url) return { ...outcome, failure: 'no address' };
    const deadline = AbortSignal.any([AbortSignal.timeout(this.#limits.galleryMs), this.#closing.signal, ...(this.#lease ? [this.#lease] : [])]);
    const base = setting.url;
    const fetchOptions = (maxBytes: number) => ({ policy: this.#policy, lookup: this.#lookup, timeoutMs: this.#limits.requestMs, maxBytes, signal: deadline, ...(this.#ca ? { ca: this.#ca } : {}) });
    this.store.asked(setting.id);
    let changed = false;
    const partly: string[] = [];
    try {
      const bytes = await fetchBounded(new URL(`${base}/${INDEX_JSON}`), fetchOptions(GALLERY_LIMITS.indexBytes));
      const index = await this.#workers.run<IndexAnswer>('gallery', { op: 'index', bytes });
      if (!index.ok) throw new Error(`index: ${index.error}`);
      const kept = this.store.kept(setting.id, 'fetch');
      const keptProjects = this.store.keptProjects(setting.id, 'fetch');
      const names = new Set<string>();
      const projectNames = new Set<string>();
      const keepAllNamed = () => {
        for (const other of index.ideas) {
          const name = other.ok ? other.entry.name : other.name;
          if (name) names.add(name);
        }
        for (const other of index.projects) {
          const name = other.ok ? other.entry.name : other.name;
          if (name) projectNames.add(name);
        }
      };
      let held = 0;
      let unnamed = 0;
      for (const [name, k] of kept) if (k.listed && index.ideas.some((i) => (i.ok ? i.entry.name : i.name) === name)) held += k.listed.bytes;
      for (const [name, k] of keptProjects) if (k.listed && index.projects.some((i) => (i.ok ? i.entry.name : i.name) === name)) held += k.listed.bytes;
      let outOfTime = false;
      // The projects first, as the ideas: the ideas that name one are judged with what the hub has of them then.
      for (const item of index.projects) {
        if (deadline.aborted) {
          partly.push('the round ran out of time; the rest keeps what the hub had');
          keepAllNamed();
          outOfTime = true;
          break;
        }
        if (!item.ok) {
          if (item.name) {
            projectNames.add(item.name);
            this.store.refuseProject(setting.id, 'fetch', item.name, { version: 0, digest: '', problems: [indexProblem(item.problem, true)] });
            this.#log(`gallery.project-failed ${setting.id} ${item.name} index`);
            changed = true;
          } else unnamed++;
          continue;
        }
        const entry = item.entry;
        const digest = item.digest ?? '';
        projectNames.add(entry.name);
        const before = keptProjects.get(entry.name);
        if (!this.#isNew(setting.id, 'fetch', entry, digest, before, true)) continue;
        const incoming = entry.files.reduce((sum, f) => sum + f.size, 0);
        const listedBytes = before?.listed?.bytes ?? 0;
        if (held - listedBytes + incoming > this.#limits.galleryBytes) {
          partly.push(`projects/${entry.name}: the gallery holds more than ${Math.round(this.#limits.galleryBytes / 1024 / 1024)} MB of files, the most the hub keeps of one`);
          continue;
        }
        const fetched = await this.#fetchFiles(base, entry.files, (file) => projectPath(entry.name, file), fetchOptions);
        if ('missed' in fetched) {
          partly.push(`projects/${entry.name}: ${fetched.missed}`);
          if (deadline.aborted) {
            keepAllNamed();
            outOfTime = true;
            break;
          }
          continue;
        }
        const result = await this.#judgedProject({ name: entry.name, entry, files: fetched.files });
        if ('notNow' in result) {
          partly.push(`projects/${entry.name}: ${result.notNow}`);
          continue;
        }
        if (this.#keepJudgedProject(setting.id, 'fetch', entry, digest, before, result)) held += incoming - listedBytes;
        else if (before?.listed && before.listed.digest === digest) held -= listedBytes;
        changed = true;
      }
      const standings = this.store.projectStandings(setting.id);
      for (const item of outOfTime ? [] : index.ideas) {
        if (deadline.aborted) {
          partly.push('the round ran out of time; the rest keeps what the hub had');
          // Everything the index lists stays as it was: nothing of it goes for want of time.
          keepAllNamed();
          break;
        }
        if (!item.ok) {
          if (item.name) {
            names.add(item.name);
            this.store.refuse(setting.id, 'fetch', item.name, { version: 0, digest: '', title: item.name, problems: [indexProblem(item.problem)] });
            this.#log(`gallery.idea-failed ${setting.id} ${item.name} index`);
            outcome.failed++;
            changed = true;
          } else unnamed++;
          continue;
        }
        const entry = item.entry;
        const digest = item.digest ?? '';
        names.add(entry.name);
        const before = kept.get(entry.name);
        if (!this.#isNew(setting.id, 'fetch', entry, digest, before, false, standings)) continue;
        const incoming = entry.files.reduce((sum, f) => sum + f.size, 0);
        const listedBytes = before?.listed?.bytes ?? 0;
        if (held - listedBytes + incoming > this.#limits.galleryBytes) {
          partly.push(`${entry.name}: the gallery holds more than ${Math.round(this.#limits.galleryBytes / 1024 / 1024)} MB of files, the most the hub keeps of one`);
          continue;
        }
        const fetched = await this.#fetchFiles(base, entry.files, (file) => ideaPath(entry.name, file), fetchOptions);
        if ('missed' in fetched) {
          partly.push(`${entry.name}: ${fetched.missed}`);
          if (deadline.aborted) {
            keepAllNamed();
            break;
          }
          continue;
        }
        const files = fetched.files;
        const result = await this.#judged({ name: entry.name, entry, files, product: setting.id === PRODUCT_GALLERY, projects: standings });
        if ('notNow' in result) {
          partly.push(`${entry.name}: ${result.notNow}`);
          continue;
        }
        const passed = this.#keepJudged(setting.id, 'fetch', entry, digest, before, result, standings);
        outcome.judged++;
        if (passed) {
          outcome.listed++;
          held += incoming - listedBytes;
        } else {
          outcome.failed++;
          if (before?.listed && before.listed.digest === digest) held -= listedBytes;
        }
        changed = true;
      }
      if (unnamed > 0) partly.push(unnamed === 1 ? "1 idea of the index had no idea's name and was left out" : `${unnamed} ideas of the index had no idea's name and were left out`);
      outcome.dropped = this.store.dropOthers(setting.id, 'fetch', names);
      if (this.store.dropOtherProjects(setting.id, 'fetch', projectNames) > 0) changed = true;
      if (outcome.dropped > 0) changed = true;
      outcome.failure = partly.length ? partly.slice(0, 5).join('; ').slice(0, 600) : null;
      outcome.ok = true;
      this.store.answered(setting.id, outcome.failure);
      this.#log(`gallery.round ${setting.id} judged=${outcome.judged} listed=${outcome.listed} failed=${outcome.failed} dropped=${outcome.dropped}${outcome.failure ? ' partly' : ''}`);
    } catch (error) {
      outcome.failure = error instanceof FetchFailure ? failureText(error) : String((error as Error)?.message ?? error).slice(0, 300);
      this.store.failed(setting.id, outcome.failure);
      this.#log(`gallery.failed ${setting.id} ${error instanceof FetchFailure ? error.code : (error as Error)?.name ?? 'Error'}`);
    } finally {
      if (changed) this.#changed();
    }
    return outcome;
  }

  /**
   * The files an index entry names, each fetched within the size it names; a file larger than that is
   * left out (the judgment names it: the idea's fault), anything else is the moment's (`missed`).
   */
  async #fetchFiles(
    base: string,
    named: readonly { path: string; size: number }[],
    at: (file: string) => string,
    options: (maxBytes: number) => Parameters<typeof fetchBounded>[1],
  ): Promise<{ files: IdeaFile[] } | { missed: string }> {
    const files: IdeaFile[] = [];
    for (const file of named) {
      try {
        files.push({ path: file.path, bytes: await fetchBounded(new URL(`${base}/${at(file.path)}`), options(file.size)) });
      } catch (error) {
        if (error instanceof FetchFailure && error.code === 'too_large') continue;
        return { missed: failureText(error) };
      }
    }
    return { files };
  }

  /**
   * A project judged again at the moment of a take, as an idea is (recheck). One that fails now is no
   * longer listed, and its ideas are left out with it.
   */
  async recheckProject(project: ProjectRecord): Promise<ProjectVerdict | null> {
    if (!project.entry) return null;
    const files: IdeaFile[] = [
      { path: PROJECT_JSON, bytes: new TextEncoder().encode(project.projectJson) },
      { path: LOCK_TXT, bytes: new TextEncoder().encode(project.lock) },
    ];
    const result = await this.#judgedProject({ name: project.name, entry: project.entry, files });
    if ('notNow' in result) throw new BusyError('gallery', 'waiting');
    const verdict = 'verdict' in result ? result.verdict : null;
    if (!verdict || !verdict.ok) {
      const problems = verdict ? verdict.problems : 'notJudged' in result ? [result.notJudged] : [];
      this.store.unlistProject(project.gallery, project.name, project.source, { version: project.version, digest: '', problems });
      this.#log(`gallery.project-failed ${project.gallery} ${project.name} (at a take) ${reasons(problems)}`);
      this.#changed();
      return verdict ?? { name: project.name, version: project.version, ok: false, problems, card: null, package: '', lock: '', lockSha256: '', projectJson: '', digest: '' };
    }
    return verdict;
  }

  /**
   * An idea judged again at the moment of a take:
   * its kept files against its index entry and by the rules of now, with what the hub has of its
   * gallery's projects now. One that fails now, or cannot be
   * judged in its time, is no longer listed. A worker with no room for it now: BusyError, as for every
   * judgment a person waits for.
   */
  async recheck(idea: IdeaRecord): Promise<IdeaVerdict | null> {
    if (!idea.entry) return null;
    const files: IdeaFile[] = idea.files.map((f) => ({ path: f.path, bytes: new TextEncoder().encode(f.content) }));
    const result = await this.#judged({ name: idea.name, entry: idea.entry, files, product: idea.gallery === PRODUCT_GALLERY, projects: this.store.projectStandings(idea.gallery) });
    if ('notNow' in result) throw new BusyError('gallery', 'waiting');
    const verdict = 'verdict' in result ? result.verdict : null;
    if (!verdict || !verdict.ok) {
      const problems = verdict ? verdict.problems : 'notJudged' in result ? [result.notJudged] : [];
      this.store.unlist(idea.gallery, idea.name, idea.source, { version: idea.version, digest: '', title: idea.card?.en.title ?? idea.name, problems });
      this.#log(`gallery.idea-failed ${idea.gallery} ${idea.name} (at a take) ${reasons(problems)}`);
      this.#changed();
      return verdict ?? { name: idea.name, version: idea.version, ok: false, problems, card: idea.card, files: [], ideaJson: '', example: null, hasScript: false, contacts: [], wantsSecrets: [], project: null, namedProject: null, size: 0, digest: '' };
    }
    return verdict;
  }

  /**
   * A folder judged as a gallery's idea would be (a contribution). One that cannot be judged
   * in its time fails with that fault; a worker with no room for it now is BusyError.
   */
  async judgeFolder(input: IdeaInput): Promise<IdeaVerdict> {
    const result = await this.#judged(input);
    if ('notNow' in result) throw new BusyError('gallery', 'waiting');
    if ('verdict' in result) return result.verdict;
    return { name: input.name, version: input.entry.version, ok: false, problems: [result.notJudged], card: null, files: [], ideaJson: '', example: null, hasScript: false, contacts: [], wantsSecrets: [], project: null, namedProject: null, size: 0, digest: '' };
  }

  /** A project's folder judged as a gallery's project would be (a proposal), as judgeFolder. */
  async judgeProjectFolder(input: ProjectInput): Promise<ProjectVerdict> {
    const result = await this.#judgedProject(input);
    if ('notNow' in result) throw new BusyError('gallery', 'waiting');
    if ('verdict' in result) return result.verdict;
    return { name: input.name, version: input.entry.version, ok: false, problems: [result.notJudged], card: null, package: '', lock: '', lockSha256: '', projectJson: '', digest: '' };
  }

  close(): void {
    this.#closing.abort();
    for (const timer of this.#timers.splice(0)) clearTimeout(timer);
  }
}

/** An idea whose judgment did not finish in its time. */
function notJudgedProblem(): LibraryProblem {
  const sentence = say('gallery.problem.not_judged');
  return { file: '.', line: null, reason: 'too_costly', message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

function indexProblem(problem: string, project = false): LibraryProblem {
  const sentence = say(project ? 'gallery.problem.project_index' : 'gallery.problem.index', { problem });
  return { file: INDEX_JSON, line: null, reason: 'index', message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

/** The files an index entry names, from the build's copy: each a regular file within its size, else left out for the judgment to name. */
async function readBuildFiles(dir: string, named: readonly { path: string; size: number }[], at: (file: string) => string): Promise<IdeaFile[]> {
  const files: IdeaFile[] = [];
  for (const file of named) {
    try {
      const full = path.join(dir, at(file.path));
      const stat = await fsp.lstat(full);
      if (stat.isFile() && stat.size <= file.size) files.push({ path: file.path, bytes: new Uint8Array(await fsp.readFile(full)) });
    } catch {
      // missing: the judgment names it
    }
  }
  return files;
}

/** The reasons of a verdict, for the log: codes only. */
function reasons(problems: readonly LibraryProblem[]): string {
  return [...new Set(problems.map((p) => p.reason))].slice(0, 8).join(',');
}

/** The card's text in a language, the English when the card has none in it. */
export function cardTextIn(card: IdeaCard, lang: 'en' | 'de'): { title: string; description: string } {
  return lang === 'de' && card.de ? card.de : card.en;
}


/**
 * The digest a refusal of an idea that fails with the project it names keeps: the index entry's
 * hash, the project's name and how it stood ('ok', 'failed' or 'missing') when it was judged.
 */
function judgedDigest(digest: string, project: string, standings: Readonly<Record<string, 'ok' | 'failed'>>): string {
  return `${digest}|${project}|${standings[project] ?? 'missing'}`;
}

/** The project a refusal's digest (judgedDigest) was judged with, when it is of this index entry; else null. */
function standingIn(kept: string, digest: string): string | null {
  if (!kept.startsWith(`${digest}|`)) return null;
  const project = kept.slice(digest.length + 1).split('|')[0] ?? '';
  return project || null;
}
