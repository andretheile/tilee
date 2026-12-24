// The notices panel: one list of what waits for the person, what is broken, what is new and, for an
// administrator, what is theirs to do. The list is computed from the records the hub keeps when the
// page asks for it (GET /api/notices, notices-api.ts); nothing runs on a timer for it, nothing asks a
// workspace, and nothing walks the accounts. What is stored is only what the account saw in the open
// panel and what it dismissed (notice_seen), by the entry's key.
//
// - Waiting and Problems are computed from their records and are neither read nor unread. What waits
//   for the person's answer stays until it is answered; only the mail-address nudge among it can be
//   dismissed. A problem can be dismissed: "I have seen it", not "it is solved".
// - New entries are unread until the panel was open with them in view (POST /api/notices/seen), are
//   listed for NOTICE_NEW_DAYS after their time, and each can be dismissed.
// - A key is stable per thing and version (`share:<owner>/<tile>`, `update:<tile>:<source>:v<n>`): a
//   dismissed entry stays away, and a newer version of the same thing is another entry. A problem's key
//   names its occurrence (a run, a time), so that a dismissed problem shows again when it happens
//   again; being over the allowance has no time of its own, and its dismissal goes when it ends (forget).
// - The page's own problems (`page:` keys, NoticesPanel.tsx) are dismissed here too, so that it holds on
//   every device; the hub does not list them, so it keeps any `page:` key it is given, NOTICE_PAGE_KEEP
//   of them per account at most, and sends them back (`pageDismissed`).
// - The rows of entries that are listed no more go NOTICE_NEW_DAYS after they were written, when the
//   account next marks something (markSeen, dismiss); those of a deleted account go with it.
// - The panel sends nothing: mail, Telegram and what a routine tells go out as they do without it.
//
// While a session acts for a page account, the list is the page account's (its board, its routines,
// its jobs, what is shared with it), as /api/board is; the terms and the mail address are the
// person's own and are not in it then, as the page shows neither while acting; the administrator's
// group is the person's, as being one is.

import type { DatabaseSync } from 'node:sqlite';
import { tileIn } from './account-ids.ts';
import type { HubContext, ServerParts } from './context.ts';
import { REQUEST_TTL_MS } from './jobs.ts';
import { own, type HistoryAnswer, type HistoryQuestion } from './history.ts';
import { refreshProblem } from './notice-events.ts';
import { PENDING_DAYS } from './projects.ts';
import { channelsOf } from './routines.ts';
import { storedSaid } from './said.ts';
import type { SharedTarget } from './shares.ts';
import { transaction } from './sqlite-db.ts';
import { newerVersions, recordOf } from './tile-updates.ts';
import { readSettings, type SettingWords } from '@tilee/rules/project-settings';
import {
  AGENT_NAMES,
  type Ask,
  folderName,
  folderOf,
  manifestTitle,
  NOTICE_GROUPS,
  NOTICE_NEW_DAYS,
  NOTICE_PAGE_KEEP,
  NOTICE_SIGNIN_DAYS,
  type AgentName,
  type Notice,
  type NoticeFacts,
  type NoticeGroup,
  type NoticeTile,
  type ProposedContents,
  type TileRunInfo,
  type RefreshStatus,
  type RoutineLastRun,
  type Said,
  type WidgetManifest,
  type Language,
} from './shared/types.ts';
import { projectTitle } from './shared/names.ts';
import { repairOffered } from './shared/refresh-trouble.ts';
import { transferOf } from './workers.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A tile's title in the language `lang` gives, where there is a tile. */
const titleIn = (manifest: WidgetManifest | undefined, lang: () => Language): string | undefined => manifest && manifestTitle(manifest, lang());
const NEW_MS = NOTICE_NEW_DAYS * DAY_MS;
const SIGNIN_MS = NOTICE_SIGNIN_DAYS * DAY_MS;
/** A job that failed is a problem this long, as its tile showed it, unless a newer run or putting it away ends it first. */
const FAILED_JOB_MS = 7 * DAY_MS;
/** A change counts as before a failure when it was committed this long after it: a builder's run has at most 20 minutes. */
const CHANGE_COMMITTED_MS = 20 * 60 * 1000;
/** Of each kind, at most this many entries. */
const PER_KIND = 50;
/** A routine's answer is named by its first line, cut to this many characters. */
const EXCERPT_MAX = 160;

/**
 * What the list reads through the parts that answer the board, given where the hub is put together
 * (hub.ts), so that this module imports none of them: where the tiles that run at home stand
 * (connectors-api.ts), whether a tile shared with the account can be shown to it (shares.ts),
 * whether the account's board lives on the hub without a workspace (hub-board.ts), and the contents
 * proposed for its tiles (proposed-api.ts).
 */
export interface NoticeSources {
  tileRuns(server: ServerParts, user: string): Promise<Map<string, TileRunInfo>>;
  sharedTile(ctx: HubContext, viewer: string, owner: string, widget: string): Promise<SharedTarget | null>;
  hubNative(server: ServerParts, user: string): boolean;
  proposed(ctx: HubContext, user: string): Promise<ProposedContents[]>;
}

