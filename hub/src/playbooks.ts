// A tile's instructions for the assistant, its playbook (`playbooks/<widget>.md`), as the person reads
// and switches them on the page. The workspace's draft carries each tile's playbook (snapshots.ts), so
// the hub knows what the assistant follows without waking it; nobody but the owner is ever given the
// text (playbooks-api.ts), and no published view holds it.
//
// Switching off: the hub keeps the text the person read (`playbook_consents`, a row only for a
// playbook that is off) and sends the runner `playbook-set`, which removes the file in one commit.
// Until the workspace's draft no longer holds the file (`pending`), the switch is under way: the page
// says so, never "off", and the person's assistant starts no run (ChatHub's `held`), so no run starts
// with instructions the person switched off. A workspace that sleeps is woken for it; one that is
// offline gets the switch as soon as its runner connects again, before any run.
//
// Switching on: only with the SHA-256 of the text the hub keeps and showed; the runner writes exactly
// that text, after checking its form and its SHA-256 itself. Until the runner says it is done, the
// row stays and the switch is under way.
//
// The builder writing a switched-off playbook again (or a restore of the board's history bringing it
// back) does not switch it on: the hub sees the file in the draft while the row says off, keeps the
// new text as the one the person reads (`rewritten`), and switches it off again at once. The tile
// gone from the draft takes its row with it.
//
// A playbook that came with a take or an update of an idea of the product's gallery has its record
// besides (`taken_playbooks`): the idea, its version, the text the person was shown, and when they
// said yes (none after a no, which keeps it off as a row above). The runner wrote it in the take's
// own commit, only on the person's yes (library-api.ts). It is followed and switched as the builder's
// own; the record says where it came from, and that it is the person's own once its text is not the
// one agreed to. When the gallery no longer lists the idea, or an administrator hides it (or its
// project, or its gallery), the hub switches it off by itself (`sweep`), as the person would, and
// says so; while it is hidden, it cannot be switched on.

import type { DatabaseSync } from 'node:sqlite';
import { playbookProblems } from '@tilee/rules/playbook';
import { manifestTitle, type Language, type PlaybookInfo, type TakenPlaybook, type TriggerOutcome } from './shared/types.ts';
import type { TriggerHub, TriggerRecord } from './triggers.ts';
import type { WorkspaceSnapshot } from './workspace.ts';

interface Row {
  widget: string;
  sha256: string;
  text: string;
  decided_at: string;
  pending: number;
  rewritten: number;
}

interface TakenRow {
  widget: string;
  entry: string;
  version: number;
  sha256: string;
  text: string;
  agreed_at: string | null;
  stopped: 'dropped' | 'hidden' | null;
}

/**
 * What a take or an update of an idea of the product's gallery leaves of the tile's playbook, once
 * the runner has done it: `shown`, the text the person was shown, followed with their yes and kept off
 * with their no; `same`, the text stays and the tile is at `version` now; `removed`, the idea has none
 * any more (`own`: the builder had changed it, and it stays as the person's own).
 */
export type PlaybookDelivery =
  | { kind: 'shown'; entry: string; version: number; text: string; sha256: string; yes: boolean }
  | { kind: 'same'; version: number }
  | { kind: 'removed'; own: boolean };

/** How long after a take or an update a draft without the tile is taken for one that was on its way before it. */
const DELIVERED_FRESH_MS = 2 * 60_000;

/** A switch on its way to the runner. */
interface Sent {
  user: string;
  widget: string;
  on: boolean;
}

export type SwitchResult =
  | { ok: true; info: PlaybookInfo; trigger: string | null }
  | { ok: false; status: 404 | 409; code: 'no_playbook' | 'changed' | 'playbook_broken' | 'playbook_busy' | 'playbook_hidden' | 'workspace_offline'; message: string };

interface PlaybookStoreOptions {
  db: DatabaseSync;
  triggers: Pick<TriggerHub, 'send' | 'isOnline'>;
  /** What the account's working board holds now (read again if it is not in memory). */
  draft(user: string): Promise<WorkspaceSnapshot | null>;
  /** The account's playbooks changed: the page reads them again. */
  changed(user: string): void;
  /** No switch off is under way any more: the runs that waited go. */
  released(user: string): void;
  /** The account's language, in which a tile is named to the person. */
  language(user: string): Language;
  /** Where an idea of a gallery stands now (GalleryStore.standing). */
  standing(entry: string): 'listed' | 'hidden' | 'gone';
  /** A switch off the hub made by itself waits for a workspace that sleeps: it is woken. */
  wake(user: string): void;
  now?: () => number;
}

