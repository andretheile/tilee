// A project, the hub's side: the record of what the person agreed to, and the requests that wait
// for their word.
//
// The record holds a project as a repository at a commit, with its hosts and the one secret that
// may read it, or as packages from PyPI named by a lock, with its main package and its hosts,
// because the person said yes to exactly that on the page. What the page shows of a lock (its
// packages, their versions, what an update changes) the hub reads from the lock itself.
// The runner follows the record and nothing else. A runner only asks: it sends a request with what
// it fetched and checked, which the page shows; the person's yes sends the request's own row back as
// the trigger `project-apply`, and the record changes when the runner says it is done.
//
// What a runner may make the hub keep is bounded, since a runner may be a
// stranger's: a request names a project that exists (an update) or a name that is free (an add),
// is at most so large, at most so many an hour, one waiting per project; what was answered is kept
// for the newest few; a request that waits is answered "expired" after a week, one that is being
// carried out "failed" after half an hour without word; a reason is cut to 300 characters.

import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { packageKey, packageLock, type LockedPackage, type PackagesRequestBody, type ProjectRequestBody, type RepositoryRequestBody } from '@tilee/rules/project-request';
import type { EntryProjectPart, EntryProjectView, PackageChanges, ProjectLicence, PackageVersion, ProjectRequestView, ProjectSettingsSummary, ProjectView, ProjectRecordForRunner } from './shared/types.ts';
import { PROJECT_SLOTS } from './shared/types.ts';
import { commandDigestText, offeredContext, readCommands } from '@tilee/rules/project-commands';
import { readSettings } from '@tilee/rules/project-settings';
import { transaction } from './sqlite-db.ts';
import type { TriggerHub } from './triggers.ts';
import { packageWords, settingsReading, type ProjectSettingsStore } from './project-settings.ts';

/** The newest answered requests an account keeps. */
const ANSWERED_KEPT = 20;
/** How many requests a runner may send in an hour. */
const REQUESTS_PER_HOUR = 30;
const HOUR = 60 * 60_000;
/** A request waits this many days for its answer before it expires. */
export const PENDING_DAYS = 7;
/** An apply the runner said nothing about for this long has failed. */
const APPLYING_MS = 30 * 60_000;
const MESSAGE_MAX = 300;

type NewRequest = ProjectRequestBody;

interface StateReport {
  name: string;
  state: 'ready' | 'fetching' | 'building' | 'failed' | 'missing';
  commit: string | null;
  /** Packages: the sha256 of the lock the environment is built from. */
  lock?: string | null;
  env: 'python' | 'node' | null;
  message: string | null;
  /** Packages: what the runner read of the package's contract (projects-api.ts bounds it). */
  contract?: ContractReport;
}

interface ContractReport {
  lock: string;
  found: boolean;
  problem: string | null;
  settings?: unknown;
  settingsProblem: string | null;
  commands?: unknown;
  commandsProblem: string | null;
}

/** What the hub keeps of a contract's reading: its three columns, as text. */
interface KeptReading {
  contract: string;
  settings: string | null;
  commands: string | null;
}

/**
 * The hub's second check of a reading: the declared settings and the offered commands read again
 * with the shared rules, which a runner of a stranger's might not have applied; what they refuse is
 * not kept, and the reading says why instead. Each offered command keeps its digest, the hub's own.
 */
function checkedReading(r: ContractReport): KeptReading {
  let settings: string | null = null;
  let settingsProblem = r.found && !r.problem ? r.settingsProblem : null;
  if (r.found && !r.problem && r.settings !== undefined && r.settings !== null) {
    const read = readSettings(r.settings);
    if ('problem' in read) settingsProblem = `the workspace sent settings the rules refuse: ${read.problem}`.slice(0, MESSAGE_MAX);
    else {
      settings = JSON.stringify(read.settings);
      settingsProblem = null;
    }
  }
  let commands: string | null = null;
  let commandsProblem = r.found && !r.problem ? r.commandsProblem : null;
  if (r.found && !r.problem && r.commands !== undefined && r.commands !== null) {
    const raw = r.commands as { scripts?: unknown; commands?: unknown; exit_codes?: unknown };
    const read = typeof raw === 'object' && !Array.isArray(raw) ? readCommands({ commands: raw.commands }, raw.exit_codes, offeredContext(raw)) : { problem: 'the offer is not a table' };
    if ('problem' in read) commandsProblem = `the workspace sent commands the rules refuse: ${read.problem}`.slice(0, MESSAGE_MAX);
    else {
      const offered = read.offered;
      commands = JSON.stringify({ ...offered, commands: offered.commands.map((c) => ({ ...c, digest: createHash('sha256').update(commandDigestText(c), 'utf8').digest('hex') })) });
      commandsProblem = null;
    }
  }
  const contract = JSON.stringify({ lock: r.lock, found: r.found, problem: r.found ? r.problem : null, settingsProblem, commandsProblem });
  return { contract, settings, commands };
}

