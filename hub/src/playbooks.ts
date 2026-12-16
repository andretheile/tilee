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

import type { DatabaseSync } from 'node:sqlite';
import { playbookProblems } from '@tilee/rules/playbook';
import type { PlaybookInfo, TriggerOutcome } from './shared/types.ts';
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

/** A switch on its way to the runner. */
interface Sent {
  user: string;
  widget: string;
  on: boolean;
}

export type SwitchResult =
  | { ok: true; info: PlaybookInfo; trigger: string | null }
  | { ok: false; status: 404 | 409; code: 'no_playbook' | 'changed' | 'playbook_broken' | 'playbook_busy' | 'workspace_offline'; message: string };

interface PlaybookStoreOptions {
  db: DatabaseSync;
  triggers: Pick<TriggerHub, 'send' | 'isOnline'>;
  /** What the account's working board holds now (read again if it is not in memory). */
  draft(user: string): Promise<WorkspaceSnapshot | null>;
  /** The account's playbooks changed: the page reads them again. */
  changed(user: string): void;
  /** No switch off is under way any more: the runs that waited go. */
  released(user: string): void;
  now?: () => number;
}

export class PlaybookStore {
  readonly #db: DatabaseSync;
  readonly #options: PlaybookStoreOptions;
  readonly #now: () => number;
  /** Switches sent and not answered yet, by the trigger's id. */
  readonly #sent = new Map<string, Sent>();

  constructor(options: PlaybookStoreOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** Every playbook of the tiles of `draft`, followed or off, by the tiles' titles. */
  list(user: string, draft: WorkspaceSnapshot): PlaybookInfo[] {
    const rows = this.#rows(user);
    const out: PlaybookInfo[] = [];
    for (const widget of draft.widgetDirs) {
      const row = rows.get(widget);
      const file = draft.playbooks[widget];
      if (!row && !file) continue;
      const title = draft.widgets[widget]?.manifest.title ?? widget;
      const text = row ? row.text : file!.text;
      const shown = playbookProblems(text).length === 0 ? text : null;
      if (row) {
        const on = this.#sending(user, widget) === true;
        out.push({ widget, title, state: on ? 'on' : 'off', pending: on || row.pending === 1, text: shown, sha256: row.sha256, offSince: on ? null : row.decided_at, rewritten: row.rewritten === 1 });
      } else {
        out.push({ widget, title, state: 'on', pending: false, text: shown, sha256: file!.sha256, offSince: null, rewritten: false });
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
    if (playbookProblems(row.text).length > 0) return { ok: false, status: 409, code: 'playbook_broken', message: 'these instructions break the form a playbook must have, so they cannot be switched on; ask your builder to write them again' };
    if (this.#sending(user, widget) !== null) return busy();
    if (row.pending === 1 && draft.playbooks[widget]?.sha256 === sha256) {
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
      if (sent.on) this.#remove(user, sent.widget);
      else if (row.pending === 1) this.#settle(user, sent.widget);
    }
    this.#options.changed(user);
  }

  /**
   * The workspace's draft was stored: what it holds now settles the switches. A file gone settles a
   * switch off; a file there while its row says off is switched off again, its text kept as the one
   * to read; a tile gone takes its row.
   */
  draftStored(user: string, draft: WorkspaceSnapshot): void {
    const rows = this.#rows(user);
    if (rows.size === 0) return;
    let changed = false;
    for (const [widget, row] of rows) {
      if (!draft.widgetDirs.includes(widget)) {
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

  #info(user: string, draft: WorkspaceSnapshot, widget: string): PlaybookInfo {
    // The tile's own entry; one that is gone meanwhile reads as off, with nothing to show.
    return this.list(user, draft).find((p) => p.widget === widget) ?? { widget, title: widget, state: 'off', pending: false, text: null, sha256: '', offSince: null, rewritten: false };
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
