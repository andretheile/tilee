// A notification when something starts to wait for the person: an entry of the bell's group Waiting
// (notices.ts) that is new for the account goes to its devices (devices.ts), and nowhere else.
//
// - Only for an account with a device and its switch "When something waits for me" on
//   (channel_links.waits of its `device` row; on with the first device), or for a question somebody asks
//   it, its switch "Questions from people I share tiles with" (channel_links.asks, the same). For every
//   other account nothing here is worked out: not its entries, not a timer.
// - When: the hub hears every `notices` event (noticesChanged, through the bus's watch) and looks at
//   the account's Waiting entries once GATHER_MS later, gathering what came together. An entry is
//   told only when it still waits WAIT_BOUND_MS after the hub first saw it, so that what the person
//   answers at the board meanwhile is never sent, and what began together goes as one notification.
// - Entries that begin by time alone, with no event: an agent's sign-in that ends within
//   NOTICE_SIGNIN_DAYS, and what another process changed (new terms of use at a restart, the admin
//   CLI's taking an address away). A slow look over the accounts with a device and the switch on
//   catches them every LOOK_EVERY_MS, one account at a time, giving the hub's loop back in between.
// - What is kept: device_waits, per account the Waiting keys seen, since when, and whether they were
//   told, so that none is told twice, also after a restart; a key that no longer waits is forgotten,
//   and told again should it wait again later. What already waits when a switch comes on (or the
//   first device is allowed) is kept as told: old news. A question whose person is reminded, or asked
//   again, has a new key.
// - One entry: the tile's name where it is about a tile, else the board's, and the entry's own words
//   as the bell says them; several: the board's name and how many. A press opens the place of the
//   page where the bell's entry leads, else the board. They count toward the device channel's day.

import type { DatabaseSync } from 'node:sqlite';
import type { HubContext, ServerParts } from './context.ts';
import { tilePath } from './devices.ts';
import { AGENT_LABELS, isWaitingNotice, type Language, type Notice, type WaitingNotice } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';

/** How long an entry must still wait after the hub first saw it before the devices are told. */
export const WAIT_BOUND_MS = 2 * 60_000;
/** What comes for one account within this time is looked at together. */
const GATHER_MS = 2_000;
/** The slow look for what begins by time alone. */
const LOOK_EVERY_MS = 10 * 60_000;

/**
 * The entry's own words, as the bell says them (shell/src/components/NoticesPanel.tsx), in the account's
 * language; the German is the page's (shell/src/i18n/de.ts). hub/test/device-waits.test.ts holds them to
 * the page's, so that a sentence changed there fails until it changes here too.
 */
export const WAIT_WORDS = {
  en: {
    routineProposed: '{routine} waits for your yes',
    routineWants: '{routine} asks for more',
    jobRequest: 'The builder asks to start {job}',
    projectAdd: 'A project waits for your yes: {name}',
    projectUpdate: 'An update of {name} waits for your yes',
    settingBuilder: 'The builder suggests a value for “{setting}”',
    settingAssistant: 'The assistant suggests a value for “{setting}”',
    tableGrant: 'The assistant asks to write to the table {table}',
    tileRunChanged: '{tile} changed: allow it at home again',
    tileRunWaits: '{tile} waits for your yes to run at home',
    proposedData: 'A change of {tile} waits for your yes',
    signinEnded: 'Your sign-in to {agent} has ended',
    signinSoon: 'Your sign-in to {agent} ends soon',
    termsChanged: 'The terms of use of this server have changed',
    termsNew: 'This server has terms of use',
    address: 'Add an e-mail address',
    ask: '{name} asks: {text}',
    askPrepared: '“{routine}” prepared a question: {text}',
    several: '{n} things wait for you',
  },
  de: {
    routineProposed: '{routine} wartet auf dein Ja',
    routineWants: '{routine} bittet um mehr',
    jobRequest: 'Der Builder bittet, {job} zu starten',
    projectAdd: 'Ein Projekt wartet auf dein Ja: {name}',
    projectUpdate: 'Eine Aktualisierung von {name} wartet auf dein Ja',
    settingBuilder: 'Der Builder schlägt einen Wert für „{setting}“ vor',
    settingAssistant: 'Der Assistent schlägt einen Wert für „{setting}“ vor',
    tableGrant: 'Der Assistent bittet, in die Tabelle {table} zu schreiben',
    tileRunChanged: '{tile} hat sich geändert: Erlaube sie zu Hause noch einmal',
    tileRunWaits: '{tile} wartet auf dein Ja, um zu Hause zu laufen',
    proposedData: 'Eine Änderung in {tile} wartet auf dein Ja',
    signinEnded: 'Deine Anmeldung bei {agent} ist abgelaufen',
    signinSoon: 'Deine Anmeldung bei {agent} läuft bald ab',
    termsChanged: 'Die Nutzungsbedingungen dieses Servers haben sich geändert',
    termsNew: 'Dieser Server hat Nutzungsbedingungen',
    address: 'E-Mail-Adresse hinzufügen',
    ask: '{name} fragt: {text}',
    askPrepared: '„{routine}“ hat eine Frage vorbereitet: {text}',
    several: '{n} Dinge warten auf dich',
  },
} as const satisfies Record<Language, Record<string, string>>;
const WORDS: Record<Language, Record<keyof (typeof WAIT_WORDS)['en'], string>> = WAIT_WORDS;

