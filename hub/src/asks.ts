// Questions to the people who have a tile: "Who can drive on Saturday?", with two to five answers of
// one press each. Kept in hub.sqlite beside the shares, in no archive of an account.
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
// An assistant or a routine writes a question too, and sends none (prepare): it waits, seen by nobody but
// the person whose run it is, until they press for it, on the board or in their own paired chat. That
// press goes through the same checks as a question written by hand; the change it carries is the one it
// was prepared with. No run, no token and no app reaches a path that sends.
//
// Somebody who was asked and whose Telegram is paired gets the question there with a button per answer
// (ask-telegram.ts, channels.ts). Whoever has not answered is reminded once (ask-times.ts), by the hub's
// timer alone: the entry in the bell comes anew, and with it what tells their devices, and the question
// goes to their chat once more. "Ask again" takes the reminder's place.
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
import { handleOf, refOf, tileIn } from './account-ids.ts';
import { transaction } from './accounts.ts';
import { askMessage, goneMessage, preparedMessage, pressSaid, sentMessage, type AskMessage } from './ask-telegram.ts';
import { inDaytime, remindAt, untilOf } from './ask-times.ts';
import { askOutcome } from './ask-words.ts';
import type { HubContext, ServerParts } from './context.ts';
import { changeItem } from './item-write.ts';
import { lineMessage, lineTitle, linksInTelegram } from './line-tells.ts';
import { noticesChanged } from './notice-events.ts';
import { tilePeople, yesPeople } from './people.ts';
import { repeat, type Repeated } from './repeat.ts';
import { sharedWidgetNow } from './shares.ts';
import type { StoredData } from './store.ts';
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
  ASK_PREPARED_MAX,
  ASK_PREPARED_PER_RUN,
  ASK_TEXT_MAX,
  ASKS_PER_DAY,
  ASKS_PER_DAY_TO_ONE,
  manifestTitle,
  NOTICE_NEW_DAYS,
  isFarOwner,
  WIDGET_NAME_PATTERN,
  type Ask,
  type AskablePerson,
  type AskEntered,
  type AskEnding,
  type AskStop,
  type Language,
  type PrepareAskRequest,
  type PreparedAsk,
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
  reminded_at: string | null;
}

interface PreparedRow {
  id: string;
  asker_id: string;
  owner_id: string;
  widget: string;
  text: string;
  answers: string;
  need: number;
  until_at: string | null;
  change: string | null;
  run: string;
  routine_id: string | null;
  routine_title: string | null;
  made_at: string;
  ask_id: string | null;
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
  /** The prepared question this one is, or takes the place of. */
  prepared?: string;
}

/** Why a run's question was not prepared; `detail`: the name it is about. */
export type PrepareRefusal = AskRefusal | 'unknown_person' | 'ambiguous_person' | 'too_many_prepared';

/** What a press in Telegram leads to: the short word on the screen, and what the message says from now on (null: as it was). */
export interface PressAnswer {
  said: string;
  message: AskMessage | null;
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
  readonly #rounds: Repeated;
  /** The questions whose change is being entered now. */
  readonly #entering = new Set<string>();
  #closed = false;

  constructor(options: AskHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#rounds = repeat({ name: 'ask.round', everyMs: options.tickMs ?? TICK_MS, work: () => this.tick(), log: options.log });
  }

