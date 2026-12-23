// An assistant's notes as their owner sees and corrects them on the board: the runner's answers to the
// hub's questions about one set of notes, the board's chat's or a tile's (repo-files.ts, notesFolder).
//
//   notes-list   { id, set, check?, theirs?, tiles? }
//                                      the outline of the set: its pages, with their links, and with
//                                      `tiles` the tiles their facts come from; with `check`
//                                      what only the person can decide about them, where what a tile
//                                      said that others may change too (`theirs`) counts as somebody else's
//   notes-page   { id, set, path }     one page
//   notes-entries { id, set, path?, entries? }
//                                      a page, or those that hold any of `entries` (ids of pages and
//                                      facts), as somebody else could be shown them (note-types.ts,
//                                      PageEntries): what the hub copies when the person shows it, and how
//                                      it learns that something it shows is another one now, or gone
//   notes-change { id, set, change, shown? }
//                                      the person changed or deleted something, or answered a suggestion.
//                                      `shown`: the ids of what somebody else sees of this set; what those
//                                      entries were right before the change and right after it comes with the
//                                      page (`was`, `now`), read while no run can write in between
//
// Each is answered once, on POST /api/workspace/notes-answers/:id. The notes stay in the workspace: the
// hub passes an answer to the person's page and keeps nothing of it, and neither log names a file or a
// word of one.
//
// - Only the set that was asked for is read, its key checked before it is part of a path. Every file is
//   opened by the repo's helper (runner/exec/board-repo) through its folder's descriptor and never
//   through a link: plain .md and .txt files, two folders deep, within NOTE_LIMITS. Anything else is
//   named as what cannot be shown, and can be deleted.
// - The folders' rights stay as they are: the runner owns them and gets into a closed one too.
// - A change names what it was made from, the hash of the fact's line or of the file. When that is
//   another one now, nothing is written and the answer holds the page as it is.
// - What an assistant suggests (rules/note-pages.ts, MARKS_FILE) deletes and changes nothing: the page
//   asks, and what the person presses comes as a change like any other. Its words may repeat the note's, so
//   it leaves the files with the note; should the person take that back, it is there again (`suggestions`).
// - While an assistant works, nothing is written, and a run that starts meanwhile waits for the change
//   to be done (chat.ts, betweenRuns).
// - Everything that goes out passes `mayRead`, the one place that decides who sees an entry. Today
//   that is whoever asks for the set the entry is in; the hub has let only the owner ask.

import {
  aboutOf, checksOf, factsOf, farIn, findFact, fromOthers, isNotePath, markedNote, MARKS_FILE, marksText, NOTE_LIMITS, noteHash, noteLine, pageFinder, pageText, parseMarks, parsePage, repaired, repeatedIds, sameMark, titleOf, withChange, withFact, withoutFact,
  type NoteChange, type NoteChecks, type NoteEntry, type NoteFact, type NoteLeft, type NoteMark, type NoteMarks, type NotePage, type NotePageShown, type NoteRefusal, type NotesOutline, type PageEntries,
} from '@tilee/rules/note-pages';
import { tileAddressText, tileIn } from '@tilee/rules/note-tiles';
import { WIDGET_NAME_PATTERN } from '@tilee/rules/board-rules';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { notesFolder, type RepoFiles } from './repo-files.ts';
import type { TriggerKinds } from './trigger-kinds.ts';

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Links of one page in the outline: more are on the page itself. */
const OUTLINE_LINKS = 60;
/** Tiles that one page's facts come from. */
const OUTLINE_TILES = 60;
/** Links to one page that it shows. */
const FROM_LINKS = 500;

/** Which set, by the key of the tile or folder whose chat it belongs to; null is the board's. */
type SetKey = string | null;

interface NoteFile {
  set: SetKey;
  path: string;
  /** What links call it: its path without `.md`. */
  name: string;
  id: string | null;
  title: string;
  text: string;
  page: NotePage;
  facts: NoteFact[];
}

