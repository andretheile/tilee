// A run that only looks through the notes, to suggest what their owner could tidy (the hub's routine
// "Tidy notes"), changes none of them. It is told so, and bin/board refuses it every change; but it
// writes into the notes' folders with its file tools as any run of the assistant does, since that is
// where its suggestions go. So the pages of every set are kept as they are before it starts, and
// whichever it changed or deleted is put back once it has ended, before the notes are closed.
//
// - They are kept in a file of the runner's own, so that a run cut off with its container is put right
//   too, when the runner starts again.
// - Nothing is deleted here: a page that such a run made stays, for its owner to look at.
// - Kept is what their owner sees as a page (notes.ts). A name taken by something else meanwhile, or a
//   folder that was closed, is no reason to lose one: it comes back at the top of its set, as
//   `<name>-put-back.md` or with a number where there is one already, and nothing is written over.

import fs from 'node:fs';
import { WIDGET_NAME_PATTERN } from '@tilee/rules/board-rules';
import { NOTE_LIMITS } from '@tilee/rules/note-pages';
import { moveAside, writeFileAtomic } from './atomic.ts';
import { notesFolder, type RepoFiles } from './repo-files.ts';

/** Bytes a file's name may have. */
const NAME_MAX = 255;

/** The n-th name for a page whose own is taken: `emil-put-back.md`, `emil-put-back-2.md`; a long one is cut to fit. */
function besideName(page: string, n: number): string {
  const [, stem, ending] = /^(.*?)(\.[a-z]+)?$/s.exec(page.split('/').at(-1)!)!;
  const end = `-put-back${n === 1 ? '' : `-${n}`}${ending ?? ''}`;
  let start = [...stem!];
  while (Buffer.byteLength(start.join('') + end) > NAME_MAX) start = start.slice(0, -1);
  return start.join('') + end;
}

/** The pages of each set, by the set's folder and the page's path in it, as base64. */
type Kept = Record<string, Record<string, string>>;

export class NotesLook {
  private readonly files: RepoFiles;
  private readonly stateFile: string;

  constructor(opts: { files: RepoFiles; stateFile: string }) {
    this.files = opts.files;
    this.stateFile = opts.stateFile;
  }

  /** Keeps every page as it is now; throws when one of the sets cannot be read. */
  async keep(): Promise<void> {
    const tiles = notesFolder(null).replace(/[^/]+$/, 'tiles');
    const [list] = await this.files.batch([{ op: 'list', path: tiles }]);
    if (!list?.ok && list?.code !== 'ENOENT') throw Object.assign(new Error('the notes cannot be listed'), { code: list?.code });
    const keys = ((list.entries ?? []) as { name: string; type: string }[]).filter((entry) => entry.type === 'dir' && WIDGET_NAME_PATTERN.test(entry.name)).map((entry) => entry.name);
    const folders = [null, ...keys].map(notesFolder);
    const sets = await this.pages(folders);
    writeFileAtomic(this.stateFile, JSON.stringify(sets), { fsync: true });
  }

  /** Puts back what is no longer as it was kept, if anything is kept; the folders of the sets where that was so. */
  async putBack(): Promise<string[]> {
    let kept: Kept;
    try {
      kept = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Kept;
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') moveAside(this.stateFile);
      return [];
    }
    const now = await this.pages(Object.keys(kept));
    const changed: string[] = [];
    for (const [folder, pages] of Object.entries(kept)) {
      const other = Object.entries(pages).filter(([page, data]) => now[folder]![page] !== data);
      for (const [page, data] of other) await this.write(folder, page, Buffer.from(data, 'base64'), now[folder]!, pages);
      if (other.length) changed.push(`${folder}/`);
    }
    fs.rmSync(this.stateFile, { force: true });
    return changed;
  }

  /** Writes a page back, `now` being the pages the set has; one whose place is taken gets a name that is free, and that no page of `kept` comes back to. */
  private async write(folder: string, page: string, data: Buffer, now: Record<string, string>, kept: Record<string, string>): Promise<void> {
    const text = data.toString('base64');
    const at = async (name: string) => {
      await this.files.write(`${folder}/${name}`, data, 0o664, 0o2770);
      now[name] = text;
    };
    try {
      return await at(page);
    } catch {
      // Below.
    }
    const taken = new Set([...(await this.names(folder)), ...Object.keys(kept)]);
    for (let n = 1; ; n += 1) {
      const name = besideName(page, n);
      // Put back already, by a runner that stopped before it had them all.
      if (now[name] === text) return;
      if (!taken.has(name)) return at(name);
    }
  }

  /** Everything at the top of the folder by its name, whatever it is. */
  private async names(folder: string): Promise<string[]> {
    const [list] = await this.files.batch([{ op: 'list', path: folder }]);
    if (!list?.ok && list?.code !== 'ENOENT') throw Object.assign(new Error('the notes cannot be listed'), { code: list?.code });
    return ((list.entries ?? []) as { name: string }[]).map((entry) => entry.name);
  }

  private async pages(folders: readonly string[]): Promise<Kept> {
    const { files, bytes, fileBytes, depth } = NOTE_LIMITS;
    const read = await this.files.batch(folders.map((folder) => ({ op: 'notes', path: folder, files, bytes, each: fileBytes, depth })));
    return Object.fromEntries(
      folders.map((folder, i) => {
        const set = read[i];
        if (!set?.ok) throw Object.assign(new Error(`the notes in ${folder}/ cannot be read`), { code: set?.code });
        return [folder, Object.fromEntries((set.files as { path: string; data: string }[]).map((file) => [file.path, file.data]))];
      }),
    );
  }
}