  close(): void {
    this.#closed = true;
    this.#rounds.close();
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
    return this.#db.prepare('SELECT p.* FROM ask_people p JOIN users u ON u.id = p.person_id WHERE p.ask_id = ? ORDER BY u.name COLLATE NOCASE, u.handle').all(id) as unknown as PersonRow[];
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
   * The people of the tile that `asker` may know of, without the asker, each with what the page and a run know
   * them by (`id`): for the owner, whoever it is shared with by name, by their handles; for anyone else the
   * owner, and those the tile names to them, by the tile's own ids. Suspended ones too, whose answers wait for
   * them.
   */
  #known(asker: string, owner: string, widget: string): Map<string, { id: string; owner?: true }> {
    const server = this.#server;
    if (asker === owner) return new Map(server.sharing.listPeople(owner, widget).map((person) => [person, { id: handleOf(this.#db, person) }]));
    const out = new Map<string, { id: string; owner?: true }>([[owner, { id: handleOf(this.#db, owner), owner: true }]]);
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

  /** Whom `asker` could ask, each with why not now. The published snapshot must be at hand. */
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
    const stored = await this.#ctx.store.get(owner, widget);
    const release = await this.#server.snapshots.hold(owner, 'published');
    try {
      if (!still()) return { ok: false, reason: 'ended' };
      if (!this.#has(asker, owner, widget)) return { ok: false, reason: 'not_found' };
      if (!this.#mayAsk(asker, owner, widget)) return { ok: false, reason: 'may_not_ask' };
      const checked = this.#checked(ask);
      if (typeof checked === 'string') return { ok: false, reason: checked };
      const prepared = ask.prepared === undefined ? null : this.#preparedRow(asker, ask.prepared);
      if (ask.prepared !== undefined && (!prepared || prepared.ask_id !== null || prepared.owner_id !== owner || prepared.widget !== widget)) return { ok: false, reason: 'not_found' };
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
      const change = this.#changeOf(prepared ? { ...ask, change: parsed(prepared.change) } : ask, stored);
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
        const insert = this.#db.prepare('INSERT INTO ask_people (ask_id, person_id, asked_at, remind_at) VALUES (?, ?, ?, ?)');
        for (const person of people) {
          const remind = remindAt(Date.parse(at), ask.until === null ? null : Date.parse(checked.until), this.#zone(person));
          insert.run(id, person, at, remind === null ? null : new Date(remind).toISOString());
        }
        this.#noteSent(asker, people, at);
        if (prepared) {
          this.#db.prepare('UPDATE ask_prepared SET ask_id = ? WHERE id = ?').run(id, prepared.id);
          this.#db.prepare('DELETE FROM ask_prepared_people WHERE prepared_id = ?').run(prepared.id);
        }
        return null;
      });
      if (refused) return { ok: false, reason: refused };
      this.#tellAll(this.#row(id)!, { notices: prepared?.routine_id ? [asker, ...people] : people });
      for (const person of people) this.#server.channels.tellAsk(person, id);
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

  /** The person's clock. */
  #zone(person: string): string {
    return this.#server.routines.timezone(person);
  }

  /** The question's words and its time, in the form they are kept in; or what is wrong with them. */
  #checked(ask: Pick<NewAsk, 'text' | 'answers' | 'need' | 'until'>): { text: string; answers: string[]; until: string } | AskRefusal {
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

  /** The change the question carries, checked, with what stands in its place in the tile's data now; null without one. */
  #changeOf(ask: Pick<NewAsk, 'owner' | 'widget' | 'change'>, stored: StoredData | null): { change: ItemChange; place: PlainValues } | null | 'ask_change' | 'ask_place' {
    if (ask.change === undefined || ask.change === null) return null;
    const checked = itemChangeOf(ask.change, ASK_WORDS);
    if ('error' in checked) return 'ask_change';
    const { change } = checked;
    if (wordsIn(change).has('$person') && !tilePeople(this.#ctx, ask.owner, ask.widget)) return 'ask_change';
    const data = stored ? (JSON.parse(stored.json) as unknown) : null;
    const place = itemPlace(data, change);
    if (place === null || itemState(data, change) === 'made') return 'ask_place';
    return { change, place };
  }

  /** From when the question can be asked again: a day after the last time it was. Null when it can now. */
  #againFrom(id: string): string | null {
    const { at } = this.#db.prepare('SELECT MAX(asked_at) AS at FROM ask_people WHERE ask_id = ? AND times > 1').get(id) as { at: string | null };
    if (at === null) return null;
    const from = Date.parse(at) + DAY_MS;
    return from > this.#now() ? new Date(from).toISOString() : null;
  }

  /** Asks those who have not answered once more, once a day: their notice comes anew. Only the asker, while it is open. */
  async again(asker: string, id: string, still: () => boolean = () => true): Promise<'ok' | 'ended' | 'not_found' | 'ask_ended' | 'may_not_ask' | 'nobody_asked' | 'too_many_asks' | 'asked_again'> {
    const held = await this.#held(asker, id);
    if (!held) return 'not_found';
    try {
      if (!still()) return 'ended';
      const row = this.#row(id);
      if (!row || row.asker_id !== asker || !this.#has(asker, row.owner_id, row.widget)) return 'not_found';
      if (this.#isOver(row)) return 'ask_ended';
      if (!this.#mayAsk(asker, row.owner_id, row.widget)) return 'may_not_ask';
      if (this.#againFrom(id) !== null) return 'asked_again';
      const askable = this.#askable(asker, row.owner_id, row.widget);
      const people = this.#people(id)
        .filter((p) => p.answer === null && askable.has(p.person_id) && !askable.get(p.person_id)!.not)
        .map((p) => p.person_id);
      if (people.length === 0) return 'nobody_asked';
      if (this.#sentToday(asker) >= ASKS_PER_DAY) return 'too_many_asks';
      const at = this.#iso();
      transaction(this.#db, () => {
        // The hub's own reminder is not needed any more.
        const update = this.#db.prepare('UPDATE ask_people SET times = times + 1, asked_at = ?, remind_at = NULL WHERE ask_id = ? AND person_id = ? AND answer IS NULL');
        for (const person of people) update.run(at, id, person);
        this.#noteSent(asker, people, at);
      });
      this.#publish([asker], people);
      for (const person of people) this.#server.channels.tellAsk(person, id);
      return 'ok';
    } finally {
      held();
    }
  }

  // --- what an assistant prepares ------------------------------------------------------------

  #preparedRow(asker: string, id: string): PreparedRow | null {
    return (this.#db.prepare('SELECT * FROM ask_prepared WHERE id = ? AND asker_id = ?').get(id, asker) as PreparedRow | undefined) ?? null;
  }

  /**
   * Keeps a question a run of `person` wrote, for that person to send or not. It is checked as one that is
   * sent, so that its button works, and goes to nobody. The same question about the same tile that still
   * waits is replaced, so that a routine never piles them up.
   */
  async prepare(person: string, run: string, ask: PrepareAskRequest, still: () => boolean = () => true): Promise<{ ok: true; prepared: PreparedAsk } | { ok: false; reason: PrepareRefusal | 'ended'; detail?: string }> {
    const ref = tileIn(this.#db, ask.widget);
    const [owner, widget] = ref ? [ref.owner, ref.name] : [person, ask.widget];
    if (!WIDGET_NAME_PATTERN.test(widget) || isFarOwner(owner)) return { ok: false, reason: 'not_found' };
    const accounts = this.#server.accounts;
    const stored = await this.#ctx.store.get(owner, widget);
    const release = await this.#server.snapshots.hold(owner, 'published');
    try {
      if (!still()) return { ok: false, reason: 'ended' };
      if (!this.#has(person, owner, widget)) return { ok: false, reason: 'not_found' };
      if (!this.#mayAsk(person, owner, widget)) return { ok: false, reason: 'may_not_ask' };
      const language = accounts.language(person) ?? 'en';
      const until = ask.until === undefined || ask.until === null ? null : untilOf(ask.until, this.#zone(person));
      if (until === null && typeof ask.until === 'string') return { ok: false, reason: 'ask_until' };
      const need = ask.need ?? 1;
      const checked = this.#checked({ text: ask.text, answers: ask.answers ?? (language === 'de' ? ['Ja', 'Nein'] : ['Yes', 'No']), need, until: until === null ? null : new Date(until).toISOString() });
      if (typeof checked === 'string') return { ok: false, reason: checked };
      const found = this.#named(this.#askable(person, owner, widget), ask.to);
      if (!Array.isArray(found)) return { ok: false, ...found };
      if (found.length === 0) return { ok: false, reason: 'nobody_asked' };
      if (found.length > ASK_PEOPLE_MAX) return { ok: false, reason: 'too_many_asked' };
      if (need !== ASK_NEED_ALL && need > found.length) return { ok: false, reason: 'ask_need' };
      const change = this.#changeOf({ owner, widget, change: ask.change }, stored);
      if (typeof change === 'string') return { ok: false, reason: change };
      const from = this.#db.prepare("SELECT routine_id, routine_title FROM chat_runs WHERE id = ? AND user_id = ? AND origin = 'routine'").get(run, person) as { routine_id: string | null; routine_title: string | null } | undefined;
      const id = newId('pa');
      const refused = transaction(this.#db, (): PrepareRefusal | null => {
        const same = this.#db.prepare('SELECT id FROM ask_prepared WHERE asker_id = ? AND owner_id = ? AND widget = ? AND text = ? AND ask_id IS NULL').get(person, owner, widget, checked.text) as { id: string } | undefined;
        const { mine, waiting } = this.#db.prepare('SELECT COUNT(CASE WHEN run = ? THEN 1 END) AS mine, COUNT(CASE WHEN ask_id IS NULL THEN 1 END) AS waiting FROM ask_prepared WHERE asker_id = ? AND id IS NOT ?').get(run, person, same?.id ?? null) as { mine: number; waiting: number };
        if (mine >= ASK_PREPARED_PER_RUN || waiting >= ASK_PREPARED_MAX) return 'too_many_prepared';
        if (same) this.#db.prepare('DELETE FROM ask_prepared WHERE id = ?').run(same.id);
        this.#db
          .prepare('INSERT INTO ask_prepared (id, asker_id, owner_id, widget, text, answers, need, until_at, change, run, routine_id, routine_title, made_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, person, owner, widget, checked.text, JSON.stringify(checked.answers), need, until === null ? null : checked.until, change ? JSON.stringify(change.change) : null, run, from?.routine_id ?? null, from?.routine_title ?? null, this.#iso());
        const insert = this.#db.prepare('INSERT INTO ask_prepared_people (prepared_id, person_id) VALUES (?, ?)');
        for (const one of found) insert.run(id, one);
        return null;
      });
      if (refused) return { ok: false, reason: refused };
      this.#publish([person], from?.routine_id ? [person] : []);
      const row = this.#preparedRow(person, id)!;
      return { ok: true, prepared: { ...this.#preparedView(row, language)!, ...(await this.#carried(row)) } };
    } finally {
      release();
    }
  }

  /** The people a run means: everyone who can be asked now, or each by the id or the name the window has for them. */
  #named(askable: ReadonlyMap<string, AskablePerson>, to: PrepareAskRequest['to']): string[] | { reason: PrepareRefusal; detail: string } {
    if (to === 'everyone') return [...askable].filter(([, { not }]) => !not).map(([person]) => person);
    const plain = (text: string) => askText(text, 200)?.toLocaleLowerCase() ?? '';
    const out = new Set<string>();
    for (const one of to) {
      const byId = [...askable].filter(([, { id }]) => id === one || `@${id}` === one);
      const matches = byId.length > 0 ? byId : [...askable].filter(([, { name }]) => plain(name) === plain(one));
      if (matches.length === 0) return { reason: 'unknown_person', detail: one };
      if (matches.length > 1) return { reason: 'ambiguous_person', detail: one };
      const [person, { not }] = matches[0]!;
      if (not === 'no') return { reason: 'cannot_ask', detail: one };
      out.add(person);
    }
    return [...out];
  }

  /** A prepared question as its person sees it, and nobody else; null when they may not ask about the tile now. The published snapshot must be at hand. Without what a yes enters (#carried). */
  #preparedView(row: PreparedRow, lang: Language): Omit<PreparedAsk, 'change'> | null {
    const { asker_id: asker, owner_id: owner, widget } = row;
    if (!this.#mayAsk(asker, owner, widget)) return null;
    const to = new Set((this.#db.prepare('SELECT person_id FROM ask_prepared_people WHERE prepared_id = ?').all(row.id) as { person_id: string }[]).map((one) => one.person_id));
    return {
      id: row.id,
      ref: asker === owner ? widget : refOf(this.#db, owner, widget),
      title: this.#title(owner, widget, lang) ?? widget,
      text: row.text,
      answers: parsed<string[]>(row.answers)!,
      need: row.need,
      until: row.until_at,
      people: [...this.#askable(asker, owner, widget)].flatMap(([person, askable]) => (to.has(person) ? [askable] : [])),
      run: row.run,
      routine: row.routine_id === null ? null : (row.routine_title ?? ''),
      at: row.made_at,
      ask: row.ask_id,
    };
  }

  /** What was prepared for the person, the newest first; what became a question names it. */
  async prepared(person: string): Promise<PreparedAsk[]> {
    const rows = this.#db.prepare('SELECT * FROM ask_prepared WHERE asker_id = ? ORDER BY made_at DESC, id LIMIT ?').all(person, LISTED_MAX) as unknown as PreparedRow[];
    return this.#preparedViews(rows, person);
  }

  async #preparedViews(rows: readonly PreparedRow[], person: string): Promise<PreparedAsk[]> {
    if (rows.length === 0) return [];
    const lang = this.#server.accounts.language(person) ?? 'en';
    const out: PreparedAsk[] = [];
    for (const row of rows) {
      const release = await this.#server.snapshots.hold(row.owner_id, 'published');
      try {
        const view = this.#preparedView(row, lang);
        if (view) out.push({ ...view, ...(await this.#carried(row)) });
      } finally {
        release();
      }
    }
    return out;
  }

  /** What routines prepared and the person has not looked at to the end, for their bell; one whose time is over waits no more. */
  async preparedWaiting(person: string): Promise<{ key: string; at: string; prepared: PreparedAsk }[]> {
    const rows = this.#db
      .prepare('SELECT * FROM ask_prepared WHERE asker_id = ? AND ask_id IS NULL AND routine_id IS NOT NULL AND (until_at IS NULL OR until_at > ?) ORDER BY made_at DESC, id LIMIT ?')
      .all(person, this.#iso(), LISTED_MAX) as unknown as PreparedRow[];
    return (await this.#preparedViews(rows, person)).map((prepared) => ({ key: `ask-prepared:${prepared.id}`, at: prepared.at, prepared }));
  }

  /** The ids of what a run prepared that still waits, in the order it was made. */
  preparedBy(person: string, run: string): string[] {
    return (this.#db.prepare('SELECT id FROM ask_prepared WHERE asker_id = ? AND run = ? AND ask_id IS NULL ORDER BY rowid').all(person, run) as { id: string }[]).map(({ id }) => id);
  }

  /**
   * Sends a prepared question because the person pressed for it. `people`: those they saw it would go to, by
   * the ids the window has for them; never anybody it was not prepared for. Pressed twice, it is sent once.
   */
  async sendPrepared(asker: string, id: string, people: readonly string[], still: () => boolean = () => true): Promise<{ ok: true; id: string } | { ok: false; reason: AskRefusal | 'ended' }> {
    const row = this.#preparedRow(asker, id);
    if (!row) return { ok: false, reason: 'not_found' };
    if (row.ask_id !== null) return { ok: true, id: row.ask_id };
    const [view] = await this.#preparedViews([row], asker);
    if (!view) return { ok: false, reason: 'not_found' };
    if (people.some((one) => !view.people.some((person) => person.id === one))) return { ok: false, reason: 'cannot_ask' };
    const sent = await this.send(asker, { owner: row.owner_id, widget: row.widget, text: row.text, answers: view.answers, need: row.need, until: row.until_at, people, prepared: id }, still);
    // Two presses at once: the second finds it sent.
    const now = sent.ok ? null : this.#preparedRow(asker, id);
    return now?.ask_id ? { ok: true, id: now.ask_id } : sent;
  }

  /** The person does not want it: it goes. One that was sent stays the question it is. */
  dropPrepared(asker: string, id: string): boolean {
    const row = this.#preparedRow(asker, id);
    if (!row || row.ask_id !== null || this.#db.prepare('DELETE FROM ask_prepared WHERE id = ? AND ask_id IS NULL').run(id).changes === 0) return false;
    this.#publish([asker], row.routine_id ? [asker] : []);
    return true;
  }

  // --- in Telegram ---------------------------------------------------------------------------

  /** The message for the person's paired chat, made when it is sent: a question they are asked, or one prepared for them. Null when it is no longer theirs, or settled. */
  async inTelegram(person: string, id: string): Promise<AskMessage | null> {
    const lang = this.#server.accounts.language(person) ?? 'en';
    if (id.startsWith('pa_')) {
      const row = this.#preparedRow(person, id);
      const [view] = row && row.ask_id === null ? await this.#preparedViews([row], person) : [];
      return view ? preparedMessage(view, lang, this.#zone(person)) : null;
    }
    const ask = await this.one(person, id);
    return ask?.mine && ask.ending === null ? askMessage(ask, this.#how(person, id), lang) : null;
  }

  #how(person: string, id: string): 'asks' | 'again' | 'reminder' {
    const mine = this.#people(id).find((p) => p.person_id === person);
    if (mine?.reminded_at && mine.reminded_at >= mine.asked_at) return 'reminder';
    return mine && mine.times > 1 ? 'again' : 'asks';
  }

  /**
   * A press on a button in the chat paired with `person`, which `still` asks once more when the answer is
   * kept. It counts for that person and for nothing else, whatever the button says it is: a question that is
   * not asked of them, and one prepared for somebody else, are as if they were not there.
   */
  async pressed(person: string, press: { id: string; prepared: boolean; value: number }, still: () => boolean): Promise<PressAnswer> {
    const lang = this.#server.accounts.language(person) ?? 'en';
    const gone: PressAnswer = { said: pressSaid('gone', lang), message: goneMessage(lang) };
    if (press.prepared) return (await this.#pressedPrepared(person, press.id, press.value === 1, lang, still)) ?? gone;
    const done = await this.answer(person, press.id, press.value, still);
    if (done === 'ended' || done === 'not_found') return gone;
    // An answer the question does not have is no button of the hub's.
    if (done === 'ask_answers') return { ...gone, message: null };
    const ask = await this.one(person, press.id);
    // Settled without their answer, the question is not shown to them any more; the message says how it stands.
    if (!ask?.mine) return { said: pressSaid('settled', lang), message: { text: pressSaid('settled', lang), buttons: [] } };
    return {
      said: done === 'ask_ended' ? pressSaid('settled', lang) : pressSaid('yours', lang, ask.answers[ask.mine.answer ?? press.value] ?? ''),
      message: askMessage(ask, 'asks', lang),
    };
  }

  async #pressedPrepared(person: string, id: string, send: boolean, lang: Language, still: () => boolean): Promise<PressAnswer | null> {
    const row = this.#preparedRow(person, id);
    if (!row) return null;
    const as = (message: AskMessage): PressAnswer => ({ said: '', message });
    if (!send && row.ask_id === null) return still() && this.dropPrepared(person, id) ? as(sentMessage(row, null, lang)) : null;
    const [view] = await this.#preparedViews([row], person);
    if (!view) return null;
    const sent = await this.sendPrepared(person, id, view.people.filter((one) => !one.not).map((one) => one.id), still);
    if (!sent.ok) return sent.reason === 'ended' || sent.reason === 'not_found' ? null : { said: pressSaid(sent.reason === 'ask_until' ? 'late' : 'refused', lang), message: null };
    const ask = await this.one(person, sent.id);
    return as(sentMessage(row, ask?.people?.map((one) => one.name) ?? [], lang));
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
      this.#db.prepare('UPDATE ask_people SET answer = ?, answered_at = ?, remind_at = NULL WHERE ask_id = ? AND person_id = ?').run(answer, this.#iso(), id, person);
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
    // also when the asker changed something in the tile a moment before (store.ts).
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

  // --- what a run is told --------------------------------------------------------------------

  /**
   * What came of the person's questions since `since`, for a run of theirs (chat.ts), the newest first: in
   * English, as a text to quote. `tiles`: the tiles of their own it is about; null for the whole board.
   * Read at once, without waiting for a board the hub does not hold: that one's answers are told in numbers.
   */
  settledSince(person: string, since: string, tiles: readonly string[] | null, most: number): { id: string; at: string; tile: string; outcome: string }[] {
    const rows = this.#db.prepare("SELECT * FROM asks WHERE asker_id = ? AND ended_at > ? AND ending != 'closed' ORDER BY ended_at DESC, id LIMIT ?").all(person, since, LISTED_MAX) as unknown as AskRow[];
    return rows
      .filter((row) => tiles === null || (row.owner_id === person && tiles.includes(row.widget)))
      .slice(0, most)
      .map((row) => {
        const people = this.#people(row.id);
        const answers = parsed<string[]>(row.answers)!;
        const numbers = {
          title: row.widget,
          text: row.text,
          answers,
          need: row.need,
          ending: row.ending,
          asked: people.length,
          counts: answers.map((_, i) => people.filter((p) => p.answer === i).length),
          gone: row.gone,
          ...(row.entered ? { entered: row.entered } : {}),
        };
        const seen = this.#view(row, person, 'en') ?? numbers;
        return { id: row.id, at: row.ended_at!, tile: seen.title, outcome: askOutcome(seen, 'en') };
      });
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
    const prepared = this.#db.prepare('SELECT * FROM ask_prepared WHERE owner_id = ? AND ask_id IS NULL').all(owner) as unknown as PreparedRow[];
    if (rows.length === 0 && stops.length === 0 && prepared.length === 0) return;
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
    // What was prepared about a tile its person may not ask about any more goes; else its page shows whom it still goes to.
    for (const { id, asker_id: asker, widget } of prepared) {
      if (!board.snapshot.widgets[widget] || (!suspended && !this.#mayAsk(asker, owner, widget))) this.dropPrepared(asker, id);
      else this.#publish([asker], []);
    }
  }

  /**
   * An account is about to be deleted, and its questions, its answers and what it stopped go with its row.
   * Returns what to do once they are gone: those who asked it, and those it asked, hear of it.
   */
  leaving(user: string): () => void {
    const asked = this.#db.prepare('SELECT a.id FROM asks a JOIN ask_people p ON p.ask_id = a.id WHERE p.person_id = ? AND a.asker_id != ? AND a.owner_id != ?').all(user, user, user) as { id: string }[];
    const own = this.#db.prepare('SELECT * FROM asks WHERE asker_id = ? OR owner_id = ?').all(user, user) as unknown as AskRow[];
    const prepared = this.#db.prepare('SELECT DISTINCT q.asker_id FROM ask_prepared q JOIN ask_prepared_people p ON p.prepared_id = q.id WHERE p.person_id = ? OR q.owner_id = ?').all(user, user) as { asker_id: string }[];
    const told = own.flatMap((row) => [row.asker_id, row.owner_id, ...this.#people(row.id).map((p) => p.person_id)]).filter((person) => person !== user);
    return () => {
      for (const { id } of asked) {
        if (this.#db.prepare('UPDATE asks SET gone = gone + 1 WHERE id = ?').run(id).changes === 0) continue;
        if (!this.#endIfDecided(id)) this.#tellAll(this.#row(id)!);
      }
      this.#publish(told, told);
      const askers = prepared.map(({ asker_id: asker }) => asker).filter((asker) => asker !== user);
      this.#publish(askers, askers);
    };
  }

  /** Ends what is due by its time. */
  #endDue(): void {
    const due = this.#db.prepare('SELECT id FROM asks WHERE ended_at IS NULL AND until_at <= ?').all(this.#iso()) as { id: string }[];
    for (const { id } of due) this.#end(id, 'time');
  }

  /**
   * Reminds whoever is due and has not answered, once, by day on their own clock: at night it is put off to
   * the morning, and left out when the question is over by then. When it is due is kept with the question, so
   * that a hub that was away reminds late rather than twice.
   */
  #remind(): void {
    const now = this.#now();
    const due = this.#db
      .prepare(
        `SELECT p.ask_id, p.person_id, a.until_at FROM ask_people p JOIN asks a ON a.id = p.ask_id
         WHERE p.remind_at <= ? AND p.answer IS NULL AND a.ended_at IS NULL`,
      )
      .all(this.#iso()) as { ask_id: string; person_id: string; until_at: string }[];
    for (const { ask_id: id, person_id: person, until_at: until } of due) {
      const at = inDaytime(now, this.#zone(person));
      if (at !== now) {
        this.#db.prepare('UPDATE ask_people SET remind_at = ? WHERE ask_id = ? AND person_id = ?').run(at < Date.parse(until) ? new Date(at).toISOString() : null, id, person);
        continue;
      }
      // Kept as done first: whatever happens next, there is never a second one.
      this.#db.prepare('UPDATE ask_people SET remind_at = NULL, reminded_at = ? WHERE ask_id = ? AND person_id = ?').run(this.#iso(), id, person);
      noticesChanged(this.#ctx.bus, person);
      this.#server.channels.tellAsk(person, id);
    }
  }

  /** What was prepared and never sent goes after as many days as a question without a time lasts. */
  #dropOld(): void {
    const old = this.#db.prepare('SELECT id, asker_id FROM ask_prepared WHERE ask_id IS NULL AND made_at <= ?').all(this.#iso(-ASK_DAYS * DAY_MS)) as { id: string; asker_id: string }[];
    for (const { id, asker_id: asker } of old) this.dropPrepared(asker, id);
  }

  /** The timer's work: what is due ends, who is due is reminded, what is old goes, and a change a restart interrupted is entered. */
  tick(): void {
    if (this.#closed) return;
    this.#endDue();
    this.#remind();
    this.#dropOld();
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
   * they were asked and it ended without them. The one place that decides who gets a name. What a yes
   * enters is not in it (#carried).
   */
  #view(row: AskRow, person: string, lang: Language): Omit<Ask, 'change'> | null {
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
    const againFrom = person === asker && row.ended_at === null ? this.#againFrom(row.id) : null;
    return {
      id: row.id,
      ref: person === owner ? widget : refOf(this.#db, owner, widget),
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
              const id = ids ? ids.get(p.person_id)?.id : handleOf(this.#db, p.person_id);
              return id === undefined ? [] : [{ id, name: name(p.person_id), answer: p.answer }];
            }),
            gone: row.gone,
          }
        : {}),
      ...(againFrom ? { againFrom } : {}),
      ...(named.size > 0
        ? { named: people.flatMap((p) => (p.answer !== null && named.has(p.person_id) ? [{ id: named.get(p.person_id)!.id, name: named.get(p.person_id)!.name, answer: p.answer }] : [])) }
        : {}),
      ...(row.entered ? { entered: row.entered } : {}),
    };
  }

  /** What the first yes enters into the tile, with the name the item has in its data now; nothing for a question without. */
  async #carried(row: Pick<AskRow, 'owner_id' | 'widget' | 'change'>): Promise<Pick<Ask, 'change'>> {
    const change = parsed<ItemChange>(row.change);
    if (!change) return {};
    const stored = await this.#ctx.store.get(row.owner_id, row.widget);
    return { change: { list: change.list, id: change.id, item: stored ? changedItemName(JSON.parse(stored.json), change) : '', values: changedValues(change) } };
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
        if (ask) out.push({ ...ask, ...(await this.#carried(row)) });
      } finally {
        release();
      }
    }
    return out;
  }

  /** What waits for the person's answer, for their notices: `key` is another one each time they are asked again, and when they are reminded. */
  async waiting(person: string): Promise<{ key: string; at: string; ask: Ask }[]> {
    const rows = this.#db
      .prepare(
        `SELECT a.*, p.times, p.reminded_at, MAX(p.asked_at, COALESCE(p.reminded_at, '')) AS last_asked FROM asks a JOIN ask_people p ON p.ask_id = a.id
         WHERE p.person_id = ? AND p.answer IS NULL AND a.ended_at IS NULL AND a.until_at > ? ORDER BY last_asked DESC LIMIT ?`,
      )
      .all(person, this.#iso(), LISTED_MAX) as unknown as (AskRow & { times: number; reminded_at: string | null; last_asked: string })[];
    const asks = new Map((await this.#views(rows, person)).map((ask) => [ask.id, ask]));
    return rows.flatMap((row) => {
      const ask = asks.get(row.id);
      return ask?.mine ? [{ key: `ask:${row.id}:${row.times}${row.reminded_at ? 'r' : ''}`, at: row.last_asked, ask }] : [];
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