interface NoteSet {
  /** The set's folder is there: only the start of a run makes one (board_fs.settle_notes), with its rights. */
  there: boolean;
  files: NoteFile[];
  left: NoteLeft[];
  more: number;
  marks: NoteMarks;
}

class Refusal extends Error {
  readonly code: NoteRefusal;
  constructor(code: NoteRefusal, message: string) {
    super(message);
    this.code = code;
  }
}

/** The one place in the workspace that decides whether whoever asks for `set` sees an entry of it. */
function mayRead(asked: { set: SetKey }, entry: { set: SetKey }): boolean {
  return entry.set === asked.set;
}

interface NotesOptions {
  files: RepoFiles;
  /** Runs `write` while no assistant works, and keeps the next run waiting until it is done; 'working' without running it. */
  betweenRuns: <T>(write: () => Promise<T>) => Promise<T | 'working'>;
  /** The day where the person is, YYYY-MM-DD. */
  today: () => string;
  hub: { request(method: string, route: string, body?: unknown, timeoutMs?: number): Promise<unknown> };
  log: Logger;
}

export class Notes {
  /** What it carries out for the hub (trigger-kinds.ts). */
  readonly kinds: TriggerKinds = {
    'notes-list': { answered: 'own', counts: 'look', run: (trigger) => this.trigger(trigger) },
    'notes-page': { answered: 'own', counts: 'look', run: (trigger) => this.trigger(trigger) },
    'notes-entries': { answered: 'own', counts: 'look', run: (trigger) => this.trigger(trigger) },
    'notes-change': { answered: 'own', counts: 'work', run: (trigger) => this.trigger(trigger) },
  };

  private readonly opts: NotesOptions;
  /** Suggestions that went with a note since the runner started, by their set, with the place each had, in case the note comes back. */
  private readonly gone = new Map<SetKey, { mark: NoteMark; at: number }[]>();

  constructor(opts: NotesOptions) {
    this.opts = opts;
  }

  async trigger(trigger: { id: string; type: string } & Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
    if (!ID.test(trigger.id)) return { ok: false, message: 'a trigger needs a valid "id"' };
    let answer: Record<string, unknown>;
    try {
      const set = trigger.set;
      if (set !== null && (typeof set !== 'string' || !WIDGET_NAME_PATTERN.test(set))) throw new Refusal('invalid', 'not the notes of a tile, a folder or the board');
      if (trigger.type === 'notes-list') answer = { outline: await this.outline(set, trigger.check === true ? new Set(Array.isArray(trigger.theirs) ? (trigger.theirs as unknown[]).map(String) : []) : null, trigger.tiles === true) };
      else if (trigger.type === 'notes-page') answer = { page: this.shown(await this.read(set), trigger.path) };
      else if (trigger.type === 'notes-entries') answer = { pages: this.entries(set, await this.read(set), trigger.path, Array.isArray(trigger.entries) ? new Set((trigger.entries as unknown[]).map(String)) : null) };
      else answer = await this.change(set, trigger.change as NoteChange, Array.isArray(trigger.shown) ? new Set((trigger.shown as unknown[]).map(String)) : null);
    } catch (error) {
      // The words of a failure may name a file: only its code goes on.
      const code = error instanceof Refusal ? error.code : 'unavailable';
      if (code === 'unavailable') this.opts.log.warn('notes.not-read', { type: trigger.type, code: String((error as { code?: unknown }).code ?? 'EIO').slice(0, 20) });
      answer = { error: { code, message: error instanceof Refusal ? error.message : 'the notes cannot be read now' } };
    }
    try {
      await this.opts.hub.request('POST', `/api/workspace/notes-answers/${encodeURIComponent(trigger.id)}`, answer);
    } catch (error) {
      this.opts.log.warn('notes.answer-failed', { error: errorText(error) });
    }
    return { ok: !('error' in answer), message: '' };
  }