const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));

/** What one Waiting entry's notification says, and where a press on it leads. */
export function waitingNotice(notice: WaitingNotice, language: Language): { title: string | null; widget: string | null; text: string; navigate: string } {
  const w = WORDS[language];
  const tile = 'tile' in notice && notice.tile ? notice.tile : null;
  const tileName = tile ? (tile.title ?? tile.widget) : '';
  const about = (text: string, navigate: string) => ({ title: tile ? tileName : null, widget: tile ? tile.widget : null, text, navigate });
  switch (notice.kind) {
    case 'routine-proposed':
      return about(fill(w.routineProposed!, { routine: notice.routine.title }), '/settings/routines');
    case 'routine-wants':
      return about(fill(w.routineWants!, { routine: notice.routine.title }), '/settings/routines');
    case 'job-request':
      return about(fill(w.jobRequest!, { job: notice.job }), tilePath(notice.tile.widget));
    case 'project-request':
      return about(fill(notice.change === 'add' ? w.projectAdd! : w.projectUpdate!, { name: notice.title }), '/settings/projects');
    case 'setting-proposal': {
      const setting = (notice.label && (notice.label[language] ?? notice.label.en)) || notice.setting;
      return about(fill(notice.by === 'builder' ? w.settingBuilder! : w.settingAssistant!, { setting }), '/settings/projects');
    }
    case 'table-grant':
      return about(fill(w.tableGrant!, { table: notice.table }), '/settings/database');
    case 'tile-run':
      return about(fill(notice.state === 'changed' ? w.tileRunChanged! : w.tileRunWaits!, { tile: tileName }), '/settings/connectors');
    case 'proposed-data':
      // Neither what it changes nor the file's name leaves the board. It opens with the bell, where the answer is.
      return about(fill(w.proposedData!, { tile: tileName }), '/?notices');
    case 'signin':
      return about(fill(notice.ended ? w.signinEnded! : w.signinSoon!, { agent: AGENT_LABELS[notice.agent] }), '/settings/agent-sign-in');
    case 'terms':
      return about(notice.state === 'changed' ? w.termsChanged! : w.termsNew!, '/');
    case 'address':
      return about(w.address!, '/settings/e-mail-address');
    case 'ask':
      // The tile opens with the question at its top.
      return about(fill(w.ask!, { name: notice.ask.asker, text: notice.ask.text }), tilePath(notice.tile.widget));
    case 'ask-prepared':
      // The tile opens with a line that leads to it.
      return about(fill(w.askPrepared!, { routine: notice.prepared.routine ?? '', text: notice.prepared.text }), tilePath(notice.tile.widget));
    default: {
      // A kind added to the group Waiting fails here until it has its words and its place.
      const unknown: never = notice;
      throw new Error(`no words for the waiting kind ${(unknown as Notice).kind}`);
    }
  }
}

