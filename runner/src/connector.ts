// The runner as a connector (BOARD_ROLE=connector): a program on a computer of the person's own that
// runs the refresh scripts of the tiles whose widget.json names it in `runsAt`, once the person said
// yes to exactly their files on the board, with the addresses of the places each reaches. It holds
// the connector's trigger stream (GET /api/connector/triggers) with the connector's token and
// nothing else of the workspace: no repository, no agents, no database, no file space.
//
//   - The tiles: GET /api/connector/tiles names the approved ones with their digests and addresses.
//     Each tile's files come by that digest and are checked again (connector-tiles.ts), and each
//     runs as a user of its own (home1 to home4) whose processes reach exactly its addresses: the
//     start program set that filter from the rules file before anything started. When the tiles or
//     their addresses are not what the filter was set from, the runner writes the new rules and
//     ends with 75, and the container starts again (compose.connector.yaml, restart).
//   - Their schedules, the workspace's scheduler (2 at a time, 60 s each), seeded from the hub's
//     stored status and reported to PUT /api/connector/refresh-status.
//   - Their secrets, in a store of the connector's own with its own key, reported (names and times)
//     to PUT /api/connector/secrets; the page encrypts a value for that key.
//   - bin/board: a script reads and writes its own tile's data and updates its declared secrets;
//     every other command gets a sentence (board-socket.ts, `connector`).
//   - Triggers: refresh, secret-set, secret-delete and tiles.

import fs from 'node:fs/promises';
import path from 'node:path';
import { BoardSocket, type Peer, type Placement, type ScriptPlace } from './board-socket.ts';
import {
  approvedTiles,
  checkedFiles,
  ensureEnvironment,
  filesOnDisk,
  HOME_USERS,
  placeFiles,
  reachEnv,
  readRules,
  rulesFor,
  rulesText,
  sameRules,
  TileRefused,
  writeRules,
  type ApprovedTile,
  type HomeRules,
  type HomeUserName,
} from './connector-tiles.ts';
import type { Exec, ExecUser } from './exec.ts';
import { HubError, TriggerStream, type HubClient, type RefreshState, type TriggerResult } from './hub.ts';
import { errorText, type Logger } from './log.ts';
import { isProblem, readManifest, resolveRefresh, type RefreshEntry } from './manifest.ts';
import { createLauncher, type Launch } from './process.ts';
import { RefreshScheduler } from './scheduler.ts';
import { SecretStore } from './secrets.ts';
import type { SseEvent } from './sse.ts';
import { Coalescer, backoffDelay } from './timing.ts';
import { tileRunDigest } from './tile-runs.ts';

/** The exit code that has the container start again with new rules (compose.connector.yaml). */
export const RESTART_CODE = 75;

export interface ConnectorTimings {
  retryMinMs: number;
  retryMaxMs: number;
  refreshTimeLimitMs: number;
  streamIdleMs: number;
}

const DEFAULT_TIMINGS: ConnectorTimings = { retryMinMs: 1000, retryMaxMs: 30_000, refreshTimeLimitMs: 60_000, streamIdleMs: 60_000 };

export interface ConnectorOptions {
  hub: HubClient;
  log: Logger;
  exec: Exec;
  /** /workspace: widgets/<tile>/, bin/board, .board/venvs/<tile>/. */
  workspaceDir: string;
  /** The image's template, whose bin/board the scripts use. */
  templateDir: string;
  /** The rules file the start program reads (/home/runner/.board/home-rules.json). */
  rulesFile: string;
  /** The connector's secrets (/home/runner/.board/secrets.json). */
  secretsFile: string;
  /** In a container: the socket the start program set up for bin/board. */
  socket?: { listen: string; inner: string; listenFd: number | null };
  /** The environment a script starts from (no token in it). */
  scriptEnv: NodeJS.ProcessEnv;
  /** The rules changed: the runner ends with RESTART_CODE. */
  onRestart: (reason: string) => void;
  timings?: Partial<ConnectorTimings>;
}