  private async read(set: SetKey): Promise<NoteSet> {
    const { files, bytes, fileBytes, depth } = NOTE_LIMITS;
    const [result] = await this.opts.files.batch([{ op: 'notes', path: notesFolder(set), files, bytes, each: fileBytes, depth }]);
    if (!result?.ok) throw Object.assign(new Error(result?.message ?? 'no answer'), { code: result?.code });
    const found = result.files as { path: string; data: string }[];
    return {
      there: result.missing !== true,
      files: found.map(({ path, data }) => {
        const text = Buffer.from(data, 'base64').toString('utf8');
        const page = parsePage(text);
        if (!path.endsWith('.md')) page.isPage = false;
        const name = path.replace(/\.md$/, '');
        return { set, path, name, id: page.id, title: titleOf(page, name), text, page, facts: factsOf(page) };
      }),
      left: result.left as NoteLeft[],
      more: Number(result.more) || 0,
      marks: parseMarks(typeof result.marks === 'string' ? Buffer.from(result.marks, 'base64').toString('utf8') : ''),
    };
  }

  private async outline(set: SetKey, theirs: ReadonlySet<string> | null, tiles: boolean): Promise<NotesOutline> {
    const notes = await this.read(set);
    const files = notes.files.filter((file) => mayRead({ set }, file));
    const linked = pageFinder(files);
    return {
      entries: files.map((file) => (tiles ? { ...entryOf(linked, file), tiles: tilesOf(file.facts) } : entryOf(linked, file))),
      left: notes.left,
      more: notes.more,
      sets: set === null ? await this.others() : null,
      ...(theirs ? { check: this.checks(files, notes.marks, theirs) } : {}),
    };
  }

  private checks(files: readonly NoteFile[], { marks, noOffer }: NoteMarks, theirs: ReadonlySet<string>): NoteChecks {
    const items = checksOf(files, marks, theirs);
    return { items: items.slice(0, NOTE_LIMITS.checks), more: Math.max(0, items.length - NOTE_LIMITS.checks), noOffer };
  }

  /** The sets beside the board's that hold anything, with how many files and folders lie in each. */
  private async others(): Promise<{ key: string; files: number }[]> {
    const top = `${notesFolder(null).split('/')[0]}/tiles`;
    const [tiles] = await this.opts.files.batch([{ op: 'list', path: top }]);
    if (!tiles?.ok) return [];
    const keys = (tiles.entries as { name: string; type: string }[]).filter((e) => e.type === 'dir' && WIDGET_NAME_PATTERN.test(e.name)).map((e) => e.name);
    const lists = await this.opts.files.batch(keys.map((key) => ({ op: 'list', path: notesFolder(key) })));
    return keys.flatMap((key, i) => {
      const files = lists[i]?.ok ? (lists[i].entries as { name: string }[]).filter(({ name }) => name !== MARKS_FILE).length : 0;
      return files > 0 ? [{ key, files }] : [];
    });
  }

  private shown(notes: NoteSet, path: unknown): NotePageShown {
    const file = notes.files.find((f) => f.path === path);
    if (!file || !mayRead({ set: file.set }, file)) throw new Refusal('gone', 'it is no longer there');
    const files = notes.files.filter((other) => mayRead({ set: file.set }, other));
    const linked = pageFinder(files);
    const { links: _, facts: __, ...entry } = entryOf(linked, file);
    return {
      ...entry,
      sha: noteHash(file.text),
      text: file.text,
      parts: file.page.parts.map((part) => {
        if (!('fact' in part)) return part;
        const { raw, links, ...fact } = part.fact;
        return {
          fact: {
            ...fact,
            other: fact.other || fromOthers(fact.source),
            sha: noteHash(raw),
            links: links.map((link) => {
              const to = linked(link.to);
              return { ...link, page: to?.path ?? null, title: to?.title ?? null };
            }),
          },
        };
      }),
      from: files
        .flatMap((other) =>
          other === file ? [] : other.facts.flatMap((fact) => fact.links.filter((link) => linked(link.to) === file).map((link) => ({ page: other.path, title: other.title, why: link.why, needs: link.needs }))),
        )
        .slice(0, FROM_LINKS),
    };
  }

