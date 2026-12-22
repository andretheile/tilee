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
//   folder that was closed, is no reason to lose one: it comes back beside it, as `<name>-put-back.md`.

import fs from 'node:fs';
import { WIDGET_NAME_PATTERN } from '@tilee/rules/board-rules';
import { NOTE_LIMITS } from '@tilee/rules/note-pages';
import { moveAside, writeFileAtomic } from './atomic.ts';
import { notesFolder, type RepoFiles } from './repo-files.ts';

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
      for (const [page, data] of other) await this.write(folder, page, Buffer.from(data, 'base64'), now[folder]!);
      if (other.length) changed.push(`${folder}/`);
    }
    fs.rmSync(this.stateFile, { force: true });
    return changed;
  }

  private async write(folder: string, page: string, data: Buffer, now: Record<string, string>): Promise<void> {
    try {
      await this.files.write(`${folder}/${page}`, data, 0o664, 0o2770);
    } catch {
      const beside = page.split('/').at(-1)!.replace(/(\.[a-z]+)$/, '-put-back$1');
      if (now[beside] !== data.toString('base64')) await this.files.write(`${folder}/${beside}`, data, 0o664, 0o2770);
    }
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
