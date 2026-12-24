// A project, the hub's side: the record of what the person agreed to, and the requests that wait
// for their word.
//
// The record holds a project as a repository at a commit, with its hosts and the one secret that
// may read it, or as packages from PyPI named by a lock, with its main package and its hosts,
// because the person said yes to exactly that on the page. What the page shows of a lock (its
// packages, their versions, what an update changes) the hub reads from the lock itself.
// The runner follows the record and nothing else. A runner only asks: it sends a request with what
// it fetched and checked, which the page shows; the person's yes sends what was asked back as
// the trigger `project-apply`, and the record changes when the runner says it is done.
//
// What a runner may make the hub keep is bounded, since a runner may be a
// stranger's: a request names a project that exists (an update) or a name that is free (an add),
// is at most so large, at most so many an hour, one waiting per project; what was answered is kept
// for the newest few; a request that waits is answered "expired" after a week, one that is being
// carried out "failed" after half an hour without word; a reason is cut to 300 characters.

import { createHash, randomUUID } from 'node:crypto';
import type { Kind, Records } from './account-records.ts';
import { packageKey, packageLock, type LockedPackage, type PackagesRequestBody, type ProjectRequestBody, type RepositoryRequestBody } from '@tilee/rules/project-request';
import type { EntryProjectPart, EntryProjectView, PackageChanges, PackageVersion, ProjectLicence, ProjectRecordForRunner, ProjectRequestView, ProjectSettingsSummary, ProjectView } from './shared/types.ts';
import { PROJECT_SLOTS } from './shared/types.ts';
import { commandDigestText, offeredContext, readCommands, type OfferedCommands } from '@tilee/rules/project-commands';
import { readSettings, type DeclaredSettings } from '@tilee/rules/project-settings';
import type { ProjectSettingsHub } from './project-settings.ts';
import type { DirectTrigger, TriggerHub } from './triggers.ts';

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

/** What the hub keeps of a package's contract, as the runner read it from the version the lock names. */
export interface ProjectContract {
  found: boolean;
  problem: string | null;
  settingsProblem: string | null;
  commandsProblem: string | null;
  /** The settings it declares; null when it declares none, or refused ones. */
  settings: DeclaredSettings | null;
  /** The commands it offers, each with its digest. */
  commands: (Omit<OfferedCommands, 'commands'> & { commands: (OfferedCommands['commands'][number] & { digest: string })[] }) | null;
}

/**
 * The hub's second check of a reading: the declared settings and the offered commands read again
 * with the shared rules, which a runner of a stranger's might not have applied; what they refuse is
 * not kept, and the reading says why instead. Each offered command keeps its digest, the hub's own.
 */
function checkedReading(r: ContractReport): ProjectContract {
  const contract: ProjectContract = { found: r.found, problem: r.found ? r.problem : null, settingsProblem: null, commandsProblem: null, settings: null, commands: null };
  if (!r.found || r.problem) return contract;
  contract.settingsProblem = r.settingsProblem;
  if (r.settings !== undefined && r.settings !== null) {
    const read = readSettings(r.settings);
    if ('problem' in read) contract.settingsProblem = `the workspace sent settings the rules refuse: ${read.problem}`.slice(0, MESSAGE_MAX);
    else [contract.settings, contract.settingsProblem] = [read.settings, null];
  }
  contract.commandsProblem = r.commandsProblem;
  if (r.commands !== undefined && r.commands !== null) {
    const raw = r.commands as { scripts?: unknown; commands?: unknown; exit_codes?: unknown };
    const read = typeof raw === 'object' && !Array.isArray(raw) ? readCommands({ commands: raw.commands }, raw.exit_codes, offeredContext(raw)) : { problem: 'the offer is not a table' };
    if ('problem' in read) contract.commandsProblem = `the workspace sent commands the rules refuse: ${read.problem}`.slice(0, MESSAGE_MAX);
    else {
      const digest = (c: OfferedCommands['commands'][number]) => createHash('sha256').update(commandDigestText(c), 'utf8').digest('hex');
      contract.commands = { ...read.offered, commands: read.offered.commands.map((c) => ({ ...c, digest: digest(c) })) };
      contract.commandsProblem = null;
    }
  }
  return contract;
}