  /**
   * The page at `path` with all its facts, or every page that holds one of `wanted`, with those alone.
   * A link leads to the page it means, by that page's id; one to anything else is left out. `once`: without
   * those whose id stands at a second text too, which would have it when the first one goes.
   */
  private entries(set: SetKey, notes: NoteSet, path: unknown, wanted: ReadonlySet<string> | null, once = false): PageEntries[] {
    const files = notes.files.filter((file) => mayRead({ set }, file));
    const linked = pageFinder(files);
    return files.flatMap((file): PageEntries[] => {
      const { id, page, path: at } = file;
      if (id === null || !page.isPage || (wanted === null && at !== path)) return [];
      const twice = once ? repeatedIds(page) : null;
      const facts = file.facts.filter((fact) => fact.id !== null && (wanted === null || wanted.has(fact.id)) && !twice?.has(fact.id));
      if (wanted !== null && facts.length === 0 && !wanted.has(id)) return [];
      return [
        {
          path: at,
          sha: noteHash(file.text),
          id,
          head: { title: file.title, kind: page.kind, about: aboutOf(page) },
          facts: facts.map((fact) => ({
            id: fact.id!,
            page: id,
            date: fact.date,
            text: fact.text,
            links: fact.links.flatMap(({ to, why, needs }) => {
              const other = linked(to);
              return other && other !== file && other.id !== null && other.page.isPage ? [{ to: other.id, why, needs }] : [];
            }),
            linksSha: noteHash(JSON.stringify(fact.links)),
          })),
        },
      ];
    });
  }

  private async change(set: SetKey, change: NoteChange, shown: ReadonlySet<string> | null): Promise<Record<string, unknown>> {
    const done = await this.opts.betweenRuns(async () => {
      const was = shown && this.entries(set, await this.read(set), undefined, shown, true);
      const answer = await this.make(set, change);
      if (change.do === 'clear') this.gone.delete(set);
      else if (!('error' in answer)) await this.suggestions(set);
      return shown && !('error' in answer) ? { ...answer, was, now: this.entries(set, await this.read(set), undefined, shown) } : answer;
    });
    return done === 'working' ? refused('working') : done;
  }

  /** Takes out the suggestions about what is another one now, or gone, and puts those back whose note is there again. */
  private async suggestions(set: SetKey): Promise<void> {
    const { files, marks } = await this.read(set);
    const there = (mark: NoteMark) => mark.of.every((ref) => markedNote(files, ref) !== null);
    const now = marks.marks.filter(there);
    const go = marks.marks.flatMap((mark, at) => (there(mark) ? [] : [{ mark, at }]));
    const gone = this.gone.get(set) ?? [];
    const back = gone.filter(({ mark }) => there(mark) && !now.some((other) => other.id === mark.id || sameMark(other, mark)));
    if (go.length === 0 && back.length === 0) return;
    this.gone.set(set, [...gone.filter(({ mark }) => !there(mark)), ...go].slice(-NOTE_LIMITS.marks));
    for (const { mark, at } of back.sort((a, b) => a.at - b.at)) now.splice(at, 0, mark);
    await this.opts.files.write(this.at(set, MARKS_FILE), marksText({ ...marks, marks: now }), 0o664, 0o2770);
  }

