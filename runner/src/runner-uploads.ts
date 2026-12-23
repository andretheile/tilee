// What the runner keeps the hub's copy of current with: the draft and the published snapshot, the
// files of tiles that run at a connector, the sites, the prepared offers, the history, the refresh
// status, the agents report, the secrets' names, the mailbox and the projects' state. Each kind is
// marked when it may have changed and uploaded in rounds, in the order of KINDS; a kind whose content
// is what the hub has already is skipped. A failed upload waits for a retry with backoff, and the
// others with it; one kind that the hub takes no more of for now waits alone. A refusal because the
// hub holds a board for this workspace to take over takes that board first.

import type { AgentAccess } from './access.ts';
import type { AgentMonitor } from './agents-report.ts';
import type { BoardEditor } from './board-edit.ts';
import { foldersInBoard } from './folders.ts';
import type { Git } from './git.ts';
import { HubError, HubUnreachable, type HubClient, type TriggerResult } from './hub.ts';
import { notTakenOf, readTaken, takeHandover } from './handover.ts';
import type { HandoverTaken } from './init.ts';
import { MAX_HISTORY } from './limits.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import type { Mail } from './mail.ts';
import { MAX_OFFERS, offersAt, prepareCopy } from './offers.ts';
import type { ProjectManager } from './projects.ts';
import type { RefreshScheduler } from './scheduler.ts';
import type { SecretStore } from './secrets.ts';
import { SiteUploads } from './sites.ts';
import { buildDraft, buildPublished, MAX_PROBLEMS, problemsFor, snapshotHash, type BuiltSnapshot, type Problem, type Skipped, type Snapshot } from './snapshot.ts';
import { buildTileRuns, type TileRun } from './tile-runs.ts';
import { Coalescer, retryDelay } from './timing.ts';
import { historyBody, type HistoryBody } from './widget-history.ts';

export type UploadKind = 'draft' | 'published' | 'tile-runs' | 'sites' | 'offers' | 'history' | 'status' | 'agents' | 'secrets' | 'mailbox' | 'projects';

const KINDS: UploadKind[] = ['draft', 'published', 'tile-runs', 'sites', 'offers', 'history', 'status', 'agents', 'secrets', 'mailbox', 'projects'];

export interface RunnerUploadsOptions {
  dir: string;
  git: Git;
  hub: HubClient;
  log: Logger;
  retryMinMs: number;
  retryMaxMs: number;
  /** Why a widget file is left out of the snapshots (it holds a secret's value), or null. */
  guard: (text: string) => string | null;
  stopped: () => boolean;
  /** Before each round of uploads (the last runs the hub kept, asked once). */
  beforeRound: () => Promise<void>;
  /** After each round in which the hub has the current draft. */
  afterDraft: () => void;
  withGitLock: <T>(fn: () => Promise<T>) => Promise<T>;
  /** The mode of the files of a hand-over. */
  handoverMode: number;
  /** The widgets' manifests read again (after a hand-over was taken). */
  syncSchedules: () => Promise<void>;
  scheduler: RefreshScheduler;
  editor: BoardEditor;
  projects: ProjectManager;
  monitor: AgentMonitor | null;
  access: AgentAccess | null;
  store: SecretStore | null;
  mail: Mail | null;
  /** The secrets report says `protected` (the runner runs with separate users). */
  secretsProtected: boolean;
}