export class PlaybookStore {
  readonly #db: DatabaseSync;
  readonly #options: PlaybookStoreOptions;
  readonly #now: () => number;
  /** Switches sent and not answered yet, by the trigger's id. */
  readonly #sent = new Map<string, Sent>();
  /**
   * Tiles a take or an update just delivered, until when: a draft that was on its way before the
   * runner's commit does not hold the tile yet, and must not take its record with it.
   */
  readonly #fresh = new Map<string, number>();

  constructor(options: PlaybookStoreOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** Every playbook of the tiles of `draft`, followed or off, by the tiles' titles. */
  list(user: string, draft: WorkspaceSnapshot): PlaybookInfo[] {
    const rows = this.#rows(user);
    const takenRows = this.#takenRows(user);
    const lang = this.#options.language(user);
    const out: PlaybookInfo[] = [];
    for (const widget of draft.widgetDirs) {
      const row = rows.get(widget);
      const file = draft.playbooks[widget];
      if (!row && !file) continue;
      const manifest = draft.widgets[widget]?.manifest;
      const title = manifest ? manifestTitle(manifest, lang) : widget;
      const text = row ? row.text : file!.text;
      const shown = playbookProblems(text).length === 0 ? text : null;
      const sha256 = row ? row.sha256 : file!.sha256;
      const record = takenRows.get(widget);
      const taken: TakenPlaybook | null = record
        ? { entry: record.entry, version: record.version, agreedAt: record.agreed_at, edited: record.sha256 !== sha256, stopped: record.stopped, hidden: this.#options.standing(record.entry) === 'hidden' }
        : null;
      if (row) {
        // Pending until the runner answers, also when its draft already settled a switch off: until
        // then `switchOn` refuses, so the page must not offer it.
        const sending = this.#sending(user, widget);
        const on = sending === true;
        out.push({ widget, title, state: on ? 'on' : 'off', pending: sending !== null || row.pending === 1, text: shown, sha256, offSince: on ? null : row.decided_at, rewritten: row.rewritten === 1, taken });
      } else {
        out.push({ widget, title, state: 'on', pending: false, text: shown, sha256, offSince: null, rewritten: false, taken });
      }
    }
    return out.sort((a, b) => a.title.localeCompare(b.title) || a.widget.localeCompare(b.widget));
  }

  /** Each tile of `draft` that has a playbook: followed, or off (a switch under way counts as where it goes). */
  states(user: string, draft: WorkspaceSnapshot): Map<string, 'on' | 'off'> {
    return new Map(this.list(user, draft).map((p) => [p.widget, p.state]));
  }

  /** While a switch off is under way, the account's assistant starts no run. */
  holds(user: string): boolean {
    return this.#db.prepare('SELECT 1 FROM playbook_consents WHERE user_id = ? AND pending = 1 LIMIT 1').get(user) !== undefined;
  }

  /**
   * The person switches a tile's playbook off: its text is kept as they read it, and the runner is
   * told now, or when it is online again. The caller woke a sleeping workspace first.
   */
  async switchOff(user: string, widget: string): Promise<SwitchResult> {
    const draft = await this.#options.draft(user);
    const row = this.#row(user, widget);
    const file = draft?.playbooks[widget];
    if (!draft || !draft.widgetDirs.includes(widget) || (!row && !file)) return noPlaybook(widget);
    if (row && this.#sending(user, widget) === true) return busy();
    if (!row) {
      this.#db
        .prepare('INSERT INTO playbook_consents (user_id, widget, sha256, text, decided_at, pending, rewritten) VALUES (?, ?, ?, ?, ?, 1, 0)')
        .run(user, widget, file!.sha256, file!.text, new Date(this.#now()).toISOString());
      this.#options.changed(user);
    }
    const trigger = this.#row(user, widget)!.pending === 1 ? this.#sendOff(user, widget) : null;
    return { ok: true, info: this.#info(user, draft, widget), trigger };
  }

  /**
   * The person switches a tile's playbook on again: only the text the hub keeps, by its SHA-256 as
   * the page showed it. A switch off still under way while the workspace holds that very text is
   * simply taken back.
   */
  async switchOn(user: string, widget: string, sha256: string): Promise<SwitchResult> {
    const draft = await this.#options.draft(user);
    const row = this.#row(user, widget);
    if (!draft || !row || !draft.widgetDirs.includes(widget)) return noPlaybook(widget);
    if (row.sha256 !== sha256) return { ok: false, status: 409, code: 'changed', message: 'the instructions are not the ones shown any more: read them again before you switch them on' };
    const record = this.#takenRow(user, widget);
    if (record && this.#options.standing(record.entry) === 'hidden') {
      return { ok: false, status: 409, code: 'playbook_hidden', message: 'an administrator hid the gallery idea these instructions came with, so they stay off while it is hidden' };
    }
    if (playbookProblems(row.text).length > 0) return { ok: false, status: 409, code: 'playbook_broken', message: 'these instructions break the form a playbook must have, so they cannot be switched on; ask your builder to write them again' };
    if (this.#sending(user, widget) !== null) return busy();
    if (row.pending === 1 && draft.playbooks[widget]?.sha256 === sha256) {
      this.#agreed(user, widget, sha256);
      this.#remove(user, widget);
      return { ok: true, info: this.#info(user, draft, widget), trigger: null };
    }
    const sent = this.#options.triggers.send(user, { type: 'playbook-set', widget, on: true, text: row.text, sha256: row.sha256 });
    if (!sent) return { ok: false, status: 409, code: 'workspace_offline', message: 'your workspace is offline, so the instructions stay off; switch them on when it is online' };
    this.#sent.set(sent.id, { user, widget, on: true });
    this.#options.changed(user);
    return { ok: true, info: this.#info(user, draft, widget), trigger: sent.id };
  }

  /** The runner's answer to a switch (or none in time). */
  answered(user: string, outcome: TriggerOutcome, record: TriggerRecord, timedOut: boolean): void {
    const sent = this.#sent.get(record.id);
    if (!sent || sent.user !== user) return;
    this.#sent.delete(record.id);
    const row = this.#row(user, sent.widget);
    if (outcome.ok && !timedOut && row) {
      if (sent.on) {
        this.#agreed(user, sent.widget, row.sha256);
        this.#remove(user, sent.widget);
      } else if (row.pending === 1) this.#settle(user, sent.widget);
    }
    this.#options.changed(user);
  }

  /**
   * The workspace's draft was stored: what it holds now settles the switches. A file gone settles a
   * switch off; a file there while its row says off is switched off again, its text kept as the one
   * to read; a tile gone takes its row.
   */
  draftStored(user: string, draft: WorkspaceSnapshot): void {
    for (const widget of this.#takenRows(user).keys()) {
      if (!draft.widgetDirs.includes(widget) && !this.#justDelivered(user, widget)) this.#db.prepare('DELETE FROM taken_playbooks WHERE user_id = ? AND widget = ?').run(user, widget);
    }
    const rows = this.#rows(user);
    if (rows.size === 0) return;
    let changed = false;
    for (const [widget, row] of rows) {
      if (!draft.widgetDirs.includes(widget)) {
        if (this.#justDelivered(user, widget)) continue;
        this.#db.prepare('DELETE FROM playbook_consents WHERE user_id = ? AND widget = ?').run(user, widget);
        changed = true;
        continue;
      }
      // Switching on: the file is back before the runner answers.
      if (this.#sending(user, widget) === true) continue;
      const file = draft.playbooks[widget];
      if (!file) {
        if (row.pending === 1) {
          this.#settle(user, widget);
          changed = true;
        }
        continue;
      }
      if (file.sha256 !== row.sha256 || row.pending === 0) {
        const rewritten = file.sha256 !== row.sha256 ? 1 : row.rewritten;
        this.#db.prepare('UPDATE playbook_consents SET sha256 = ?, text = ?, pending = 1, rewritten = ? WHERE user_id = ? AND widget = ?').run(file.sha256, file.text, rewritten, user, widget);
        changed = true;
      }
      this.#sendOff(user, widget);
    }
    if (changed) this.#options.changed(user);
  }

  /** The runner connected: the switches off that waited for it go first. */
  runnerBack(user: string): void {
    for (const [widget, row] of this.#rows(user)) if (row.pending === 1) this.#sendOff(user, widget);
  }

  /** The record of a tile's playbook that came with a take or an update of a gallery's idea; null for none. */
  taken(user: string, widget: string): { entry: string; version: number; sha256: string; text: string } | null {
    const row = this.#takenRow(user, widget);
    return row ? { entry: row.entry, version: row.version, sha256: row.sha256, text: row.text } : null;
  }

  /** The text the person switched off (or said no to), with its SHA-256; null while it is followed. */
  off(user: string, widget: string): { text: string; sha256: string } | null {
    const row = this.#row(user, widget);
    return row && this.#sending(user, widget) !== true ? { text: row.text, sha256: row.sha256 } : null;
  }

  /** A switch of the tile's playbook is under way: a take's or an update's must wait for it. */
  switching(user: string, widget: string): boolean {
    return this.#sending(user, widget) !== null || this.#row(user, widget)?.pending === 1;
  }

  /**
   * A take or an update of an idea of the product's gallery is done (the runner answered it well),
   * for the tile `widget`: its record says what came with it, and the person's no keeps it off.
   */
  delivered(user: string, widget: string, delivery: PlaybookDelivery): void {
    const now = new Date(this.#now()).toISOString();
    if (delivery.kind !== 'removed') this.#fresh.set(`${user}\n${widget}`, this.#now() + DELIVERED_FRESH_MS);
    if (delivery.kind === 'shown') {
      this.#db
        .prepare(
          `INSERT INTO taken_playbooks (user_id, widget, entry, version, sha256, text, agreed_at, stopped, stopped_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
           ON CONFLICT (user_id, widget) DO UPDATE SET entry = excluded.entry, version = excluded.version, sha256 = excluded.sha256, text = excluded.text, agreed_at = excluded.agreed_at, stopped = NULL, stopped_at = NULL`,
        )
        .run(user, widget, delivery.entry, delivery.version, delivery.sha256, delivery.text, delivery.yes ? now : null);
      if (delivery.yes) this.#db.prepare('DELETE FROM playbook_consents WHERE user_id = ? AND widget = ?').run(user, widget);
      else {
        // The runner wrote no file (a take), or took it out (an update): it is off, with the text shown.
        this.#db
          .prepare(
            `INSERT INTO playbook_consents (user_id, widget, sha256, text, decided_at, pending, rewritten) VALUES (?, ?, ?, ?, ?, 0, 0)
             ON CONFLICT (user_id, widget) DO UPDATE SET sha256 = excluded.sha256, text = excluded.text, decided_at = excluded.decided_at, pending = 0, rewritten = 0`,
          )
          .run(user, widget, delivery.sha256, delivery.text, now);
      }
    } else if (delivery.kind === 'same') {
      this.#db.prepare('UPDATE taken_playbooks SET version = ? WHERE user_id = ? AND widget = ?').run(delivery.version, user, widget);
    } else {
      this.#db.prepare('DELETE FROM taken_playbooks WHERE user_id = ? AND widget = ?').run(user, widget);
      if (!delivery.own) this.#db.prepare('DELETE FROM playbook_consents WHERE user_id = ? AND widget = ?').run(user, widget);
    }
    this.#options.changed(user);
    if (!this.holds(user)) this.#options.released(user);
  }

  /**
   * Switches off, in every workspace that has them on, the playbooks that came with an idea the gallery
   * no longer lists or an administrator hid, as the person's own switch off does (a workspace that
   * sleeps is woken, one offline gets it when it is back, and the assistant waits meanwhile). Each
   * record says why, for the person's notice. Cheap: one look at each idea that anyone took one from.
   */
  async sweep(): Promise<void> {
    const entries = this.#db.prepare('SELECT DISTINCT entry FROM taken_playbooks').all() as { entry: string }[];
    for (const { entry } of entries) {
      const standing = this.#options.standing(entry);
      if (standing === 'listed') continue;
      const takers = this.#db.prepare('SELECT user_id, widget FROM taken_playbooks WHERE entry = ?').all(entry) as { user_id: string; widget: string }[];
      for (const { user_id: user, widget } of takers) {
        // Off already (switched, said no to, or on its way off): nothing to do.
        if (this.#row(user, widget) && this.#sending(user, widget) !== true) continue;
        const done = await this.switchOff(user, widget);
        if (!done.ok) continue;
        this.#db.prepare('UPDATE taken_playbooks SET stopped = ?, stopped_at = ? WHERE user_id = ? AND widget = ?').run(standing === 'hidden' ? 'hidden' : 'dropped', new Date(this.#now()).toISOString(), user, widget);
        this.#options.changed(user);
        if (done.info.pending && done.trigger === null) this.#options.wake(user);
      }
    }
  }

  /** Whether a take or an update delivered the tile a moment ago (and forgets those whose moment is over). */
  #justDelivered(user: string, widget: string): boolean {
    const now = this.#now();
    for (const [key, until] of this.#fresh) if (until <= now) this.#fresh.delete(key);
    return this.#fresh.has(`${user}\n${widget}`);
  }

  /** The person said yes to `sha256` by switching it on: the record of a taken one says so, and the hub's own switch off is over. */
  #agreed(user: string, widget: string, sha256: string): void {
    this.#db.prepare('UPDATE taken_playbooks SET agreed_at = ?, stopped = NULL, stopped_at = NULL WHERE user_id = ? AND widget = ? AND sha256 = ?').run(new Date(this.#now()).toISOString(), user, widget, sha256);
  }

  #info(user: string, draft: WorkspaceSnapshot, widget: string): PlaybookInfo {
    // The tile's own entry; one that is gone meanwhile reads as off, with nothing to show.
    return this.list(user, draft).find((p) => p.widget === widget) ?? { widget, title: widget, state: 'off', pending: false, text: null, sha256: '', offSince: null, rewritten: false, taken: null };
  }

  /** Sends a switch off, unless one is on its way; the trigger's id, or null (offline, or already sent). */
  #sendOff(user: string, widget: string): string | null {
    if (this.#sending(user, widget) !== null) return null;
    const sent = this.#options.triggers.send(user, { type: 'playbook-set', widget, on: false });
    if (!sent) return null;
    this.#sent.set(sent.id, { user, widget, on: false });
    return sent.id;
  }

  /** Whether a switch of the tile is on its way: true for on, false for off, null for none. */
  #sending(user: string, widget: string): boolean | null {
    for (const sent of this.#sent.values()) if (sent.user === user && sent.widget === widget) return sent.on;
    return null;
  }

  /** The switch off is done: the workspace no longer holds the file. */
  #settle(user: string, widget: string): void {
    this.#db.prepare('UPDATE playbook_consents SET pending = 0 WHERE user_id = ? AND widget = ?').run(user, widget);
    if (!this.holds(user)) this.#options.released(user);
  }

  #remove(user: string, widget: string): void {
    this.#db.prepare('DELETE FROM playbook_consents WHERE user_id = ? AND widget = ?').run(user, widget);
    this.#options.changed(user);
    if (!this.holds(user)) this.#options.released(user);
  }

  #row(user: string, widget: string): Row | undefined {
    return this.#db.prepare('SELECT widget, sha256, text, decided_at, pending, rewritten FROM playbook_consents WHERE user_id = ? AND widget = ?').get(user, widget) as Row | undefined;
  }

  #takenRow(user: string, widget: string): TakenRow | undefined {
    return this.#db.prepare('SELECT widget, entry, version, sha256, text, agreed_at, stopped FROM taken_playbooks WHERE user_id = ? AND widget = ?').get(user, widget) as TakenRow | undefined;
  }

  #takenRows(user: string): Map<string, TakenRow> {
    const rows = this.#db.prepare('SELECT widget, entry, version, sha256, text, agreed_at, stopped FROM taken_playbooks WHERE user_id = ?').all(user) as unknown as TakenRow[];
    return new Map(rows.map((r) => [r.widget, r]));
  }

  #rows(user: string): Map<string, Row> {
    const rows = this.#db.prepare('SELECT widget, sha256, text, decided_at, pending, rewritten FROM playbook_consents WHERE user_id = ?').all(user) as unknown as Row[];
    return new Map(rows.map((r) => [r.widget, r]));
  }
}

function noPlaybook(widget: string): SwitchResult {
  return { ok: false, status: 404, code: 'no_playbook', message: `the tile "${widget}" has no instructions for the assistant` };
}

function busy(): SwitchResult {
  return { ok: false, status: 409, code: 'playbook_busy', message: 'a switch of these instructions is on its way to your workspace; wait for it' };
}