  private async make(set: SetKey, change: NoteChange): Promise<Record<string, unknown>> {
    if (change?.do === 'clear') {
      await this.clear(set);
      return { page: null };
    }
    if (change?.do === 'keep' || change?.do === 'no-offer') return this.answered(set, change);
    if (!change || !isNotePath(change.path)) throw new Refusal('invalid', 'not a file of the notes');
    const notes = await this.read(set);
    if (!notes.there) throw new Refusal('gone', 'it is no longer there');
    const file = notes.files.find((f) => f.path === change.path);
    if (change.do === 'delete') {
      if (!file && !notes.left.some((left) => left.path === change.path)) throw new Refusal('gone', 'it is no longer there');
      if (file && noteHash(file.text) !== change.sha) return this.changed(notes, file);
      await this.remove([this.at(set, change.path)]);
      return { page: null };
    }
    if (change.do === 'text') {
      if (typeof change.text !== 'string') throw new Refusal('invalid', 'no text');
      if (change.sha === null ? file !== undefined || notes.left.some((left) => left.path === change.path) : file && noteHash(file.text) !== change.sha) return file ? this.changed(notes, file) : refused('changed');
      if (change.sha !== null && !file) throw new Refusal('gone', 'it is no longer there');
      if (!/\.(md|txt)$/.test(change.path)) throw new Refusal('invalid', 'not a file of the notes');
      return this.write(notes, set, change.path, change.text.replace(/\r\n?/g, '\n'));
    }
    if (!file) throw new Refusal('gone', 'it is no longer there');
    if (change.do === 'ids' || change.do === 'link') {
      if (!/\.md$/.test(file.path)) throw new Refusal('invalid', 'not a page');
      const page = repaired(file.page, file.name);
      if (change.do === 'ids') return noteHash(file.text) === change.sha ? this.write(notes, set, file.path, pageText(page)) : this.changed(notes, file);
      const [text, why] = [noteLine(String(change.text), NOTE_LIMITS.fact), noteLine(String(change.why).replace(/[[\]|]/g, ' '), NOTE_LIMITS.why)];
      if (!text || farIn(String(change.to)) === null) throw new Refusal('invalid', 'not a link');
      const fact = { date: this.opts.today(), text, links: [{ to: change.to, why, needs: false }], source: 'you', run: null, other: false };
      return this.write(notes, set, file.path, pageText(withFact(page, fact).page));
    }
    if (!change.fact || typeof change.fact.sha !== 'string') throw new Refusal('invalid', 'not a note');
    const at = findFact(file.page, change.fact);
    if (at === 'changed') return this.changed(notes, file);
    if (at === 'gone') return { ...refused('gone'), page: this.shown(notes, file.path) };
    // The same place in the page once every part of it has its form.
    const page = file.page.isPage ? repaired(file.page, file.name) : file.page;
    if (change.do === 'drop') return this.write(notes, set, file.path, pageText(withoutFact(page, at.at)));
    if (change.do === 'confirm') return this.write(notes, set, file.path, pageText(withChange(page, at.at, { other: true, confirmed: true })));
    if (change.do === 'still') {
      const from = tileIn(findFactAt(page, at.at).source);
      if (!from?.thing || (change.stamp !== null && !/^[0-9a-f]{8}$/.test(change.stamp))) throw new Refusal('invalid', 'not a note from a tile');
      const { confirmed } = findFactAt(page, at.at);
      // Only what the tile held is another one: whose words they are, and that they were confirmed, stays.
      const source = tileAddressText({ ...from, ...(change.stamp === null ? { thing: null } : {}), stamp: change.stamp });
      return this.write(notes, set, file.path, pageText(withChange(page, at.at, { source, ...(confirmed && { confirmed }) })));
    }
    const text = typeof change.text === 'string' ? noteLine(change.text, NOTE_LIMITS.fact) : '';
    if (change.do !== 'change' || !text) throw new Refusal('invalid', 'a note needs words');
    const { date } = findFactAt(page, at.at);
    const corrected = { text, date: file.page.isPage || date ? this.opts.today() : null, source: 'corrected', run: null, other: false };
    return this.write(notes, set, file.path, pageText(withChange(page, at.at, corrected)));
  }

  /** What the person answered to a suggestion, or to the offer of a routine that makes them: kept beside the pages. */
  private async answered(set: SetKey, change: Extract<NoteChange, { do: 'keep' | 'no-offer' }>): Promise<Record<string, unknown>> {
    const notes = await this.read(set);
    if (!notes.there) throw new Refusal('gone', 'it is no longer there');
    const { marks, noOffer } = notes.marks;
    if (change.do === 'no-offer') {
      await this.opts.files.write(this.at(set, MARKS_FILE), marksText({ marks, noOffer: true }), 0o664, 0o2770);
      return { page: null };
    }
    if (!marks.some((mark) => mark.id === change.id)) throw new Refusal('gone', 'it is no longer there');
    await this.opts.files.write(this.at(set, MARKS_FILE), marksText({ marks: marks.map((mark) => (mark.id === change.id ? { ...mark, kept: change.kept === true } : mark)), noOffer }), 0o664, 0o2770);
    return { page: null };
  }

