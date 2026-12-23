// What must fit: a person's rules (rules/fits.ts), kept and checked by the hub, server mode only. The
// person says a rule in the chat, the assistant turns it into data and proposes it, and only the person's
// "Watch this" makes the hub watch it. From then on no agent and no workspace has a part in it.
//
// - When: GATHER_MS after the last change to the data of a tile a rule reads, and MOST_MS after the first
//   at the latest (a script that writes every few seconds never puts a check off for good); after a change
//   to the person's board or to what is shared with them; at midnight in the person's time zone, when
//   "today" moves on; when the page or an agent asks for the rules; and once after the hub started, which
//   finds what changed while it was down. One timer, one person at a time, with the hub's loop given back
//   between two rules.
// - What it reads: the tiles on the person's board, their own and those shared with them, with the right
//   they have at that moment (sharedWidget). What it finds is the person's alone: their line in Today
//   (now.ts puts it at the tile the rule is about), their settings, their notices. Nobody else gets any of
//   it, the owner of a shared tile included.
// - What it says: one line per rule (`lines`). The person hides it (×): it stays away until an entry they
//   have not hidden does not fit. They put it off until tomorrow: a new one ends that. It goes when all fits.
// - A rule that cannot be checked any more has no line and no "all fits": its result says why and since
//   when, and the notices tell it (`unchecked`). A tile whose `dataVersion` is another than when the person
//   allowed the rule counts as one: the same words may mean something else in it now.
// - To the phone, where the person has the tile's lines on it (line-tells.ts): when an entry newly does not
//   fit (`news`), not when one of several is solved. What only came into view because a day began is told
//   at eight in the morning, not at midnight. A rule that asks for an entry on each day (`every`) tells of
//   such a day only when nothing was open before: else a plan made week by week would call each morning.

import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { checkFit, fitOther, fitTiles, type FitOutcome, type FitRule } from '@tilee/rules/fits';
import { localDate, zonedTime } from '@tilee/rules/wall-clock';
import { tileIn } from './account-ids.ts';
import { NO_SNAPSHOT_MESSAGE } from './boards.ts';
import type { HubContext, ServerParts } from './context.ts';
import { noticesChanged } from './notice-events.ts';
import { repeat, type Repeated } from './repeat.ts';
import { sharedWidget } from './shares.ts';
import { allPinnedWidgets, FIT_PROPOSALS_MAX, FIT_RULES_MAX, manifestTitle, NOW_LINE_TEXT_MAX, type FitResult, type FitRuleInfo, type FitTile, type Language, type NowLine } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';
import { nextDaily } from './timezones.ts';

const GATHER_MS = 5_000;
const MOST_MS = 60_000;
/** Between two people of the first round after a start. */
const START_GAP_MS = 200;
/** Asked for again within this time, with nothing changed, the last check stands. */
const FRESH_MS = 5_000;
/** The timer runs at least this often: the clock may have been set, and the admin CLI, another process, may have brought an account's rules back or put others in their place. */
const LOOK_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
/** The hour at which the phone hears of what came into view with the day. */
const NEWS_HOUR = 8;
/** How long a line without a day stands, counted anew each time it is read. */
const UNDATED_MS = 30 * DAY_MS;
/** The days a line names. */
const DAYS_NAMED = 3;
const RULE_ID = /^f_[A-Za-z0-9_-]{4,40}$/;

const WORDS: Record<Language, { several: string }> = { en: { several: '{say}: {n} do not fit' }, de: { several: '{say}: {n} passen nicht' } };

interface Row {
  id: string;
  user_id: string;
  rule: string;
  tiles: string;
  watched: number;
  enabled: number;
  proposed_run: string | null;
  replaces: string | null;
  created_at: string;
  result: string | null;
  known: string | null;
  hidden: string;
  later: string | null;
  news: string | null;
}

/** A tile a rule reads as stored: with the form of its data the rule was made for. */
interface StoredTile extends FitTile {
  version: number;
}

/** What the last check that could be made saw: its day, and the entries that did not fit, hashed. */
interface Known {
  day: string;
  keys: string[];
}

/** A person who has rules: when to look at them. */
interface Person {
  /** Their next midnight, when every rule is looked at again. */
  midnight: number;
  /** What changed since the last check: when first, when to look, and the tiles as `owner/widget`, null for everything. */
  changed: { first: number; at: number; tiles: Set<string> | null } | null;
}

const dueAt = (person: Person): number => Math.min(person.midnight, person.changed?.at ?? Infinity);