interface RecordRow {
  name: string;
  source: 'repository' | 'packages';
  url: string | null;
  commit_id: string | null;
  fetch_secret: string | null;
  fetch_host: string | null;
  licence: string | null;
  committed_at: string | null;
  package: string | null;
  lock: string | null;
  lock_sha256: string | null;
  hosts: string;
  purpose: string;
  agreed_at: number;
  state: string;
  state_commit: string | null;
  state_lock: string | null;
  state_env: string | null;
  state_message: string | null;
  offered_by: string | null;
  contract_json: string | null;
  settings_json: string | null;
  commands_offered_json: string | null;
}

interface RequestRow {
  id: string;
  kind: 'add' | 'update';
  name: string;
  source: 'repository' | 'packages';
  commit_id: string | null;
  from_commit: string | null;
  lock_sha256: string | null;
  from_lock_sha256: string | null;
  body: string;
  status: ProjectRequestView['status'];
  message: string | null;
  requested_at: number;
  answered_at: number | null;
}

type Refused = { ok: false; status: 400 | 404 | 409 | 429 | 503; code: string; message: string };

/** What a project of the record is, for an offer of a tile that names it. */
export type ProjectStanding = { kind: 'none' } | { kind: 'repository' } | { kind: 'packages'; ready: boolean; part: EntryProjectPart };

/**
 * The entry whose take asks for a project: which, its version and title, and who offered it: their
 * display name then (`by`, the server's once their account is deleted) and their account (`user`,
 * by which the deletion finds it; never shown). For an idea of a gallery, `by` is the gallery and
 * `user` null.
 */
export interface TakeOrigin {
  entry: string;
  version: number;
  title: string;
  by: string;
  user: string | null;
}

/**
 * How the runner's word on a request ended, for the take that made the request: `waited` is
 * whether a take still waits for it. A project a take made for nobody who waits any more is taken
 * away again.
 */
type DoneListener = (user: string, id: string, ok: boolean, message: string | null) => Promise<{ waited: boolean }>;

/** Two lists of hosts are the same set. */
function sameHosts(a: readonly string[], b: readonly string[]): boolean {
  const x = [...new Set(a)].sort();
  const y = [...new Set(b)].sort();
  return x.length === y.length && x.every((h, i) => h === y[i]);
}

/** What a page shows of a project part: what the hub reads from its lock, never its hashes. */
/**
 * The one value a person's yes to a project of packages names, the same for a library entry's
 * project and a gallery's: the sha256 of its name, the lock's sha256, the hosts (sorted, each once),
 * the main package, the purpose as shown and the project's version in its gallery (null for none).
 * What a take is about to set up must have it, or the take is 409 `changed`.
 */
export function projectYes(part: EntryProjectPart): string {
  const shown = { name: part.name, lockSha256: part.lockSha256, hosts: [...new Set(part.hosts)].sort(), package: part.package, purpose: part.purpose, version: part.galleryVersion ?? null };
  return createHash('sha256').update(JSON.stringify(shown), 'utf8').digest('hex');
}

export function entryProjectView(part: EntryProjectPart): EntryProjectView {
  const packages = lockedPackages(part.lock);
  return {
    name: part.name,
    package: part.package,
    version: mainOf(packages, part.package)?.version ?? '',
    packages: versions(packages),
    lockSha256: part.lockSha256,
    hosts: [...part.hosts],
    purpose: part.purpose,
    digest: projectYes(part),
  };
}