interface Agreed {
  name: string;
  hosts: string[];
  purpose: string;
  agreedAt: string;
  /** What the runner reported last. */
  state: ProjectView['state'];
  env: 'python' | 'node' | null;
  message: string | null;
}

/** A project the person agreed to: a repository at a commit. */
export interface RepositoryProject extends Agreed {
  source: 'repository';
  url: string;
  commit: string;
  fetchSecret: { name: string; host: string } | null;
  licence: ProjectLicence | null;
  committedAt: string | null;
  /** The commit the runner reported the checkout at. */
  stateCommit: string | null;
}

/** A project the person agreed to: packages from PyPI named by a lock. */
export interface PackagesProject extends Agreed {
  source: 'packages';
  package: string;
  lock: string;
  lockSha256: string;
  /** Where the tile came from whose take made it; null for one the builder asked for. */
  offered: Offer | null;
  /** The lock the runner reported the environment built from. */
  stateLock: string | null;
  /** Null until the runner read it of this lock. */
  contract: ProjectContract | null;
}

export type ProjectRecord = RepositoryProject | PackagesProject;

export const PROJECT: Kind<ProjectRecord> = { name: 'project', id: ({ name }) => name };

/**
 * Where a tile came from: an entry of this server's library, or an idea of a gallery, whose name goes
 * with it. Who offered an entry is never kept here: the page names them as the library does then.
 */
interface Offer {
  entry: string;
  gallery: string | null;
}

/** The entry whose take asks for a project: which, its version and title. */
export interface TakeOrigin extends Offer {
  version: number;
  title: string;
}

interface Asked {
  id: string;
  kind: 'add' | 'update';
  name: string;
  hosts: string[];
  purpose: string;
  status: ProjectRequestView['status'];
  message: string | null;
  requestedAt: string;
  /** When it was answered; for one that is being carried out, when that began. */
  answeredAt: string | null;
  /** It took the place of one of the same project that waited. */
  replaced?: true;
}

/** What the runner fetched and checked of a repository, as the page shows it. */
type RepositoryRequest = Asked & Omit<RepositoryRequestBody, 'source' | 'fromCommit' | 'licence'> & { source: 'repository'; fromCommit: string | null; licence?: ProjectLicence | null };

/** What the hub read of a request about packages, from the lock itself. */
export interface PackagesRequest extends Asked {
  source: 'packages';
  package: string;
  version: string;
  packages: PackageVersion[];
  /** It goes to the runner on the person's yes, never to the page. */
  lock: string;
  lockSha256: string;
  fromLockSha256: string | null;
  changes?: PackageChanges;
  take?: TakeOrigin;
}

export type ProjectRequest = RepositoryRequest | PackagesRequest;

/** One that is being carried out is due when it counts as failed without a word of the runner. */
export const PROJECT_REQUEST: Kind<ProjectRequest> = {
  name: 'project-request',
  id: ({ id }) => id,
  due: ({ status, answeredAt }) => (status === 'applying' ? new Date(Date.parse(answeredAt!) + APPLYING_MS).toISOString() : null),
};

const isOpen = ({ status }: ProjectRequest) => status === 'pending' || status === 'applying';

type Refused = { ok: false; status: 400 | 404 | 409 | 429 | 503; code: string; message: string };

const OFFLINE: Refused = { ok: false, status: 503, code: 'workspace_offline', message: 'Your workspace is not connected right now; try again in a minute.' };
const TOO_MANY_REQUESTS: Refused = { ok: false, status: 429, code: 'too_many_requests', message: `A workspace asks about its projects at most ${REQUESTS_PER_HOUR} times an hour.` };

/** What a project of the record is, for an offer of a tile that names it. */
export type ProjectStanding = { kind: 'none' } | { kind: 'repository' } | { kind: 'packages'; ready: boolean; part: EntryProjectPart };

/**
 * A project of the record, for an offer of a tile that names it: none, a repository's, or packages
 * with the part an entry would keep of it (a copy of the record now) and whether it is ready.
 */
export function projectStanding(own: Records, name: string): ProjectStanding {
  const p = own.get(PROJECT, name);
  if (!p) return { kind: 'none' };
  if (p.source === 'repository') return { kind: 'repository' };
  return { kind: 'packages', ready: p.state === 'ready', part: { name, package: p.package, lock: p.lock, lockSha256: p.lockSha256, hosts: p.hosts, purpose: p.purpose } };
}