  private at(set: SetKey, path: string): string {
    return `${notesFolder(set)}/${path}`;
  }

  /** The page as it is now, for a change made from an older one. */
  private changed(notes: NoteSet, file: NoteFile): Record<string, unknown> {
    return { ...refused('changed'), page: this.shown(notes, file.path) };
  }

  private async write(notes: NoteSet, set: SetKey, path: string, text: string): Promise<Record<string, unknown>> {
    const bytes = (t: string) => Buffer.byteLength(t, 'utf8');
    const others = notes.files.filter((f) => f.path !== path);
    if (text.includes('\0')) throw new Refusal('invalid', 'no text');
    if (bytes(text) > NOTE_LIMITS.fileBytes || others.length >= NOTE_LIMITS.files || others.reduce((sum, f) => sum + bytes(f.text), bytes(text)) > NOTE_LIMITS.bytes) throw new Refusal('limit', 'too long');
    // Written beside the old one and renamed into its place, by the runner, for the group of the notes.
    await this.opts.files.write(this.at(set, path), text, 0o664, 0o2770);
    return { page: this.shown(await this.read(set), path) };
  }

  /** Deletes everything in the set's folder, whatever it is, and keeps the folder as it is. */
  private async clear(set: SetKey): Promise<void> {
    const folder = notesFolder(set);
    const [list] = await this.opts.files.batch([{ op: 'list', path: folder }]);
    if (!list?.ok) {
      if (list?.code === 'ENOENT') return;
      throw Object.assign(new Error('not listed'), { code: list?.code });
    }
    await this.remove((list.entries as { name: string }[]).map(({ name }) => `${folder}/${name}`));
  }

  /** Deletes each of them as far as it goes. A folder that an assistant's command closed to everybody else keeps what is in it, and that is said. */
  private async remove(paths: readonly string[]): Promise<void> {
    const failed = (await this.opts.files.batch(paths.map((path) => ({ op: 'remove', path, recursive: true })))).find((r) => !r.ok);
    if (!failed) return;
    if (failed.code === 'EACCES' || failed.code === 'EPERM') throw new Refusal('kept', 'some of it cannot be deleted');
    throw Object.assign(new Error('not removed'), { code: failed.code });
  }
}

const refused = (code: NoteRefusal): Record<string, unknown> => ({ error: { code, message: { working: 'the assistant is working', changed: 'it is another one now', gone: 'it is no longer there' }[code as 'working'] ?? code } });

function findFactAt(page: NotePage, at: number): NoteFact {
  const part = page.parts[at];
  if (!part || !('fact' in part)) throw new Refusal('gone', 'it is no longer there');
  return part.fact;
}

function tilesOf(facts: readonly NoteFact[]): { tile: string; facts: number }[] {
  const from = new Map<string, number>();
  for (const fact of facts) {
    const tile = tileIn(fact.source)?.tile;
    if (tile !== undefined) from.set(tile, (from.get(tile) ?? 0) + 1);
  }
  return [...from].slice(0, OUTLINE_TILES).map(([tile, count]) => ({ tile, facts: count }));
}

function entryOf(linked: (to: string) => NoteFile | null, file: NoteFile): NoteEntry {
  const { page, facts } = file;
  const links = facts.flatMap((fact) => fact.links.map((link) => ({ fact: fact.id, ...link, page: linked(link.to)?.path ?? null })));
  return {
    path: file.path,
    page: page.isPage,
    id: page.id,
    title: file.title,
    kind: page.kind,
    about: aboutOf(page),
    facts: facts.length,
    others: facts.filter((fact) => fact.other || fromOthers(fact.source)).length,
    newest: facts.reduce<string | null>((newest, { date }) => (date && (!newest || date > newest) ? date : newest), null),
    links: links.slice(0, OUTLINE_LINKS),
  };
}