interface Running {
  widget: string;
  user: HomeUserName | null;
  pid: number;
}

type Trigger = { id: string; type: string; [key: string]: unknown };

export class Connector {
  private readonly opts: ConnectorOptions;
  private readonly log: Logger;
  private readonly timings: ConnectorTimings;
  private readonly store: SecretStore;
  private readonly socket: BoardSocket;
  private readonly scheduler: RefreshScheduler;
  private readonly stream: TriggerStream;
  private readonly sync: Coalescer;
  private readonly statusUpload: Coalescer;
  private readonly secretsUpload: Coalescer;
  /** The rules the start program set the filter from. */
  private applied: HomeRules = { version: 1, tiles: [] };
  /** Each tile's user and the environment of its places, by tile. */
  private readonly places = new Map<string, { user: HomeUserName; env: Record<string, string> }>();
  private readonly running = new Map<number, Running>();
  private readonly answered = new Map<string, Promise<TriggerResult>>();
  private seeded = false;
  private started = false;
  private stopped = false;
  private restarting = false;

  constructor(opts: ConnectorOptions) {
    this.opts = opts;
    this.log = opts.log;
    this.timings = { ...DEFAULT_TIMINGS, ...opts.timings };
    const ids = opts.exec.ids;
    // A script's BOARD_SECRETS_OUT is in its own user's folder in a container (the image's
    // /run/board/home-out/<user>), in a private folder of the runner's without users.
    this.store = new SecretStore(opts.secretsFile, opts.log);
    const launcher = createLauncher(withoutRunnerKeys(opts.scriptEnv), 3000, opts.exec.spawner('script'), (user) => opts.exec.spawner(user));
    const launch: Launch = (spec, extraEnv) => {
      const place = this.places.get(spec.widget);
      const env: Record<string, string> = { ...extraEnv, ...(place?.env ?? {}), BOARD_SOCKET: this.socket.path };
      if (ids && place) env.HOME = `/var/lib/board/homes/${place.user}`;
      const handle = launcher(spec, env);
      void handle.started?.then((pid) => {
        if (pid === null) return;
        this.running.set(pid, { widget: spec.widget, user: ids && place ? place.user : null, pid });
        void handle.done.finally(() => this.running.delete(pid));
      });
      return handle;
    };
    this.scheduler = new RefreshScheduler({
      launch,
      log: opts.log,
      timeLimitMs: this.timings.refreshTimeLimitMs,
      onStatus: () => void this.statusUpload.request(),
      secrets: this.store,
      secretsOutDir: (spec) => (ids && spec.user ? `/run/board/home-out/${spec.user}` : null),
    });
    this.socket = new BoardSocket({
      listen: opts.socket?.listen ?? null,
      inner: opts.socket?.inner ?? null,
      listenFd: opts.socket?.listenFd ?? null,
      decide: (peer) => this.place(peer),
      hub: opts.hub,
      workspaceToken: opts.hub.token,
      connector: true,
      log: opts.log,
    });
    this.sync = new Coalescer(() => this.syncTiles());
    this.statusUpload = new Coalescer(async () => {
      if (!this.stream.connected) return;
      try {
        await this.opts.hub.request('PUT', '/api/connector/refresh-status', { widgets: this.scheduler.status() });
      } catch (error) {
        this.log.warn('upload.status-failed', { error: errorText(error) });
      }
    });
    this.secretsUpload = new Coalescer(async () => {
      if (!this.stream.connected) return;
      try {
        await this.opts.hub.request('PUT', '/api/connector/secrets', { secrets: this.store.list(), publicKey: this.store.publicKey });
        this.log.info('upload.secrets', { count: this.store.list().length });
      } catch (error) {
        this.log.warn('upload.secrets-failed', { error: errorText(error) });
      }
    });
    this.stream = new TriggerStream({
      open: (signal) => opts.hub.openTriggers(signal, '/api/connector/triggers'),
      onOpen: () => {
        this.log.info('connector.connected', { hub: opts.hub.baseUrl });
        void this.secretsUpload.request();
        void this.sync.request();
      },
      onEvent: (event) => this.onEvent(event),
      log: opts.log,
      minDelayMs: this.timings.retryMinMs,
      maxDelayMs: this.timings.retryMaxMs,
      idleTimeoutMs: this.timings.streamIdleMs,
    });
  }

