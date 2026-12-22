// Questions to the people who have a tile: "Who can drive on Saturday?", with two to five answers of
// one press each. Kept in hub.sqlite beside the shares (schema step 69), in no archive of an account.
//
// Who asks and who is asked is decided here, at the moment of the press (askable):
// - The owner asks the people the tile is shared with by name, one by one or through a list. Somebody who
//   may edit asks the owner, and those the tile names to them already (people.ts: it knows its people, and
//   they said yes to that). Never "everyone on this server", never a visitor of a page.
// - Whoever said "no more questions", from this tile or from this person, cannot be asked. The asker
//   learns that and no more: the same as of somebody who lost the tile.
//
// Who sees the answers (view): the asker and the tile's owner see everyone's, by name. The others who
// were asked see numbers, and a name only where the tile knows its people and that person said yes to
// showing it. People on one list never learn of each other through a question. Somebody who has the tile
// and was not asked sees nothing of it.
//
// A question ends once and for all: settled as its asker wished, when everyone has answered, when its
// time is up, or closed. Every end but closing tells its asker once, on the board and on the phone where
// there is one (channels.ts); no answer by itself tells anything. With the first yes that settles it the
// hub enters the question's one small change (rules/item-change.ts) as the asker's own write, with the
// asker's right at that moment and only where the place still holds what it held when it was sent
// (item-write.ts).
//
// It goes at once with the tile, with the tile's last share, when its asker loses the tile, and with
// either account; a person who loses the tile, or is no longer named to the asker, is taken off it with
// their answer (settle). An ended question goes ASK_KEPT_DAYS after its end.
//
// The hub's process alone ends questions; every change runs in one transaction without waiting for
// anything, so that of two people who press at once one is first and the other hears that it is settled.

import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { askText, changedItemName, changedValues } from '@tilee/rules/ask';
import { itemChangeOf, itemPlace, itemState, type ItemChange, type ItemWords, type PlainValues } from '@tilee/rules/item-change';
import { transaction } from './accounts.ts';
import { askOutcome } from './ask-words.ts';
import type { HubContext, ServerParts } from './context.ts';
import { changeItem } from './item-write.ts';
import { lineMessage, lineTitle, linksInTelegram } from './line-tells.ts';
import { noticesChanged } from './notice-events.ts';
import { tilePeople, yesPeople } from './people.ts';
import { sharedWidgetNow } from './shares.ts';
import {
  ASK_ANSWER_MAX,
  ASK_ANSWERS_MAX,
  ASK_ANSWERS_MIN,
  ASK_DAYS,
  ASK_DAYS_MAX,
  ASK_KEPT_DAYS,
  ASK_NEED_ALL,
  ASK_OPEN_MAX,
  ASK_PEOPLE_MAX,
  ASK_TEXT_MAX,
  ASKS_PER_DAY,
  ASKS_PER_DAY_TO_ONE,
  manifestTitle,
  NOTICE_NEW_DAYS,
  widgetRef,
  type Ask,
  type AskablePerson,
  type AskEntered,
  type AskEnding,
  type AskStop,
  type Language,
  type TilePerson,
} from './shared/types.ts';
import { localDate } from '@tilee/rules/wall-clock';

const DAY_MS = 24 * 60 * 60_000;
const TICK_MS = 30_000;
/** At most this many questions in one answer, the open ones and the newest first. */
const LISTED_MAX = 300;
/** What a question's change may leave to the hub: who said yes first, by name or by the tile's own id, and the day. */
export const ASK_WORDS = ['$name', '$person', '$today'] as const;

interface AskRow {
  id: string;
  owner_id: string;
  widget: string;
  asker_id: string;
  text: string;
  answers: string;
  need: number;
  asked_at: string;
  until_at: string;
  timed: number;
  ended_at: string | null;
  ending: AskEnding | null;
  gone: number;
  change: string | null;
  place: string | null;
  entered: AskEntered | null;
}

interface PersonRow {
  ask_id: string;
  person_id: string;
  times: number;
  asked_at: string;
  answer: number | null;
  answered_at: string | null;
}

/** Why a question was not sent, by the code the page is answered. */
export type AskRefusal =
  | 'not_found'
  | 'may_not_ask'
  | 'ask_text'
  | 'ask_answers'
  | 'ask_link'
  | 'ask_until'
  | 'ask_need'
  | 'nobody_asked'
  | 'too_many_asked'
  | 'cannot_ask'
  | 'asked_enough'
  | 'too_many_open'
  | 'too_many_asks'
  | 'ask_change'
  | 'ask_place';

export interface NewAsk {
  owner: string;
  widget: string;
  text: string;
  answers: readonly string[];
  need: number;
  until: string | null;
  people: readonly string[];
  change?: unknown;
}

export interface AskHubOptions {
  db: DatabaseSync;
  context: HubContext;
  now?: () => number;
  /** 0 starts no timer; tests call tick() themselves. */
  tickMs?: number;
  log: (line: string) => void;
}

const newId = (prefix: string): string => `${prefix}_${randomBytes(12).toString('base64url')}`;