/** Who asks: the account the session is for, and the person behind the session. */
export interface NoticeAsker {
  account: string;
  person: string;
  admin: boolean;
  /** Asked only for what waits for the person: a problem's details that take a reading of their own are left out. */
  waitingOnly?: true;
}

/** What marking answers: `unknown` for a key that is not one of the account's entries, `fixed` for one that cannot be dismissed. */
export type DismissResult = 'ok' | 'unknown' | 'fixed';

/** The prefix of the keys of the problems only the page knows. */
const PAGE_PREFIX = 'page:';

/** An entry before what the account saw and dismissed is applied to it. */
type NoticeEntry = NoticeFacts & { key: string; group: NoticeGroup; at: string | null };
type Entry = NoticeEntry;

interface SeenRow {
  key: string;
  seen_at: string | null;
  dismissed_at: string | null;
}

/** A JSON array of strings as stored; anything else is none. */
function strings(raw: string | null): string[] {
  try {
    const value = JSON.parse(raw ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** The main package a request about packages names, as its body has it; null where it has none. */
function requestPackage(body: string): string | null {
  try {
    const pkg = (JSON.parse(body) as { package?: unknown }).package;
    return typeof pkg === 'string' ? pkg : null;
  } catch {
    return null;
  }
}

/** The package's words for a setting's name, from the declared list the hub keeps; null without. */
function settingLabel(json: string | null, name: string): SettingWords | null {
  try {
    const read = readSettings(JSON.parse(json ?? 'null'));
    return 'problem' in read ? null : (read.settings.optional.find((s) => s.env === name)?.label ?? null);
  } catch {
    return null;
  }
}

function lastRunOf(raw: string | null): RoutineLastRun | null {
  try {
    const value = JSON.parse(raw ?? 'null') as unknown;
    return value !== null && typeof value === 'object' ? (value as RoutineLastRun) : null;
  } catch {
    return null;
  }
}

/** The first line of an answer that says something, cut to EXCERPT_MAX characters; null for none. */
function excerptOf(text: string | null): string | null {
  const line = (text ?? '').split('\n').map((l) => l.trim()).find((l) => l !== '');
  if (!line) return null;
  const chars = [...line];
  return chars.length > EXCERPT_MAX ? `${chars.slice(0, EXCERPT_MAX - 1).join('')}…` : line;
}

/** A stored sentence's code beside its text, as the tile shows it. */
function saidPart(message: string | null, said: Said | null | undefined): { messageSaid?: Said } {
  return message && said ? { messageSaid: said } : {};
}

export class NoticeStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #sources: NoticeSources;

  constructor(db: DatabaseSync, sources: NoticeSources, now: () => number = Date.now) {
    this.#db = db;
    this.#sources = sources;
    this.#now = now;
  }

  #iso(offset = 0): string {
    return new Date(this.#now() + offset).toISOString();
  }


  /**
   * Marks New entries as seen: those of `keys` that are among the account's entries now. Returns how
   * many it marked; a key that is not one of them is left out.
   */
  markSeen(account: string, entries: readonly Entry[], keys: readonly string[]): number {
    const fresh = new Set(entries.filter((e) => e.group === 'new').map((e) => e.key));
    const now = this.#iso();
    let marked = 0;
    transaction(this.#db, () => {
      this.#prune(account, entries);
      for (const key of new Set(keys)) {
        if (!fresh.has(key)) continue;
        this.#db
          .prepare('INSERT INTO notice_seen (user_id, key, seen_at) VALUES (?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET seen_at = COALESCE(seen_at, excluded.seen_at)')
          .run(account, key, now);
        marked += 1;
      }
    });
    return marked;
  }

  /** Dismisses one entry: a New one, a problem, the mail-address nudge, or one of the page's own problems. */
  dismiss(account: string, entries: readonly Entry[], key: string): DismissResult {
    if (!key.startsWith(PAGE_PREFIX)) {
      const entry = entries.find((e) => e.key === key);
      if (!entry) return 'unknown';
      if (!dismissable(entry)) return 'fixed';
    }
    transaction(this.#db, () => {
      this.#prune(account, entries);
      this.#dismissed(account, key);
      this.#capPage(account);
    });
    return 'ok';
  }

  /**
   * Dismisses those of `keys` that can go (Clear all): the account's entries that are dismissable, and
   * the page's own problems; the others are left out. Only the keys the panel showed are given, so that
   * an entry that came meanwhile is not cleared unseen. Returns how many it dismissed.
   */
  clear(account: string, entries: readonly Entry[], keys: readonly string[]): number {
    const canGo = new Set(entries.filter(dismissable).map((e) => e.key));
    let cleared = 0;
    transaction(this.#db, () => {
      this.#prune(account, entries);
      for (const key of new Set(keys)) {
        if (!key.startsWith(PAGE_PREFIX) && !canGo.has(key)) continue;
        this.#dismissed(account, key);
        cleared += 1;
      }
      this.#capPage(account);
    });
    return cleared;
  }

  /** Being dismissed ends with what it was about: the row of `key` goes, so that the next time it happens shows (`storage-over`). */
  forget(account: string, key: string): void {
    this.#db.prepare('DELETE FROM notice_seen WHERE user_id = ? AND key = ?').run(account, key);
  }

  #dismissed(account: string, key: string): void {
    this.#db
      .prepare('INSERT INTO notice_seen (user_id, key, dismissed_at) VALUES (?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET dismissed_at = COALESCE(dismissed_at, excluded.dismissed_at)')
      .run(account, key, this.#iso());
  }

  /** The page's own dismissed problems beyond NOTICE_PAGE_KEEP, the oldest first, go. */
  #capPage(account: string): void {
    this.#db
      .prepare(
        `DELETE FROM notice_seen WHERE user_id = ? AND key IN (
           SELECT key FROM notice_seen WHERE user_id = ? AND substr(key, 1, ${PAGE_PREFIX.length}) = '${PAGE_PREFIX}'
           ORDER BY dismissed_at DESC, key LIMIT -1 OFFSET ?)`,
      )
      .run(account, account, NOTICE_PAGE_KEEP);
  }

  /**
   * The entries without what was dismissed, in the panel's order, with `unread` on the New ones, the
   * page's own problems that were dismissed, and how many entries wait.
   */
  shown(account: string, entries: readonly Entry[]): { notices: Notice[]; pageDismissed: string[]; waiting: number } {
    const all = this.#db.prepare('SELECT key, seen_at, dismissed_at FROM notice_seen WHERE user_id = ?').all(account) as unknown as SeenRow[];
    const rows = new Map(all.map((r) => [r.key, r]));
    const out: Notice[] = [];
    for (const entry of entries) {
      const row = rows.get(entry.key);
      const canGo = dismissable(entry);
      if (canGo && row?.dismissed_at) continue;
      out.push({ ...entry, ...(entry.group === 'new' ? { unread: !row?.seen_at } : {}), dismissable: canGo } as Notice);
    }
    const order = (group: NoticeGroup) => NOTICE_GROUPS.indexOf(group);
    out.sort((a, b) => order(a.group) - order(b.group) || (b.at ?? '').localeCompare(a.at ?? '') || a.key.localeCompare(b.key));
    const pageDismissed = all.filter((r) => r.key.startsWith(PAGE_PREFIX) && r.dismissed_at).map((r) => r.key).sort();
    // The number of what waits for the person: on the bell, on the icon, and in every notification (devices.ts).
    const waiting = out.filter((n) => n.group === 'waiting').length;
    return { notices: out, pageDismissed, waiting };
  }

  /** The number of what waits for the account's own person now (no session acts for it): the bell's Waiting. */
  async waiting(ctx: HubContext, account: string, admin: boolean): Promise<number> {
    const entries = await this.entries(ctx, { account, person: account, admin, waitingOnly: true });
    return this.shown(account, entries).waiting;
  }

  /**
   * The rows of entries that are listed no more, written more than NOTICE_NEW_DAYS ago. A row of an
   * entry still listed stays, so that a dismissed entry without a time of its own stays away. The
   * page's own (`page:`) are not listed by the hub: they go by NOTICE_PAGE_KEEP alone (#capPage),
   * so that a problem of a tile's file that lasts stays away.
   */
  #prune(account: string, entries: readonly Entry[]): void {
    const listed = new Set(entries.map((e) => e.key));
    const old = this.#db
      .prepare("SELECT key FROM notice_seen WHERE user_id = ? AND max(COALESCE(seen_at, ''), COALESCE(dismissed_at, '')) < ?")
      .all(account, this.#iso(-NEW_MS)) as { key: string }[];
    for (const { key } of old) if (!listed.has(key) && !key.startsWith(PAGE_PREFIX)) this.#db.prepare('DELETE FROM notice_seen WHERE user_id = ? AND key = ?').run(account, key);
  }

  /** Every entry of the account now, dismissed ones included, unordered. */
  async entries(ctx: HubContext, asker: NoticeAsker): Promise<Entry[]> {
    const server = ctx.server as ServerParts;
    const { account, person } = asker;
    const now = this.#now();
    const newSince = this.#iso(-NEW_MS);
    const out: Entry[] = [];
    const add = (group: NoticeGroup, key: string, at: string | null, facts: NoticeFacts) => out.push({ ...facts, key, group, at } as Entry);

    const user = server.accounts.user(account);
    if (!user) return out;
    const draft = (await server.snapshots.get(account, 'draft'))?.snapshot.widgets ?? {};
    // Tiles are named in the language of the person asking, looked up once a tile is named.
    let known: Language | undefined;
    const lang = (): Language => (known ??= server.accounts.language(person) ?? 'en');
    const tile = (widget: string): NoticeTile => ({ widget, title: titleIn(draft[widget]?.manifest, lang) ?? null });

    // --- the routines: waiting for a yes or for more, a run that failed or was skipped, a result that tells.
    const routines = this.#db
      .prepare(
        `SELECT r.id, r.title, r.widget, r.enabled, r.approved, r.orphaned, r.wants_writes, r.wants_on_event, r.on_event, r.tell, r.wants_tell, r.last_run,
           (SELECT c.conversation FROM chat_runs c WHERE c.user_id = r.user_id AND c.id = r.proposed_run) AS proposed_in
         FROM routines r WHERE r.user_id = ? ORDER BY r.rowid`,
      )
      .all(account) as unknown as RoutineRow[];
    for (const row of routines) {
      const routine = { id: row.id, title: row.title };
      const routineTile = row.widget ? tile(row.widget) : null;
      if (row.approved !== 1) {
        // Who proposed it: the builder's conversation, else the assistant's (a tile chat is the assistant's too).
        const by = row.proposed_in === null ? null : row.proposed_in === 'builder' ? 'builder' : 'assistant';
        add('waiting', `routine:${row.id}`, null, { kind: 'routine-proposed', routine, tile: routineTile, by });
        continue;
      }
      const tell = channelsOf(row.wants_tell).filter((name) => !channelsOf(row.tell).includes(name));
      const writes = strings(row.wants_writes);
      const onEvent = row.wants_on_event === 1 && row.on_event !== 1 && row.widget !== null;
      if (writes.length > 0 || onEvent || tell.length > 0) {
        add('waiting', `routine-wants:${row.id}`, null, { kind: 'routine-wants', routine, tile: routineTile, writes, onEvent, tell });
      }
      const last = lastRunOf(row.last_run);
      if (row.enabled === 1 && row.orphaned !== 1 && last && (last.ok === false || last.skipped)) {
        const message = last.message ?? null;
        add('problems', `routine-failed:${row.id}:${last.at}`, last.at, {
          kind: 'routine-failed',
          routine,
          tile: routineTile,
          skipped: last.skipped ?? null,
          message,
          ...saidPart(message, last.messageSaid),
        });
      }
    }
    // The newest answer of each routine that tells its results, within the days New entries are listed.
    const told = this.#db
      .prepare(
        `SELECT r.id, r.routine_id, t.title, r.ended_at,
           (SELECT m.text FROM chat_messages m WHERE m.user_id = r.user_id AND m.run = r.id AND m.role = 'agent' ORDER BY m.seq DESC LIMIT 1) AS answer
         FROM chat_runs r JOIN routines t ON t.id = r.routine_id AND t.user_id = r.user_id
         WHERE r.user_id = ? AND r.status = 'done' AND r.routine_id IS NOT NULL AND r.ended_at >= ? AND t.tell <> '[]'
         ORDER BY r.seq DESC LIMIT 200`,
      )
      .all(account, newSince) as { id: string; routine_id: string; title: string; ended_at: string; answer: string | null }[];
    const toldRoutines = new Set<string>();
    for (const row of told) {
      if (row.answer === null || toldRoutines.has(row.routine_id)) continue;
      toldRoutines.add(row.routine_id);
      add('new', `told:${row.id}`, row.ended_at, { kind: 'routine-told', routine: { id: row.routine_id, title: row.title }, run: row.id, excerpt: excerptOf(row.answer) });
    }

    // --- jobs: the builder's requests, and the newest ended run of each job that was not put away.
    const requests = this.#db
      .prepare("SELECT id, widget, job, created_at FROM job_requests WHERE user_id = ? AND state = 'waiting' AND created_at > ? ORDER BY created_at DESC LIMIT ?")
      .all(account, this.#iso(-REQUEST_TTL_MS), PER_KIND) as { id: string; widget: string; job: string; created_at: string }[];
    for (const row of requests) add('waiting', `job-request:${row.id}`, row.created_at, { kind: 'job-request', request: row.id, tile: tile(row.widget), job: row.job });
    const runs = this.#db
      .prepare(
        `SELECT j.id, j.widget, j.job, j.state, j.message, j.message_said, j.ended_at FROM jobs j
         WHERE j.user_id = ? AND j.state IN ('done', 'failed') AND j.put_away_at IS NULL AND j.ended_at >= ?
           AND NOT EXISTS (SELECT 1 FROM jobs k WHERE k.user_id = j.user_id AND k.widget = j.widget AND k.job = j.job
             AND (k.started_at > j.started_at OR (k.started_at = j.started_at AND k.rowid > j.rowid)))
         ORDER BY j.ended_at DESC LIMIT ?`,
      )
      .all(account, newSince, PER_KIND) as { id: string; widget: string; job: string; state: string; message: string | null; message_said: string | null; ended_at: string }[];
    const failedSince = this.#iso(-FAILED_JOB_MS);
    for (const row of runs) {
      if (row.state === 'done') {
        add('new', `job:${row.id}`, row.ended_at, { kind: 'job-done', run: row.id, tile: tile(row.widget), job: row.job });
      } else if (row.ended_at >= failedSince) {
        add('problems', `job-failed:${row.id}`, row.ended_at, { kind: 'job-failed', run: row.id, tile: tile(row.widget), job: row.job, message: row.message, ...saidPart(row.message, storedSaid(row.message_said)) });
      }
    }

    // --- rules of what must fit that cannot be checked any more: silence would read as "all fits".
    for (const { id, say, tile: about, why, since } of server.fits.unchecked(account)) {
      add('problems', `rule-unchecked:${id}:${since}`, since, { kind: 'rule-unchecked', rule: { id, say }, tile: { widget: about.tile, title: about.title }, why });
    }

    // --- projects of packages and tables the assistant asks for.
    const projects = this.#db
      .prepare("SELECT id, kind, name, source, body, requested_at FROM project_requests WHERE user_id = ? AND status = 'pending' AND requested_at >= ? ORDER BY requested_at DESC LIMIT ?")
      .all(account, now - PENDING_DAYS * DAY_MS, PER_KIND) as { id: string; kind: 'add' | 'update'; name: string; source: string; body: string; requested_at: number }[];
    for (const row of projects) {
      const title = row.source === 'packages' ? projectTitle(row.name, requestPackage(row.body)) : row.name;
      add('waiting', `project-request:${row.id}`, new Date(row.requested_at).toISOString(), { kind: 'project-request', request: row.id, name: row.name, title, change: row.kind });
    }
    // A value a run proposes for a project's setting, while it waits (one per setting at most).
    const proposals = this.#db
      .prepare(
        `SELECT q.id, q.project, q.name, q.by_whom, q.proposed_at, p.settings_json, p.package FROM project_setting_proposals q
         JOIN workspace_projects p ON p.user_id = q.user_id AND p.name = q.project WHERE q.user_id = ? ORDER BY q.proposed_at DESC LIMIT ?`,
      )
      .all(account, PER_KIND) as { id: string; project: string; name: string; by_whom: 'builder' | 'assistant'; proposed_at: string; settings_json: string | null; package: string | null }[];
    for (const row of proposals) {
      add('waiting', `setting-proposal:${row.id}`, row.proposed_at, {
        kind: 'setting-proposal',
        proposal: row.id,
        project: row.project,
        projectTitle: projectTitle(row.project, row.package),
        setting: row.name,
        label: settingLabel(row.settings_json, row.name),
        by: row.by_whom,
      });
    }
    const grants = this.#db
      .prepare("SELECT table_name, requested_at FROM assistant_db_grants WHERE user_id = ? AND wants IS NOT NULL AND wants <> '[]' ORDER BY table_name LIMIT ?")
      .all(account, PER_KIND) as { table_name: string; requested_at: string | null }[];
    for (const row of grants) add('waiting', `table:${row.table_name}:${row.requested_at ?? ''}`, row.requested_at, { kind: 'table-grant', table: row.table_name });

    // --- contents the assistant proposes for a tile, the account's own or one shared with it.
    for (const proposed of await this.#sources.proposed(ctx, account)) {
      if (proposed.state !== 'open' && proposed.state !== 'changed') continue;
      const ref = tileIn(this.#db, proposed.tile);
      const shared = ref && (await this.#sources.sharedTile(ctx, account, ref.owner, ref.name));
      add('waiting', `proposed:${proposed.id}`, proposed.at, { kind: 'proposed-data', proposed, tile: ref ? { widget: proposed.tile, title: titleIn(shared?.manifest, lang) ?? null } : tile(proposed.tile) });
    }

    // --- tiles: what must run at home waits for a yes, a refresh that failed or lacked a secret.
    for (const [widget, info] of await this.#sources.tileRuns(server, account)) {
      if (info.state === 'waits' || info.state === 'changed') add('waiting', `tile-run:${widget}:${info.state}`, null, { kind: 'tile-run', tile: tile(widget), connector: info.connector, state: info.state });
    }
    const failing = Object.entries(server.records.refreshStatus(account)).filter(([widget, status]) => draft[widget]?.manifest.refresh && refreshProblem(status));
    const changed = asker.waitingOnly ? new Set<string>() : await this.#brokenByChange(ctx, account, failing.filter(([widget, status]) => repairOffered(status.failing, draft[widget]!.manifest.refresh!.every)));
    for (const [widget, status] of failing) {
      // What names the occurrence: the failing that began after the last run that succeeded (a script that fails
      // run after run is one problem, and one that failed again after working shows again), or which secrets are missing.
      const occurrence = status.ok === false ? `since:${status.lastSuccess ?? ''}` : `secrets:${[...(status.missingSecrets ?? [])].sort().join(',')}`;
      add('problems', `refresh:${widget}:${occurrence}`, status.lastRun, { kind: 'refresh-failed', tile: tile(widget), failed: status.ok === false, missingSecrets: status.missingSecrets ?? [], ...(changed.has(widget) ? { changed: true as const } : {}) });
    }
    // A newer version of a tile taken from the library or a gallery, as the board says it.
    if (!this.#sources.hubNative(server, account)) {
      for (const [widget, newer] of newerVersions(server, draft)) {
        const record = recordOf((draft[widget] as { manifest: WidgetManifest }).manifest)!;
        const version = newer.to !== null ? `v${newer.to}` : record.hash.slice(0, 16);
        add('new', `update:${widget}:${record.id}:${version}`, null, { kind: 'update', tile: tile(widget), to: newer.to });
      }
    }

    // Instructions for the assistant that came with a taken tile and that the hub switched off by itself.
    const stopped = this.#db
      .prepare('SELECT widget, stopped, stopped_at FROM taken_playbooks WHERE user_id = ? AND stopped IS NOT NULL AND stopped_at > ? ORDER BY stopped_at DESC LIMIT ?')
      .all(account, newSince, PER_KIND) as { widget: string; stopped: 'dropped' | 'hidden'; stopped_at: string }[];
    for (const row of stopped) if (draft[row.widget]) add('new', `playbook-stopped:${row.widget}:${row.stopped_at}`, row.stopped_at, { kind: 'playbook-stopped', tile: tile(row.widget), why: row.stopped });

    // A copy of one of the account's tiles that the builder prepared for others and that was not offered
    // since: once per copy (its hash), so that the person can close the Share dialog while the builder works.
    for (const copy of server.library.preparedSince(account, newSince).slice(0, PER_KIND)) {
      if (!draft[copy.widget]) continue;
      const offeredAt = server.library.entryOf(account, copy.widget)?.offeredAt;
      if (offeredAt !== undefined && offeredAt >= copy.uploadedAt) continue;
      add('new', `copy:${copy.widget}:${copy.hash.slice(0, 16)}`, copy.uploadedAt, { kind: 'copy-ready', tile: tile(copy.widget) });
    }

    // --- the workspace.
    if (user.workspaceMode !== 'hub') {
      const setup = server.onboarding.workspace(account);
      if (setup.state === 'failed') add('problems', `workspace-failed:${setup.since ?? ''}`, null, { kind: 'workspace-failed' });
      const sleep = server.sleep.status(account);
      if (sleep?.failed) add('problems', `wake-failed:${sleep.since}`, sleep.since, { kind: 'wake-failed', reason: sleep.failed });
      const resting = sleep !== undefined && sleep.state !== 'awake';
      const lastSeen = server.triggers.isOnline(account) ? null : server.records.lastSeen(account);
      if (lastSeen !== null && !resting) add('problems', `workspace-offline:${lastSeen}`, lastSeen, { kind: 'workspace-offline', lastSeen, mode: user.workspaceMode });
      if (server.usage.get(account)?.over) add('problems', 'storage-over', null, { kind: 'storage-over' });
    }

    // --- the agents' sign-ins that end within NOTICE_SIGNIN_DAYS, or ended.
    const report = server.agents.report(account);
    for (const name of AGENT_NAMES) {
      const agent = report[name as AgentName];
      if (!agent?.installed || agent.signedIn === false || !agent.expiresAt) continue;
      const at = Date.parse(agent.expiresAt);
      if (!Number.isFinite(at) || at - now > SIGNIN_MS) continue;
      add('waiting', `signin:${name}:${agent.expiresAt}`, agent.expiresAt, { kind: 'signin', agent: name, expiresAt: agent.expiresAt, ended: at <= now });
    }

    // --- the person's own: the terms and the mail address, never while acting for a page account.
    if (person === account && user.kind === 'person') {
      const terms = server.texts.terms;
      if (terms) {
        const kept = server.accounts.termsAccepted(person);
        if (kept?.hash !== terms.hash) add('waiting', `terms:${terms.hash}`, null, { kind: 'terms', state: kept ? 'changed' : 'new' });
      }
      if (server.codes !== null && server.accounts.address(person) === null) add('waiting', 'address', null, { kind: 'address' });
    }

    // --- shared with the account. That it was put on a list is told by what the list shows it, never by
    // the list: what a list is called, and that there is one, is its owner's alone.
    await this.#shares(ctx, account, user.createdAt, newSince, add, lang);

    // --- questions about a tile: asked of the account, and its own that ended.
    const asked = (ask: Ask) => ({ ask, tile: { widget: ask.ref, title: ask.title } });
    for (const { key, at, ask } of await server.asks.waiting(account)) add('waiting', key, at, { kind: 'ask', ...asked(ask) });
    for (const { key, at, prepared } of await server.asks.preparedWaiting(account)) add('waiting', key, at, { kind: 'ask-prepared', prepared, tile: { widget: prepared.ref, title: prepared.title } });
    for (const { key, at, ask } of await server.asks.ended(account)) add('new', key, at, { kind: 'ask-ended', ...asked(ask) });

    // --- somebody wants to show it notes: asked once, until it answers.
    for (const { owner, pages, at } of (await server.entryShares.offers(account)).slice(0, PER_KIND)) add('waiting', `shown:${owner.handle}:${at}`, at, { kind: 'shown-notes', owner, pages });

    // --- somebody on another server offers it a tile.
    for (const offer of (await server.others?.offers(account)) ?? []) add('waiting', `offer:${offer.server.name}:${offer.share}`, offer.offeredAt, { kind: 'tile-offer', offer });

    // --- the account's gallery proposals that were answered.
    if (server.proposals) {
      const answered = this.#db
        .prepare("SELECT id, title, idea_version, state, reason, ended_at FROM gallery_proposals WHERE user_id = ? AND state IN ('merged', 'closed', 'declined', 'refused') AND replaced_by IS NULL AND ended_at >= ? ORDER BY ended_at DESC LIMIT ?")
        .all(account, newSince, PER_KIND) as { id: string; title: string; idea_version: number; state: 'merged' | 'closed' | 'declined' | 'refused'; reason: string | null; ended_at: string }[];
      for (const row of answered) {
        add('new', `proposal:${row.id}:${row.state}`, row.ended_at, {
          kind: 'proposal',
          proposal: row.id,
          title: row.title,
          version: row.idea_version,
          state: row.state,
          reason: row.reason,
        });
      }
      // A send that failed because the gallery has that version already: the person proposes it again,
      // as the next version, which only they can do. Each failure is its own problem (its time).
      const failed = this.#db
        .prepare(
          `SELECT p.id, p.title, p.failure, e.widget FROM gallery_proposals p LEFT JOIN library_entries e ON e.id = p.entry_id
           WHERE p.user_id = ? AND p.state = 'waiting' AND p.failure IS NOT NULL ORDER BY p.made_at DESC LIMIT ?`,
        )
        .all(account, PER_KIND) as { id: string; title: string; failure: string; widget: string | null }[];
      for (const row of failed) {
        let failure: { code?: unknown; detail?: unknown; at?: unknown } = {};
        try {
          failure = JSON.parse(row.failure) as typeof failure;
        } catch {
          continue;
        }
        const has = Number(failure.detail);
        if (failure.code !== 'version' || !Number.isInteger(has) || typeof failure.at !== 'string') continue;
        add('problems', `proposal-failed:${row.id}:${failure.at}`, failure.at, { kind: 'proposal-failed', proposal: row.id, title: row.title, has, tile: row.widget && draft[row.widget] ? tile(row.widget) : null });
      }
    }

    if (asker.admin) this.#admin(server, add);
    return out;
  }

  /**
   * Of the tiles whose repair is offered, those whose failing began shortly after a change of theirs: a
   * version of the tile is newer than its last success and no newer than CHANGE_COMMITTED_MS after
   * the first failure (the builder commits when it is done, and the script runs before that), and there
   * is one before it to go back to. One reading of the account's history for all of them, in a worker,
   * and none when no repair is offered.
   */
  async #brokenByChange(ctx: HubContext, account: string, tiles: readonly (readonly [string, RefreshStatus])[]): Promise<ReadonlySet<string>> {
    const server = ctx.server as ServerParts;
    const worked = tiles.filter(([, status]) => status.lastSuccess !== null);
    const bytes = worked.length > 0 && !this.#sources.hubNative(server, account) ? server.records.historyBytes(account) : null;
    if (!bytes) return new Set();
    const question: HistoryQuestion = { part: 'times', widgets: worked.map(([widget]) => widget) };
    let times: Record<string, string[]>;
    try {
      ({ times } = (await ctx.workers.run<HistoryAnswer>('history', { read: bytes, question }, transferOf(bytes))) as Extract<HistoryAnswer, { part: 'times' }>);
    } catch {
      // Too much waits for the workers: the notices come without this hint.
      return new Set();
    }
    const out = new Set<string>();
    for (const [widget, status] of worked) {
      const from = Date.parse(status.lastSuccess!);
      const until = Date.parse(status.failing!.since) + CHANGE_COMMITTED_MS;
      const versions = own(times, widget) ?? [];
      if (versions.slice(0, -1).some((at) => Date.parse(at) > from && Date.parse(at) <= until)) out.add(widget);
    }
    return out;
  }

  /**
   * Tiles shared with the account since NOTICE_NEW_DAYS: with it alone (from when), through a list (from when the tile was shared
   * with the list or the account was put on it, the later) or with everyone on the server (from when
   * it was shared, for an account that existed then). A way in without a time (a share from before
   * shares kept one) makes it no news; one that the account cannot see (sharedWidget) is none.
   */
  async #shares(ctx: HubContext, account: string, createdAt: string, since: string, add: (group: NoticeGroup, key: string, at: string | null, facts: NoticeFacts) => void, lang: () => Language): Promise<void> {
    const ways = new Map<string, { owner: string; widget: string; at: string | null }>();
    const way = (owner: string, widget: string, at: string | null) => {
      const key = `${owner}/${widget}`;
      const known = ways.get(key);
      if (!known) ways.set(key, { owner, widget, at });
      else if (known.at !== null) known.at = at === null ? null : at < known.at ? at : known.at;
    };
    const lists = this.#db
      .prepare(
        `SELECT a.owner_id, a.widget, a.shared_at, m.added_at FROM list_members m JOIN audience_lists a ON a.list_id = m.list_id WHERE m.user_id = ? AND a.owner_id <> ?
         UNION ALL SELECT owner_id, widget, shared_at, shared_at FROM person_shares WHERE person_id = ?`,
      )
      .all(account, account, account) as { owner_id: string; widget: string; shared_at: string | null; added_at: string }[];
    for (const row of lists) way(row.owner_id, row.widget, row.shared_at === null ? null : row.shared_at > row.added_at ? row.shared_at : row.added_at);
    const everyone = this.#db
      .prepare('SELECT owner_id, widget, shared_at FROM instance_shares WHERE owner_id <> ? AND (shared_at IS NULL OR shared_at >= ?)')
      .all(account, since) as { owner_id: string; widget: string; shared_at: string | null }[];
    for (const row of everyone) way(row.owner_id, row.widget, row.shared_at !== null && row.shared_at > createdAt ? row.shared_at : null);
    const recent = [...ways.values()].filter((w): w is { owner: string; widget: string; at: string } => w.at !== null && w.at >= since);
    recent.sort((a, b) => b.at.localeCompare(a.at));
    // Tiles that came in one go from one person (shared at the same moment, as a folder's Share does,
    // or all at once when the account was put on a list) are one entry.
    const goes = new Map<string, { owner: string; at: string; tiles: { target: SharedTarget; widget: string }[] }>();
    for (const share of recent.slice(0, PER_KIND)) {
      const target = await this.#sources.sharedTile(ctx, account, share.owner, share.widget);
      if (!target) continue;
      const key = `${share.owner}:${share.at}`;
      const go = goes.get(key) ?? { owner: share.owner, at: share.at, tiles: [] };
      go.tiles.push({ target, widget: share.widget });
      goes.set(key, go);
    }
    for (const [key, go] of goes) {
      const [first] = go.tiles;
      if (!first) continue;
      if (go.tiles.length === 1) {
        add('new', `share:${go.owner}/${first.widget}`, go.at, { kind: 'share', ref: first.target.ref, owner: first.target.owner, tile: { widget: first.widget, title: manifestTitle(first.target.manifest, lang()) } });
        continue;
      }
      // The owner's folder that holds them all, by its name, as the start of the receiver's own.
      const published = (await ctx.server?.snapshots.get(go.owner, 'published'))?.snapshot;
      const folders = new Set(go.tiles.map((tile) => (published ? folderOf(published.board.pinned, tile.widget) : null)));
      const [folder] = folders;
      const name = folders.size === 1 && folder && published ? folderName(folder, (widget) => titleIn(published.widgets[widget]?.manifest, lang)) : null;
      add('new', `shares:${key}`, go.at, {
        kind: 'shares',
        owner: first.target.owner,
        tiles: go.tiles.map((tile) => ({ ref: tile.target.ref, widget: tile.widget, title: manifestTitle(tile.target.manifest, lang()) })),
        folder: name,
      });
    }
  }

  /** The administrator's group: what waits for the administrators of the server, from the records of the hub. */
  #admin(server: ServerParts, add: (group: NoticeGroup, key: string, at: string | null, facts: NoticeFacts) => void): void {
    if (server.proposals) {
      const waiting = this.#db
        .prepare("SELECT id, title, handle, made_at FROM gallery_proposals WHERE state = 'waiting' ORDER BY made_at DESC LIMIT ?")
        .all(PER_KIND) as { id: string; title: string; handle: string; made_at: string }[];
      for (const row of waiting) add('admin', `admin-proposal:${row.id}`, row.made_at, { kind: 'admin-proposal', proposal: row.id, title: row.title, handle: row.handle });
      const account = server.proposals.account();
      if (account.failure) add('admin', `admin-gallery-account:${account.failure.code}`, account.checkedAt, { kind: 'admin-gallery-account', failure: account.failure });
    }
    if (server.provisioning) {
      // The accounts of the server's own workspaces whose last try to make one failed and which no runner has reached since.
      const failed = this.#db
        .prepare(
          `SELECT j.handle, j.updated_at FROM workspace_jobs j JOIN users u ON u.id = j.handle
           WHERE j.type = 'create' AND j.state = 'failed' AND j.ready_at IS NULL AND j.created_at >= u.created_at AND u.workspace_mode = 'provisioned'
             AND NOT EXISTS (SELECT 1 FROM workspace_jobs k WHERE k.handle = j.handle AND k.type = 'create'
               AND (k.created_at > j.created_at OR (k.created_at = j.created_at AND k.rowid > j.rowid)))
           ORDER BY j.updated_at DESC LIMIT ?`,
        )
        .all(PER_KIND) as { handle: string; updated_at: string }[];
      for (const row of failed) add('admin', `admin-workspace-failed:${row.handle}`, row.updated_at, { kind: 'admin-workspace-failed', handle: row.handle });
    }
    for (const removal of server.accounts.workspaceRemovals().slice(0, PER_KIND)) {
      add('admin', `admin-removal:${removal.handle}`, removal.since, { kind: 'admin-removal', handle: removal.handle, deletedAt: removal.deletedAt });
    }
    const terms = server.texts.terms;
    if (terms) {
      const { count } = server.accounts.personsWithoutTerms(terms.hash, 0);
      if (count > 0) add('admin', `admin-terms:${terms.hash}`, null, { kind: 'admin-terms', count });
    }
  }
}

interface RoutineRow {
  id: string;
  title: string;
  widget: string | null;
  enabled: number;
  approved: number;
  orphaned: number;
  wants_writes: string;
  wants_on_event: number;
  on_event: number;
  tell: string;
  wants_tell: string;
  last_run: string | null;
  /** The conversation of the run that proposed or changed it, while that run is kept. */
  proposed_in: string | null;
}

/** New entries, problems and the mail-address nudge can be dismissed; what waits for an answer and the administrator's entries cannot. */
function dismissable(entry: Pick<Entry, 'group' | 'kind'>): boolean {
  return entry.group === 'new' || entry.group === 'problems' || entry.kind === 'address';
}