export class RunnerUploads {
  private readonly o: RunnerUploadsOptions;
  private readonly dirty = new Set<UploadKind>();
  /** Hash of what the hub has for each snapshot, to skip uploads that would change nothing. */
  private readonly uploaded: { draft?: string; published?: string; history?: string; agents?: string; secrets?: string; mailbox?: string } = {};
  private head: string | null = null;
  /** The latest commit when it has a file over a limit and was therefore not published. */
  private publishBlocked: { commit: string; skipped: Skipped[] } | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryAttempt = 0;
  /**
   * Kinds the hub took too often within its minute (429), each until the time it named: the hub counts
   * each kind by itself, so the others go on, and a history that waits holds back no draft.
   */
  private readonly held = new Map<UploadKind, ReturnType<typeof setTimeout>>();
  /** The hub has the current draft, so refresh scripts can store data for its widgets. */
  private draftDelivered = false;
  /** Hand-overs taken after a refused upload, since the last upload of a view was taken. */
  private handoverTries = 0;
  /**
   * The hand-over this workspace took and the commit it made for it, until the
   * hub takes a published view of that commit and so ends the mark. Commits made meanwhile are
   * uploaded after that.
   */
  private taking: HandoverTaken | null = null;
  /**
   * The prepared offers the hub has, by widget, with the hash of each upload; null until
   * it was asked after a connect.
   */
  private offersKnown: Map<string, string> | null = null;
  /** The digests of the tile files for connectors that the hub has, by tile; null until asked after a connect. */
  private tileRunsKnown: Map<string, string> | null = null;
  /** Why tiles that run at a connector could not be sent; they travel with the draft. */
  private tileRunProblems: Problem[] = [];
  /** The workspace's sites, uploaded on paths of their own; what keeps one out goes with the draft. */
  private readonly sites: SiteUploads;
  /** When the hub takes no more sites this hour, the one time they are tried again. */
  private sitesRetry: ReturnType<typeof setTimeout> | undefined;
  private readonly rounds: Coalescer;

  constructor(o: RunnerUploadsOptions) {
    this.o = o;
    this.rounds = new Coalescer(async () => {
      // The last runs the hub kept, before the first status goes up and the scripts start.
      await o.beforeRound();
      await this.flush();
      if (this.draftDelivered) o.afterDraft();
    });
    this.sites = new SiteUploads({
      hub: o.hub,
      git: o.git,
      log: o.log,
      onProblems: () => this.mark('draft'),
      onRetry: (ms) => {
        if (this.sitesRetry) clearTimeout(this.sitesRetry);
        this.sitesRetry = setTimeout(() => {
          this.sitesRetry = undefined;
          this.mark('sites');
        }, ms);
        this.sitesRetry.unref?.();
      },
    });
  }

  /** The hand-over the start took (preparing the workspace), with the commit that holds it, or null. */
  handedOver(taken: HandoverTaken | null): void {
    this.taking = taken;
  }

  /** A round of uploads (one that is going takes what was marked meanwhile). */
  request(): Promise<void> {
    return this.rounds.request();
  }

  /** The hub could not be reached or refused for a while: the next round waits for the retry. */
  get waiting(): boolean {
    return this.retryTimer !== undefined;
  }

  /** Something is still to go up, or waits for its retry. */
  get behind(): boolean {
    return this.dirty.size > 0 || this.retryTimer !== undefined;
  }

  /** Marks a kind without asking for a round. */
  add(kind: UploadKind): void {
    this.dirty.add(kind);
  }

  mark(kind: UploadKind): void {
    if (this.o.stopped()) return;
    this.dirty.add(kind);
    if (!this.retryTimer) void this.rounds.request();
  }

  /** The draft goes to the hub now, not after the quiet time. */
  async uploadDraftNow(): Promise<void> {
    if (this.o.stopped()) return;
    this.dirty.add('draft');
    if (this.retryTimer) return; // the hub cannot be reached; the retry takes it
    await this.rounds.request();
  }

  /** HEAD as it is now, from which a change is looked for. */
  async readHead(): Promise<string | null> {
    this.head = await this.o.git.head();
    return this.head;
  }

  stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.releaseHeld();
    if (this.sitesRetry) clearTimeout(this.sitesRetry);
  }

  /**
   * Forgets what the hub has of every kind, so that the next upload of each sends it whatever it
   * was: after a connect, and when the hub asks for a sync.
   */
  private forgetUploaded(): void {
    for (const key of Object.keys(this.uploaded) as (keyof typeof this.uploaded)[]) delete this.uploaded[key];
    this.offersKnown = null;
    this.tileRunsKnown = null;
    this.sites.forget();
  }

  /** Forgets what the hub has and uploads both snapshots, the history and the refresh status. */
  resyncAll(reason: string): void {
    this.forgetUploaded();
    this.retryAttempt = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.releaseHeld();
    this.o.log.info('sync.all', { reason });
    for (const kind of KINDS) this.dirty.add(kind);
    void this.rounds.request();
  }

  /** `sync`: uploads everything again, as after a connect, and answers once it arrived. */
  async syncNow(): Promise<TriggerResult> {
    this.forgetUploaded();
    const failures: string[] = [];
    for (const kind of KINDS) {
      try {
        await this.upload(kind);
      } catch (error) {
        failures.push(`${kind}: ${errorText(error)}`);
        this.mark(kind);
      }
    }
    return failures.length ? { ok: false, message: failures.join('; ').slice(0, 500) } : { ok: true, message: '' };
  }

  async checkHead(): Promise<void> {
    if (this.o.stopped()) return;
    const head = await this.o.git.head();
    if (head === this.head) return;
    this.o.log.info('git.head-changed', { from: this.head ?? 'none', to: head ?? 'none' });
    this.head = head;
    // The draft carries HEAD as its commit, so it changes too.
    this.mark('published');
    this.mark('tile-runs');
    this.mark('sites');
    this.mark('offers');
    this.mark('history');
    this.mark('draft');
  }

  /** The kind stays marked, and is not tried before `ms` have passed. */
  private hold(kind: UploadKind, ms: number): void {
    this.dirty.add(kind);
    this.held.set(kind, setTimeout(() => {
      this.held.delete(kind);
      if (!this.retryTimer) void this.rounds.request();
    }, ms));
  }

  private releaseHeld(): void {
    for (const timer of this.held.values()) clearTimeout(timer);
    this.held.clear();
  }

  /** Uploads everything marked dirty. On failure the rest waits for a retry with backoff. */
  private async flush(): Promise<void> {
    const { log, retryMinMs, retryMaxMs } = this.o;
    while (!this.o.stopped()) {
      const kind = KINDS.find((k) => this.dirty.has(k) && !this.held.has(k));
      if (!kind) return;
      this.dirty.delete(kind);
      try {
        await this.upload(kind);
        this.retryAttempt = 0;
        if (kind === 'draft' || kind === 'published') this.handoverTries = 0;
      } catch (error) {
        // The hub holds a board for this workspace to take over: take it now, and upload again. A
        // second refusal in a row waits as a failure does, so that nothing loops. An upload that did
        // not hold the hand-over is never answered by taking it again (that would write the hub's
        // files over later commits): it is sent again after the wait, and the hub ends the mark after
        // a few such refusals.
        if (error instanceof HubError && error.status === 409 && error.code === 'handover_pending' && this.handoverTries < 2) {
          this.dirty.add(kind);
          this.handoverTries++;
          try {
            await this.takeHandoverNow();
            continue;
          } catch (taking) {
            const delay = retryDelay(this.retryAttempt++, retryMinMs, retryMaxMs, taking);
            log.warn('handover.fetch-failed', { error: errorText(taking), retryInMs: delay, effect: 'the uploads wait for the hand-over' });
            this.handoverTries = 0;
            this.retryTimer = setTimeout(() => {
              this.retryTimer = undefined;
              void this.rounds.request();
            }, delay);
            return;
          }
        }
        const retry = error instanceof HubUnreachable || (error instanceof HubError && error.retryable) || (error instanceof HubError && error.status === 409 && error.code.startsWith('handover_'));
        if (!retry) {
          // The hub refused this content (400, 413): retrying the same content cannot help. The next
          // change uploads again.
          log.error('upload.rejected', { kind, error: errorText(error) });
          continue;
        }
        if (error instanceof HubError && error.status === 429 && error.retryAfterMs !== undefined) {
          const delay = retryDelay(0, retryMinMs, retryMaxMs, error);
          log.warn('upload.held', { kind, error: errorText(error), retryInMs: delay });
          this.hold(kind, delay);
          continue;
        }
        this.dirty.add(kind);
        // After the wait, a refusal for the hand-over is answered by taking it again.
        if (error instanceof HubError && error.code.startsWith('handover_')) this.handoverTries = 0;
        const delay = retryDelay(this.retryAttempt++, retryMinMs, retryMaxMs, error);
        log.warn('upload.failed', { kind, error: errorText(error), retryInMs: delay });
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined;
          void this.rounds.request();
        }, delay);
        return;
      }
    }
  }

  /**
   * The hub refused an upload because it holds a board for this workspace to take over. Asks for it
   * (throws when the hub does not answer), commits it on top as at the start, and names it in the
   * uploads from now on. A hand-over taken before is not taken again; its commit is what the
   * published view is made of until the hub ends the mark.
   */
  private async takeHandoverNow(): Promise<void> {
    const { git, hub, log } = this.o;
    const handover = await hub.fetchHandover();
    if (!handover) {
      hub.handover = null;
      this.taking = null;
      return;
    }
    const taken = await this.o.withGitLock(async () => {
      await takeHandover(git, handover, log, this.o.handoverMode);
      const read = await readTaken(git);
      await foldersInBoard(git, log);
      return read;
    });
    hub.handover = handover.id;
    this.taking = taken?.id === handover.id ? { handover, commit: taken.commit } : null;
    await this.checkHead();
    this.mark('published');
    this.mark('draft');
    // A tile of the board the hub held that declares the database is a
    // first need as any manifest is, at once rather than at the watcher's next look.
    await this.o.syncSchedules();
  }

  /**
   * The published view while the hand-over waits is the one of the commit that
   * holds it, not of HEAD (a later commit may have changed a handed-over file), uploaded even with a
   * file over a limit left out, and each file of the hand-over it does not hold is named with why.
   * Once the hub takes it, the mark is gone: HEAD's published view follows as usual.
   */
  private async uploadHandedOver(taking: HandoverTaken): Promise<void> {
    const { git, hub, log } = this.o;
    const built = await buildPublished(git, taking.commit, this.o.guard);
    const notTaken = notTakenOf(taking.handover, built);
    if (built.skipped.length > 0) this.logSkipped('published', built);
    const snapshot: Snapshot = notTaken.length ? { ...built.snapshot, notTaken } : built.snapshot;
    await hub.putSnapshot('published', snapshot);
    log.info('handover.ended', { commit: taking.commit.slice(0, 7), files: Object.keys(built.snapshot.files).length, notTaken: notTaken.length || undefined });
    for (const file of notTaken) log.warn('handover.file-not-taken', { path: file.path, reason: file.reason });
    this.taking = null;
    hub.handover = null;
    delete this.uploaded.published;
    this.mark('published');
    this.mark('draft');
  }

  private logSkipped(kind: string, built: BuiltSnapshot): void {
    for (const s of built.skipped) this.o.log.warn('snapshot.file-skipped', { kind, path: s.path, reason: s.reason });
  }

  private async upload(kind: UploadKind): Promise<void> {
    const { git, hub, log } = this.o;
    switch (kind) {
      case 'draft': {
        const head = await git.head();
        const built = await buildDraft(this.o.dir, head, this.o.guard);
        // Files left out, and a commit that could not be published, travel with the draft.
        const blocked = this.publishBlocked && this.publishBlocked.commit === head ? this.publishBlocked : null;
        // What keeps a site out is told with the draft too.
        const problems = [...problemsFor(built.skipped, blocked), ...this.sites.problems(), ...this.tileRunProblems].slice(0, MAX_PROBLEMS);
        const snapshot: Snapshot = problems.length ? { ...built.snapshot, problems } : built.snapshot;
        const hash = snapshotHash(snapshot);
        if (hash === this.uploaded.draft) return;
        this.logSkipped('draft', built);
        await hub.putSnapshot('draft', snapshot);
        this.uploaded.draft = hash;
        this.draftDelivered = true;
        this.o.editor.noteDraft(snapshot.files['board.json']);
        log.info('upload.draft', { commit: snapshot.commit.slice(0, 7) || 'none', files: Object.keys(snapshot.files).length, bytes: built.bytes, problems: problems.length || undefined });
        return;
      }
      case 'published': {
        if (this.taking && !(await git.resolveCommit(this.taking.commit))) {
          log.warn('handover.commit-gone', { commit: this.taking.commit.slice(0, 7), effect: 'the published view of the latest commit goes instead' });
          this.taking = null;
        }
        if (this.taking) {
          await this.uploadHandedOver(this.taking);
          return;
        }
        const head = await git.head();
        if (!head) {
          log.warn('upload.skipped', { kind, reason: 'the repository has no commits yet' });
          return;
        }
        const built = await buildPublished(git, head, this.o.guard);
        if (built.skipped.length > 0) {
          // A commit with a file over a limit is not published at all: the last good published
          // snapshot stays, with its audiences, and the draft reports why.
          if (this.publishBlocked?.commit !== head) {
            this.publishBlocked = { commit: head, skipped: built.skipped };
            this.logSkipped('published', built);
            log.warn('upload.published-withheld', { commit: head.slice(0, 7), files: built.skipped.length });
            this.mark('draft');
          }
          return;
        }
        if (this.publishBlocked) {
          this.publishBlocked = null;
          this.mark('draft');
        }
        if (built.hash === this.uploaded.published) return;
        await hub.putSnapshot('published', built.snapshot);
        this.uploaded.published = built.hash;
        log.info('upload.published', { commit: head.slice(0, 7), files: Object.keys(built.snapshot.files).length, bytes: built.bytes });
        return;
      }
      case 'tile-runs':
        await this.uploadTileRuns();
        return;
      case 'offers':
        await this.uploadOffers();
        return;
      case 'sites':
        await this.sites.upload(await git.head());
        return;
      case 'history': {
        const head = await git.head();
        if (!head) return;
        const commits = await git.history(MAX_HISTORY, head);
        const key = `${head}:${commits.length}:${commits[commits.length - 1]?.sha ?? ''}`;
        if (key === this.uploaded.history) return;
        // Each widget's own history goes with it. Should git fail at that, the board's
        // history still goes up, and a widget's history waits for the next change.
        const started = Date.now();
        let body: HistoryBody = { head, commits };
        try {
          body = await historyBody(git, head, commits);
        } catch (error) {
          log.warn('history.widgets-failed', { error: errorText(error) });
        }
        await hub.putHistory(body);
        this.uploaded.history = key;
        log.info('upload.history', { head: head.slice(0, 7), commits: commits.length, widgets: body.widgets ? Object.keys(body.widgets).length : undefined, ms: Date.now() - started });
        return;
      }
      case 'status': {
        const scheduler = this.o.scheduler;
        const widgets = scheduler.status();
        const account = await hub.putRefreshStatus(widgets);
        scheduler.setTimeZone(account.timeZone);
        scheduler.setLanguage(account.language);
        return;
      }
      case 'projects': {
        await hub.putProjectState(this.o.projects.status());
        return;
      }
      case 'secrets': {
        const store = this.o.store;
        if (!store) return;
        // Names and times only, never a value. `protected` only with separate users, where no agent
        // and no script can read the store.
        const report = { secrets: store.list(), publicKey: store.publicKey, ...(this.o.secretsProtected ? { protected: true as const } : {}) };
        const key = JSON.stringify(report);
        if (key === this.uploaded.secrets) return;
        await hub.putSecrets(report);
        this.uploaded.secrets = key;
        log.info('upload.secrets', { count: report.secrets.length });
        return;
      }
      case 'mailbox': {
        const mail = this.o.mail;
        if (!mail) return;
        // The server's name, since when and whether refused; never the user name or the password.
        const report = { mailbox: mail.view() };
        const key = JSON.stringify(report);
        if (key === this.uploaded.mailbox) return;
        try {
          await hub.putMailbox(report);
        } catch (error) {
          // A hub whose operator has not switched mailboxes on has no such path: nothing to report.
          if (!(error instanceof HubError && error.status === 404)) throw error;
        }
        this.uploaded.mailbox = key;
        log.info('upload.mailbox', { connected: report.mailbox !== null });
        return;
      }
      case 'agents': {
        const monitor = this.o.monitor;
        if (!monitor) return;
        // Where a login whose time is up could not be removed, `detail` says so.
        const checked = await monitor.current();
        const report = this.o.access ? this.o.access.overlay(checked) : checked;
        const key = JSON.stringify(report);
        if (key === this.uploaded.agents) return;
        await hub.putAgents(report);
        this.uploaded.agents = key;
        log.info('upload.agents');
        return;
      }
    }
  }

  /**
   * The files of each tile that runs at a connector, at the latest commit, go to the hub when their
   * digest differs from what it has; a tile that no longer runs at one, or whose files cannot go, is
   * deleted there. What keeps a tile's files back travels with the draft.
   */
  private async uploadTileRuns(): Promise<void> {
    const { git, hub, log } = this.o;
    if (this.tileRunsKnown === null) {
      try {
        this.tileRunsKnown = await hub.listTileRuns();
      } catch (error) {
        // A hub without connectors (a local board) has nothing to take.
        if (!(error instanceof HubError && error.status === 404)) throw error;
        return;
      }
    }
    const known = this.tileRunsKnown;
    const head = await git.head();
    const built = head ? await buildTileRuns(git, head, this.o.guard) : { runs: new Map<string, TileRun>(), problems: [] };
    if (JSON.stringify(built.problems) !== JSON.stringify(this.tileRunProblems)) {
      this.tileRunProblems = built.problems;
      this.mark('draft');
    }
    for (const [widget, run] of built.runs) {
      if (known.get(widget) === run.digest) continue;
      try {
        await hub.putTileRun(widget, { commit: run.commit, files: run.files.map((f) => ({ path: f.path, exec: f.exec, content: f.bytes.toString('base64') })) });
        known.set(widget, run.digest);
        log.info('upload.tile-run', { widget, files: run.files.length, digest: run.digest.slice(0, 12) });
      } catch (error) {
        // The hub refuses the files of a tile its published view does not mark (yet): not again until they change.
        if (error instanceof HubError && !error.retryable) {
          log.warn('upload.tile-run-rejected', { widget, error: errorText(error) });
          known.set(widget, run.digest);
          continue;
        }
        throw error;
      }
    }
    for (const widget of [...known.keys()]) {
      if (built.runs.has(widget)) continue;
      await hub.deleteTileRun(widget);
      known.delete(widget);
      log.info('upload.tile-run-deleted', { widget });
    }
  }

  /**
   * The prepared copies of the latest commit go to the hub, each when it differs
   * from what the hub has; a copy whose folder is gone is deleted there. After a connect the hub is
   * asked first what it has.
   */
  private async uploadOffers(): Promise<void> {
    const { git, hub, log } = this.o;
    if (this.offersKnown === null) this.offersKnown = await hub.listOffers();
    const known = this.offersKnown;
    const head = await git.head();
    const found = head ? await offersAt(git, head) : { offers: new Map(), skipped: [] };
    for (const name of found.skipped) log.warn('offers.skipped', { folder: `offers/${name.slice(0, 60)}`, reason: 'not a widget name' });
    const names = [...found.offers.keys()].sort();
    if (names.length > MAX_OFFERS) log.warn('offers.too-many', { found: names.length, uploaded: MAX_OFFERS });
    const wanted = new Map(names.slice(0, MAX_OFFERS).map((name) => [name, prepareCopy(found.offers.get(name)!, this.o.store)]));
    for (const [widget, copy] of wanted) {
      if (known.get(widget) === copy.hash) continue;
      try {
        await hub.putOffer(widget, { commit: head ?? '', files: copy.files, problems: copy.problems, hash: copy.hash });
        known.set(widget, copy.hash);
        log.info('upload.offer', { widget, files: copy.files.length, problems: copy.problems.length || undefined });
      } catch (error) {
        // A copy the hub refuses is not sent again until it changes; the others still go.
        if (error instanceof HubError && !error.retryable) {
          log.warn('upload.offer-rejected', { widget, error: errorText(error) });
          known.set(widget, copy.hash);
          continue;
        }
        throw error;
      }
    }
    for (const widget of [...known.keys()]) {
      if (wanted.has(widget)) continue;
      await hub.deleteOffer(widget);
      known.delete(widget);
      log.info('upload.offer-deleted', { widget });
    }
  }
}
