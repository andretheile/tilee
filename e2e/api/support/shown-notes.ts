// Single notes that one person shows to another: Ann has a page on Christmas, one on a hotel and one on a
// doctor, and shows some of what is on them; Nora and Ben look. Every note that somebody must not see holds
// a word of its own, which is looked for in everything that the server answers and tells them.

import type { NoteFactShown } from '../../../shell/src/rules/note-types.ts';
import { boardFiles, haveClaude } from './board.ts';
import { notePage, notesWorkspace, type NotesWorkspace } from './notes-workspace.ts';
import type { NotePageResponse, NoteReader, NotesFromOthersResponse, ShownNotesResponse } from './types.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

/** Ann's pages, by their files. */
export const [CHRISTMAS, HOTEL, DOCTOR] = ['christmas.md', 'hotel.md', 'doctor.md'];
/** The notes on her page about Christmas, and the one about the hotel. */
export const [TRAIN, SLEDGE, GIFT, FLU, PRICE] = ['f-train001', 'f-sledge01', 'f-gift0001', 'f-flu00001', 'f-hotel001'];
export const PAGES: Record<string, string> = {
  [CHRISTMAS]: notePage(
    'p-lindau01',
    'Christmas in Lindau',
    'Three days by the lake.',
    `2026-12-01: The train leaves at nine. [[p-hotel001|where we stay]] <!-- ${TRAIN} you -->`,
    `2026-12-02: Bring the red sledge. <!-- ${SLEDGE} mail - other -->`,
    `2026-12-03: The present is in the CELLAR. <!-- ${GIFT} you -->`,
    `2026-12-04: Aunt Eva has the FLU. <!-- ${FLU} you -->`,
  ),
  [HOTEL]: notePage('p-hotel001', 'Hotel SEEHOF', 'Two rooms.', `2026-12-01: Costs 412 euros. <!-- ${PRICE} you -->`),
  [DOCTOR]: notePage('p-doctor01', 'DOCTOR', '', '2026-12-05: Next visit in January. <!-- f-doctor01 you -->'),
};
/** Words of Ann's that nobody reads to whom she shows the train and the sledge. */
export const HIDDEN = ['CELLAR', 'FLU', 'SEEHOF', '412', 'DOCTOR', 'January', GIFT, FLU, 'p-hotel001', 'where we stay', CHRISTMAS];

type Refused = { error?: { code: string } };

/** The notes of one person's board, in a workspace of theirs, and what they do with them on their page. */
export class Notes {
  readonly #world: World;
  readonly handle: string;
  #workspace: NotesWorkspace;

  private constructor(world: World, handle: string, workspace: NotesWorkspace) {
    this.#world = world;
    this.handle = handle;
    this.#workspace = workspace;
  }

  /** The person's workspace connects, with these pages by their files. */
  static async of(world: World, handle: string, pages: Record<string, string>): Promise<Notes> {
    await haveClaude(world, handle);
    done(await world.api('PUT', '/api/workspace/snapshot/draft', { token: handle, body: { commit: 'abc1000', files: boardFiles() } }));
    const files = Object.fromEntries(Object.entries(pages).map(([file, text]) => [at(file), text]));
    return new Notes(world, handle, await notesWorkspace(world, handle, files));
  }

  get workspace(): NotesWorkspace {
    return this.#workspace;
  }

  /** What stands in the file of a page. */
  text(file: string): string | undefined {
    return this.#workspace.files.get(at(file));
  }

  /** Puts a page there, or takes it away, as somebody does who writes the file itself. */
  put(file: string, text: string | null): void {
    if (text === null) this.#workspace.files.delete(at(file));
    else this.#workspace.files.set(at(file), text);
  }

  /** Changes words in a file; they must be there. */
  edit(file: string, from: string | RegExp, to: string): void {
    const was = this.text(file)!;
    const now = was.replace(from, to);
    if (now === was) throw new Error(`${file} has no ${from}`);
    this.put(file, now);
  }

