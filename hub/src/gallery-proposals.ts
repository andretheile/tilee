// Proposing a person's tile to the product's gallery through the hub's GitHub App at the gallery's
// host (compose.gallery.yaml). Only on a hub with that App; without it nothing is shared with
// everyone.
//
// - A person proposes their own entry: the idea's folder exactly as they saw it is kept here, frozen,
//   with its hash, the handle, the entry and its version, and the consent's version. Nothing leaves
//   the hub then. They can take it back while it waits; at most PROPOSAL_LIMITS.waitingPerAccount
//   waiting per account and waitingOnHub on the hub.
// - A new proposal of an entry replaces the open one: one that waits goes, one sent and open at the
//   gallery is closed there when the new one is sent (replaced_by), one being sent is not replaced.
//   Its name is the one the gallery took the idea by, once it took one, and its version the one card()
//   says (one above what the gallery took or had): a person never types the version.
// - An administrator sends it or declines it (with a sentence for the person, or none). A send judges
//   the folder again with the gallery's rules of now, reads what the gallery has of the name, and
//   makes one branch, one commit and one pull request through the host's API (gallery-host.ts). The
//   commit puts exactly the proposal's files at tiles/<name>/ (at games/<name>/ for one the gallery has
//   there) and nothing else, and leaves nothing of an earlier version there. The person is named by
//   their handle on this hub, as plain text. A tile with instructions for the assistant brings them as
//   playbook.md in its folder, and the pull request says so, with their size, for the maintainers to
//   read them as instructions.
// - A tile that names a project of packages goes with the folder projects/<name>/ the hub made from
//   the person's record when the gallery did not have that project at that lock with those hosts
//   (library-api.ts); the gallery's main branch decides at the send: a project it has so is not sent
//   again, one it has otherwise is changed (its pull request says from which version and which other
//   tiles name it), and a tile proposed for a project the gallery no longer has so is refused.
// - Twice is once: a send claims the proposal first (`sending`, for SEND_LEASE_MS), so that a second
//   send or a second administrator gets 409; a send that broke off between its steps is finished by
//   the next, which finds its branch by name and its commit by its files' hash, and its pull request
//   by its branch.
// - Where a sent one stands is read from the gallery when its list or its person's gallery is
//   opened, at most once a minute per proposal (asked_at, in the database: every process alike),
//   in the background, a few at a time; when the gallery does not answer, the last known state stays.
// - Once the hub knows a pull request is merged (its own merge, or the check finds it merged at the
//   host), it removes the branch it made for that proposal, and no other: one whose name is not the
//   one it makes for the proposal is left. A branch that is gone already, or one the host refuses to
//   remove, does not undo the merge; it is logged with the host's status, never its text.

import { createHash, randomBytes } from 'node:crypto';
import { handleOf } from './account-ids.ts';
import { GalleryHost, HostError, type GalleryAccountSettings, type HOST_LIMITS, type TreeChange } from './gallery-host.ts';
import { GALLERY_LIMITS, IDEA_DIRS, ideaInputOf, IDEA_JSON, IDEA_NAME_PATTERN, TILES_DIR, type IdeaDir, type IdeaInput, type IdeaVerdict } from './gallery-idea.ts';
import { LOCK_TXT, PROJECT_JSON, projectEntryOf, projectPath, readProjectJson, type ProjectInput, type ProjectVerdict } from './gallery-project.ts';
import { say } from './said.ts';
import {
  ENTRY_SCRIPT_PATTERN,
  GALLERY_LICENCE,
  PLAYBOOK_FILE,
  type AdminProposal,
  type GalleryAccountView,
  type LibraryFile,
  type LibraryProblem,
  type ProposalCard,
  type ProposalFailure,
  type ProposalProject,
  type ProposalState,
  type ProposalView,
} from './shared/types.ts';
import { type Database, transaction } from './sqlite-db.ts';
import { BusyError } from './workers.ts';

export const PROPOSAL_LIMITS = {
  /** Proposals that wait for the administrator, per account and on the hub. */
  waitingPerAccount: 5,
  waitingOnHub: 200,
  /** The administrator's sentence when declining. */
  reason: 300,
  /** How often the gallery is asked about one sent proposal, and about the account. */
  checkEveryMs: 60_000,
  /** Sent proposals asked about in one go. */
  checkedAtOnce: 10,
  /** How long a send holds its proposal: after that a send that never ended counts as not going. */
  sendLeaseMs: 5 * 60_000,
  /**
   * The whole of one send's requests to the host: shorter than the lease by more than one request's
   * bound (HOST_LIMITS.requestMs), so that no second send can claim a proposal a send still works on.
   */
  sendMs: 3 * 60_000,
  /** The proposals the administrators' list shows, newest first. */
  listed: 200,
} as const;

const PROPOSAL_ID_PATTERN = /^gp_[A-Za-z0-9_-]{12}$/;

/**
 * The hash of an idea's files as a proposal names them: SHA-256 of their paths and texts, in their
 * order, and after them the files of the project that goes with it, by their paths in the gallery.
 */
export function proposalHash(files: readonly LibraryFile[], project: { name: string; files: readonly LibraryFile[] } | null = null): string {
  const all = [...files.map((f) => [f.path, f.content]), ...(project?.files ?? []).map((f) => [projectPath(project!.name, f.path), f.content])];
  return createHash('sha256').update(JSON.stringify(all)).digest('hex');
}

/** A proposal's project as the hub keeps it: how it stood against the gallery, and its files. */
export interface StoredProject extends ProposalProject {
  files: LibraryFile[];
}

/** A project's folder as files, with the index entry made from them, to be judged; or why it cannot be. */
export function projectInputOf(name: string, files: readonly LibraryFile[]): { input: ProjectInput } | { problems: string[] } {
  const asBytes = files.map((f) => ({ path: f.path, bytes: new TextEncoder().encode(f.content) }));
  const made = projectEntryOf(name, asBytes);
  return 'problems' in made ? made : { input: { name, entry: made.entry, files: asBytes } };
}