/**
 * Whose rules read which tiles, kept both ways: every write to any tile asks for its readers, who are few or
 * none, however many people have rules. A tile is `owner/widget`.
 */
class Readers {
  readonly #reads = new Map<string, ReadonlySet<string>>();
  /** By tile, and by the owner alone. */
  readonly #readers = new Map<string, Set<string>>();

  /** What `user`'s rules read from now on, in place of what they read before; nothing when they have none. */
  set(user: string, tiles: ReadonlySet<string>): void {
    for (const key of this.#keys(this.#reads.get(user))) {
      const readers = this.#readers.get(key)!;
      readers.delete(user);
      if (readers.size === 0) this.#readers.delete(key);
    }
    if (tiles.size > 0) this.#reads.set(user, tiles);
    else this.#reads.delete(user);
    for (const key of this.#keys(tiles)) {
      const readers = this.#readers.get(key);
      if (readers) readers.add(user);
      else this.#readers.set(key, new Set([user]));
    }
  }

  /** Whose rules read the tile `owner/widget`, or, for an owner alone, any tile of theirs. */
  of(tileOrOwner: string): Iterable<string> {
    return this.#readers.get(tileOrOwner) ?? [];
  }

  #keys(tiles: ReadonlySet<string> = new Set()): Set<string> {
    return new Set([...tiles].flatMap((tile) => [tile, tile.slice(0, tile.indexOf('/'))]));
  }
}

/** Why a rule is not taken, or not watched. */
export type FitRefusal = { reason: 'unknown' | 'too_many' | 'already_watched' | 'unchecked'; detail?: string };

export interface FitHubOptions {
  db: DatabaseSync;
  context: () => HubContext;
  log: (line: string) => void;
  now?: () => number;
  /** GATHER_MS and MOST_MS unless the tests give their own. */
  gatherMs?: number;
  mostMs?: number;
  /** False starts no timer; tests call tick(). */
  timer?: boolean;
}

const hashed = (key: string): string => createHash('sha256').update(key).digest('base64url').slice(0, 12);
const cut = (text: string, max: number): string => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
};

/** The days as the line names them, "9 Jan, 16 Jan"; more than DAYS_NAMED end in "…". */
function daysText(days: readonly string[], language: Language): string {
  const format = new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const named = days.slice(0, DAYS_NAMED).map((day) => format.format(Date.parse(`${day}T00:00:00Z`)));
  return `${named.join(', ')}${days.length > DAYS_NAMED ? ' …' : ''}`;
}

/** The line in Today for what does not fit: "2 matches: too few cars · 9 Jan, 16 Jan". */
export function fitLine(rule: FitRule, result: FitResult & { can: true }, language: Language): string {
  const { gaps, count } = result;
  const hasPlace = /\{[^{}]*\}/.test(rule.gap);
  let what: string;
  if (count === 1) what = gaps[0]!.text || rule.say;
  else if (rule.gaps !== undefined) what = rule.gaps.replaceAll('{n}', () => String(count));
  else what = hasPlace ? WORDS[language].several.replace('{n}', String(count)).replace('{say}', () => rule.say) : rule.gap;
  const days = [...new Set(gaps.flatMap((gap) => (gap.day === null ? [] : [gap.day])))];
  const when = days.length > 0 ? ` · ${daysText(days, language)}` : '';
  return `${cut(what, NOW_LINE_TEXT_MAX - [...when].length)}${when}`;
}

export class FitHub {
  readonly #db: DatabaseSync;
  readonly #options: FitHubOptions;
  readonly #now: () => number;
  readonly #gatherMs: number;
  readonly #mostMs: number;
  readonly #people = new Map<string, Person>();
  readonly #readers = new Readers();
  /** Per person, the check that runs now (and those asked after it, in turn), and when the last whole one ended. */
  readonly #checking = new Map<string, Promise<void>>();
  readonly #checked = new Map<string, number>();
  #timer: { at: number; timer: NodeJS.Timeout } | null = null;
  readonly #rounds: Repeated;
  #closed = false;
  /** When #findPeople last looked. */
  #known: number;
  /** How many rules were held against their tiles (tests show by it that nothing is done without need). */
  checks = 0;

  constructor(options: FitHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#gatherMs = options.gatherMs ?? GATHER_MS;
    this.#mostMs = options.mostMs ?? MOST_MS;
    this.#known = this.#now();
    // Its time is no interval but the next person's (#wake).
    this.#rounds = repeat({ name: 'rules.round', everyMs: 0, work: () => this.#round(), log: options.log });
    this.#findPeople();
    this.#wake();
  }