/** The notification for several entries that are told together. */
export function severalNotice(count: number, language: Language): { title: null; widget: null; text: string; navigate: string } {
  return { title: null, widget: null, text: fill(WORDS[language].several!, { n: count }), navigate: '/' };
}

export interface DeviceWaitsOptions {
  db: DatabaseSync;
  context: () => HubContext;
  /** One notification to the account's devices, counted toward their day; false when it did not go. */
  tell: (user: string, message: { title: string | null; widget: string | null; text: string; navigate: string }) => boolean;
  log: (line: string) => void;
  now?: () => number;
  /** WAIT_BOUND_MS unless the tests give their own. */
  boundMs?: number;
  /** GATHER_MS unless the tests give their own; 0 looks at once (in the next turn). */
  gatherMs?: number;
  /** LOOK_EVERY_MS unless the tests give their own; 0 starts no slow look (tests call look()). */
  lookEveryMs?: number;
}

/** The two switches: what they let through, and the state of each: 0 off, 1 on with what waits now old news, 2 on. */
type Switches = Record<'waits' | 'asks', number>;
const switchOf = (notice: WaitingNotice): keyof Switches => (notice.kind === 'ask' ? 'asks' : 'waits');

interface WaitRow {
  key: string;
  began_at: number;
  told: number;
}

export class DeviceWaits {
  readonly #db: DatabaseSync;
  readonly #options: DeviceWaitsOptions;
  readonly #now: () => number;
  readonly #boundMs: number;
  readonly #gatherMs: number;
  /** Per account, the next look and when it is. */
  readonly #timers = new Map<string, { at: number; timer: NodeJS.Timeout }>();
  /** Per account, the look that runs now (and those asked after it, in turn). */
  readonly #checking = new Map<string, Promise<void>>();
  #lookTimer: NodeJS.Timeout | null = null;
  #looking = false;
  #closed = false;
  /** How many times an account's entries were worked out (tests show by it that no work is done). */
  checks = 0;

  constructor(options: DeviceWaitsOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#boundMs = options.boundMs ?? WAIT_BOUND_MS;
    this.#gatherMs = options.gatherMs ?? GATHER_MS;
  }