/**
 * How the runner's word on a request ended, for the take that made the request: `waited` is
 * whether a take still waits for it. A project a take made for nobody who waits any more is taken
 * away again.
 */
type DoneListener = (own: Records, id: string, ok: boolean, message: string | null) => Promise<{ waited: boolean }>;

/** Two lists of hosts are the same set. */
function sameHosts(a: readonly string[], b: readonly string[]): boolean {
  const x = [...new Set(a)].sort();
  const y = [...new Set(b)].sort();
  return x.length === y.length && x.every((h, i) => h === y[i]);
}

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

/** What a page shows of a project part: what the hub reads from its lock, never its hashes. */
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

/** The sha256 of a lock's text, as the runner and its helper compute it: of its UTF-8 bytes, in hex. */
export function lockSha256(lock: string): string {
  return createHash('sha256').update(lock, 'utf8').digest('hex');
}

/** A lock's packages, read by the hub; none when the text is not a lock (it was checked when it came). */
function lockedPackages(lock: string): LockedPackage[] {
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

/** What a request of packages says to the runner on the person's yes. */
const applyPackages = (r: PackagesRequest): DirectTrigger => ({
  ...{ type: 'project-apply', source: 'packages', id: r.id, kind: r.kind, name: r.name, package: r.package },
  ...{ lock: r.lock, lockSha256: r.lockSha256, fromLockSha256: r.fromLockSha256, hosts: r.hosts, purpose: r.purpose },
});

interface ProjectHubOptions {
  triggers: TriggerHub;
  settings: ProjectSettingsHub;
  /** How the library names who offers an entry; null for one that is not there any more. */
  offererOf(entry: string): string | null;
  publish(user: string): void;
  now?: () => number;
}

export class ProjectHub {
  readonly #options: ProjectHubOptions;
  readonly #settings: ProjectSettingsHub;
  readonly #now: () => number;
  /** When each account's requests of the last hour came. */
  readonly #sent = new Map<string, number[]>();
  #doneListener: DoneListener | null = null;

  constructor(options: ProjectHubOptions) {
    this.#options = options;
    this.#settings = options.settings;
    this.#now = options.now ?? Date.now;
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  /** The library's takes hear how the requests they made ended (library-api.ts). */
  onDone(listener: DoneListener): void {
    this.#doneListener = listener;
  }

  /** A deleted account's count of requests is forgotten; its records went with it. */
  forget(user: string): void {
    this.#sent.delete(user);
  }

  // ---------------------------------------------------------------- the record

  #projects(own: Records): ProjectRecord[] {
    return [...own.all(PROJECT)].sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** What the runner follows (GET /api/workspace/projects). */
  recordForRunner(own: Records): ProjectRecordForRunner[] {
    return this.#projects(own).map((p): ProjectRecordForRunner =>
      p.source === 'packages'
        ? { source: 'packages', name: p.name, package: p.package, lock: p.lock, lockSha256: p.lockSha256, hosts: p.hosts, purpose: p.purpose }
        : { source: 'repository', name: p.name, url: p.url, commit: p.commit, hosts: p.hosts, fetchSecret: p.fetchSecret, purpose: p.purpose },
    );
  }

  /** What the page shows of each project. */
  list(own: Records): ProjectView[] {
    return this.#projects(own).map((p): ProjectView => {
      const settings = this.settingsSummary(own, p);
      if (p.source === 'repository') return { ...p, settings };
      const { lock, contract: _contract, offered, ...shown } = p;
      const packages = lockedPackages(lock);
      return { ...shown, version: mainOf(packages, p.package)?.version ?? '', packages: versions(packages), offered: offered && { by: this.#offerer(offered) }, settings };
    });
  }

  #offerer({ entry, gallery }: Offer): string | null {
    return gallery ?? this.#options.offererOf(entry);
  }

  /** Its settings as the list shows them: the page reads the settings themselves when it opens their part. */
  settingsSummary(own: Records, project: ProjectRecord): ProjectSettingsSummary {
    if (project.source === 'repository') return { state: 'repository', count: 0, missing: [], savedAt: null, proposals: [] };
    const view = this.#settings.view(own, project.name)!;
    return { state: view.state, count: view.settings.length, missing: view.missing, savedAt: view.savedAt, proposals: view.proposals };
  }

  /** The runner's report of each project's state; kept only for projects of the record. */
  report(own: Records, reports: readonly StateReport[]): void {
    let changed = false;
    for (const report of reports) {
      const before = own.get(PROJECT, report.name);
      if (!before) continue;
      const stands = { state: report.state, env: report.env, message: report.message?.slice(0, MESSAGE_MAX) ?? null };
      // Each kind keeps what it has: a repository's commit, or the lock packages are built from.
      let after: ProjectRecord = before.source === 'repository' ? { ...before, ...stands, stateCommit: report.commit } : { ...before, ...stands, stateLock: report.lock ?? null };
      // What a package declares: kept for the lock of the record only, as the rules let it be.
      if (after.source === 'packages' && report.contract?.lock === after.lockSha256) after = { ...after, contract: checkedReading(report.contract) };
      if (JSON.stringify(after) === JSON.stringify(before)) continue;
      own.put(PROJECT, after);
      changed = true;
      // The person's values follow what this version of the package declares (project-settings.ts).
      if (after.source === 'packages') this.#settings.follow(own, after);
    }
    if (changed) this.#options.publish(own.account);
  }

  // ---------------------------------------------------------------- requests

  #answer(own: Records, request: ProjectRequest, status: ProjectRequest['status'], message: string | null = null): void {
    own.put(PROJECT_REQUEST, { ...request, status, message, answeredAt: this.#iso() });
  }

  /** What waited a week expires, an apply without word for half an hour fails. */
  #expire(own: Records): void {
    const now = this.#now();
    for (const request of own.all(PROJECT_REQUEST)) {
      if (request.status === 'pending' && Date.parse(request.requestedAt) < now - PENDING_DAYS * 24 * HOUR) this.#answer(own, request, 'expired', 'Nobody answered it within a week.');
      if (request.status === 'applying' && Date.parse(request.answeredAt!) < now - APPLYING_MS) this.#answer(own, request, 'failed', 'The workspace did not say how it ended.');
    }
    this.#prune(own);
  }

  /** The newest answered requests stay. */
  #prune(own: Records): void {
    const when = (r: ProjectRequest) => r.answeredAt ?? r.requestedAt;
    const answered = own.all(PROJECT_REQUEST).filter((r) => !isOpen(r)).sort((a, b) => when(b).localeCompare(when(a)));
    for (const { id } of answered.slice(ANSWERED_KEPT)) own.delete(PROJECT_REQUEST, id);
  }

  /** The requests of the account's last hour, to count this one among; null when it is one too many. */
  #countsNow(user: string): (() => void) | null {
    const now = this.#now();
    const recent = (this.#sent.get(user) ?? []).filter((t) => t > now - HOUR);
    return recent.length < REQUESTS_PER_HOUR ? () => void this.#sent.set(user, [...recent, now]) : null;
  }

  /** Whether another project has room beside those there are and those that wait for a yes, one named `name` left out. */
  #hasRoom(own: Records, name: string): boolean {
    return own.all(PROJECT).length + own.all(PROJECT_REQUEST).filter((r) => r.kind === 'add' && isOpen(r) && r.name !== name).length < PROJECT_SLOTS;
  }

  /**
   * A runner's request: an add for a free name while there is room, an update of a project of the
   * record of the same kind, from the commit or lock it is at (a repository's from its own address,
   * packages' with the same main package). A request for a project replaces one of it that waits.
   */
  request(own: Records, req: ProjectRequestBody): { ok: true; id: string } | Refused {
    const count = this.#countsNow(own.account);
    if (!count) return TOO_MANY_REQUESTS;
    this.#expire(own);
    const record = own.get(PROJECT, req.name);
    if (req.kind === 'add') {
      if (record) return { ok: false, status: 409, code: 'project_exists', message: `A project named ${req.name} exists: ask for an update instead.` };
      if (!this.#hasRoom(own, req.name)) return { ok: false, status: 409, code: 'too_many_projects', message: `A workspace holds at most ${PROJECT_SLOTS} projects, those waiting for a yes included.` };
    } else if (!record) return { ok: false, status: 404, code: 'unknown_project', message: `There is no project ${req.name}.` };
    const asked = req.source === 'packages' ? askedPackages(req, record) : askedRepository(req, record);
    if ('ok' in asked) return asked;
    const others = own.all(PROJECT_REQUEST).filter((r) => r.name === req.name);
    if (others.some((r) => r.status === 'applying')) return { ok: false, status: 409, code: 'project_applying', message: `A change of ${req.name} is being carried out; ask again when it has ended.` };
    count();
    const waited = others.filter((r) => r.status === 'pending');
    for (const request of waited) this.#answer(own, request, 'declined', 'A newer request replaced it.');
    const id = randomUUID();
    // The card says that it took the place of one that waited, so that the person
    // reads it again rather than answers what they read before.
    own.put(PROJECT_REQUEST, { ...asked, id, status: 'pending', message: null, requestedAt: this.#iso(), answeredAt: null, ...(waited.length > 0 ? { replaced: true } : {}) });
    this.#prune(own);
    this.#options.publish(own.account);
    return { ok: true, id };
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
  takeRequest(own: Records, part: EntryProjectPart, origin: TakeOrigin, options: { update?: boolean } = {}): { ok: true; kind: 'there' } | { ok: true; kind: 'requested'; id: string } | Refused {
    this.#expire(own);
    const inTheWay = (message: string): Refused => ({ ok: false, status: 409, code: 'project_in_the_way', message });
    const record = own.get(PROJECT, part.name);
    if (record) {
      if (record.source === 'packages' && record.lockSha256 === part.lockSha256 && sameHosts(record.hosts, part.hosts)) return { ok: true, kind: 'there' };
      if (!(options.update === true && record.source === 'packages' && packageKey(record.package) === packageKey(part.package))) {
        return inTheWay(`Your workspace has a project named ${part.name} already, ${record.source === 'packages' ? 'with other packages or other hosts' : 'from a repository'}. Remove it in Settings, Projects, or ask the builder to change it, then take the tile again.`);
      }
    }
    if (own.all(PROJECT_REQUEST).some((r) => r.name === part.name && isOpen(r))) return inTheWay(`A request for a project named ${part.name} waits in Settings, Projects. Answer it there first, then take the tile again.`);
    if (!record && !this.#hasRoom(own, part.name)) {
      return { ok: false, status: 409, code: 'too_many_projects', message: `Your workspace holds at most ${PROJECT_SLOTS} projects, those waiting for a yes included, and has no free place for this tile's. Remove one in Settings, Projects, then take the tile again.` };
    }
    const count = this.#countsNow(own.account);
    if (!count) return TOO_MANY_REQUESTS;
    const packages = lockedPackages(part.lock);
    const main = mainOf(packages, part.package);
    if (!main || lockSha256(part.lock) !== part.lockSha256) return { ok: false, status: 409, code: 'request_unreadable', message: 'The project of this tile cannot be read; nothing was taken.' };
    const now = this.#iso();
    // Answered by the person in this moment: it is being carried out from the start.
    const request: PackagesRequest = {
      ...{ id: randomUUID(), kind: record ? 'update' : 'add', source: 'packages', name: part.name, hosts: part.hosts, purpose: part.purpose },
      ...{ package: main.name, version: main.version, packages: versions(packages), lock: part.lock, lockSha256: part.lockSha256 },
      ...{ fromLockSha256: record?.lockSha256 ?? null, ...(record ? { changes: packageChanges(lockedPackages(record.lock), packages) } : {}), take: origin },
      ...{ status: 'applying', message: null, requestedAt: now, answeredAt: now },
    };
    if (!this.#options.triggers.push(own.account, applyPackages(request))) return OFFLINE;
    own.put(PROJECT_REQUEST, request);
    count();
    this.#prune(own);
    this.#options.publish(own.account);
    return { ok: true, kind: 'requested', id: request.id };
  }

  /** The requests the page shows: those that wait, those that are being carried out, and the newest answered. */
  requests(own: Records): ProjectRequestView[] {
    this.#expire(own);
    const place = (r: ProjectRequest) => (r.status === 'pending' ? 0 : r.status === 'applying' ? 1 : 2);
    return [...own.all(PROJECT_REQUEST)]
      .sort((a, b) => place(a) - place(b) || b.requestedAt.localeCompare(a.requestedAt))
      .map((r): ProjectRequestView => {
        const currentHosts = own.get(PROJECT, r.name)?.hosts ?? [];
        if (r.source === 'repository') {
          const { answeredAt: _, ...shown } = r;
          return { ...shown, currentHosts };
        }
        const { answeredAt: _, lock: _lock, take, ...shown } = r;
        return { ...shown, currentHosts, ...(take ? { take: { entry: take.entry, title: take.title, by: this.#offerer(take) } } : {}) };
      });
  }

  /** One that waits for the person's word, or why there is none to answer. */
  #waiting(own: Records, id: string): { request: ProjectRequest } | Refused {
    const request = own.get(PROJECT_REQUEST, id);
    if (!request) return { ok: false, status: 404, code: 'not_found', message: 'There is no such request.' };
    if (request.status !== 'pending') return { ok: false, status: 409, code: 'already_answered', message: 'This request was answered already.' };
    return { request };
  }

  /** The person's yes. What was asked goes to the runner as it is kept; the record follows its answer. */
  approve(own: Records, id: string): { ok: true } | Refused {
    this.#expire(own);
    const found = this.#waiting(own, id);
    if ('ok' in found) return found;
    const { request } = found;
    const record = own.get(PROJECT, request.name);
    const moved = (what: string): Refused => ({ ok: false, status: 409, code: 'project_moved', message: `The project is not at the ${what} this request starts from any more.` });
    if (request.kind === 'add' && record) return { ok: false, status: 409, code: 'project_exists', message: 'A project of this name exists.' };
    let trigger: DirectTrigger;
    if (request.source === 'packages') {
      if (request.kind === 'update' && !(record?.source === 'packages' && record.lockSha256 === request.fromLockSha256)) return moved('lock');
      trigger = applyPackages(request);
    } else {
      const repository = record?.source === 'repository' ? record : null;
      if (request.kind === 'update' && repository?.commit !== request.fromCommit) return moved('commit');
      const { name, kind, url, commit, fromCommit, hosts, purpose } = request;
      trigger = { type: 'project-apply', source: 'repository', id, kind, name, url, commit, fromCommit, hosts, fetchSecret: (repository ? repository.fetchSecret : request.fetchSecret) ?? null, purpose };
    }
    if (!this.#options.triggers.push(own.account, trigger)) return OFFLINE;
    this.#answer(own, request, 'applying');
    this.#options.publish(own.account);
    return { ok: true };
  }

  decline(own: Records, id: string): { ok: true } | Refused {
    const found = this.#waiting(own, id);
    if ('ok' in found) return found;
    this.#answer(own, found.request, 'declined');
    this.#prune(own);
    this.#options.publish(own.account);
    return { ok: true };
  }

  /** The runner's word on an apply: the record changes only when it went well (until then the old commit or lock stays). */
  async done(own: Records, id: string, ok: boolean, message: string | undefined): Promise<boolean> {
    const request = own.get(PROJECT_REQUEST, id);
    if (request?.status !== 'applying') return false;
    const reason = message ? message.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, MESSAGE_MAX) : null;
    this.#answer(own, request, ok ? 'applied' : 'failed', reason);
    if (ok) this.#follow(own, request);
    this.#prune(own);
    this.#options.publish(own.account);
    // A take's or an update's request: the one that waits for it goes on.
    if (request.source === 'packages' && request.take) {
      // When none waits any more (it gave up, or the hub started again), the project it made for it is
      // taken away again. One an update changed stays as it is now.
      const heard = (await this.#doneListener?.(own, id, ok, reason)) ?? { waited: false };
      if (ok && !heard.waited && request.kind === 'add') this.remove(own, request.name);
    }
    return true;
  }

  /** The record is what the person agreed to with `request`. */
  #follow(own: Records, request: ProjectRequest): void {
    const { name, hosts, purpose } = request;
    const agreed = { name, hosts, purpose, agreedAt: this.#iso(), state: 'ready', env: null, message: null } as const;
    const record = own.get(PROJECT, name);
    if (request.source === 'packages') {
      const { lock, lockSha256 } = request;
      if (request.kind === 'add') {
        own.put(PROJECT, { ...agreed, source: 'packages', package: request.package, lock, lockSha256, offered: request.take ? { entry: request.take.entry, gallery: request.take.gallery } : null, stateLock: null, contract: null });
      } else if (record?.source === 'packages') {
        // Another lock: what was read of the old one's contract goes (the runner reads the new one's).
        own.put(PROJECT, { ...record, lock, lockSha256, hosts, agreedAt: agreed.agreedAt, contract: record.lockSha256 === lockSha256 ? record.contract : null });
      }
      return;
    }
    const { commit } = request;
    if (request.kind === 'add') {
      own.put(PROJECT, { ...agreed, source: 'repository', url: request.url, commit, fetchSecret: request.fetchSecret ?? null, licence: request.licence ?? null, committedAt: request.committedAt ?? null, stateCommit: null });
    } else if (record?.source === 'repository') {
      own.put(PROJECT, { ...record, commit, hosts, licence: request.licence ?? record.licence, committedAt: request.committedAt ?? record.committedAt, agreedAt: agreed.agreedAt });
    }
  }

  /** The person removes a project: gone from the record at once, its settings' values with it; the runner empties its folder. */
  remove(own: Records, name: string): boolean {
    if (!own.delete(PROJECT, name)) return false;
    this.#settings.removed(own, name);
    for (const request of own.all(PROJECT_REQUEST)) if (request.name === name && request.status === 'pending') this.#answer(own, request, 'declined', 'The project was removed.');
    this.#options.triggers.push(own.account, { type: 'project-remove', id: randomUUID(), name });
    this.#options.publish(own.account);
    return true;
  }

  /** The page hears that something of the projects changed (their settings' values). */
  changed(user: string): void {
    this.#options.publish(user);
  }
}

type NewRequest<T extends ProjectRequest> = Omit<T, 'id' | 'status' | 'message' | 'requestedAt' | 'answeredAt'>;

function askedRepository(req: RepositoryRequestBody, record: ProjectRecord | undefined): NewRequest<Extract<ProjectRequest, { source: 'repository' }>> | Refused {
  if (record) {
    if (record.source === 'packages') return { ok: false, status: 409, code: 'project_kind', message: `${req.name} is made of packages from PyPI: an update keeps its kind.` };
    if (req.fromCommit !== record.commit || req.url !== record.url) return { ok: false, status: 409, code: 'project_moved', message: `${req.name} is not at that commit or address.` };
    if (req.fetchSecret) return { ok: false, status: 400, code: 'secret_in_update', message: 'An update keeps the secret the person agreed to.' };
  } else if (req.fetchSecret && req.fetchSecret.host !== new URL(req.url).hostname) {
    return { ok: false, status: 400, code: 'secret_host', message: "A secret is agreed for the repository's own host only." };
  }
  return { ...req, source: 'repository', fromCommit: req.fromCommit ?? null, licence: req.licence as ProjectLicence | null | undefined };
}

/**
 * What is kept of a request about packages, read from the lock by the hub itself: the main
 * package's version, every package and its version, and for an update what changes from the
 * record's lock.
 */
function askedPackages(req: PackagesRequestBody, record: ProjectRecord | undefined): NewRequest<PackagesRequest> | Refused {
  if (record) {
    if (record.source === 'repository') return { ok: false, status: 409, code: 'project_kind', message: `${req.name} is a repository: an update keeps its kind.` };
    if (req.fromLock !== record.lockSha256) return { ok: false, status: 409, code: 'project_moved', message: `${req.name} is not at that lock.` };
    if (packageKey(req.package) !== packageKey(record.package)) return { ok: false, status: 409, code: 'project_package', message: `${req.name} is the package ${record.package}: an update keeps its main package.` };
  }
  const packages = lockedPackages(req.lock);
  const main = mainOf(packages, req.package)!;
  return {
    ...{ kind: req.kind, source: 'packages', name: req.name, hosts: req.hosts, purpose: req.purpose, package: main.name, version: main.version, packages: versions(packages) },
    ...{ lock: req.lock, lockSha256: lockSha256(req.lock), fromLockSha256: req.fromLock ?? null, ...(record ? { changes: packageChanges(lockedPackages(record.lock), packages) } : {}) },
  };
}