  /**
   * Everyone who has rules, as the database has them now: another process may have brought rules, put them
   * in place of others or taken them away. Whoever is new here, or has a rule nothing was found for yet, is
   * looked at soon.
   */
  #findPeople(): void {
    this.#known = this.#now();
    const found = this.#db.prepare('SELECT user_id AS user, MAX(watched = 1 AND enabled = 1 AND result IS NULL) AS unseen FROM fit_rules GROUP BY user_id').all() as { user: string; unseen: number }[];
    const users = new Set(found.map(({ user }) => user));
    for (const user of [...this.#people.keys()]) if (!users.has(user)) this.forget(user);
    let n = 0;
    for (const { user, unseen } of found) {
      const person = this.#people.get(user);
      if (!person) {
        this.#add(user, n++ * START_GAP_MS);
        continue;
      }
      this.#readers.set(user, this.#readsOf(user));
      if (unseen === 1) this.#soon(user, null);
    }
  }

  #add(user: string, afterMs: number): Person {
    const now = this.#now();
    const person: Person = { midnight: Infinity, changed: { first: now, at: now + this.#gatherMs + afterMs, tiles: null } };
    this.#people.set(user, person);
    this.#readers.set(user, this.#readsOf(user));
    return person;
  }

  close(): void {
    this.#closed = true;
    this.#rounds.close();
    if (this.#timer) clearTimeout(this.#timer.timer);
    this.#timer = null;
  }

  // --- the rules -----------------------------------------------------------------------------

  #rows(user: string): Row[] {
    return this.#db.prepare('SELECT * FROM fit_rules WHERE user_id = ? ORDER BY rowid').all(user) as unknown as Row[];
  }

  #row(user: string, id: string): Row | null {
    if (!RULE_ID.test(id)) return null;
    return (this.#db.prepare('SELECT * FROM fit_rules WHERE id = ? AND user_id = ?').get(id, user) as Row | undefined) ?? null;
  }

  #info(row: Row): FitRuleInfo {
    return {
      id: row.id,
      rule: JSON.parse(row.rule) as FitRule,
      watched: row.watched === 1,
      on: row.enabled === 1,
      tiles: (JSON.parse(row.tiles) as StoredTile[]).map(({ tile, title, owner }) => ({ tile, title, ...(owner === undefined ? {} : { owner }) })),
      result: row.result === null ? null : (JSON.parse(row.result) as FitResult),
      proposedRun: row.proposed_run,
      replaces: row.replaces,
    };
  }

  /** The person's rules and proposals as they are now, checked unless that was a moment ago. */
  async list(user: string): Promise<FitRuleInfo[]> {
    if (this.#rows(user).length === 0) return [];
    const person = this.#people.get(user) ?? this.#add(user, 0);
    if (person.changed || this.#now() - (this.#checked.get(user) ?? 0) >= FRESH_MS) await this.check(user);
    return this.#rows(user).map((row) => this.#info(row));
  }

  /** The tiles `user`'s rules read, whether or not they may at the moment. */
  #readsOf(user: string): Set<string> {
    const reads = new Set<string>();
    for (const row of this.#rows(user)) if (row.enabled === 1) for (const { tile } of JSON.parse(row.tiles) as StoredTile[]) reads.add(this.#place(user, tile));
    return reads;
  }

  #place(user: string, tile: string): string {
    const ref = tileIn(this.#db, tile);
    return ref ? `${ref.owner}/${ref.name}` : `${user}/${tile}`;
  }

  /** After a change to the person's rules: what they read, and the next midnight. */
  #changedRules(user: string): void {
    if (this.#rows(user).length === 0) this.forget(user);
    else {
      const person = this.#people.get(user) ?? { midnight: this.#midnight(user), changed: null };
      this.#people.set(user, person);
      this.#readers.set(user, this.#readsOf(user));
      this.#wake(dueAt(person));
    }
    this.#publish(user);
  }

  #publish(user: string): void {
    this.#options.context().bus.publish(user, { event: 'rules', data: {} });
  }

  /**
   * An assistant's proposal, made in `run`: checked against the tiles as they are, and refused with what is
   * missing when it cannot be. Said again in the same run, it takes the place of the one before.
   */
  async propose(user: string, rule: FitRule, run: string, replaces: string | null): Promise<{ info: FitRuleInfo } | { refused: FitRefusal }> {
    const rows = this.#rows(user);
    const old = replaces === null ? null : rows.find((row) => row.id === replaces && row.watched === 1);
    if (old === undefined) return { refused: { reason: 'unknown' } };
    const json = JSON.stringify(rule);
    const watched = rows.filter((row) => row.watched === 1);
    if (watched.some((row) => row.rule === json && row.id !== replaces)) return { refused: { reason: 'already_watched' } };
    if (old === null && watched.length >= FIT_RULES_MAX) return { refused: { reason: 'too_many' } };
    const board = await this.#board(user);
    if (!board) return { refused: { reason: 'unchecked', detail: 'the hub has no board of this account yet' } };
    const tiles: StoredTile[] = [];
    for (const tile of fitTiles(rule)) {
      const found = await board.tile(tile);
      if (!found) return { refused: { reason: 'unchecked', detail: `"${tile}" is not on the board; the tiles there are ${listed(board.names)}` } };
      tiles.push(found);
    }
    const contents = this.#contents(user);
    await contents.read(tiles);
    const now = this.#now();
    const outcome = checkFit(rule, contents.of, now, this.#zone(user));
    const wrong = refusedOf(rule, outcome, contents.of);
    if (wrong) return { refused: { reason: 'unchecked', detail: wrong } };
    const id = `f_${randomBytes(9).toString('base64url')}`;
    transaction(this.#db, () => {
      for (const row of this.#rows(user)) if (row.watched === 0 && row.proposed_run === run && (JSON.parse(row.rule) as FitRule).say === rule.say) this.#db.prepare('DELETE FROM fit_rules WHERE id = ?').run(row.id);
      const waiting = this.#rows(user).filter((row) => row.watched === 0);
      for (const row of waiting.slice(0, Math.max(0, waiting.length - FIT_PROPOSALS_MAX + 1))) this.#db.prepare('DELETE FROM fit_rules WHERE id = ?').run(row.id);
      this.#db
        .prepare('INSERT INTO fit_rules (id, user_id, rule, tiles, watched, proposed_run, replaces, created_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)')
        .run(id, user, json, JSON.stringify(tiles), run, replaces, new Date(now).toISOString());
      this.#held(user, this.#row(user, id)!, tiles, tiles, contents.of);
    });
    this.#changedRules(user);
    return { info: this.#info(this.#row(user, id)!) };
  }

  /** The person's "Watch this". What does not fit now is a line at once, and no news to the phone: they have just read it. */
  async watch(user: string, id: string): Promise<{ info: FitRuleInfo } | { refused: FitRefusal }> {
    // As the tiles are at this moment.
    await this.check(user);
    const row = this.#row(user, id);
    if (!row) return { refused: { reason: 'unknown' } };
    if (row.watched === 1) return { info: this.#info(row) };
    const info = this.#info(row);
    if (info.result?.can !== true) return { refused: { reason: 'unchecked' } };
    const others = this.#rows(user).filter((one) => one.watched === 1 && one.id !== row.replaces);
    if (others.length >= FIT_RULES_MAX) return { refused: { reason: 'too_many' } };
    transaction(this.#db, () => {
      if (row.replaces !== null) this.#db.prepare('DELETE FROM fit_rules WHERE id = ? AND user_id = ? AND watched = 1').run(row.replaces, user);
      this.#db.prepare('UPDATE fit_rules SET watched = 1, enabled = 1, replaces = NULL, news = NULL WHERE id = ? AND user_id = ?').run(id, user);
    });
    this.#changedRules(user);
    // The rule it replaces may have been a notice, or had a line.
    this.#said(user, info.rule.each.tile, true);
    return { info: this.#info(this.#row(user, id)!) };
  }

  /** The person's switch of a rule they watch: off, it is not checked and says nothing; on, it is checked at once. */
  async set(user: string, id: string, on: boolean): Promise<FitRuleInfo | null> {
    const row = this.#row(user, id);
    if (!row || row.watched === 0) return null;
    if ((row.enabled === 1) !== on) {
      this.#db.prepare("UPDATE fit_rules SET enabled = ?, result = NULL, known = NULL, hidden = '[]', later = NULL, news = NULL WHERE id = ? AND user_id = ?").run(on ? 1 : 0, id, user);
      this.#changedRules(user);
      if (on) await this.check(user);
      this.#said(user, (JSON.parse(row.rule) as FitRule).each.tile, true);
    }
    const after = this.#row(user, id);
    return after && this.#info(after);
  }

  delete(user: string, id: string): boolean {
    const row = this.#row(user, id);
    if (!row) return false;
    this.#db.prepare('DELETE FROM fit_rules WHERE id = ? AND user_id = ?').run(id, user);
    this.#changedRules(user);
    if (row.watched === 1) this.#said(user, (JSON.parse(row.rule) as FitRule).each.tile, true);
    return true;
  }

  /** The person has no rules any more: their account is gone and its rows with it, or another process took them away. */
  forget(user: string): void {
    this.#people.delete(user);
    this.#readers.set(user, new Set());
    this.#checked.delete(user);
  }

  // --- in Today, on the phone and in the notices ----------------------------------------------

  /** What does not fit by a rule that has a line. */
  #gapsOf(row: Row): (FitResult & { can: true }) | null {
    if (row.watched === 0 || row.enabled === 0 || row.result === null) return null;
    const result = JSON.parse(row.result) as FitResult;
    return result.can && result.count > 0 ? result : null;
  }

  /**
   * One line for each rule something does not fit, at the tile it is about, for the person's Today: only
   * while they may see every tile it reads (`access`). `midnight` is their next one.
   */
  lines(user: string, access: (tile: string) => unknown, midnight: number): NowLine[] {
    const rows = this.#rows(user);
    if (rows.length === 0) return [];
    const language = this.#server().accounts.language(user) ?? 'en';
    const zone = this.#zone(user);
    const now = this.#now();
    const today = localDate(now, zone);
    const out: NowLine[] = [];
    for (const row of rows) {
      const result = this.#gapsOf(row);
      if (!result) continue;
      const rule = JSON.parse(row.rule) as FitRule;
      if (fitTiles(rule).some((tile) => access(tile) === null)) continue;
      const line: NowLine = { widget: rule.each.tile, text: fitLine(rule, result, language), until: new Date(now + UNDATED_MS).toISOString(), rule: row.id };
      const first = result.gaps[0]!.day;
      if (first !== null) {
        // To the end of the last day something does not fit on; as due as the first.
        line.until = new Date(Math.max(midnight, onDay(result.gaps.at(-1)!.day!, 24, zone))).toISOString();
        line.due = first < today ? today : first;
      }
      if (first === null || first > today) line.tomorrow = new Date(midnight).toISOString();
      if (row.later !== null && Date.parse(row.later) > now) line.later = row.later;
      if (row.news !== null) line.news = row.news;
      const hidden = new Set(JSON.parse(row.hidden) as string[]);
      if ((JSON.parse(row.known!) as Known).keys.every((key) => hidden.has(key))) line.dismissed = true;
      out.push(line);
    }
    return out;
  }

  /** The person's rules whose line at `tile` reads `text`. */
  #saying(user: string, tile: string, text: string): Row[] {
    const ids = new Set(this.lines(user, () => true, this.#midnight(user)).flatMap((line) => (line.widget === tile && line.text === text ? [line.rule!] : [])));
    return ids.size === 0 ? [] : this.#rows(user).filter((row) => ids.has(row.id));
  }

  /** The person hid the line: these entries have been seen. Returns whether there was one. */
  hide(user: string, tile: string, text: string): boolean {
    const rows = this.#saying(user, tile, text);
    for (const row of rows) this.#db.prepare('UPDATE fit_rules SET hidden = ? WHERE id = ?').run(JSON.stringify((JSON.parse(row.known!) as Known).keys), row.id);
    return rows.length > 0;
  }

  putOff(user: string, tile: string, text: string, until: string): boolean {
    const rows = this.#saying(user, tile, text);
    for (const row of rows) this.#db.prepare('UPDATE fit_rules SET later = ? WHERE id = ?').run(until, row.id);
    return rows.length > 0;
  }

  /** The watched rules that cannot be checked, for the notices. */
  unchecked(user: string): { id: string; say: string; tile: FitTile; why: (FitResult & { can: false })['why']; since: string }[] {
    return this.#rows(user).flatMap((row) => {
      const { result, rule, tiles } = this.#info(row);
      if (row.watched === 0 || row.enabled === 0 || result === null || result.can) return [];
      return [{ id: row.id, say: rule.say, tile: tiles.find((one) => one.tile === result.tile) ?? { tile: result.tile, title: result.tile }, why: result.why, since: result.since }];
    });
  }

  /** The person's Today may read differently, and with `notices` their notices too. */
  #said(user: string, tile: string, notices: boolean): void {
    const ctx = this.#options.context();
    ctx.server?.lineTells.said(user, tile);
    ctx.bus.publish(user, { event: 'now', data: {} });
    if (notices) noticesChanged(ctx.bus, user);
  }

  // --- when ------------------------------------------------------------------------------------

  /** The data of `owner`'s tile changed: whoever has a rule that reads it is looked at soon. */
  dataChanged(owner: string, widget: string): void {
    const place = `${owner}/${widget}`;
    for (const user of this.#readers.of(place)) this.#soon(user, place);
  }

  /**
   * Something else changed for `account`: its board, what is shared with it or by it, or its time zone.
   * Whoever has a rule that reads one of its tiles is looked at as well: a share that ended is told to
   * those who have a page open only.
   */
  changed(account: string): void {
    for (const user of new Set([account, ...this.#readers.of(account)])) this.#soon(user, null);
  }

  #soon(user: string, place: string | null): void {
    const person = this.#people.get(user);
    if (!person) return;
    const now = this.#now();
    person.changed ??= { first: now, at: now, tiles: new Set() };
    person.changed.at = Math.min(now + this.#gatherMs, person.changed.first + this.#mostMs);
    if (place === null) person.changed.tiles = null;
    else person.changed.tiles?.add(place);
    this.#wake(dueAt(person));
  }

  #midnight(user: string): number {
    return nextDaily(this.#now(), '00:00', undefined, this.#zone(user));
  }

  #zone(user: string): string {
    return this.#server().routines.timezone(user);
  }

  #server(): ServerParts {
    return this.#options.context().server!;
  }

  /** Sets the one timer to `at`, the time of a person just changed, unless it is earlier already; without, to the next time of all. */
  #wake(at = this.#nextTime()): void {
    if (this.#closed || this.#options.timer === false) return;
    const now = this.#now();
    if (this.#timer && this.#timer.at <= at) return;
    if (this.#timer) clearTimeout(this.#timer.timer);
    const timer = setTimeout(() => {
      this.#timer = null;
      void this.tick();
    }, Math.max(0, at - now));
    timer.unref();
    this.#timer = { at, timer };
  }

  #nextTime(): number {
    let at = this.#known + LOOK_MS;
    for (const person of this.#people.values()) at = Math.min(at, dueAt(person));
    return at;
  }

  /** Looks at everyone whose time has come. */
  tick(): Promise<void> {
    return this.#rounds.now();
  }

  async #round(): Promise<void> {
    if (this.#closed) return;
    try {
      const now = this.#now();
      if (now - this.#known >= LOOK_MS || now < this.#known) this.#findPeople();
      const due = [...this.#people].filter(([, person]) => dueAt(person) <= now).sort(([, a], [, b]) => dueAt(a) - dueAt(b));
      for (const [user] of due) {
        if (this.#closed) return;
        await this.#look(user, false);
      }
    } finally {
      this.#wake();
    }
  }

  // --- the check -------------------------------------------------------------------------------

  /** Holds all of the person's rules against their tiles now. */
  check(user: string): Promise<void> {
    return this.#look(user, true);
  }

  /**
   * One check at a time per person: one asked for while another runs follows it. Without `all`, only the
   * rules that read a tile that changed, unless the day moved on or more than data changed.
   */
  #look(user: string, all: boolean): Promise<void> {
    const before = this.#checking.get(user) ?? Promise.resolve();
    const next = before.then(async () => {
      const person = this.#people.get(user);
      if (this.#closed || !person) return;
      const { changed } = person;
      const everything = all || person.midnight <= this.#now() || changed?.tiles === null;
      if (!everything && changed === null) return;
      // What changes from here on is for the next check.
      person.changed = null;
      person.midnight = this.#midnight(user);
      try {
        await this.#check(user, everything ? null : changed!.tiles);
        if (everything) this.#checked.set(user, this.#now());
      } catch (error) {
        if (!this.#closed) this.#options.log(`rules.check-failed @${user}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
      }
    });
    this.#checking.set(user, next);
    void next.then(() => {
      if (this.#checking.get(user) === next) this.#checking.delete(user);
    });
    return next;
  }

  async #check(user: string, places: ReadonlySet<string> | null): Promise<void> {
    if (!this.#server().accounts.stands(user)) return;
    const board = await this.#board(user);
    // No board yet, or none that can be read now: nothing is known, and what was said stands.
    if (!board) return;
    const contents = this.#contents(user);
    let listChanged = false;
    let notices = false;
    const said = new Set<string>();
    for (const { id, enabled, tiles } of this.#rows(user)) {
      if (enabled === 0) continue;
      const reads = JSON.parse(tiles) as StoredTile[];
      if (places !== null && !reads.some(({ tile }) => places.has(this.#place(user, tile)))) continue;
      // The loop is given back before each: twenty rules over full lists take a while.
      await new Promise((resolve) => setImmediate(resolve));
      const found: (StoredTile | null)[] = [];
      for (const { tile } of reads) found.push(await board.tile(tile));
      if (!found.includes(null)) await contents.read(reads);
      if (this.#closed) return;
      // From here on without waiting: the rule as it is now, and the contents the person may read now.
      const row = this.#row(user, id);
      if (!row || row.enabled === 0) continue;
      const after = this.#held(user, row, reads, found, contents.of);
      if (!after) continue;
      listChanged = true;
      if (row.watched === 0) continue;
      said.add((JSON.parse(row.rule) as FitRule).each.tile);
      if (after.unchecked !== after.was) notices = true;
    }
    if (this.#closed) return;
    if (listChanged) this.#publish(user);
    for (const tile of said) this.#said(user, tile, false);
    if (notices) noticesChanged(this.#options.context().bus, user);
  }

  /** Holds one rule against the tiles found and keeps what comes of it. Returns null when nothing changed. */
  #held(user: string, row: Row, reads: readonly StoredTile[], found: readonly (StoredTile | null)[], contents: (tile: string) => unknown): { was: boolean; unchecked: boolean } | null {
    this.checks += 1;
    const now = this.#now();
    const zone = this.#zone(user);
    const before = row.result === null ? null : (JSON.parse(row.result) as FitResult);
    const rule = JSON.parse(row.rule) as FitRule;
    let outcome: FitOutcome | { can: false; why: 'tile' | 'version'; tile: string; name: string } | null = null;
    const kept: StoredTile[] = [];
    for (const [i, was] of reads.entries()) {
      const is = found[i];
      kept.push(is ? { ...is, version: was.version } : was);
      if (outcome) continue;
      if (!is) outcome = { can: false, why: 'tile', tile: was.tile, name: '' };
      else if (is.version !== was.version) outcome = { can: false, why: 'version', tile: was.tile, name: '' };
    }
    outcome ??= checkFit(rule, contents, now, zone);
    const result = resultOf(outcome, before, now);
    const tiles = JSON.stringify(kept);
    let { known, hidden, later, news } = row;
    if (outcome.can) {
      const were = known === null ? null : (JSON.parse(known) as Known);
      const day = localDate(now, zone);
      const keys = outcome.keys.map(hashed);
      // With `every` a key begins with its day: these were further ahead than the last check looked.
      const seenTo = were === null ? '' : new Date(Date.parse(`${were.day}T00:00:00Z`) + (rule.each.within ?? 0) * DAY_MS).toISOString().slice(0, 10);
      const cameIntoView = new Set(keys.filter((_, i) => outcome.keys[i]!.slice(0, 10) > seenTo));
      const fresh = were === null || row.watched === 0 ? [] : keys.filter((key) => !were.keys.includes(key));
      if (fresh.length > 0) {
        later = null;
        const onlyTheNextDay = rule.each.every !== undefined && were!.keys.length > 0 && fresh.every((key) => cameIntoView.has(key));
        // What a new day brought into view waits for the morning.
        if (!onlyTheNextDay) news = new Date(were!.day === day ? now : Math.max(now, onDay(day, NEWS_HOUR, zone))).toISOString();
      } else if (keys.length === 0) news = null;
      known = JSON.stringify({ day, keys } satisfies Known);
      const still = new Set(keys);
      hidden = JSON.stringify((JSON.parse(hidden) as string[]).filter((key) => still.has(key)));
    }
    const json = JSON.stringify(result);
    if (json === row.result && tiles === row.tiles && known === row.known && hidden === row.hidden && later === row.later && news === row.news) return null;
    this.#db.prepare('UPDATE fit_rules SET result = ?, tiles = ?, known = ?, hidden = ?, later = ?, news = ? WHERE id = ?').run(json, tiles, known, hidden, later, news, row.id);
    // Another day alone changes nothing anybody sees.
    if (json === row.result && tiles === row.tiles && hidden === row.hidden && later === row.later && news === row.news) return null;
    return { was: before?.can === false, unchecked: !outcome.can };
  }

  /** The tiles on the person's board, asked for one by one, with the right they have then; null while the board is not known. */
  async #board(user: string): Promise<{ names: string[]; tile: (tile: string) => Promise<StoredTile | null> } | null> {
    const ctx = this.#options.context();
    const { board, widgets, problems } = await ctx.boards.load(user, 'draft');
    if (problems.some((problem) => problem.message === NO_SNAPSHOT_MESSAGE)) return null;
    const names = allPinnedWidgets(board.pinned);
    const pinned = new Set(names);
    const language = this.#server().accounts.language(user) ?? 'en';
    const tile = async (name: string): Promise<StoredTile | null> => {
      if (!pinned.has(name)) return null;
      const ref = tileIn(this.#db, name);
      if (!ref) {
        const manifest = Object.hasOwn(widgets, name) ? widgets[name]!.manifest : null;
        return manifest && { tile: name, title: manifestTitle(manifest, language), version: manifest.dataVersion };
      }
      const target = ref.owner === user ? null : await sharedWidget(ctx, user, ref.owner, ref.name);
      return target && { tile: name, title: manifestTitle(target.manifest, language), owner: target.owner.name, version: target.manifest.dataVersion };
    };
    return { names, tile };
  }

  /** Tiles' contents as stored: each is read and parsed once, before a rule is held against it. */
  #contents(user: string): { read(tiles: readonly Pick<StoredTile, 'tile'>[]): Promise<void>; of(tile: string): unknown } {
    const { store } = this.#options.context();
    const contents = new Map<string, unknown>();
    return {
      read: async (tiles) => {
        for (const { tile } of tiles) {
          if (contents.has(tile)) continue;
          const ref = tileIn(this.#db, tile);
          const stored = await (ref ? store.get(ref.owner, ref.name) : store.get(user, tile));
          contents.set(tile, stored ? (JSON.parse(stored.json) as unknown) : null);
        }
      },
      of: (tile) => contents.get(tile) ?? null,
    };
  }
}

/** An hour of a day in the person's calendar; 24 is the day's end. */
function onDay(day: string, hour: number, zone: string): number {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, date + (hour === 24 ? 1 : 0)));
  return zonedTime(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), hour % 24, 0, zone);
}

/** An outcome as it is kept and shown; one that cannot be checked since the last check that said so. */
function resultOf(outcome: FitOutcome | { can: false; why: 'tile' | 'version'; tile: string; name: string }, before: FitResult | null, now: number): FitResult {
  if (!outcome.can) return { can: false, why: outcome.why, tile: outcome.tile, name: outcome.name, since: before && !before.can ? before.since : new Date(now).toISOString() };
  const { looked, count, gaps, unread, days, alone } = outcome;
  return { can: true, looked, count, gaps: gaps.map(({ key: _, ...gap }) => gap), unread, ...(days ? { days } : {}), ...(alone ? { alone } : {}) };
}

/** Names from a tile as data in a message: quoted, a few of them. */
const listed = (names: readonly string[]): string => (names.length === 0 ? 'none' : `${names.slice(0, 30).map((name) => JSON.stringify(cut(name, 40))).join(', ')}${names.length > 30 ? ', …' : ''}`);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Why a rule cannot be proposed as it is, for the assistant that wrote it, with what the tile has instead; null when it can. */
function refusedOf(rule: FitRule, outcome: FitOutcome, contents: (tile: string) => unknown): string | null {
  const itemsOf = (tile: string, list: string): Record<string, unknown>[] => {
    const data = contents(tile);
    const items = isRecord(data) && Object.hasOwn(data, list) ? data[list] : null;
    return Array.isArray(items) ? items.filter(isRecord) : [];
  };
  const fields = (items: readonly Record<string, unknown>[]) => listed([...new Set(items.slice(0, 200).flatMap((item) => Object.keys(item)))]);
  if (!outcome.can) {
    const { why, tile, name } = outcome;
    const data = contents(tile);
    if (why === 'list') {
      const lists = isRecord(data) ? Object.keys(data).filter((key) => Array.isArray(data[key])) : [];
      return `the data of "${tile}" has no list "${name}" of entries; its lists are ${listed(lists)}`;
    }
    if (why === 'long') return `the list "${name}" of "${tile}" is too long to be checked`;
    const lists = new Set([rule.each, fitOther(rule), rule.each.except].flatMap((read) => (read?.tile === tile ? [read.list] : [])));
    const items = [...lists].flatMap((list) => itemsOf(tile, list));
    if (why === 'field') return `no entry there has the field "${name}" ("${tile}"); the entries have ${fields(items)}`;
    const example = items.find((item) => Object.hasOwn(item, name) && item[name] !== null && item[name] !== '');
    return `"${name}" of "${tile}" holds no date the hub can read (YYYY-MM-DD, with a time or without), but for example ${cut(JSON.stringify(example?.[name]) ?? '', 60)}`;
  }
  const items = itemsOf(rule.each.tile, rule.each.list);
  for (const [, name] of rule.gap.matchAll(/\{([^{}]*)\}/g)) {
    if (items.length > 0 && !items.some((item) => Object.hasOwn(item, name!))) return `gap: no entry has the field "${name}"; the entries have ${fields(items)}`;
  }
  return null;
}