const parse = <T>(text: string | null, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/** The sha256 of a lock's text, as the runner and its helper compute it: of its UTF-8 bytes, in hex. */
export function lockSha256(lock: string): string {
  return createHash('sha256').update(lock, 'utf8').digest('hex');
}

/** A lock's packages, read by the hub; none when the text is not a lock (it was checked when it came). */
function lockedPackages(lock: string | null): LockedPackage[] {
  const read = packageLock(lock);
  return 'error' in read ? [] : read.packages;
}

const versions = (packages: LockedPackage[]): PackageVersion[] => packages.map((p) => ({ name: p.name, version: p.version }));

/** What changes from one lock to another: packages added, removed, and from which version to which. */
function packageChanges(before: LockedPackage[], after: LockedPackage[]): PackageChanges {
  const old = new Map(before.map((p) => [packageKey(p.name), p]));
  const now = new Map(after.map((p) => [packageKey(p.name), p]));
  return {
    added: versions(after.filter((p) => !old.has(packageKey(p.name)))),
    removed: versions(before.filter((p) => !now.has(packageKey(p.name)))),
    changed: after.flatMap((p) => {
      const was = old.get(packageKey(p.name));
      return was && was.version !== p.version ? [{ name: p.name, from: was.version, to: p.version }] : [];
    }),
  };
}

/** The main package's line of a lock (it was checked to be one when the request came). */
function mainOf(packages: LockedPackage[], name: string): LockedPackage | undefined {
  return packages.find((p) => packageKey(p.name) === packageKey(name));
}

export class ProjectHub {
  readonly #db: DatabaseSync;
  readonly #triggers: TriggerHub;
  readonly #publish: (user: string) => void;
  readonly #now: () => number;
  readonly #sent = new Map<string, number[]>();
  readonly #settings: ProjectSettingsStore | null;
  #doneListener: DoneListener | null = null;

  constructor(options: { db: DatabaseSync; triggers: TriggerHub; publish(user: string): void; settings?: ProjectSettingsStore; now?: () => number }) {
    this.#db = options.db;
    this.#triggers = options.triggers;
    this.#publish = options.publish;
    this.#settings = options.settings ?? null;
    this.#now = options.now ?? Date.now;
  }

  /** The library's takes hear how the requests they made ended (library-api.ts). */
  onDone(listener: DoneListener): void {
    this.#doneListener = listener;
  }

  /** A deleted account's count of requests is forgotten; its rows went with it. */
  forget(user: string): void {
    this.#sent.delete(user);
  }

  // ---------------------------------------------------------------- the record

  #records(user: string): RecordRow[] {
    return this.#db.prepare('SELECT * FROM workspace_projects WHERE user_id = ? ORDER BY name').all(user) as unknown as RecordRow[];
  }

  /** What the runner follows (GET /api/workspace/projects). */
  recordForRunner(user: string): ProjectRecordForRunner[] {
    return this.#records(user).map((r): ProjectRecordForRunner =>
      r.source === 'packages'
        ? { source: 'packages', name: r.name, package: r.package!, lock: r.lock!, lockSha256: r.lock_sha256!, hosts: parse<string[]>(r.hosts, []), purpose: r.purpose }
        : {
            source: 'repository',
            name: r.name,
            url: r.url!,
            commit: r.commit_id!,
            hosts: parse<string[]>(r.hosts, []),
            fetchSecret: r.fetch_secret && r.fetch_host ? { name: r.fetch_secret, host: r.fetch_host } : null,
            purpose: r.purpose,
          },
    );
  }

  /** What the page shows of each project. */
  list(user: string): ProjectView[] {
    return this.#records(user).map((r): ProjectView => {
      const state = {
        agreedAt: new Date(r.agreed_at).toISOString(),
        state: r.state as ProjectView['state'],
        env: r.state_env === 'python' || r.state_env === 'node' ? (r.state_env as 'python' | 'node') : null,
        message: r.state_message,
        settings: this.#settingsSummary(user, r.name, r.source),
      };
      if (r.source === 'packages') {
        const packages = lockedPackages(r.lock);
        return {
          source: 'packages',
          name: r.name,
          package: r.package!,
          version: mainOf(packages, r.package!)?.version ?? '',
          packages: versions(packages),
          lockSha256: r.lock_sha256!,
          hosts: parse<string[]>(r.hosts, []),
          purpose: r.purpose,
          stateLock: r.state_lock,
          offeredBy: r.offered_by,
          ...state,
        };
      }
      return {
        source: 'repository',
        name: r.name,
        url: r.url!,
        commit: r.commit_id!,
        hosts: parse<string[]>(r.hosts, []),
        fetchSecret: r.fetch_secret && r.fetch_host ? { name: r.fetch_secret, host: r.fetch_host } : null,
        purpose: r.purpose,
        licence: parse<ProjectLicence | null>(r.licence, null),
        committedAt: r.committed_at,
        stateCommit: r.state_commit,
        ...state,
      };
    });
  }

  /** Its settings as the list shows them: the page reads the settings themselves when it opens their part. */
  #settingsSummary(user: string, name: string, source: string): ProjectSettingsSummary {
    const view = source === 'packages' ? this.#settings?.view(user, name) : null;
    if (!view) return { state: source === 'packages' ? 'not_read' : 'repository', count: 0, missing: [], savedAt: null, proposals: [] };
    return { state: view.state, count: view.settings.length, missing: view.missing, savedAt: view.savedAt, proposals: view.proposals };
  }

  /**
   * A project of the record, for an offer of a tile that names it: none, a repository's, or packages
   * with the part an entry would keep of it (a copy of the record now) and whether it is ready.
   */
  standing(user: string, name: string): ProjectStanding {
    const r = this.#records(user).find((p) => p.name === name);
    if (!r) return { kind: 'none' };
    if (r.source !== 'packages' || r.package === null || r.lock === null || r.lock_sha256 === null) return { kind: 'repository' };
    return {
      kind: 'packages',
      ready: r.state === 'ready',
      part: { name: r.name, package: r.package, lock: r.lock, lockSha256: r.lock_sha256, hosts: parse<string[]>(r.hosts, []), purpose: r.purpose },
    };
  }

  /** The runner's report of each project's state; kept only for projects of the record. */
  report(user: string, projects: StateReport[]): void {
    const rows = new Map(this.#records(user).map((r) => [r.name, r]));
    let changed = false;
    let valuesChanged = false;
    transaction(this.#db, () => {
      for (const p of projects) {
        const row = rows.get(p.name);
        if (!row) continue;
        const source = row.source;
        // What a package declares: kept for the lock of the record only, as the rules let it be.
        if (source === 'packages' && p.contract && p.contract.lock === row.lock_sha256) {
          const kept = checkedReading(p.contract);
          if (kept.contract !== row.contract_json || kept.settings !== row.settings_json || kept.commands !== row.commands_offered_json) {
            this.#db
              .prepare('UPDATE workspace_projects SET contract_json = ?, settings_json = ?, commands_offered_json = ? WHERE user_id = ? AND name = ? AND lock_sha256 = ?')
              .run(kept.contract, kept.settings, kept.commands, user, p.name, row.lock_sha256);
            // The page's list says what is declared now (a tile's settings step follows it).
            changed = true;
            // The person's values follow what this version of the package declares (project-settings.ts).
            if (this.#settings?.follow(user, p.name, settingsReading(kept.contract, kept.settings), packageWords(row.package, row.lock))) {
              valuesChanged = true;
              changed = true;
            }
          }
        }
        // Each kind keeps what it has: a repository's commit, or the lock packages are built from.
        const commit = source === 'repository' ? p.commit : null;
        const lock = source === 'packages' ? (p.lock ?? null) : null;
        const message = p.message?.slice(0, MESSAGE_MAX) ?? null;
        const result = this.#db
          .prepare(
            `UPDATE workspace_projects SET state = ?, state_commit = ?, state_lock = ?, state_env = ?, state_message = ?, state_at = ?
             WHERE user_id = ? AND name = ? AND (state IS NOT ? OR state_commit IS NOT ? OR state_lock IS NOT ? OR state_env IS NOT ? OR state_message IS NOT ?)`,
          )
          .run(p.state, commit, lock, p.env, message, this.#now(), user, p.name, p.state, commit, lock, p.env, message);
        if (Number(result.changes) > 0) changed = true;
      }
    });
    if (valuesChanged) this.#settings?.sendList(user);
    if (changed) this.#publish(user);
  }

  // ---------------------------------------------------------------- requests

  #request(user: string, id: string): RequestRow | undefined {
    return this.#db.prepare('SELECT * FROM project_requests WHERE id = ? AND user_id = ?').get(id, user) as unknown as RequestRow | undefined;
  }

  /** What waited a week expires, an apply without word for half an hour fails. */
  #expire(user: string): void {
    const now = this.#now();
    const a = this.#db
      .prepare("UPDATE project_requests SET status = 'expired', answered_at = ?, message = 'Nobody answered it within a week.' WHERE user_id = ? AND status = 'pending' AND requested_at < ?")
      .run(now, user, now - PENDING_DAYS * 24 * HOUR);
    const b = this.#db
      .prepare("UPDATE project_requests SET status = 'failed', answered_at = ?, message = 'The workspace did not say how it ended.' WHERE user_id = ? AND status = 'applying' AND answered_at < ?")
      .run(now, user, now - APPLYING_MS);
    if (Number(a.changes) + Number(b.changes) > 0) this.#prune(user);
  }

  #prune(user: string): void {
    this.#db
      .prepare(
        `DELETE FROM project_requests WHERE user_id = ? AND status NOT IN ('pending', 'applying') AND id NOT IN (
           SELECT id FROM project_requests WHERE user_id = ? AND status NOT IN ('pending', 'applying') ORDER BY COALESCE(answered_at, requested_at) DESC LIMIT ?)`,
      )
      .run(user, user, ANSWERED_KEPT);
  }

  /**
   * A runner's request: an add for a free name while there is room, an update of a project of the
   * record of the same kind, from the commit or lock it is at (a repository's from its own address,
   * packages' with the same main package). A request for a project replaces one of it that waits.
   */
  request(user: string, req: NewRequest): { ok: true; id: string } | Refused {
    const now = this.#now();
    const recent = (this.#sent.get(user) ?? []).filter((t) => t > now - HOUR);
    if (recent.length >= REQUESTS_PER_HOUR) return { ok: false, status: 429, code: 'too_many_requests', message: `A workspace asks about its projects at most ${REQUESTS_PER_HOUR} times an hour.` };
    this.#expire(user);
    const record = this.#records(user).find((r) => r.name === req.name);
    if (req.kind === 'add') {
      if (record) return { ok: false, status: 409, code: 'project_exists', message: `A project named ${req.name} exists: ask for an update instead.` };
      const pendingAdds = this.#db.prepare("SELECT COUNT(*) AS n FROM project_requests WHERE user_id = ? AND kind = 'add' AND status IN ('pending', 'applying') AND name <> ?").get(user, req.name) as { n: number };
      if (this.#records(user).length + pendingAdds.n >= PROJECT_SLOTS) return { ok: false, status: 409, code: 'too_many_projects', message: `A workspace holds at most ${PROJECT_SLOTS} projects, those waiting for a yes included.` };
    } else {
      if (!record) return { ok: false, status: 404, code: 'unknown_project', message: `There is no project ${req.name}.` };
      if (record.source !== (req.source === 'packages' ? 'packages' : 'repository')) {
        return { ok: false, status: 409, code: 'project_kind', message: `${req.name} is ${record.source === 'packages' ? 'made of packages from PyPI' : 'a repository'}: an update keeps its kind.` };
      }
    }
    const refused = req.source === 'packages' ? this.#packagesRefused(req, record) : this.#repositoryRefused(req, record);
    if (refused) return refused;
    if (this.#db.prepare("SELECT 1 FROM project_requests WHERE user_id = ? AND name = ? AND status = 'applying'").get(user, req.name)) {
      return { ok: false, status: 409, code: 'project_applying', message: `A change of ${req.name} is being carried out; ask again when it has ended.` };
    }
    recent.push(now);
    this.#sent.set(user, recent);
    const id = randomUUID();
    transaction(this.#db, () => {
      const replaced = this.#db
        .prepare("UPDATE project_requests SET status = 'declined', answered_at = ?, message = 'A newer request replaced it.' WHERE user_id = ? AND name = ? AND status = 'pending'")
        .run(now, user, req.name);
      // The card says that it took the place of one that waited, so that the person
      // reads it again rather than answers what they read before.
      const mark = Number(replaced.changes) > 0 ? { replaced: true } : {};
      if (req.source === 'packages') {
        const { body, sha } = this.#packagesBody(req, record);
        this.#db
          .prepare("INSERT INTO project_requests (id, user_id, kind, name, source, lock_sha256, from_lock_sha256, body, status, requested_at) VALUES (?, ?, ?, ?, 'packages', ?, ?, ?, 'pending', ?)")
          .run(id, user, req.kind, req.name, sha, req.fromLock ?? null, JSON.stringify({ ...body, ...mark }), now);
      } else {
        const { kind, name, commit, fromCommit, ...rest } = req;
        this.#db
          .prepare("INSERT INTO project_requests (id, user_id, kind, name, source, commit_id, from_commit, body, status, requested_at) VALUES (?, ?, ?, ?, 'repository', ?, ?, ?, 'pending', ?)")
          .run(id, user, kind, name, commit, fromCommit ?? null, JSON.stringify({ ...rest, ...mark }), now);
      }
      this.#prune(user);
    });
    this.#publish(user);
    return { ok: true, id };
  }

  #repositoryRefused(req: RepositoryRequestBody, record: RecordRow | undefined): Refused | null {
    if (req.kind === 'add') {
      if (req.fetchSecret && req.fetchSecret.host !== new URL(req.url).hostname) return { ok: false, status: 400, code: 'secret_host', message: 'A secret is agreed for the repository\'s own host only.' };
      return null;
    }
    if (req.fromCommit !== record!.commit_id || req.url !== record!.url) return { ok: false, status: 409, code: 'project_moved', message: `${req.name} is not at that commit or address.` };
    if (req.fetchSecret) return { ok: false, status: 400, code: 'secret_in_update', message: 'An update keeps the secret the person agreed to.' };
    return null;
  }

  #packagesRefused(req: PackagesRequestBody, record: RecordRow | undefined): Refused | null {
    if (req.kind === 'add') return null;
    if (req.fromLock !== record!.lock_sha256) return { ok: false, status: 409, code: 'project_moved', message: `${req.name} is not at that lock.` };
    if (packageKey(req.package) !== packageKey(record!.package!)) return { ok: false, status: 409, code: 'project_package', message: `${req.name} is the package ${record!.package}: an update keeps its main package.` };
    return null;
  }

  /**
   * What is kept of a request about packages, read from the lock by the hub itself: the main
   * package's version, every package and its version, and for an update what changes from the
   * record's lock. The lock's text goes with it (to the runner on the yes), never to the page.
   */
  #packagesBody(req: PackagesRequestBody, record: RecordRow | undefined): { body: Record<string, unknown>; sha: string } {
    const packages = lockedPackages(req.lock);
    const main = mainOf(packages, req.package)!;
    const body = {
      package: main.name,
      version: main.version,
      packages: versions(packages),
      lock: req.lock,
      hosts: req.hosts,
      purpose: req.purpose,
      ...(req.kind === 'update' ? { changes: packageChanges(lockedPackages(record!.lock), packages) } : {}),
    };
    return { body, sha: lockSha256(req.lock) };
  }

  /**
   * The person took a tile that goes with a project of packages, and said yes to it with its part
   * shown: `there` when their record has that project at that lock with those hosts, which is used
   * as it is; else a request of theirs, answered by them in that moment and carried out at once by
   * the trigger `project-apply`, as their yes to any request is. Refused, with a sentence, when
   * another project of that name stands in the way (never renamed, never replaced), when a request
   * for that name waits or is being carried out, when there is no free place, and within the limits
   * of requests. With `update`, for an update of a tile that runs the project: a project of packages
   * of that name with the same main package is updated to the part, as the person's yes to an update
   * request is.
   */
  takeRequest(user: string, part: EntryProjectPart, origin: TakeOrigin, options: { update?: boolean } = {}): { ok: true; kind: 'there' } | { ok: true; kind: 'requested'; id: string } | Refused {
    const now = this.#now();
    this.#expire(user);
    const records = this.#records(user);
    const record = records.find((r) => r.name === part.name);
    if (record) {
      if (record.source === 'packages' && record.lock_sha256 === part.lockSha256 && sameHosts(parse<string[]>(record.hosts, []), part.hosts)) return { ok: true, kind: 'there' };
      const updates = options.update === true && record.source === 'packages' && record.package !== null && packageKey(record.package) === packageKey(part.package);
      if (!updates) {
        return {
          ok: false,
          status: 409,
          code: 'project_in_the_way',
          message: `Your workspace has a project named ${part.name} already, ${record.source === 'packages' ? 'with other packages or other hosts' : 'from a repository'}. Remove it in Settings, Projects, or ask the builder to change it, then take the tile again.`,
        };
      }
    }
    if (this.#db.prepare("SELECT 1 FROM project_requests WHERE user_id = ? AND name = ? AND status IN ('pending', 'applying')").get(user, part.name)) {
      return { ok: false, status: 409, code: 'project_in_the_way', message: `A request for a project named ${part.name} waits in Settings, Projects. Answer it there first, then take the tile again.` };
    }
    const pendingAdds = this.#db.prepare("SELECT COUNT(*) AS n FROM project_requests WHERE user_id = ? AND kind = 'add' AND status IN ('pending', 'applying')").get(user) as { n: number };
    if (!record && records.length + pendingAdds.n >= PROJECT_SLOTS) {
      return { ok: false, status: 409, code: 'too_many_projects', message: `Your workspace holds at most ${PROJECT_SLOTS} projects, those waiting for a yes included, and has no free place for this tile's. Remove one in Settings, Projects, then take the tile again.` };
    }
    const recent = (this.#sent.get(user) ?? []).filter((t) => t > now - HOUR);
    if (recent.length >= REQUESTS_PER_HOUR) return { ok: false, status: 429, code: 'too_many_requests', message: `A workspace asks about its projects at most ${REQUESTS_PER_HOUR} times an hour.` };
    const packages = lockedPackages(part.lock);
    const main = mainOf(packages, part.package);
    if (!main || lockSha256(part.lock) !== part.lockSha256) return { ok: false, status: 409, code: 'request_unreadable', message: 'The project of this tile cannot be read; nothing was taken.' };
    const id = randomUUID();
    const kind = record ? 'update' : 'add';
    const from = record ? record.lock_sha256 : null;
    const body = { package: main.name, version: main.version, packages: versions(packages), lock: part.lock, hosts: part.hosts, purpose: part.purpose, take: origin, ...(record ? { changes: packageChanges(lockedPackages(record.lock), packages) } : {}) };
    // Answered by the person in this moment: the row is being carried out from the start.
    this.#db
      .prepare("INSERT INTO project_requests (id, user_id, kind, name, source, lock_sha256, from_lock_sha256, body, status, requested_at, answered_at) VALUES (?, ?, ?, ?, 'packages', ?, ?, ?, 'applying', ?, ?)")
      .run(id, user, kind, part.name, part.lockSha256, from, JSON.stringify(body), now, now);
    const sent = this.#triggers.push(user, {
      type: 'project-apply',
      source: 'packages',
      id,
      kind,
      name: part.name,
      package: main.name,
      lock: part.lock,
      lockSha256: part.lockSha256,
      fromLockSha256: from,
      hosts: part.hosts,
      purpose: part.purpose,
    });
    if (!sent) {
      this.#db.prepare('DELETE FROM project_requests WHERE id = ? AND user_id = ?').run(id, user);
      return { ok: false, status: 503, code: 'workspace_offline', message: 'Your workspace is not connected right now; try again in a minute.' };
    }
    recent.push(now);
    this.#sent.set(user, recent);
    this.#prune(user);
    this.#publish(user);
    return { ok: true, kind: 'requested', id };
  }

  /** The requests the page shows: those that wait or are being carried out, and the newest answered. */
  requests(user: string): ProjectRequestView[] {
    this.#expire(user);
    const rows = this.#db
      .prepare("SELECT * FROM project_requests WHERE user_id = ? ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'applying' THEN 1 ELSE 2 END, requested_at DESC LIMIT ?")
      .all(user, ANSWERED_KEPT + PROJECT_SLOTS * 2) as unknown as RequestRow[];
    const record = new Map(this.#records(user).map((r) => [r.name, r]));
    return rows.map((r) => {
      const body = parse<Record<string, unknown>>(r.body, {});
      const current = record.get(r.name);
      const common = {
        id: r.id,
        kind: r.kind,
        name: r.name,
        currentHosts: current ? parse<string[]>(current.hosts, []) : [],
        status: r.status,
        message: r.message,
        requestedAt: new Date(r.requested_at).toISOString(),
      };
      if (r.source === 'packages') {
        const { lock: _lock, take, ...shown } = body;
        const origin = take && typeof take === 'object' ? (take as Partial<TakeOrigin>) : null;
        if (origin) (shown as Record<string, unknown>).take = { entry: String(origin.entry ?? ''), title: String(origin.title ?? ''), by: String(origin.by ?? '') };
        return { ...shown, ...common, source: 'packages', lockSha256: r.lock_sha256, fromLockSha256: r.from_lock_sha256 } as ProjectRequestView;
      }
      return { ...body, ...common, source: 'repository', commit: r.commit_id, fromCommit: r.from_commit } as ProjectRequestView;
    });
  }

  /** The person's yes. The request's own row goes to the runner; the record follows its answer. */
  approve(user: string, id: string): { ok: true } | Refused {
    this.#expire(user);
    const row = this.#request(user, id);
    if (!row) return { ok: false, status: 404, code: 'not_found', message: 'There is no such request.' };
    if (row.status !== 'pending') return { ok: false, status: 409, code: 'already_answered', message: 'This request was answered already.' };
    const body = parse<Record<string, unknown>>(row.body, {});
    const record = this.#records(user).find((r) => r.name === row.name);
    if (row.kind === 'add' && record) return { ok: false, status: 409, code: 'project_exists', message: 'A project of this name exists.' };
    let sent: boolean;
    if (row.source === 'packages') {
      if (row.kind === 'update' && (!record || record.source !== 'packages' || record.lock_sha256 !== row.from_lock_sha256)) {
        return { ok: false, status: 409, code: 'project_moved', message: 'The project is not at the lock this request starts from any more.' };
      }
      // The lock goes as it was checked when it came: the row's sha256 is the lock's.
      const lock = typeof body.lock === 'string' ? body.lock : '';
      if (lockSha256(lock) !== row.lock_sha256 || typeof body.package !== 'string') return { ok: false, status: 409, code: 'request_unreadable', message: 'This request cannot be carried out; ask the builder for it again.' };
      sent = this.#triggers.push(user, {
        type: 'project-apply',
        source: 'packages',
        id: row.id,
        kind: row.kind,
        name: row.name,
        package: body.package,
        lock,
        lockSha256: row.lock_sha256!,
        fromLockSha256: row.from_lock_sha256,
        hosts: Array.isArray(body.hosts) ? (body.hosts as string[]) : [],
        purpose: String(body.purpose ?? record?.purpose ?? ''),
      });
    } else {
      if (row.kind === 'update' && (!record || record.source !== 'repository' || record.commit_id !== row.from_commit)) {
        return { ok: false, status: 409, code: 'project_moved', message: 'The project is not at the commit this request starts from any more.' };
      }
      sent = this.#triggers.push(user, {
        type: 'project-apply',
        source: 'repository',
        id: row.id,
        kind: row.kind,
        name: row.name,
        url: String(body.url ?? record?.url ?? ''),
        commit: row.commit_id!,
        fromCommit: row.from_commit,
        hosts: Array.isArray(body.hosts) ? (body.hosts as string[]) : [],
        fetchSecret: row.kind === 'add' ? ((body.fetchSecret as { name: string; host: string } | null | undefined) ?? null) : record?.fetch_secret && record.fetch_host ? { name: record.fetch_secret, host: record.fetch_host } : null,
        purpose: String(body.purpose ?? record?.purpose ?? ''),
      });
    }
    if (!sent) return { ok: false, status: 503, code: 'workspace_offline', message: 'Your workspace is not connected right now; try again in a minute.' };
    // answered_at is when the apply began: the half hour without word counts from it.
    this.#db.prepare("UPDATE project_requests SET status = 'applying', answered_at = ? WHERE id = ? AND user_id = ?").run(this.#now(), id, user);
    this.#publish(user);
    return { ok: true };
  }

  decline(user: string, id: string): { ok: true } | Refused {
    const row = this.#request(user, id);
    if (!row) return { ok: false, status: 404, code: 'not_found', message: 'There is no such request.' };
    if (row.status !== 'pending') return { ok: false, status: 409, code: 'already_answered', message: 'This request was answered already.' };
    this.#db.prepare("UPDATE project_requests SET status = 'declined', answered_at = ? WHERE id = ? AND user_id = ?").run(this.#now(), id, user);
    this.#prune(user);
    this.#publish(user);
    return { ok: true };
  }

  /** The runner's word on an apply: the record changes only when it went well (until then the old commit or lock stays). */
  async done(user: string, id: string, ok: boolean, message: string | undefined): Promise<boolean> {
    const row = this.#request(user, id);
    if (!row || row.status !== 'applying') return false;
    const body = parse<Record<string, unknown>>(row.body, {});
    const now = this.#now();
    const reason = message ? message.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, MESSAGE_MAX) : null;
    // A take's or an update's request: the one that waits for it goes on.
    const take = row.source === 'packages' && body.take && typeof body.take === 'object' ? (body.take as Partial<TakeOrigin>) : null;
    transaction(this.#db, () => {
      this.#db.prepare('UPDATE project_requests SET status = ?, message = ?, answered_at = ? WHERE id = ? AND user_id = ?').run(ok ? 'applied' : 'failed', reason, now, id, user);
      if (!ok) return;
      const hosts = JSON.stringify(Array.isArray(body.hosts) ? body.hosts : []);
      if (row.source === 'packages') {
        const lock = String(body.lock ?? '');
        if (row.kind === 'add') {
          this.#db
            .prepare(
              `INSERT INTO workspace_projects (user_id, name, source, package, lock, lock_sha256, hosts, purpose, agreed_at, state, offered_by, offered_by_id)
               VALUES (?, ?, 'packages', ?, ?, ?, ?, ?, ?, 'ready', ?, ?)`,
            )
            .run(user, row.name, String(body.package ?? ''), lock, row.lock_sha256, hosts, String(body.purpose ?? ''), now, take ? String(take.by ?? '').slice(0, 120) : null, take && typeof take.user === 'string' ? take.user : null);
        } else {
          this.#db
            .prepare(
              // Another lock: what was read of the old one's contract goes (the runner reads the new one's).
              `UPDATE workspace_projects SET lock = ?, lock_sha256 = ?, hosts = ?, agreed_at = ?,
                 contract_json = CASE WHEN lock_sha256 IS ? THEN contract_json END,
                 settings_json = CASE WHEN lock_sha256 IS ? THEN settings_json END,
                 commands_offered_json = CASE WHEN lock_sha256 IS ? THEN commands_offered_json END
               WHERE user_id = ? AND name = ? AND source = 'packages'`,
            )
            .run(lock, row.lock_sha256, hosts, now, row.lock_sha256, row.lock_sha256, row.lock_sha256, user, row.name);
        }
        return;
      }
      const licence = body.licence && typeof body.licence === 'object' ? JSON.stringify(body.licence) : null;
      const committedAt = typeof body.committedAt === 'string' ? body.committedAt : null;
      if (row.kind === 'add') {
        const secret = body.fetchSecret as { name?: string; host?: string } | null | undefined;
        this.#db
          .prepare(
            `INSERT INTO workspace_projects (user_id, name, source, url, commit_id, hosts, fetch_secret, fetch_host, purpose, licence, committed_at, agreed_at, state)
             VALUES (?, ?, 'repository', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready')`,
          )
          .run(user, row.name, String(body.url ?? ''), row.commit_id, hosts, secret?.name ?? null, secret?.host ?? null, String(body.purpose ?? ''), licence, committedAt, now);
      } else {
        this.#db
          .prepare("UPDATE workspace_projects SET commit_id = ?, hosts = ?, licence = COALESCE(?, licence), committed_at = COALESCE(?, committed_at), agreed_at = ? WHERE user_id = ? AND name = ? AND source = 'repository'")
          .run(row.commit_id, hosts, licence, committedAt, now, user, row.name);
      }
    });
    this.#prune(user);
    this.#publish(user);
    if (take) {
      // A take waits for this; when none does any more (it gave up, or the hub started again),
      // the project it made for it is taken away again. One an update changed stays as it is now.
      const heard = (await this.#doneListener?.(user, id, ok, reason)) ?? { waited: false };
      if (ok && !heard.waited && row.kind === 'add') this.remove(user, row.name);
    }
    return true;
  }

  /** The person removes a project: gone from the record at once; the runner empties its folder. */
  remove(user: string, name: string): boolean {
    // Its settings' values and proposals go with it (the tables refer to its record).
    const hadValues = this.#settings?.hasValues(user, name) ?? false;
    const removed = this.#db.prepare('DELETE FROM workspace_projects WHERE user_id = ? AND name = ?').run(user, name);
    if (Number(removed.changes) === 0) return false;
    if (hadValues) this.#settings?.listChanged(user);
    this.#db
      .prepare("UPDATE project_requests SET status = 'declined', answered_at = ?, message = 'The project was removed.' WHERE user_id = ? AND name = ? AND status = 'pending'")
      .run(this.#now(), user, name);
    this.#triggers.push(user, { type: 'project-remove', id: randomUUID(), name });
    this.#publish(user);
    return true;
  }

  /** The page hears that something of the projects changed (their settings' values). */
  changed(user: string): void {
    this.#publish(user);
  }

    /** A change being carried out keeps the workspace busy. */
  applying(user: string): number {
    return (this.#db.prepare("SELECT COUNT(*) AS n FROM project_requests WHERE user_id = ? AND status = 'applying'").get(user) as { n: number }).n;
  }
}