  /** The socket bin/board talks to (BOARD_SOCKET). */
  get socketPath(): string {
    return this.socket.path;
  }

  async start(): Promise<void> {
    this.applied = await readRules(this.opts.rulesFile);
    this.log.info('connector.rules', { tiles: this.applied.tiles.map((t) => `${t.widget}:${t.user}`).join(',') || 'none' });
    for (const rule of this.applied.tiles) this.places.set(rule.widget, { user: rule.user, env: reachEnv(rule.reaches) });
    await fs.mkdir(path.join(this.opts.workspaceDir, 'widgets'), { recursive: true });
    await this.installBoardCli();
    await this.store.load();
    this.store.onChange(() => void this.secretsUpload.request());
    await this.socket.start();
    this.stream.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.all([this.stream.stop(), this.scheduler.stop()]);
    await this.socket.stop();
  }

  /** bin/board for the scripts, at the place their `../../bin/board` names, from the image's template. */
  private async installBoardCli(): Promise<void> {
    const target = path.join(this.opts.workspaceDir, 'bin', 'board');
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(this.opts.templateDir, 'bin', 'board'), target);
    await fs.chmod(target, 0o755);
  }

  /** Who asks on bin/board's socket: a tile's script, known by its user and its session. */
  private place(peer: Peer): Placement {
    const ids = this.opts.exec.ids;
    const user = ids ? HOME_USERS[ids.homes?.indexOf(peer.uid) ?? -1] ?? null : null;
    if (ids && !user) return { kind: 'refused', reason: 'at a connector only the scripts of its tiles use bin/board' };
    const run = [...this.running.values()].find((r) => r.pid === peer.sid && (!ids || r.user === user));
    if (!run) return { kind: 'refused', reason: 'this process is not part of a tile\'s script that is running' };
    const script: ScriptPlace = { widget: run.widget, kind: 'refresh', pid: run.pid };
    return { kind: 'script', script };
  }

  // ---------------------------------------------------------------- the tiles

  private async syncTiles(): Promise<void> {
    if (this.stopped || this.restarting) return;
    let body: unknown;
    try {
      body = await this.opts.hub.request('GET', '/api/connector/tiles');
    } catch (error) {
      this.log.warn('connector.tiles-failed', { error: errorText(error) });
      return;
    }
    const { tiles, skipped } = approvedTiles(body);
    if (skipped.length) this.log.warn('connector.tiles-skipped', { tiles: skipped.join(',') });
    const rules = rulesFor(tiles, this.applied);
    if (!sameRules(rules, this.applied) && (await this.refusedBefore(rules))) {
      // The start program refused exactly these rules at this start (they are in .refused): a new
      // start would refuse them again, again and again. Nothing runs until the hub's answer changes.
      const error = 'the connector\'s start program refused the addresses of its tiles (its log says why); nothing runs here until they change';
      this.log.warn('connector.rules-refused', { tiles: rules.tiles.map((t) => `${t.widget}:${t.user}`).join(',') || 'none', effect: 'no tile runs until the tiles or their addresses change' });
      if (!this.seeded) await this.seed();
      this.scheduler.sync(new Map(tiles.map((t) => [t.widget, { widget: t.widget, command: '', error }])));
      if (!this.started) {
        this.started = true;
        this.scheduler.start();
      }
      return;
    }
    if (!sameRules(rules, this.applied)) {
      // The filter is set once, as root, at the start: new addresses need a new start.
      await writeRules(this.opts.rulesFile, rules);
      this.restarting = true;
      const reason = 'the tiles or the addresses they reach changed';
      this.log.info('connector.restart', { reason, tiles: rules.tiles.map((t) => `${t.widget}:${t.user}`).join(',') || 'none', code: RESTART_CODE });
      this.opts.onRestart(reason);
      return;
    }
    if (!this.seeded) await this.seed();
    const entries = new Map<string, RefreshEntry>();
    for (const tile of tiles) entries.set(tile.widget, await this.readyTile(tile));
    await this.removeOthers(new Set(tiles.map((t) => t.widget)));
    this.scheduler.sync(entries);
    if (!this.started) {
      this.started = true;
      this.scheduler.start();
    }
    this.log.info('connector.tiles', { tiles: tiles.map((t) => `${t.widget}@${t.digest.slice(0, 12)}`).join(',') || 'none' });
  }

  /** Whether the start program moved exactly these rules aside (board-start's `.refused`). */
  private async refusedBefore(rules: HomeRules): Promise<boolean> {
    const refused = await fs.readFile(`${this.opts.rulesFile}.refused`, 'utf8').catch(() => null);
    return refused === rulesText(rules);
  }

  /** The hub's stored status of the tiles' last runs, before their first run here. */
  private async seed(): Promise<void> {
    try {
      const body = (await this.opts.hub.request('GET', '/api/connector/refresh-status')) as { widgets?: unknown } | null;
      const widgets = body?.widgets;
      this.scheduler.seed(widgets && typeof widgets === 'object' && !Array.isArray(widgets) ? (widgets as Record<string, RefreshState>) : {});
      this.seeded = true;
    } catch (error) {
      if (error instanceof HubError && !error.retryable) this.seeded = true;
      this.log.warn('refresh.seed-failed', { error: errorText(error) });
    }
  }

  /** The tile's files at its approved digest, its environment, and its schedule; or why it does not run. */
  private async readyTile(tile: ApprovedTile): Promise<RefreshEntry> {
    const { widget } = tile;
    const dir = path.join(this.opts.workspaceDir, 'widgets', widget);
    const place = this.places.get(widget);
    const problem = (error: string): RefreshEntry => {
      this.log.warn('connector.tile-refused', { widget, error });
      return { widget, command: '', error };
    };
    if (!place) return problem('the tile has no user of its own yet');
    const ids = this.opts.exec.ids;
    const gid = ids ? (ids.homes?.[HOME_USERS.indexOf(place.user)] ?? null) : null;
    try {
      const onDisk = await filesOnDisk(dir);
      if (!onDisk || tileRunDigest(onDisk) !== tile.digest) {
        const body = await this.opts.hub.request('GET', `/api/connector/tiles/${encodeURIComponent(widget)}/files?digest=${tile.digest}`, undefined, 60_000);
        const files = checkedFiles(body, tile.digest);
        // The tile's user's own group: gid of home<n> is its uid (useradd --user-group).
        await placeFiles(dir, files, gid);
        this.log.info('connector.tile-files', { widget, files: files.length, digest: tile.digest.slice(0, 12) });
      }
    } catch (error) {
      if (error instanceof TileRefused) return problem(error.message);
      return problem(`the tile's files could not be fetched: ${errorText(error)}`);
    }
    const environment = await ensureEnvironment({ workspaceDir: this.opts.workspaceDir, widget, tileDir: dir, spawn: this.opts.exec.spawner('work'), env: {} }).catch((error: unknown) => errorText(error));
    if (environment) return problem(environment);
    const manifest = await readManifest(path.join(dir, 'widget.json'));
    if (manifest === 'missing' || manifest === 'unreadable') return problem('the tile\'s widget.json cannot be read');
    // It runs here because it names this connector; the rest is read as in a workspace.
    const entry = await resolveRefresh(widget, dir, manifest.refresh, { ...manifest, runsAt: undefined });
    if (!entry) return problem('the tile has no refresh script');
    if (isProblem(entry)) return entry;
    if (entry.files || entry.database || entry.project) return problem('a tile that runs at a connector has no file space, database or project');
    return ids ? { ...entry, user: place.user as ExecUser } : entry;
  }

  /** Folders of tiles that no longer run here go. */
  private async removeOthers(keep: ReadonlySet<string>): Promise<void> {
    const widgets = path.join(this.opts.workspaceDir, 'widgets');
    for (const name of await fs.readdir(widgets).catch(() => [] as string[])) {
      if (keep.has(name)) continue;
      await fs.rm(path.join(widgets, name), { recursive: true, force: true });
      this.log.info('connector.tile-removed', { widget: name.slice(0, 60) });
    }
  }

  // ---------------------------------------------------------------- triggers

  private onEvent(event: SseEvent): void {
    if (event.event !== 'trigger') return;
    let trigger: Trigger;
    try {
      trigger = JSON.parse(event.data) as Trigger;
    } catch {
      this.log.warn('trigger.invalid', { reason: 'data is not JSON' });
      return;
    }
    if (!trigger || typeof trigger.id !== 'string' || !trigger.id || typeof trigger.type !== 'string') {
      this.log.warn('trigger.invalid', { reason: 'no id or type' });
      return;
    }
    const key = `${trigger.type}:${trigger.id}`;
    let result = this.answered.get(key);
    if (!result) {
      result = this.carryOut(trigger);
      this.answered.set(key, result);
      if (this.answered.size > 200) this.answered.delete(this.answered.keys().next().value as string);
    }
    void result.then((r) => this.answer(trigger.id, r));
  }

  private async carryOut(trigger: Trigger): Promise<TriggerResult> {
    const name = typeof trigger.name === 'string' ? trigger.name.slice(0, 64) : undefined;
    const widget = typeof trigger.widget === 'string' ? trigger.widget.slice(0, 40) : undefined;
    this.log.info('trigger.received', { id: trigger.id, type: trigger.type.slice(0, 40), widget, name });
    try {
      switch (trigger.type) {
        case 'refresh':
          if (typeof trigger.widget !== 'string') return { ok: false, message: 'refresh needs "widget"' };
          return await this.scheduler.runNow(trigger.widget);
        case 'secret-set':
          return await this.store.setEncrypted(trigger.name, { ephemeralKey: trigger.ephemeralKey, iv: trigger.iv, ciphertext: trigger.ciphertext });
        case 'secret-delete':
          return await this.store.remove(trigger.name);
        case 'tiles':
          await this.sync.request();
          return { ok: true, message: '' };
        default:
          return { ok: false, message: `a connector does not carry out "${trigger.type.slice(0, 40)}"` };
      }
    } catch (error) {
      return { ok: false, message: errorText(error).slice(0, 500) };
    }
  }

  private async answer(id: string, result: TriggerResult): Promise<void> {
    for (let attempt = 0; attempt < 4 && !this.stopped; attempt++) {
      try {
        await this.opts.hub.request('POST', `/api/connector/triggers/${encodeURIComponent(id)}/result`, result);
        return;
      } catch (error) {
        if (error instanceof HubError && !error.retryable) {
          this.log.warn('trigger.answer-rejected', { id, error: errorText(error) });
          return;
        }
        if (attempt === 3) this.log.warn('trigger.answer-failed', { id, error: errorText(error) });
        else await new Promise((r) => setTimeout(r, backoffDelay(attempt, this.timings.retryMinMs, 8000)));
      }
    }
  }
}

/** What the start program gives the runner and no script gets. */
function withoutRunnerKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const key of ['BOARD_TOKEN', 'BOARD_TOKEN_FILE', 'BOARD_EXEC_DIR', 'BOARD_FRONT_FD', 'BOARD_ROLE', 'BOARD_UNSEPARATED_FOR_TESTS']) delete out[key];
  return out;
}