  /** The person's assistant runs, does this to the files, and the server hears of it. */
  async assistant(does: () => void): Promise<void> {
    const { run } = done<any>(await this.#world.api('POST', '/api/chat/messages', { as: this.handle, body: { text: 'go on', conversation: 'assistant' } }), 202);
    await this.runToken((asked) => asked.run === run.id);
    does();
    const before = this.#workspace.asked('notes-entries').length;
    done(await this.#world.api('POST', `/api/workspace/runs/${run.id}/events`, { token: this.handle, body: { events: [{ type: 'end', ok: true, text: 'done', error: null, commit: null }] } }));
    // After a run the server looks at what is shown, if anything is.
    if ((await this.shows()).length > 0) await waitFor(() => this.#workspace.asked('notes-entries').length > before);
    await this.#workspace.answered();
    await this.#world.settled();
  }

  /** The token of the run of an agent that the workspace is asked for. */
  async runToken(which: (asked: Record<string, any>) => boolean): Promise<string> {
    return (await waitFor(() => this.#workspace.asked('agent-run').find(which))).runToken;
  }

  /** A page as its owner's window has it, with who else sees anything of it. */
  async page(file = CHRISTMAS): Promise<{ sha: string; text: string; facts: NoteFactShown[]; readers: NoteReader[] }> {
    const { page, readers = [] } = done(await this.#world.api<NotePageResponse>('POST', '/api/notes/page', { as: this.handle, body: { set: null, path: file } }));
    if (!page) throw new Error(`there is no page ${file}`);
    return { sha: page.sha, text: page.text, facts: page.parts.flatMap((part) => ('fact' in part ? [part.fact] : [])), readers };
  }

  /** Changes a page as the window does (`do`: text, change, drop, delete, link, clear). */
  tryChange(change: Record<string, unknown>): Promise<Answer<NotePageResponse & Refused>> {
    return this.#world.api('POST', '/api/notes/change', { as: this.handle, body: { set: null, change } });
  }

  async change(change: Record<string, unknown>): Promise<NotePageResponse> {
    return done(await this.tryChange(change));
  }

  /** Writes the page's whole text anew, from the text it has. */
  async rewrite(to: (text: string) => string, file = CHRISTMAS): Promise<NotePageResponse> {
    const { sha, text } = await this.page(file);
    return this.change({ do: 'text', path: file, sha, text: to(text) });
  }

  /** Writes other words for one note, or deletes it without any. */
  async note(id: string, text: string | null, file = CHRISTMAS): Promise<NotePageResponse> {
    const { sha } = (await this.page(file)).facts.find((fact) => fact.id === id)!;
    return this.change({ do: text === null ? 'drop' : 'change', path: file, fact: { id, sha }, ...(text === null ? {} : { text }) });
  }

  async deletePage(file: string): Promise<void> {
    await this.change({ do: 'delete', path: file, sha: (await this.page(file)).sha });
  }

  /** Shows these notes of a page, as it is now, to somebody; `beside` what they see of it, with its head as it is now or not. */
  async show(person: string, notes: string[], file = CHRISTMAS, beside?: { head: boolean }): Promise<NoteReader[]> {
    return done(await this.tryShow(person, notes, file, beside)).readers;
  }

  async tryShow(person: string, notes: string[], file = CHRISTMAS, beside?: { head: boolean }, sha?: string): Promise<Answer<{ readers: NoteReader[] } & Refused>> {
    return this.#world.api('POST', '/api/notes/show', { as: this.handle, body: { set: null, path: file, sha: sha ?? (await this.page(file)).sha, person, facts: notes, beside } });
  }

  /** Ends it for one note, for a page, or for everything (`null`). */
  hide(person: string, entry: string | null): Promise<Answer<unknown>> {
    return this.#world.api('POST', '/api/notes/unshow', { as: this.handle, body: { person, entry } });
  }

  /** Whom they show something: `['nora', 'Christmas in Lindau: 2']`, with how many notes of each page. */
  async shows(): Promise<string[][]> {
    const { shown } = done(await this.#world.api<ShownNotesResponse>('GET', '/api/notes/shown', { as: this.handle }));
    return shown.map(({ handle, pages }) => [handle, ...pages.map(({ title, facts }) => `${title}: ${facts}`)]);
  }

  /** The workspace falls asleep, or is gone; its files stay as they are. */
  async away(): Promise<void> {
    this.#workspace.close();
    await waitFor(async () => !(await this.#world.online(this.handle)));
  }

  /** It is back, and says what it has. */
  async back(): Promise<void> {
    this.#workspace = await notesWorkspace(this.#world, this.handle, this.#workspace.files);
    await waitFor(() => this.#workspace.asked('notes-entries').length > 0);
    await this.#workspace.answered();
    await this.#world.settled();
  }
}

/** Somebody to whom notes are shown, with their page open from the beginning. */
export class Reader {
  readonly #world: World;
  readonly handle: string;
  readonly stream: EventStream;

  private constructor(world: World, handle: string, stream: EventStream) {
    this.#world = world;
    this.handle = handle;
    this.stream = stream;
  }

  static async of(world: World, handle: string): Promise<Reader> {
    return new Reader(world, handle, await world.shell(handle));
  }

  /** What others show them, as the server answers. */
  async shown(): Promise<NotesFromOthersResponse> {
    return done(await this.#world.api<NotesFromOthersResponse>('GET', '/api/shown-notes', { as: this.handle }));
  }

  /** Answers to somebody who shows them something: `look`, `stop`, `never`, `again`. */
  async says(answer: string, owner = 'ann'): Promise<NotesFromOthersResponse> {
    return done(await this.#world.api<NotesFromOthersResponse>('PUT', `/api/shown-notes/${owner}`, { as: this.handle, body: { answer } }));
  }

  /** The words they read of an owner's notes, by the pages' titles. */
  async reads(owner = 'ann'): Promise<Record<string, string[]>> {
    const { from } = await this.shown();
    return Object.fromEntries(from.filter((one) => one.owner.handle === owner).flatMap(({ pages }) => pages.map(({ title, facts }) => [title, facts.map(({ text }) => text)])));
  }

  /** Everything that the server answers to them, and all that it told their page since the beginning. */
  async everything(): Promise<string> {
    const texts = await Promise.all(ROUTES.map(async (route) => (await this.#world.api('GET', route, { as: this.handle })).text));
    await this.#world.caughtUp();
    return [...texts, JSON.stringify(this.stream.events)].join('\n');
  }
}
const ROUTES = ['/api/board', '/api/me', '/api/notices', '/api/shown-notes', '/api/shared', '/api/lists', '/api/notes/shown', '/api/chat', '/api/now', '/api/asks'];

/** What somebody gets to whom nothing is shown, and who is not asked whether they want to see it. */
export const NOTHING: NotesFromOthersResponse = { offers: [], from: [], never: [] };

/** Ann with her pages, and Nora and Ben, who see nothing yet. */
export async function annsNotes(world: World, password?: string): Promise<{ ann: Notes; nora: Reader; ben: Reader }> {
  for (const handle of ['ann', 'nora', 'ben']) await world.addUser(handle, undefined, { password });
  return { ann: await Notes.of(world, 'ann', PAGES), nora: await Reader.of(world, 'nora'), ben: await Reader.of(world, 'ben') };
}

const at = (file: string): string => `memory/board/${file}`;

function done<T>(answer: Answer<T>, status = 200): T {
  if (answer.status !== status) throw new Error(`${answer.status}: ${answer.text}`);
  return answer.body;
}