  /** The account's switches; null while both are off, and without a device (or without its row). */
  #state(user: string): Switches | null {
    const row = this.#db
      .prepare("SELECT l.waits, l.asks FROM channel_links l WHERE l.user_id = ? AND l.channel = 'device' AND EXISTS (SELECT 1 FROM devices d WHERE d.user_id = l.user_id)")
      .get(user) as Switches | undefined;
    return row && (row.waits !== 0 || row.asks !== 0) ? row : null;
  }

  /** The account's notices changed (noticesChanged): a look soon, for an account with a device and the switch on only. */
  changed(user: string): void {
    if (this.#closed || !this.#state(user)) return;
    this.#schedule(user, this.#now() + this.#gatherMs);
  }

  #schedule(user: string, at: number): void {
    const kept = this.#timers.get(user);
    // A look ahead that comes first stays; one whose time has passed is made anew.
    if (kept && kept.at <= at && kept.at > this.#now()) return;
    if (kept) clearTimeout(kept.timer);
    const timer = setTimeout(() => {
      this.#timers.delete(user);
      void this.check(user);
    }, Math.max(0, at - this.#now()));
    timer.unref();
    this.#timers.set(user, { at, timer });
  }

  /** Forgets what was seen for the account (its last device went), or what one switch that went off let through. */
  forget(user: string, off?: keyof Switches): void {
    if (off) {
      this.#db.prepare(`DELETE FROM device_waits WHERE user_id = ? AND key ${off === 'asks' ? '' : 'NOT '}LIKE 'ask:%'`).run(user);
      if (this.#state(user)) return;
    }
    this.#db.prepare('DELETE FROM device_waits WHERE user_id = ?').run(user);
    const kept = this.#timers.get(user);
    if (kept) clearTimeout(kept.timer);
    this.#timers.delete(user);
  }

  /**
   * Looks at the account's Waiting entries now: keeps what is new, tells what still waits after the
   * bound. One look at a time per account: a look asked while one runs follows it.
   */
  check(user: string): Promise<void> {
    const before = this.#checking.get(user) ?? Promise.resolve();
    const next = before.then(async () => {
      if (this.#closed || !this.#state(user)) return;
      try {
        await this.#check(user);
      } catch (error) {
        if (!this.#closed) this.#options.log(`device.waits-failed @${user}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
      }
    });
    this.#checking.set(user, next);
    void next.then(() => {
      if (this.#checking.get(user) === next) this.#checking.delete(user);
    });
    return next;
  }

  async #check(user: string): Promise<void> {
    const ctx = this.#options.context();
    const server = ctx.server as ServerParts;
    this.checks += 1;
    const entries = await server.notices.entries(ctx, { account: user, person: user, admin: server.invitations.isAdmin(user), waitingOnly: true });
    if (this.#closed) return;
    const waiting = server.notices.shown(user, entries).notices.filter(isWaitingNotice);
    const now = this.#now();
    const due: WaitingNotice[] = [];
    let next: number | null = null;
    transaction(this.#db, () => {
      // Read again: the switch, or the last device, may have gone meanwhile.
      const state = this.#state(user);
      if (!state) return;
      const heard = waiting.filter((n) => state[switchOf(n)] !== 0);
      const keys = JSON.stringify(heard.map((n) => n.key));
      this.#db.prepare('DELETE FROM device_waits WHERE user_id = ? AND key NOT IN (SELECT value FROM json_each(?))').run(user, keys);
      const insert = this.#db.prepare('INSERT INTO device_waits (user_id, key, began_at, told) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, key) DO NOTHING');
      // Switched on, or the first device: what waits now is old news.
      for (const n of heard) insert.run(user, n.key, now, state[switchOf(n)] === 1 ? 1 : 0);
      this.#db.prepare("UPDATE channel_links SET waits = MIN(waits * 2, 2), asks = MIN(asks * 2, 2) WHERE user_id = ? AND channel = 'device' AND (waits = 1 OR asks = 1)").run(user);
      const rows = this.#db.prepare('SELECT key, began_at, told FROM device_waits WHERE user_id = ? AND told = 0').all(user) as unknown as WaitRow[];
      const byKey = new Map(heard.map((n) => [n.key, n]));
      for (const row of rows) {
        const ripe = row.began_at + this.#boundMs;
        if (ripe <= now) {
          const notice = byKey.get(row.key);
          if (notice) due.push(notice);
          this.#db.prepare('UPDATE device_waits SET told = 1 WHERE user_id = ? AND key = ?').run(user, row.key);
        } else if (next === null || ripe < next) next = ripe;
      }
    });
    if (next !== null) this.#schedule(user, next);
    if (due.length === 0) return;
    const language = server.accounts.language(user) ?? 'en';
    const message = due.length === 1 ? waitingNotice(due[0]!, language) : severalNotice(due.length, language);
    if (!this.#options.tell(user, message)) this.#options.log(`device.waits-not-sent @${user}: the day's limit, or the account cannot be told`);
  }

  /**
   * The slow look: every account with a device and the switch on, one after another, giving the loop
   * back between two; an account with a look of its own ahead is left to it.
   */
  async look(): Promise<void> {
    if (this.#looking || this.#closed) return;
    this.#looking = true;
    try {
      const users = this.#db
        .prepare("SELECT l.user_id FROM channel_links l WHERE l.channel = 'device' AND (l.waits != 0 OR l.asks != 0) AND EXISTS (SELECT 1 FROM devices d WHERE d.user_id = l.user_id) ORDER BY l.user_id")
        .all() as { user_id: string }[];
      for (const { user_id } of users) {
        if (this.#closed) return;
        if ((this.#timers.get(user_id)?.at ?? 0) > this.#now()) continue;
        await this.check(user_id);
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      this.#looking = false;
    }
  }

  start(): void {
    if (this.#closed || this.#lookTimer) return;
    const every = this.#options.lookEveryMs ?? LOOK_EVERY_MS;
    if (every <= 0) return;
    this.#lookTimer = setInterval(() => void this.look(), every);
    this.#lookTimer.unref();
  }

  close(): void {
    this.#closed = true;
    if (this.#lookTimer) clearInterval(this.#lookTimer);
    this.#lookTimer = null;
    for (const { timer } of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}