const sha256Text = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const x = [...new Set(a)].sort();
  const y = [...new Set(b)].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

interface ProposalRow {
  id: string;
  user_id: string | null;
  handle: string;
  entry_id: string | null;
  entry_version: number;
  name: string;
  idea_version: number;
  title: string;
  files: string;
  hash: string;
  consent: string;
  made_by: string;
  made_at: string;
  state: ProposalState;
  sending_at: string | null;
  reason: string | null;
  problems: string | null;
  failure: string | null;
  replaces: number | null;
  branch: string | null;
  pull: number | null;
  sent_at: string | null;
  ended_at: string | null;
  asked_at: string | null;
  checked_at: string | null;
  check_failed_at: string | null;
  project: string | null;
  replaced_by: string | null;
}

function parsed<T>(text: string | null, fallback: T): T {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** What a person or an administrator asked for, and what came of it. */
export type ProposalOutcome =
  | { ok: true; proposal: AdminProposal }
  | { ok: false; code: 'unknown' | 'not_waiting' | 'sending' | 'not_sent' | 'busy'; state?: ProposalState }
  | { ok: false; code: 'failed'; failure: ProposalFailure; proposal: AdminProposal };

interface ProposalsOptions {
  db: Database;
  settings: GalleryAccountSettings;
  /** Judges a folder as a gallery's idea, in a worker (GalleryHub.judgeFolder); BusyError when the workers have no room. */
  judge: (input: IdeaInput) => Promise<IdeaVerdict>;
  /** Judges a project's folder as a gallery's project, in a worker (GalleryHub.judgeProjectFolder). */
  judgeProject: (input: ProjectInput) => Promise<ProjectVerdict>;
  /** The hub's host, as the pull request names it: `Proposed by <handle> on <host>`. */
  hubHost: string;
  /** The ids of the administrators, who hear of every change. */
  admins: () => readonly string[];
  /** Tells these accounts' open pages that the gallery changed (the `library` event). */
  publish: (users: readonly string[]) => void;
  /** Whether a library entry is still there. */
  entryExists: (id: string) => boolean;
  log: (line: string) => void;
  now?: () => number;
  /** Tests: their stand-in's fetch and smaller bounds. */
  fetch?: typeof fetch;
  hostLimits?: Partial<typeof HOST_LIMITS>;
}

export class GalleryProposals {
  readonly host: GalleryHost;
  readonly #db: Database;
  readonly #options: ProposalsOptions;
  readonly #now: () => number;
  /** Sent proposals to ask the gallery about, and whether a round of asking goes on in this process. */
  readonly #toCheck = new Set<string>();
  #checking: Promise<void> | null = null;
  #accountCheck: Promise<void> | null = null;

  constructor(options: ProposalsOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.host = new GalleryHost({ settings: options.settings, fetch: options.fetch, limits: options.hostLimits, now: this.#now });
  }

  #iso(offset = 0): string {
    return new Date(this.#now() + offset).toISOString();
  }

  #row(id: string): ProposalRow | null {
    return (this.#db.prepare('SELECT * FROM gallery_proposals WHERE id = ?').get(id) as ProposalRow | undefined) ?? null;
  }

  #view(row: ProposalRow): ProposalView {
    return {
      id: row.id,
      state: row.state,
      name: row.name,
      version: row.idea_version,
      madeAt: row.made_at,
      link: row.pull === null ? null : this.host.pullLink(row.pull),
      reason: row.reason,
      problems: parsed<LibraryProblem[]>(row.problems, []),
      entryVersion: row.entry_version,
      galleryHas: this.#galleryHas(row),
    };
  }

  /** The version the gallery had when the last send of a waiting proposal failed for its version; null for none. */
  #galleryHas(row: ProposalRow): number | null {
    if (row.state !== 'waiting') return null;
    const failure = parsed<ProposalFailure | null>(row.failure, null);
    const has = failure?.code === 'version' ? Number(failure.detail) : NaN;
    return Number.isInteger(has) ? has : null;
  }

  #adminView(row: ProposalRow): AdminProposal {
    return {
      ...this.#view(row),
      title: row.title,
      handle: row.handle,
      entry: row.entry_id,
      hash: row.hash,
      consent: row.consent,
      sentAt: row.sent_at,
      checkedAt: row.checked_at,
      checkFailedAt: row.check_failed_at,
      failure: parsed<ProposalFailure | null>(row.failure, null),
      replaces: row.replaces,
      project: this.#project(row),
    };
  }

  /** The proposal's project without its files; null for none. */
  #project(row: ProposalRow): ProposalProject | null {
    const stored = parsed<StoredProject | null>(row.project, null);
    if (!stored) return null;
    const { files: _files, ...project } = stored;
    return project;
  }

  /** The owner and the administrators hear of a change to a proposal. */
  #changed(row: Pick<ProposalRow, 'user_id'> | null): void {
    const users = new Set(this.#options.admins());
    if (row?.user_id) users.add(row.user_id);
    this.#options.publish([...users]);
  }

  // --- the person ------------------------------------------------------------------------------

  /**
   * What a new proposal of an entry starts from (null for an entry never proposed): the card of its
   * last proposal, the name the gallery took it by (which stays), and the version it gets: one above
   * the highest the gallery took, or above the one the gallery had when a send failed for it; one that
   * replaces a proposal the gallery did not take yet has that one's version.
   */
  card(entry: string): ProposalCard | null {
    const rows = this.#db.prepare('SELECT * FROM gallery_proposals WHERE entry_id = ? ORDER BY made_at').all(entry) as unknown as ProposalRow[];
    const last = rows.at(-1);
    if (!last) return null;
    const merged = rows.filter((r) => r.state === 'merged');
    const has = Math.max(0, ...merged.map((r) => r.idea_version), ...rows.map((r) => this.#galleryHas(r) ?? 0));
    const idea = parsed<{ credit?: unknown; en?: { title?: unknown; description?: unknown }; de?: { title?: unknown; description?: unknown } | null } | null>(parsed<LibraryFile[]>(last.files, []).find((f) => f.path === IDEA_JSON)?.content ?? null, null);
    const texts = (t: { title?: unknown; description?: unknown } | null | undefined) => (t && typeof t.title === 'string' && typeof t.description === 'string' ? { title: t.title, description: t.description } : null);
    return {
      name: merged.at(-1)?.name ?? last.name,
      nameFixed: merged.length > 0,
      version: has + 1,
      credit: typeof idea?.credit === 'string' ? idea.credit : null,
      en: texts(idea?.en) ?? { title: last.title, description: '' },
      de: texts(idea?.de),
    };
  }

  /**
   * Keeps a proposal of the folder as the person saw it, at the name and version card() says, and
   * within the bounds of waiting ones. It replaces the entry's open one: one that waits goes, one
   * being sent is not replaced (`sending`), and one sent and open at the gallery stays until this one
   * is sent, which closes it there. Earlier ones of the entry that ended without being sent go.
   */
  propose(input: {
    user: string;
    actor: string;
    entry: { id: string; version: number };
    name: string;
    version: number;
    title: string;
    files: readonly LibraryFile[];
    project: StoredProject | null;
    hash: string;
    consent: string;
  }): { ok: true; proposal: ProposalView } | { ok: false; code: 'sending' | 'account_full' | 'hub_full' } | { ok: false; code: 'name' | 'version'; card: ProposalCard | null } {
    const db = this.#db;
    type Refusal = { ok: false; code: 'sending' | 'account_full' | 'hub_full' } | { ok: false; code: 'name' | 'version'; card: ProposalCard | null };
    const result = transaction(db, (): Refusal | { made: ProposalRow; replaced: ProposalRow | null } => {
      const card = this.card(input.entry.id);
      const open = db.prepare("SELECT * FROM gallery_proposals WHERE entry_id = ? AND state IN ('waiting', 'sending') ORDER BY made_at DESC LIMIT 1").get(input.entry.id) as ProposalRow | undefined;
      // The one that waits is replaced, so it does not count against the bounds.
      const waits = open?.state === 'waiting' ? 1 : 0;
      const mine = (db.prepare("SELECT COUNT(*) AS n FROM gallery_proposals WHERE user_id = ? AND state IN ('waiting', 'sending')").get(input.user) as { n: number }).n - waits;
      const all = (db.prepare("SELECT COUNT(*) AS n FROM gallery_proposals WHERE state IN ('waiting', 'sending')").get() as { n: number }).n - waits;
      if (open?.state === 'sending') return { ok: false, code: 'sending' };
      if (card?.nameFixed && input.name !== card.name) return { ok: false, code: 'name', card };
      if (input.version !== (card?.version ?? 1)) return { ok: false, code: 'version', card };
      if (mine >= PROPOSAL_LIMITS.waitingPerAccount) return { ok: false, code: 'account_full' };
      if (all >= PROPOSAL_LIMITS.waitingOnHub) return { ok: false, code: 'hub_full' };
      if (open) db.prepare('DELETE FROM gallery_proposals WHERE id = ?').run(open.id);
      db.prepare("DELETE FROM gallery_proposals WHERE entry_id = ? AND state IN ('declined', 'refused')").run(input.entry.id);
      const id = `gp_${randomBytes(9).toString('base64url')}`;
      db.prepare(
        `INSERT INTO gallery_proposals (id, user_id, handle, entry_id, entry_version, name, idea_version, title, files, project, hash, consent, made_by, made_at, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')`,
      ).run(id, input.user, handleOf(db, input.user), input.entry.id, input.entry.version, input.name, input.version, input.title.slice(0, 200), JSON.stringify(input.files), input.project ? JSON.stringify(input.project) : null, input.hash, input.consent, input.actor, this.#iso());
      return { made: this.#row(id)!, replaced: open ?? null };
    });
    if ('ok' in result) return result;
    const { made, replaced } = result;
    if (replaced) this.#options.log(`gallery.proposal-replaced ${replaced.id} ${made.id}`);
    this.#options.log(`gallery.proposed ${made.id} ${made.name} v${made.idea_version}`);
    this.#changed(made);
    return { ok: true, proposal: this.#view(made) };
  }

  /** The person takes back the proposal of their entry that waits; it goes. */
  withdraw(user: string, entry: string): 'gone' | 'none' | 'not_waiting' {
    const row = this.#db.prepare("SELECT * FROM gallery_proposals WHERE user_id = ? AND entry_id = ? AND state IN ('waiting', 'sending', 'sent') ORDER BY made_at DESC LIMIT 1").get(user, entry) as ProposalRow | undefined;
    if (!row) return 'none';
    const gone = this.#db.prepare("DELETE FROM gallery_proposals WHERE id = ? AND state = 'waiting'").run(row.id).changes as number;
    if (gone === 0) return 'not_waiting';
    this.#options.log(`gallery.proposal-withdrawn ${row.id}`);
    this.#changed(row);
    return 'gone';
  }

  /** The latest proposal of each of the person's entries, by entry; sent ones are asked about in the background. */
  forUser(user: string): Map<string, ProposalView> {
    const rows = this.#db.prepare('SELECT * FROM gallery_proposals WHERE user_id = ? ORDER BY made_at').all(user) as unknown as ProposalRow[];
    const out = new Map<string, ProposalView>();
    for (const row of rows) if (row.entry_id) out.set(row.entry_id, this.#view(row));
    this.check(rows.filter((r) => r.state === 'sent').map((r) => r.id));
    return out;
  }

  // --- the administrators -----------------------------------------------------------------------

  /** Every proposal, newest first, without files; the sent ones are asked about in the background, and the account too. */
  list(): AdminProposal[] {
    const rows = this.#db
      .prepare(`SELECT ${PROPOSAL_COLUMNS_WITHOUT_FILES} FROM gallery_proposals ORDER BY made_at DESC LIMIT ?`)
      .all(PROPOSAL_LIMITS.listed) as unknown as ProposalRow[];
    this.check(rows.filter((r) => r.state === 'sent').map((r) => r.id));
    this.checkAccount();
    return rows.map((row) => this.#adminView(row));
  }

  /** One proposal with its files and its project's as the person saw them; null when there is none. */
  one(id: string): (AdminProposal & { files: LibraryFile[]; projectFiles: LibraryFile[]; user: string | null }) | null {
    const row = PROPOSAL_ID_PATTERN.test(id) ? this.#row(id) : null;
    if (!row) return null;
    return { ...this.#adminView(row), files: parsed<LibraryFile[]>(row.files, []), projectFiles: parsed<StoredProject | null>(row.project, null)?.files ?? [], user: row.user_id };
  }

  /** An administrator does not send a proposal that waits; the person sees their sentence, or none. */
  decline(id: string, reason: string | null): ProposalOutcome {
    const row = PROPOSAL_ID_PATTERN.test(id) ? this.#row(id) : null;
    if (!row) return { ok: false, code: 'unknown' };
    const done = this.#db.prepare("UPDATE gallery_proposals SET state = 'declined', reason = ?, ended_at = ?, failure = NULL WHERE id = ? AND state = 'waiting'").run(reason, this.#iso(), id).changes as number;
    if (done === 0) return { ok: false, code: row.state === 'sending' ? 'sending' : 'not_waiting', state: row.state };
    this.#options.log(`gallery.proposal-declined ${id}`);
    this.#changed(row);
    return { ok: true, proposal: this.#adminView(this.#row(id)!) };
  }

  /**
   * Sends a proposal that waits to the gallery: judged again, the gallery's version of the name read,
   * then its branch, commit and pull request. What fails puts it back to waiting with the failure;
   * one that fails the check is refused.
   */
  async send(id: string): Promise<ProposalOutcome> {
    if (!PROPOSAL_ID_PATTERN.test(id)) return { ok: false, code: 'unknown' };
    const now = this.#iso();
    const claimed = this.#db
      .prepare("UPDATE gallery_proposals SET state = 'sending', sending_at = ? WHERE id = ? AND (state = 'waiting' OR (state = 'sending' AND sending_at < ?))")
      .run(now, id, this.#iso(-PROPOSAL_LIMITS.sendLeaseMs)).changes as number;
    const row = this.#row(id);
    if (!row) return { ok: false, code: 'unknown' };
    if (claimed === 0) return { ok: false, code: row.state === 'sending' ? 'sending' : 'not_waiting', state: row.state };
    // One whose account or entry went while an earlier send of it broke off goes, unsent.
    if (row.user_id === null || row.entry_id === null) {
      this.#back(id, null);
      this.#changed(null);
      return { ok: false, code: 'unknown' };
    }
    this.#changed(row);
    const files = parsed<LibraryFile[]>(row.files, []);
    const project = parsed<StoredProject | null>(row.project, null);
    // Judged again with the gallery's rules of now, as a contribution is: the tile with its project, and the project's folder that goes with it.
    const input = ideaInputOf(row.name, files);
    let problems: LibraryProblem[] | null = null;
    if ('problems' in input) problems = input.problems.map((message) => ({ file: IDEA_JSON, line: null, reason: 'idea_json', message }));
    else {
      try {
        const verdict = await this.#options.judge({ ...input.input, product: true, projects: project ? { [project.name]: 'ok' } : {} });
        if (!verdict.ok) problems = verdict.problems;
        if (project && project.files.length > 0) {
          const projectInput = projectInputOf(project.name, project.files);
          if ('problems' in projectInput) problems = [...(problems ?? []), ...projectInput.problems.map((message) => ({ file: projectPath(project.name, PROJECT_JSON), line: null, reason: 'project_json' as const, message }))];
          else {
            const judged = await this.#options.judgeProject(projectInput.input);
            if (!judged.ok) problems = [...(problems ?? []), ...judged.problems.map((p) => ({ ...p, file: projectPath(project.name, p.file === '.' ? '' : p.file) }))];
          }
        }
      } catch (error) {
        if (!(error instanceof BusyError)) throw error;
        this.#back(id, null);
        return { ok: false, code: 'busy' };
      }
    }
    if (problems) {
      this.#db.prepare("UPDATE gallery_proposals SET state = 'refused', problems = ?, ended_at = ?, sending_at = NULL, failure = NULL WHERE id = ?").run(JSON.stringify(problems), this.#iso(), id);
      this.#options.log(`gallery.proposal-refused ${id} ${[...new Set(problems.map((p) => p.reason))].slice(0, 8).join(',')}`);
      this.#changed(row);
      return { ok: true, proposal: this.#adminView(this.#row(id)!) };
    }
    try {
      const sent = await this.#sendToHost(row, files, project);
      if ('gone' in sent) {
        // The gallery does not have the project the tile was proposed for as it was: nothing a send can change.
        const sentence = say('gallery.problem.project_gone', { name: sent.gone });
        const refused: LibraryProblem[] = [{ file: projectPath(sent.gone, ''), line: null, reason: 'project', message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) }];
        this.#db.prepare("UPDATE gallery_proposals SET state = 'refused', problems = ?, ended_at = ?, sending_at = NULL, failure = NULL WHERE id = ?").run(JSON.stringify(refused), this.#iso(), id);
        this.#options.log(`gallery.proposal-refused ${id} project`);
        this.#changed(row);
        return { ok: true, proposal: this.#adminView(this.#row(id)!) };
      }
      if ('version' in sent || 'projectVersion' in sent) {
        const failure: ProposalFailure = 'version' in sent
          ? { code: 'version', status: null, detail: String(sent.version), at: this.#iso() }
          : { code: 'project_version', status: null, detail: String(sent.projectVersion), at: this.#iso() };
        this.#back(id, failure);
        return { ok: false, code: 'failed', failure, proposal: this.#adminView(this.#row(id) ?? row) };
      }
      this.#db
        .prepare(
          "UPDATE gallery_proposals SET state = 'sent', sending_at = NULL, failure = NULL, replaces = ?, branch = ?, pull = ?, sent_at = ?, checked_at = ?, check_failed_at = NULL, asked_at = ? WHERE id = ?",
        )
        .run(sent.replaces, sent.branch, sent.pull, this.#iso(), this.#iso(), this.#iso(), id);
      this.#options.log(`gallery.proposal-sent ${id} pull ${sent.pull}`);
      this.#accountWorks();
      await this.#closeReplaced(row);
      this.#changed(row);
      return { ok: true, proposal: this.#adminView(this.#row(id)!) };
    } catch (error) {
      const failure = this.#failure(error);
      this.#options.log(`gallery.proposal-not-sent ${id} ${failure.code}${failure.status ? ` ${failure.status}` : ''}`);
      this.#back(id, failure);
      const after = this.#row(id);
      this.#changed(row);
      return { ok: false, code: 'failed', failure, proposal: this.#adminView(after ?? row) };
    }
  }

  /**
   * The entry's proposals that were sent before `row` and are still open at the gallery: `row`
   * replaces them, so their pull requests are closed there and their branches removed. One the
   * gallery merged meanwhile is merged; one the host does not close stays sent, and is logged.
   */
  async #closeReplaced(row: ProposalRow): Promise<void> {
    if (row.entry_id === null) return;
    const older = this.#db.prepare("SELECT * FROM gallery_proposals WHERE entry_id = ? AND state = 'sent' AND id <> ? AND pull IS NOT NULL").all(row.entry_id, row.id) as unknown as ProposalRow[];
    for (const old of older) {
      try {
        const closed = await this.host.closePull(old.pull!);
        if (closed.state === 'open') throw new HostError('status', null, 'the pull request is still open');
        this.#db
          .prepare("UPDATE gallery_proposals SET state = ?, ended_at = ?, checked_at = ?, replaced_by = CASE WHEN ? = 'closed' THEN ? ELSE NULL END WHERE id = ? AND state = 'sent'")
          .run(closed.state, this.#iso(), this.#iso(), closed.state, row.id, old.id);
        this.#options.log(`gallery.proposal-${closed.state === 'closed' ? 'replaced-closed' : 'merged'} ${old.id}`);
        await this.#removeBranch(old);
      } catch (error) {
        const code = error instanceof HostError ? `${error.code}${error.status ? ` ${error.status}` : ''}` : ((error as Error)?.name ?? 'Error');
        this.#options.log(`gallery.proposal-not-closed ${old.id} ${code}`);
      }
    }
  }

  /** A send that did not go through: back to waiting with why; one whose account or entry went meanwhile goes. */
  #back(id: string, failure: ProposalFailure | null): void {
    const row = this.#row(id);
    if (!row) return;
    if (row.user_id === null || row.entry_id === null || !this.#options.entryExists(row.entry_id)) {
      this.#db.prepare('DELETE FROM gallery_proposals WHERE id = ?').run(id);
      return;
    }
    this.#db.prepare("UPDATE gallery_proposals SET state = 'waiting', sending_at = NULL, failure = ? WHERE id = ? AND state = 'sending'").run(failure ? JSON.stringify(failure) : null, id);
  }

  /**
   * What the gallery's main branch has of a proposal's project, and so what the send does with it:
   * nothing (none, or the gallery has it at that lock with those hosts), add it, or change it from the
   * version there (with the other tiles that name it); `gone` for a tile proposed for the gallery's
   * project that it no longer has so, `projectVersion` when the gallery has that version or a higher one.
   */
  async #projectAt(head: string, name: string, project: StoredProject | null, inTime: () => void): Promise<ProjectChange | { gone: string } | { projectVersion: number }> {
    if (!project) return { kind: 'none' };
    const host = this.host;
    const thereJson = await host.file(projectPath(project.name, PROJECT_JSON), head);
    inTime();
    const thereLock = thereJson === null ? null : await host.file(projectPath(project.name, LOCK_TXT), head);
    inTime();
    const thereCard = thereJson === null ? null : readProjectJson(thereJson).card;
    const isThere = (lockSha256: string, hosts: readonly string[]) => thereLock !== null && thereCard !== null && sha256Text(thereLock) === lockSha256 && sameSet(thereCard.hosts, hosts);
    if (project.kind === 'there') return isThere(project.lockSha256, project.hosts) ? { kind: 'there', name: project.name } : { gone: project.name };
    const lock = project.files.find((f) => f.path === LOCK_TXT)?.content ?? '';
    const card = readProjectJson(project.files.find((f) => f.path === PROJECT_JSON)?.content ?? '').card;
    if (card && isThere(sha256Text(lock), card.hosts)) return { kind: 'there', name: project.name };
    if (thereJson === null) return { kind: 'new', name: project.name, version: project.to, files: project.files };
    const version = (parsed<{ version?: unknown } | null>(thereJson, null) ?? {}).version;
    const from = Number.isInteger(version) ? (version as number) : 0;
    if (from >= project.to) return { projectVersion: from };
    return { kind: 'changed', name: project.name, version: project.to, from, others: await this.#othersNaming(head, name, project.name, inTime), files: project.files };
  }

  /**
   * Whom a change of a project touches: the other tiles of the gallery's main branch that name it, each
   * by its folder (tiles/<name>, games/<name>).
   * The whole tree in one request; then only the widget.json of each tile with a script (a tile
   * without one runs nothing of a project), at most as many as a gallery has ideas, each read within
   * the send's time. Only names that are a tile's name: a path from the host that is not one is left
   * out. A tree the host did not list whole is a failure of the send (`tree_truncated`): the pull
   * request would not name every tile it touches.
   */
  async #othersNaming(head: string, name: string, project: string, inTime: () => void): Promise<string[]> {
    const listing = await this.host.paths(head);
    inTime();
    if (listing.truncated) throw new SendRefusal('tree_truncated', TILES_DIR);
    const withScript = new Set<string>();
    for (const item of listing.paths) {
      const parts = item.path.split('/');
      if (item.folder || parts.length !== 3 || !IDEA_DIRS.some((dir) => dir === parts[0])) continue;
      const tile = parts[1]!;
      if (tile !== name && IDEA_NAME_PATTERN.test(tile) && ENTRY_SCRIPT_PATTERN.test(parts[2]!)) withScript.add(`${parts[0]}/${tile}`);
    }
    const others: string[] = [];
    for (const tile of [...withScript].sort().slice(0, GALLERY_LIMITS.ideasPerGallery)) {
      const manifest = parsed<{ project?: unknown } | null>(await this.host.file(`${tile}/widget.json`, head), null);
      inTime();
      if (manifest && manifest.project === project) others.push(tile);
    }
    return others;
  }

  /**
   * Where the gallery's main branch has the idea of this name: its folder there, and its idea.json; a
   * game's folder is games/. One it does not have goes to tiles/: what is a game, a maintainer decides.
   */
  async #placeOf(name: string, head: string, inTime: () => void): Promise<{ folder: `${IdeaDir}/${string}`; ideaJson: string | null }> {
    for (const dir of IDEA_DIRS) {
      const ideaJson = await this.host.file(`${dir}/${name}/${IDEA_JSON}`, head);
      inTime();
      if (ideaJson !== null) return { folder: `${dir}/${name}`, ideaJson };
    }
    return { folder: `${TILES_DIR}/${name}`, ideaJson: null };
  }

  /** The requests of one send, in their order; a step a send before took is found and not taken again. */
  async #sendToHost(row: ProposalRow, files: readonly LibraryFile[], project: StoredProject | null): Promise<{ replaces: number | null; branch: string; pull: number } | { version: number } | { projectVersion: number } | { gone: string }> {
    const host = this.host;
    // One deadline for all of a send's requests, checked after each: shorter than the lease.
    const ends = Date.now() + PROPOSAL_LIMITS.sendMs;
    const inTime = (): void => {
      if (Date.now() > ends) throw new SendRefusal('send_time', String(Math.round(PROPOSAL_LIMITS.sendMs / 1000)));
    };
    const { branch: main } = await host.account();
    inTime();
    const head = await host.branchHead(main);
    if (!head) throw new HostError('repository', 404, `the branch ${main} is not there`);
    const { folder, ideaJson: there } = await this.#placeOf(row.name, head, inTime);
    let replaces: number | null = null;
    if (there !== null) {
      const version = (parsed<{ version?: unknown } | null>(there, null) ?? {}).version;
      if (Number.isInteger(version) && (version as number) >= row.idea_version) return { version: version as number };
      if (Number.isInteger(version)) replaces = version as number;
    }
    const change = await this.#projectAt(head, row.name, project, inTime);
    if ('gone' in change || 'projectVersion' in change) return change;
    const branch = branchOf(row);
    const message = commitMessage(row, folder, change, this.#options.hubHost);
    const ours = async (sha: string): Promise<boolean> => {
      const commit = await host.commit(sha);
      return commit.message.split('\n')[0] === message.split('\n')[0] && commit.message.includes(`Files: sha256 ${row.hash}`);
    };
    let at = await host.branchHead(branch);
    if (at === null) {
      const base = await host.commit(head);
      const keep = new Set(files.map((f) => `${folder}/${f.path}`));
      const changes: TreeChange[] = files.map((f) => ({ path: `${folder}/${f.path}`, content: f.content }));
      inTime();
      for (const old of await host.folder(folder, head)) if (!keep.has(old.path)) changes.push({ path: old.path, content: null, folder: old.folder });
      if (change.kind === 'new' || change.kind === 'changed') {
        const kept = new Set(change.files.map((f) => projectPath(change.name, f.path)));
        for (const f of change.files) changes.push({ path: projectPath(change.name, f.path), content: f.content });
        if (change.kind === 'changed') for (const old of await host.folder(projectPath(change.name, '').slice(0, -1), head)) if (!kept.has(old.path)) changes.push({ path: old.path, content: null, folder: old.folder });
      }
      inTime();
      const tree = await host.tree(base.tree, changes);
      const commit = await host.makeCommit(message, tree, head);
      if (!(await host.makeBranch(branch, commit))) at = await host.branchHead(branch);
      else at = commit;
    }
    if (at === null || !(await ours(at))) throw new SendRefusal('branch', branch);
    const title = message.split('\n')[0]!;
    const pull = (await host.openPull(branch)) ?? (await host.makePull(title, pullText(row, folder, replaces, change, files, this.#options.hubHost), branch, main)) ?? (await host.openPull(branch));
    if (pull === null) throw new HostError('status', 422, 'the pull request could not be made');
    return { replaces, branch, pull };
  }

  /** Asks the host to merge a sent proposal's pull request. */
  async merge(id: string): Promise<ProposalOutcome> {
    const row = PROPOSAL_ID_PATTERN.test(id) ? this.#row(id) : null;
    if (!row) return { ok: false, code: 'unknown' };
    if (row.state !== 'sent' || row.pull === null) return { ok: false, code: 'not_sent', state: row.state };
    let failure: ProposalFailure;
    try {
      const merged = await this.host.merge(row.pull);
      if (merged.merged) {
        const ended = this.#db.prepare("UPDATE gallery_proposals SET state = 'merged', ended_at = ?, failure = NULL, checked_at = ?, check_failed_at = NULL WHERE id = ? AND state = 'sent'").run(this.#iso(), this.#iso(), id).changes as number;
        this.#options.log(`gallery.proposal-merged ${id}`);
        this.#changed(row);
        if (ended > 0) await this.#removeBranch(row);
        return { ok: true, proposal: this.#adminView(this.#row(id)!) };
      }
      failure = { code: 'merge', status: merged.status, detail: merged.message, at: this.#iso() };
    } catch (error) {
      failure = this.#failure(error);
    }
    this.#db.prepare('UPDATE gallery_proposals SET failure = ? WHERE id = ?').run(JSON.stringify(failure), id);
    this.#options.log(`gallery.proposal-not-merged ${id} ${failure.code}${failure.status ? ` ${failure.status}` : ''}`);
    // It may have been merged or closed at the gallery meanwhile.
    this.#db.prepare('UPDATE gallery_proposals SET asked_at = NULL WHERE id = ?').run(id);
    this.check([id]);
    this.#changed(row);
    return { ok: false, code: 'failed', failure, proposal: this.#adminView(this.#row(id)!) };
  }

  /**
   * Removes the branch the hub made for a merged or replaced proposal at the host, only when the row names the
   * branch the hub makes for it. Whatever the host answers, the merge stands; the log names the
   * proposal and the host's status alone.
   */
  async #removeBranch(row: ProposalRow): Promise<void> {
    if (row.branch === null || row.branch !== branchOf(row)) {
      this.#options.log(`gallery.branch-not-removed ${row.id} not-ours`);
      return;
    }
    try {
      const done = await this.host.removeBranch(row.branch);
      this.#options.log(`gallery.branch-${done} ${row.id}`);
    } catch (error) {
      const code = error instanceof HostError ? `${error.code}${error.status ? ` ${error.status}` : ''}` : ((error as Error)?.name ?? 'Error');
      this.#options.log(`gallery.branch-not-removed ${row.id} ${code}`);
    }
  }

  #failure(error: unknown): ProposalFailure {
    const at = this.#iso();
    if (error instanceof SendRefusal) return { code: error.code, status: null, detail: error.detail, at };
    if (error instanceof HostError) {
      if (error.code === 'token' || error.code === 'repository') this.#accountFails({ code: error.code, status: error.status, detail: error.detail, at });
      return { code: error.code, status: error.status, detail: error.detail, at };
    }
    return { code: 'network', status: null, detail: (error as Error)?.name ?? 'Error', at };
  }

  // --- what the gallery says ---------------------------------------------------------------------

  /**
   * Asks the gallery about sent proposals, each at most once a minute, a few at a time, in the
   * background: a state that changed is kept and told; one the gallery does not answer for keeps its
   * last state, and since when it has not answered.
   */
  check(ids: readonly string[]): void {
    for (const id of ids) this.#toCheck.add(id);
    if (this.#checking || this.#toCheck.size === 0) return;
    const round = (async () => {
      try {
        let asked = 0;
        while (this.#toCheck.size > 0 && asked < PROPOSAL_LIMITS.checkedAtOnce) {
          const id = this.#toCheck.values().next().value as string;
          this.#toCheck.delete(id);
          const claimed = this.#db
            .prepare("UPDATE gallery_proposals SET asked_at = ? WHERE id = ? AND state = 'sent' AND pull IS NOT NULL AND (asked_at IS NULL OR asked_at <= ?)")
            .run(this.#iso(), id, this.#iso(-PROPOSAL_LIMITS.checkEveryMs)).changes as number;
          if (claimed === 0) continue;
          asked++;
          const row = this.#row(id)!;
          try {
            const pull = await this.host.pull(row.pull!);
            const state: ProposalState = pull.state === 'open' ? 'sent' : pull.state;
            const kept = this.#db
              .prepare("UPDATE gallery_proposals SET state = ?, checked_at = ?, check_failed_at = NULL, ended_at = CASE WHEN ? = 'sent' THEN NULL ELSE ? END WHERE id = ? AND state = 'sent'")
              .run(state, this.#iso(), state, this.#iso(), id).changes as number;
            if (state !== 'sent' || row.check_failed_at !== null) this.#changed(row);
            if (state === 'merged' && kept > 0) await this.#removeBranch(row);
          } catch (error) {
            this.#failure(error);
            this.#db.prepare('UPDATE gallery_proposals SET check_failed_at = COALESCE(check_failed_at, ?) WHERE id = ?').run(this.#iso(), id);
            if (row.check_failed_at === null) this.#changed(row);
          }
        }
        this.#toCheck.clear();
      } catch (error) {
        this.#options.log(`gallery.check-failed ${(error as Error)?.name ?? 'Error'}`);
      }
    })();
    // Cleared after it is set, also when the round ended without waiting for anything.
    const held: Promise<void> = round.finally(() => {
      if (this.#checking === held) this.#checking = null;
    });
    this.#checking = held;
  }

  /** Waits for the asking that goes on (tests). */
  async settled(): Promise<void> {
    while (this.#checking || this.#accountCheck) await (this.#checking ?? this.#accountCheck);
  }

  /** What the host last said of the App, for the administrators. */
  account(): GalleryAccountView {
    const row = this.#db.prepare('SELECT login, checked_at, failure FROM gallery_account WHERE id = 1').get() as { login: string | null; checked_at: string | null; failure: string | null } | undefined;
    return {
      repository: this.host.repositoryPath,
      url: `https://github.com/${this.host.repositoryPath}`,
      appId: this.#options.settings.appId,
      login: row?.login ?? null,
      checkedAt: row?.checked_at ?? null,
      failure: parsed<ProposalFailure | null>(row?.failure ?? null, null),
    };
  }

  /** Asks the host, at most once a minute and in the background, the name the App acts under and whether it may write to the repository. */
  checkAccount(): void {
    if (this.#accountCheck) return;
    this.#db.prepare('INSERT INTO gallery_account (id) VALUES (1) ON CONFLICT (id) DO NOTHING').run();
    const claimed = this.#db.prepare('UPDATE gallery_account SET asked_at = ? WHERE id = 1 AND (asked_at IS NULL OR asked_at <= ?)').run(this.#iso(), this.#iso(-PROPOSAL_LIMITS.checkEveryMs)).changes as number;
    if (claimed === 0) return;
    const asking = (async () => {
      try {
        const account = await this.host.account();
        if (!account.canWrite) this.#accountFails({ code: 'token', status: 403, detail: `${account.login} may not write to ${this.host.repositoryPath}`, at: this.#iso() }, account.login);
        else this.#accountWorks(account.login);
      } catch (error) {
        this.#failure(error);
      }
    })();
    const held: Promise<void> = asking.finally(() => {
      if (this.#accountCheck === held) this.#accountCheck = null;
    });
    this.#accountCheck = held;
  }

  #accountWorks(login?: string): void {
    const before = this.account();
    this.#db.prepare('INSERT INTO gallery_account (id) VALUES (1) ON CONFLICT (id) DO NOTHING').run();
    this.#db.prepare('UPDATE gallery_account SET login = COALESCE(?, login), checked_at = ?, failure = NULL WHERE id = 1').run(login ?? null, this.#iso());
    if (before.failure !== null || (login !== undefined && before.login !== login)) {
      this.#options.log(`gallery.account ${login ?? before.login ?? '?'} works`);
      this.#changed(null);
    }
  }

  #accountFails(failure: ProposalFailure, login?: string): void {
    const before = this.account();
    this.#db.prepare('INSERT INTO gallery_account (id) VALUES (1) ON CONFLICT (id) DO NOTHING').run();
    this.#db.prepare('UPDATE gallery_account SET login = COALESCE(?, login), checked_at = ?, failure = ? WHERE id = 1').run(login ?? null, this.#iso(), JSON.stringify(failure));
    if (before.failure?.code !== failure.code || before.failure?.status !== failure.status) {
      this.#options.log(`gallery.account-failed ${failure.code}${failure.status ? ` ${failure.status}` : ''}`);
      this.#changed(null);
    }
  }
}

/** The branch the hub makes for a proposal at the host: by its name, version and files' hash. */
function branchOf(row: Pick<ProposalRow, 'name' | 'idea_version' | 'hash'>): string {
  return `tile-${row.name}-v${row.idea_version}-${row.hash.slice(0, 12)}`;
}

/** A reason of the hub's own not to send: a branch of the name that is not this proposal's. */
class SendRefusal extends Error {
  readonly code: 'branch' | 'send_time' | 'tree_truncated';
  readonly detail: string;
  constructor(code: 'branch' | 'send_time' | 'tree_truncated', detail: string) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

const PROPOSAL_COLUMNS_WITHOUT_FILES =
  "id, user_id, handle, entry_id, entry_version, name, idea_version, title, '[]' AS files, CASE WHEN project IS NULL THEN NULL ELSE json_set(project, '$.files', json('[]')) END AS project, hash, consent, made_by, made_at, state, sending_at, reason, problems, failure, replaces, branch, pull, sent_at, ended_at, asked_at, checked_at, check_failed_at, replaced_by";

/** What a send does with the project the tile names, as the gallery's main branch decides. */
type ProjectChange =
  | { kind: 'none' }
  | { kind: 'there'; name: string }
  | { kind: 'new'; name: string; version: number; files: LibraryFile[] }
  | { kind: 'changed'; name: string; version: number; from: number; others: string[]; files: LibraryFile[] };

/**
 * The commit's message. Made of what the hub knows to be safe: the tile's name (its pattern), its
 * version, the licence, the consent's version, the files' hash, the handle and the hub's host; never
 * a text the person typed. The handle is plain text, never after an "@".
 */
function commitMessage(row: ProposalRow, folder: string, change: ProjectChange, hubHost: string): string {
  const project = change.kind === 'new' || change.kind === 'changed' ? `, projects/${change.name}: version ${change.version}` : '';
  return [
    `${folder}: version ${row.idea_version}${project}`,
    '',
    `Proposed by ${row.handle} on ${hubHost}.`,
    `Licence: ${GALLERY_LICENCE}. Consent: version ${row.consent}.`,
    `Files: sha256 ${row.hash}`,
    '',
  ].join('\n');
}

/**
 * The pull request's text, of the same safe parts; each value in a code span, so that nothing in it is
 * read as Markdown or names anybody. A project's purpose is the person's text: it is in its files only.
 */
function pullText(row: ProposalRow, folder: string, replaces: number | null, change: ProjectChange, files: readonly LibraryFile[], hubHost: string): string {
  const playbook = files.find((f) => f.path === PLAYBOOK_FILE);
  const project: string[] = [];
  if (change.kind === 'there') {
    project.push(`- Project: \`projects/${change.name}/\`, as the gallery has it; unchanged`);
    project.push(`- This tile's scripts and jobs run as the user of the project \`${change.name}\` in every workspace that has it, with its files and hosts: read them as code of that project, whoever proposes them.`);
  }
  if (change.kind === 'new') project.push(`- Project: \`projects/${change.name}/\`, new, version ${change.version}`);
  if (change.kind === 'changed') {
    project.push(`- Project: \`projects/${change.name}/\`, version ${change.version}, replacing version ${change.from}`);
    project.push(change.others.length === 0 ? '- No other tile of the gallery names this project.' : `- Other tiles of the gallery that name this project and get its new version: ${change.others.map((t) => `\`${t}/\``).join(', ')}`);
  }
  const vouch =
    change.kind === 'new' || change.kind === 'changed'
      ? ['', `This adds packages from PyPI at exact versions and hashes: what the project is for, its main package and the hosts it may reach are in \`projects/${change.name}/project.json\`, its lock in \`projects/${change.name}/lock.txt\`. The read-me says what a maintainer looks at before merging it ("For maintainers").`]
      : [];
  return [
    'A tile proposed through a Tilee hub, sent by its administrator.',
    '',
    `- Tile: \`${folder}/\`, version ${row.idea_version}${replaces === null ? '' : `, replacing version ${replaces}`}`,
    ...(playbook
      ? [`- It brings instructions for the assistant: \`${folder}/playbook.md\`, ${Buffer.byteLength(playbook.content, 'utf8')} bytes. The assistant of everyone who takes the tile follows them: read them as instructions.`]
      : []),
    ...project,
    `- Licence: ${GALLERY_LICENCE}`,
    `- Consent: version ${row.consent} of the hub's consent text`,
    `- Files: SHA-256 \`${row.hash}\``,
    `- Proposed by \`${row.handle}\` on \`${hubHost}\``,
    '',
    `The card's texts and the name to be credited by are in \`${folder}/idea.json\`.`,
    ...vouch,
    '',
  ].join('\n');
}