function parsed<T>(json: string | null): T | null {
  return json === null ? null : (JSON.parse(json) as T);
}

export class AskHub {
  readonly #db: DatabaseSync;
  readonly #options: AskHubOptions;
  readonly #now: () => number;
  readonly #timer: NodeJS.Timeout | null;
  /** The questions whose change is being entered now. */
  readonly #entering = new Set<string>();
  #closed = false;

  constructor(options: AskHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    const tickMs = options.tickMs ?? TICK_MS;
    this.#timer = tickMs > 0 ? setInterval(() => this.tick(), tickMs) : null;
    this.#timer?.unref();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
  }

  get #ctx(): HubContext {
    return this.#options.context;
  }

  get #server(): ServerParts {
    return this.#options.context.server!;
  }

  #iso(offset = 0): string {
    return new Date(this.#now() + offset).toISOString();
  }

  // --- reading the rows ----------------------------------------------------------------------

  #row(id: string): AskRow | null {
    return (this.#db.prepare('SELECT * FROM asks WHERE id = ?').get(id) as AskRow | undefined) ?? null;
  }

  /** Whom it went to, in the order they are named to its asker. */
  #people(id: string): PersonRow[] {
    return this.#db.prepare('SELECT p.* FROM ask_people p JOIN users u ON u.id = p.person_id WHERE p.ask_id = ? ORDER BY u.name COLLATE NOCASE, u.id').all(id) as unknown as PersonRow[];
  }

  /** The published tile's title for a language; null when it is not published, or the hub does not hold the board. */
  #title(owner: string, widget: string, lang: Language): string | null {
    const manifest = this.#server.snapshots.current(owner, 'published')?.snapshot.widgets[widget]?.manifest;
    return manifest ? manifestTitle(manifest, lang) : null;
  }

  // --- who may ask whom ----------------------------------------------------------------------

  /** Whether the person has the tile now: it is their own and published, or it is shown to them. The owner's published snapshot must be at hand. */
  #has(person: string, owner: string, widget: string): boolean {
    if (person === owner) return !this.#server.accounts.suspended(owner) && this.#title(owner, widget, 'en') !== null;
    return sharedWidgetNow(this.#ctx, person, owner, widget) !== null;
  }

  /**
   * The people of the tile that `asker` may know of, by handle, without the asker: for the owner, whoever it is
   * shared with by name; for anyone else the owner, and those the tile names to them. Suspended ones too, whose
   * answers wait for them.
   */
  #known(asker: string, owner: string, widget: string): Map<string, { id: string; owner?: true }> {
    const server = this.#server;
    if (asker === owner) return new Map(server.sharing.listPeople(owner, widget).map((person) => [person, { id: person }]));
    const out = new Map<string, { id: string; owner?: true }>([[owner, { id: owner, owner: true }]]);
    const people = tilePeople(this.#ctx, owner, widget);
    if (people?.includes(asker)) {
      for (const [person, named] of yesPeople(this.#ctx, owner, widget, people)) if (person !== asker && person !== owner) out.set(person, { id: named.id });
    }
    return out;
  }

  /** Whether the person may ask about the tile now: its owner, or somebody who may edit it. */
  #mayAsk(asker: string, owner: string, widget: string): boolean {
    if (!this.#has(asker, owner, widget)) return false;
    return asker === owner || sharedWidgetNow(this.#ctx, asker, owner, widget)?.access === 'edit';
  }

  #stopped(person: string, asker: string, owner: string, widget: string): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM ask_person_stops WHERE person_id = ? AND asker_id = ? UNION ALL SELECT 1 FROM ask_tile_stops WHERE person_id = ? AND owner_id = ? AND widget = ?')
        .get(person, asker, person, owner, widget) !== undefined
    );
  }

  /** Whether `asker` asked `person` as often as one may within a day. */
  #askedEnough(asker: string, person: string): boolean {
    const { n } = this.#db.prepare('SELECT COUNT(*) AS n FROM ask_sent WHERE asker_id = ? AND person_id = ? AND at > ?').get(asker, person, this.#iso(-DAY_MS)) as { n: number };
    return n >= ASKS_PER_DAY_TO_ONE;
  }

  #sentToday(asker: string): number {
    return (this.#db.prepare('SELECT COUNT(DISTINCT send) AS n FROM ask_sent WHERE asker_id = ? AND at > ?').get(asker, this.#iso(-DAY_MS)) as { n: number }).n;
  }

  /** Whom `asker` could ask, by handle, each with why not now. The published snapshot must be at hand. */
  #askable(asker: string, owner: string, widget: string): Map<string, AskablePerson> {
    const accounts = this.#server.accounts;
    const out: [string, AskablePerson][] = [];
    for (const [person, { id, owner: isOwner }] of this.#known(asker, owner, widget)) {
      const account = accounts.user(person);
      if (!account || accounts.suspended(person)) continue;
      const not = this.#stopped(person, asker, owner, widget) ? 'no' : this.#askedEnough(asker, person) ? 'today' : null;
      out.push([person, { id, name: account.name, ...(isOwner ? { owner: true as const } : {}), ...(not ? { not } : {}) }]);
    }
    out.sort(([, a], [, b]) => Number(Boolean(b.owner)) - Number(Boolean(a.owner)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return new Map(out);
  }

  /** What the window shows: whom the person may ask about the tile. Null when they may not. */
  async whom(asker: string, owner: string, widget: string): Promise<{ people: AskablePerson[]; knows: boolean } | null> {
    const release = await this.#server.snapshots.hold(owner, 'published');
    try {
      if (!this.#mayAsk(asker, owner, widget)) return null;
      return { people: [...this.#askable(asker, owner, widget).values()], knows: tilePeople(this.#ctx, owner, widget) !== null };
    } finally {
      release();
    }
  }

  // --- asking --------------------------------------------------------------------------------

  /** Sends a question the person pressed for. `still` is asked once more at the moment it is kept: whether their sign-in holds. */
  async send(asker: string, ask: NewAsk, still: () => boolean = () => true): Promise<{ ok: true; id: string } | { ok: false; reason: AskRefusal | 'ended' }> {
    const { owner, widget } = ask;
    const release = await this.#server.snapshots.hold(owner, 'published');
    try {
      if (!still()) return { ok: false, reason: 'ended' };
      if (!this.#has(asker, owner, widget)) return { ok: false, reason: 'not_found' };
      if (!this.#mayAsk(asker, owner, widget)) return { ok: false, reason: 'may_not_ask' };
      const checked = this.#checked(ask);
      if (typeof checked === 'string') return { ok: false, reason: checked };
      const askable = this.#askable(asker, owner, widget);
      const byId = new Map([...askable].map(([person, { id }]) => [id, person]));
      const people: string[] = [];
      for (const id of new Set(ask.people)) {
        const person = byId.get(id);
        const not = person === undefined ? 'no' : askable.get(person)!.not;
        if (person === undefined || not === 'no') return { ok: false, reason: 'cannot_ask' };
        if (not === 'today') return { ok: false, reason: 'asked_enough' };
        people.push(person);
      }
      if (people.length === 0) return { ok: false, reason: 'nobody_asked' };
      if (people.length > ASK_PEOPLE_MAX) return { ok: false, reason: 'too_many_asked' };
      if (ask.need !== ASK_NEED_ALL && ask.need > people.length) return { ok: false, reason: 'ask_need' };
      const change = this.#changeOf(ask);
      if (typeof change === 'string') return { ok: false, reason: change };
      this.#endDue();
      const id = newId('as');
      const at = this.#iso();
      const refused = transaction(this.#db, (): AskRefusal | null => {
        const { n } = this.#db.prepare('SELECT COUNT(*) AS n FROM asks WHERE owner_id = ? AND widget = ? AND ended_at IS NULL').get(owner, widget) as { n: number };
        if (n >= ASK_OPEN_MAX) return 'too_many_open';
        if (this.#sentToday(asker) >= ASKS_PER_DAY) return 'too_many_asks';
        this.#db
          .prepare('INSERT INTO asks (id, owner_id, widget, asker_id, text, answers, need, asked_at, until_at, timed, change, place) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, owner, widget, asker, checked.text, JSON.stringify(checked.answers), ask.need, at, checked.until, ask.until === null ? 0 : 1, change ? JSON.stringify(change.change) : null, change ? JSON.stringify(change.place) : null);
        const insert = this.#db.prepare('INSERT INTO ask_people (ask_id, person_id, asked_at) VALUES (?, ?, ?)');
        for (const person of people) insert.run(id, person, at);
        this.#noteSent(asker, people, at);
        return null;
      });
      if (refused) return { ok: false, reason: refused };
      this.#tellAll(this.#row(id)!, { notices: people });
      return { ok: true, id };
    } finally {
      release();
    }
  }

  #noteSent(asker: string, people: readonly string[], at: string): void {
    const send = newId('sd');
    const insert = this.#db.prepare('INSERT INTO ask_sent (send, asker_id, person_id, at) VALUES (?, ?, ?, ?)');
    for (const person of people) insert.run(send, asker, person, at);
  }

  /** The question's words and its time, in the form they are kept in; or what is wrong with them. */
  #checked(ask: NewAsk): { text: string; answers: string[]; until: string } | AskRefusal {
    const text = askText(ask.text, ASK_TEXT_MAX);
    if (text === null) return 'ask_text';
    const answers = ask.answers.map((answer) => askText(answer, ASK_ANSWER_MAX));
    if (answers.length < ASK_ANSWERS_MIN || answers.length > ASK_ANSWERS_MAX || answers.some((answer) => answer === null)) return 'ask_answers';
    if (new Set(answers.map((answer) => answer!.toLocaleLowerCase())).size !== answers.length) return 'ask_answers';
    // A question reaches other people's phones, where an address in it would be a link somebody else chose.
    if ([text, ...(answers as string[])].some(linksInTelegram)) return 'ask_link';
    if (!Number.isInteger(ask.need) || ask.need < 0 || ask.need > ASK_PEOPLE_MAX) return 'ask_need';
    if (ask.until === null) return { text, answers: answers as string[], until: this.#iso(ASK_DAYS * DAY_MS) };
    const until = Date.parse(ask.until);
    if (!Number.isFinite(until) || until <= this.#now() || until > this.#now() + ASK_DAYS_MAX * DAY_MS) return 'ask_until';
    return { text, answers: answers as string[], until: new Date(until).toISOString() };
  }

  /** The change the question carries, checked, with what stands in its place now; null without one. */
  #changeOf(ask: NewAsk): { change: ItemChange; place: PlainValues } | null | 'ask_change' | 'ask_place' {
    if (ask.change === undefined || ask.change === null) return null;
    const checked = itemChangeOf(ask.change, ASK_WORDS);
    if ('error' in checked) return 'ask_change';
    const { change } = checked;
    if (wordsIn(change).has('$person') && !tilePeople(this.#ctx, ask.owner, ask.widget)) return 'ask_change';
    const stored = this.#ctx.store.get(ask.owner, ask.widget);
    const data = stored ? (JSON.parse(stored.json) as unknown) : null;
    const place = itemPlace(data, change);
    if (place === null || itemState(data, change) === 'made') return 'ask_place';
    return { change, place };
  }

  /** Asks those who have not answered once more: their notice comes anew. Only the asker, while it is open. */
  async again(asker: string, id: string, still: () => boolean = () => true): Promise<'ok' | 'ended' | 'not_found' | 'ask_ended' | 'may_not_ask' | 'nobody_asked' | 'too_many_asks'> {
    const held = await this.#held(asker, id);
    if (!held) return 'not_found';
    try {
      if (!still()) return 'ended';
      const row = this.#row(id);
      if (!row || row.asker_id !== asker || !this.#has(asker, row.owner_id, row.widget)) return 'not_found';
      if (this.#isOver(row)) return 'ask_ended';
      if (!this.#mayAsk(asker, row.owner_id, row.widget)) return 'may_not_ask';
      const askable = this.#askable(asker, row.owner_id, row.widget);
      const people = this.#people(id)
        .filter((p) => p.answer === null && askable.has(p.person_id) && !askable.get(p.person_id)!.not)
        .map((p) => p.person_id);
      if (people.length === 0) return 'nobody_asked';
      if (this.#sentToday(asker) >= ASKS_PER_DAY) return 'too_many_asks';
      const at = this.#iso();
      transaction(this.#db, () => {
        const update = this.#db.prepare('UPDATE ask_people SET times = times + 1, asked_at = ? WHERE ask_id = ? AND person_id = ? AND answer IS NULL');
        for (const person of people) update.run(at, id, person);
        this.#noteSent(asker, people, at);
      });
      for (const person of people) noticesChanged(this.#ctx.bus, person);
      return 'ok';
    } finally {
      held();
    }
  }

  // --- answering -----------------------------------------------------------------------------

  /** Keeps the person's answer, which may settle the question. They can change it until then. */
  async answer(person: string, id: string, answer: number, still: () => boolean = () => true): Promise<'ok' | 'ended' | 'not_found' | 'ask_ended' | 'ask_answers'> {
    const held = await this.#held(person, id);
    if (!held) return 'not_found';
    try {
      if (!still()) return 'ended';
      const row = this.#row(id);
      const mine = row && this.#people(id).find((p) => p.person_id === person);
      // Read again at the moment of the press: whether they still have the tile, and may be asked about it.
      if (!row || !mine || !this.#isAsked(row, person)) return 'not_found';
      if (this.#isOver(row)) return 'ask_ended';
      if (answer < 0 || answer >= parsed<string[]>(row.answers)!.length) return 'ask_answers';
      if (mine.answer === answer) return 'ok';
      this.#db.prepare('UPDATE ask_people SET answer = ?, answered_at = ? WHERE ask_id = ? AND person_id = ?').run(answer, this.#iso(), id, person);
      if (!this.#endIfDecided(id)) this.#tellAll(row, { notices: [person] });
      return 'ok';
    } finally {
      held();
    }
  }

  /** The owner's published snapshot held for what a press on the question reads; null when there is no such question. */
  async #held(_person: string, id: string): Promise<(() => void) | null> {
    const row = this.#row(id);
    return row ? this.#server.snapshots.hold(row.owner_id, 'published') : null;
  }

  /** Whether the person is still somebody this question can stand before: they have the tile, and its asker may know of them. */
  #isAsked(row: AskRow, person: string): boolean {
    return this.#has(person, row.owner_id, row.widget) && this.#known(row.asker_id, row.owner_id, row.widget).has(person);
  }

  /** Whether the question has ended; one whose time is up ends here, should the timer not have come yet. */
  #isOver(row: AskRow): boolean {
    if (row.ended_at !== null) return true;
    if (row.until_at > this.#iso()) return false;
    this.#end(row.id, 'time');
    return true;
  }

  // --- ending --------------------------------------------------------------------------------

  /** Ends the question when enough said yes, or everyone who can has answered. Returns whether it did. */
  #endIfDecided(id: string): boolean {
    const row = this.#row(id);
    if (!row || row.ended_at !== null) return false;
    const people = this.#people(id);
    const answered = people.every((p) => p.answer !== null);
    const yes = people.filter((p) => p.answer === 0).length;
    if (row.need !== ASK_NEED_ALL && yes >= row.need) return this.#end(id, 'settled');
    if (!answered) return false;
    return this.#end(id, row.need === ASK_NEED_ALL && people.length > 0 ? 'settled' : 'short');
  }

  /** Ends it, once, and says so: to its pages at once, to its asker when its change is entered. */
  #end(id: string, ending: AskEnding): boolean {
    if (this.#db.prepare('UPDATE asks SET ended_at = ?, ending = ? WHERE id = ? AND ended_at IS NULL').run(this.#iso(), ending, id).changes === 0) return false;
    const row = this.#row(id)!;
    this.#tellAll(row, { notices: [row.asker_id, ...this.#people(id).map((p) => p.person_id)] });
    if (ending === 'settled' && row.change !== null) void this.#enter(id);
    else if (ending !== 'closed') void this.#tellAsker(id);
    return true;
  }

  /** Enters the change of a settled question in the tile, once, then tells the asker. */
  async #enter(id: string): Promise<void> {
    if (this.#entering.has(id)) return;
    this.#entering.add(id);
    try {
      const row = this.#row(id);
      if (!row || row.change === null || row.entered !== null) return;
      let entered: AskEntered;
      try {
        entered = await this.#entered(row, parsed<ItemChange>(row.change)!, parsed<PlainValues>(row.place) ?? {});
      } catch (error) {
        if (this.#closed) return;
        this.#options.log(`ask.enter-failed @${row.owner_id} ${row.widget}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
        entered = 'failed';
      }
      if (this.#closed) return;
      this.#db.prepare('UPDATE asks SET entered = ? WHERE id = ?').run(entered, id);
      const now = this.#row(id);
      if (now) this.#tellAll(now, { notices: [now.asker_id] });
      await this.#tellAsker(id);
    } finally {
      this.#entering.delete(id);
    }
  }

  async #entered(row: AskRow, change: ItemChange, place: PlainValues): Promise<AskEntered> {
    const { owner_id: owner, widget } = row;
    const words = await this.#wordsFor(row, wordsIn(change));
    if (!words) return 'unnamed';
    // The question's id stands where a run's would: what it enters is a change of its own, undone by itself,
    // also when the asker changed something in the tile a moment before (earlier-data.ts).
    const result = await changeItem(this.#ctx, { person: row.asker_id, writer: { kind: 'person', run: row.id } }, { owner, widget }, change, { words, expect: place });
    if (result.ok) return 'made';
    switch (result.reason) {
      case 'made':
      case 'changed':
        return 'changed';
      case 'gone':
        return 'gone';
      case 'ended':
      case 'not_shared':
      case 'read_only':
        return 'no_right';
      case 'full':
      case 'too_large':
      case 'busy':
        return 'failed';
    }
  }

  /**
   * What the hub fills in for whoever said yes first; null when the tile may not hold it: nobody said yes, or
   * the tile knows its people and does not know this one by name.
   */
  async #wordsFor(row: AskRow, words: ReadonlySet<string>): Promise<ItemWords | null> {
    const { owner_id: owner, widget, asker_id: asker } = row;
    const server = this.#server;
    const out: ItemWords = { $today: localDate(this.#now(), server.routines.timezone(asker)) };
    const first = this.#db.prepare('SELECT person_id FROM ask_people WHERE ask_id = ? AND answer = 0 ORDER BY answered_at, rowid LIMIT 1').get(row.id) as { person_id: string } | undefined;
    if (!first) return null;
    if (!words.has('$name') && !words.has('$person')) return out;
    const release = await server.snapshots.hold(owner, 'published');
    try {
      const account = server.accounts.user(first.person_id);
      if (!account) return null;
      const people = tilePeople(this.#ctx, owner, widget);
      const named = people ? yesPeople(this.#ctx, owner, widget, people).get(first.person_id) : undefined;
      if (!named && (words.has('$person') || server.people.switched(owner, widget))) return null;
      return { ...out, $name: account.name, ...(named ? { $person: named.id } : {}) };
    } finally {
      release();
    }
  }

  /** The one message to the asker that it is settled or its time is up: to their phone, where there is one. */
  async #tellAsker(id: string): Promise<void> {
    const row = this.#row(id);
    if (!row || this.#closed) return;
    const server = this.#server;
    const release = await server.snapshots.hold(row.owner_id, 'published');
    try {
      if (this.#closed) return;
      const asker = row.asker_id;
      const language = server.accounts.language(asker) ?? 'en';
      const ask = this.#view(row, asker, language);
      if (!ask) return;
      const tile = { title: ask.title, ...(row.owner_id === asker ? {} : { owner: ask.owner }) };
      const text = askOutcome(ask, language);
      const message = lineMessage(language, tile, text);
      server.channels.tellLine(asker, { telegram: linksInTelegram(message) ? null : message, title: lineTitle(language, tile), text, widget: ask.ref });
    } finally {
      release();
    }
  }

  /** The asker or the tile's owner ends it. */
  finish(person: string, id: string): 'ok' | 'not_found' {
    const row = this.#row(id);
    if (!row || (row.asker_id !== person && row.owner_id !== person)) return 'not_found';
    this.#end(id, 'closed');
    return 'ok';
  }

  /** The asker or the tile's owner deletes it, with every answer. */
  remove(person: string, id: string): 'ok' | 'not_found' {
    const row = this.#row(id);
    if (!row || (row.asker_id !== person && row.owner_id !== person)) return 'not_found';
    this.#delete(row);
    return 'ok';
  }

  #delete(row: AskRow): void {
    const people = this.#people(row.id).map((p) => p.person_id);
    this.#db.prepare('DELETE FROM asks WHERE id = ?').run(row.id);
    this.#publish([row.asker_id, row.owner_id, ...people], [row.asker_id, ...people]);
  }

  // --- no more questions ---------------------------------------------------------------------

  /** The person wants no more questions from the tile of this one, or from whoever asks it: what waits of that for them goes. */
  stop(person: string, id: string, from: 'tile' | 'person'): 'ok' | 'not_found' {
    const row = this.#row(id);
    if (!row || !this.#people(id).some((p) => p.person_id === person)) return 'not_found';
    const at = this.#iso();
    if (from === 'tile') {
      this.#db.prepare('INSERT INTO ask_tile_stops (id, person_id, owner_id, widget, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').run(newId('no'), person, row.owner_id, row.widget, at);
    } else {
      this.#db.prepare('INSERT INTO ask_person_stops (id, person_id, asker_id, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(newId('no'), person, row.asker_id, at);
    }
    const waiting = this.#db
      .prepare(
        `SELECT a.id FROM asks a JOIN ask_people p ON p.ask_id = a.id
         WHERE p.person_id = ? AND p.answer IS NULL AND a.ended_at IS NULL AND (${from === 'tile' ? 'a.owner_id = ? AND a.widget = ?' : 'a.asker_id = ?'})`,
      )
      .all(...(from === 'tile' ? [person, row.owner_id, row.widget] : [person, row.asker_id])) as { id: string }[];
    for (const ask of waiting) this.#takeOff(ask.id, [person]);
    return 'ok';
  }

  /** What the person wants no more questions from, newest first, by names only. */
  async stops(person: string): Promise<AskStop[]> {
    const server = this.#server;
    const rows = this.#db
      .prepare(
        `SELECT id, owner_id, widget, NULL AS asker_id, at FROM ask_tile_stops WHERE person_id = ?
         UNION ALL SELECT id, NULL, NULL, asker_id, at FROM ask_person_stops WHERE person_id = ? ORDER BY at DESC, id`,
      )
      .all(person, person) as {
      id: string;
      owner_id: string | null;
      widget: string | null;
      asker_id: string | null;
      at: string;
    }[];
    const lang = server.accounts.language(person) ?? 'en';
    const out: AskStop[] = [];
    for (const row of rows) {
      if (row.asker_id !== null) {
        out.push({ id: row.id, person: server.accounts.user(row.asker_id)?.name ?? '', at: row.at });
        continue;
      }
      const [owner, widget] = [row.owner_id!, row.widget!];
      await server.snapshots.get(owner, 'published');
      const title = this.#has(person, owner, widget) ? this.#title(owner, widget, lang) : null;
      out.push({ id: row.id, tile: { title, owner: server.accounts.user(owner)?.name ?? '' }, at: row.at });
    }
    return out;
  }

  /** The person may be asked again. */
  unstop(person: string, id: string): boolean {
    return ['ask_tile_stops', 'ask_person_stops'].some((table) => this.#db.prepare(`DELETE FROM ${table} WHERE id = ? AND person_id = ?`).run(id, person).changes > 0);
  }

  // --- what follows from other changes -------------------------------------------------------

  /** Takes people off a question, with their answers; it may be decided then. */
  #takeOff(id: string, people: readonly string[]): void {
    const row = this.#row(id);
    if (!row) return;
    transaction(this.#db, () => {
      const remove = this.#db.prepare('DELETE FROM ask_people WHERE ask_id = ? AND person_id = ?');
      for (const person of people) remove.run(id, person);
      this.#db.prepare('UPDATE asks SET gone = gone + ? WHERE id = ?').run(people.length, id);
    });
    this.#publish(people, people);
    if (!this.#endIfDecided(id)) this.#tellAll(row);
  }

  /**
   * After something that may change who has the owner's tiles, or whom a tile names (people.ts,
   * settlePeople): questions about a tile that is gone, shared with nobody by name any more, or lost to
   * its asker go; people who lost the tile, or whom the asker may no longer know of, are taken off the
   * others. Judged on the published board as the hub holds it; one it does not hold is read first.
   */
  settle(owner: string): void {
    const rows = this.#db.prepare('SELECT * FROM asks WHERE owner_id = ?').all(owner) as unknown as AskRow[];
    const stops = this.#db.prepare('SELECT DISTINCT widget FROM ask_tile_stops WHERE owner_id = ?').all(owner) as { widget: string }[];
    if (rows.length === 0 && stops.length === 0) return;
    const { snapshots, sharing } = this.#server;
    const board = snapshots.current(owner, 'published');
    if (board === undefined) {
      void snapshots.get(owner, 'published').then((read) => {
        if (read && !this.#closed) this.settle(owner);
      });
      return;
    }
    if (board === null) return;
    // A later tile of the same name does not inherit what somebody said about this one.
    for (const { widget } of stops) if (!board.snapshot.widgets[widget]) this.#db.prepare('DELETE FROM ask_tile_stops WHERE owner_id = ? AND widget = ?').run(owner, widget);
    const suspended = this.#server.accounts.suspended(owner);
    for (const row of rows) {
      const { widget, asker_id: asker } = row;
      const shared = sharing.listPeople(owner, widget);
      // While its owner is suspended a tile is shown to nobody, and nothing of it goes.
      const lost = asker !== owner && !suspended && !this.#has(asker, owner, widget);
      if (!board.snapshot.widgets[widget] || shared.length === 0 || lost) {
        this.#delete(row);
        continue;
      }
      if (suspended) continue;
      const known = this.#known(asker, owner, widget);
      const left = this.#people(row.id).map((p) => p.person_id).filter((person) => !known.has(person) || (person !== owner && !shared.includes(person)));
      if (left.length > 0) this.#takeOff(row.id, left);
    }
  }

  /**
   * An account is about to be deleted, and its questions, its answers and what it stopped go with its row.
   * Returns what to do once they are gone: those who asked it, and those it asked, hear of it.
   */
  leaving(user: string): () => void {
    const asked = this.#db.prepare('SELECT a.id FROM asks a JOIN ask_people p ON p.ask_id = a.id WHERE p.person_id = ? AND a.asker_id != ? AND a.owner_id != ?').all(user, user, user) as { id: string }[];
    const own = this.#db.prepare('SELECT * FROM asks WHERE asker_id = ? OR owner_id = ?').all(user, user) as unknown as AskRow[];
    const told = own.flatMap((row) => [row.asker_id, row.owner_id, ...this.#people(row.id).map((p) => p.person_id)]).filter((person) => person !== user);
    return () => {
      for (const { id } of asked) {
        if (this.#db.prepare('UPDATE asks SET gone = gone + 1 WHERE id = ?').run(id).changes === 0) continue;
        if (!this.#endIfDecided(id)) this.#tellAll(this.#row(id)!);
      }
      this.#publish(told, told);
    };
  }

  /** Ends what is due by its time. */
  #endDue(): void {
    const due = this.#db.prepare('SELECT id FROM asks WHERE ended_at IS NULL AND until_at <= ?').all(this.#iso()) as { id: string }[];
    for (const { id } of due) this.#end(id, 'time');
  }

  /** The timer's work: what is due ends, what ended long ago goes, and a change a restart interrupted is entered. */
  tick(): void {
    if (this.#closed) return;
    this.#endDue();
    this.#db.prepare('DELETE FROM asks WHERE ended_at IS NOT NULL AND ended_at <= ?').run(this.#iso(-ASK_KEPT_DAYS * DAY_MS));
    this.#db.prepare('DELETE FROM ask_sent WHERE at <= ?').run(this.#iso(-DAY_MS));
    const left = this.#db.prepare("SELECT id FROM asks WHERE ending = 'settled' AND change IS NOT NULL AND entered IS NULL").all() as { id: string }[];
    for (const { id } of left) void this.#enter(id);
  }

  // --- telling pages -------------------------------------------------------------------------

  /** Everyone the question concerns asks for their questions again; those in `notices` for their notices too. */
  #tellAll(row: AskRow, { notices = [] }: { notices?: readonly string[] } = {}): void {
    this.#publish([row.asker_id, row.owner_id, ...this.#people(row.id).map((p) => p.person_id)], notices);
  }

  #publish(asks: Iterable<string>, notices: Iterable<string>): void {
    for (const person of new Set(asks)) this.#ctx.bus.publish(person, { event: 'asks', data: {} });
    for (const person of new Set(notices)) noticesChanged(this.#ctx.bus, person);
  }

  // --- what each person sees -----------------------------------------------------------------

  /**
   * The question as `person` sees it, or null when it is none of theirs now: they do not have the tile, or
   * they were asked and it ended without them. The one place that decides who gets a name.
   */
  #view(row: AskRow, person: string, lang: Language): Ask | null {
    const server = this.#server;
    const { owner_id: owner, widget, asker_id: asker } = row;
    if (!this.#has(person, owner, widget)) return null;
    const people = this.#people(row.id);
    const mine = people.find((p) => p.person_id === person);
    const sees = person === asker || person === owner;
    const asked = mine !== undefined && this.#known(asker, owner, widget).has(person) && (row.ended_at === null || mine.answer !== null);
    if (!sees && !asked) return null;
    const answers = parsed<string[]>(row.answers)!;
    const name = (id: string) => server.accounts.user(id)?.name ?? '';
    // For the owner by handle; for an asker who edits, by the id the tile has for each.
    const ids = person === owner ? null : this.#known(asker, owner, widget);
    const list = tilePeople(this.#ctx, owner, widget);
    const named = list?.includes(person) ? yesPeople(this.#ctx, owner, widget, list) : new Map<string, TilePerson>();
    const change = parsed<ItemChange>(row.change);
    return {
      id: row.id,
      ref: person === owner ? widget : widgetRef(owner, widget),
      title: this.#title(owner, widget, lang) ?? widget,
      owner: name(owner),
      asker: name(asker),
      byMe: person === asker,
      byOwner: asker === owner,
      text: row.text,
      answers,
      need: row.need,
      at: row.asked_at,
      until: row.until_at,
      timed: row.timed === 1,
      ending: row.ending,
      endedAt: row.ended_at,
      asked: people.length,
      counts: answers.map((_, i) => people.filter((p) => p.answer === i).length),
      ...(asked ? { mine: { answer: mine.answer } } : {}),
      ...(sees
        ? {
            people: people.flatMap((p) => {
              const id = ids ? ids.get(p.person_id)?.id : p.person_id;
              return id === undefined ? [] : [{ id, name: name(p.person_id), answer: p.answer }];
            }),
            gone: row.gone,
          }
        : {}),
      ...(named.size > 0
        ? { named: people.flatMap((p) => (p.answer !== null && named.has(p.person_id) ? [{ id: named.get(p.person_id)!.id, name: named.get(p.person_id)!.name, answer: p.answer }] : [])) }
        : {}),
      ...(change ? { change: { list: change.list, id: change.id, item: this.#itemName(row, change), values: changedValues(change) } } : {}),
      ...(row.entered ? { entered: row.entered } : {}),
    };
  }

  #itemName(row: AskRow, change: ItemChange): string {
    const stored = this.#ctx.store.get(row.owner_id, row.widget);
    return stored ? changedItemName(JSON.parse(stored.json), change) : '';
  }

  /** Every question that concerns the person: the open ones, then the ended ones, newest first. */
  async list(person: string): Promise<Ask[]> {
    this.#endDue();
    const rows = this.#db
      .prepare(
        `SELECT * FROM asks WHERE asker_id = ? OR owner_id = ? OR id IN (SELECT ask_id FROM ask_people WHERE person_id = ?)
         ORDER BY ended_at IS NOT NULL, COALESCE(ended_at, asked_at) DESC, id LIMIT ?`,
      )
      .all(person, person, person, LISTED_MAX) as unknown as AskRow[];
    return this.#views(rows, person);
  }

  /** One question as the person sees it. */
  async one(person: string, id: string): Promise<Ask | null> {
    const row = this.#row(id);
    return row ? ((await this.#views([row], person))[0] ?? null) : null;
  }

  async #views(rows: readonly AskRow[], person: string): Promise<Ask[]> {
    const { snapshots, accounts } = this.#server;
    const out: Ask[] = [];
    if (rows.length === 0) return out;
    const lang = accounts.language(person) ?? 'en';
    for (const row of rows) {
      const release = await snapshots.hold(row.owner_id, 'published');
      try {
        const ask = this.#view(row, person, lang);
        if (ask) out.push(ask);
      } finally {
        release();
      }
    }
    return out;
  }

  /** What waits for the person's answer, for their notices: `key` is another one each time they are asked again. */
  async waiting(person: string): Promise<{ key: string; at: string; ask: Ask }[]> {
    const rows = this.#db
      .prepare(
        `SELECT a.*, p.times, p.asked_at AS last_asked FROM asks a JOIN ask_people p ON p.ask_id = a.id
         WHERE p.person_id = ? AND p.answer IS NULL AND a.ended_at IS NULL AND a.until_at > ? ORDER BY p.asked_at DESC LIMIT ?`,
      )
      .all(person, this.#iso(), LISTED_MAX) as unknown as (AskRow & { times: number; last_asked: string })[];
    const asks = new Map((await this.#views(rows, person)).map((ask) => [ask.id, ask]));
    return rows.flatMap((row) => {
      const ask = asks.get(row.id);
      return ask?.mine ? [{ key: `ask:${row.id}:${row.times}`, at: row.last_asked, ask }] : [];
    });
  }

  /** The person's own questions that ended by themselves lately, for their notices. */
  async ended(person: string): Promise<{ key: string; at: string; ask: Ask }[]> {
    const rows = this.#db
      .prepare("SELECT * FROM asks WHERE asker_id = ? AND ended_at >= ? AND ending != 'closed' ORDER BY ended_at DESC LIMIT ?")
      .all(person, this.#iso(-NOTICE_NEW_DAYS * DAY_MS), LISTED_MAX) as unknown as AskRow[];
    return (await this.#views(rows, person)).map((ask) => ({ key: `ask-ended:${ask.id}`, at: ask.endedAt!, ask }));
  }
}

/** The words of ASK_WORDS a change leaves to the hub. */
function wordsIn(change: ItemChange): Set<string> {
  return new Set(changedValues(change).flatMap(([, value]) => (typeof value === 'string' && (ASK_WORDS as readonly string[]).includes(value) ? [value] : [])));
}
