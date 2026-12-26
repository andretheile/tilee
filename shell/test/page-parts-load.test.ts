// The page loads in parts (shell/src/chunks.ts): the main script holds what a visitor needs, the board's
// code comes in two halves. One `import` in the wrong file would bring a half back into the main script
// without anything looking different, so this walks the imports as the bundler does.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunk, whenBuildServed } from '../src/chunks.ts';
import { DOOR } from '../vite.config.ts';
import { SHELL_SRC } from './i18n-scan.ts';

/** The files behind these names of an area's door: the build takes no more of the area (vite.config.ts, DOOR). The file itself where it has one of them of its own. */
function behind(door: string, names: string): string[] {
  const given = [...fs.readFileSync(path.join(SHELL_SRC, door), 'utf8').matchAll(/^export \{([^}]*)\} from '\.\/([^']+)';/gm)];
  const files = names
    .split(',')
    .map((name) => name.trim().split(' ')[0]!)
    .filter((name) => name && name !== 'type')
    .map((name) => given.find(([, passed]) => passed!.split(',').some((one) => one.trim() === name))?.[2]);
  return files.map((file) => (file === undefined ? door : path.join(path.dirname(door), file)));
}

/** Every file of the shell that `from` brings along: all it imports as a value, and what those import. */
function brought(from: string): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    // `import type` goes away in the build and `import()` is a part of its own; `import { type X }` keeps the import.
    for (const [, what, spec] of fs.readFileSync(path.join(SHELL_SRC, file), 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)(?:([^;']*?)\sfrom\s+)?'(\.[^']+\.tsx?)';/gms)) {
      const to = path.resolve(SHELL_SRC, path.dirname(file), spec!);
      const names = DOOR.test(to) && /^\{(.*)\}$/s.exec(what ?? '')?.[1];
      for (const next of names ? behind(path.relative(SHELL_SRC, to), names) : [path.relative(SHELL_SRC, to)]) visit(next);
    }
  };
  visit(from);
  return seen;
}

describe('which code a page loads', () => {
  it('a visitor of a public link or a page does without the client, the sign-in and the board', () => {
    const main = brought('main.tsx');
    expect([...main]).toEqual(expect.arrayContaining(['App.tsx', 'components/PublicPage.tsx', 'components/PageView.tsx', 'components/WidgetFrame.tsx']));
    for (const file of ['client.ts', 'error-sentence.ts', 'i18n/errors.ts', 'BoardApp.tsx', 'SignedIn.tsx', 'components/Account.tsx', 'components/Chrome.tsx', 'components/Board.tsx', 'components/Help.tsx']) expect(main).not.toContain(file);
  });

  it('the sign-in page does without the board, and has the first tiles to try', () => {
    const board = brought('BoardApp.tsx');
    expect([...board]).toEqual(expect.arrayContaining(['client.ts', 'components/Account.tsx', 'gallery/StartersToTry.tsx']));
    for (const file of ['SignedIn.tsx', 'components/Board.tsx', 'components/Tile.tsx', 'components/Chat.tsx', 'components/Chrome.tsx', 'gallery/GalleryPage.tsx', 'gallery/TakeDialog.tsx', 'components/Settings.tsx']) expect(board).not.toContain(file);
  });

  it('the first script is small: it brings the language rule and the note of a board shown before, nothing else', () => {
    expect([...brought('early.ts')].sort()).toEqual(['board-shown.ts', 'early.ts', 'i18n/which.ts']);
  });
});

describe('a part that loads on its own', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is loaded once, there at once from then on, and asked for again after a failure, which tells of a newer build', async () => {
    vi.stubGlobal('fetch', async () => new Response('<meta name="page-build" content="newer">'));
    const heard: string[] = [];
    whenBuildServed((id) => heard.push(id));
    let asked = 0;
    const part = chunk(async () => {
      asked++;
      if (asked === 1) throw new Error('gone');
      return { n: asked };
    });
    expect(part.loaded).toBeNull();
    await expect(part()).rejects.toThrow('gone');
    expect(part.loaded).toBeNull();
    await vi.waitFor(() => expect(heard).toEqual(['newer']));
    const loaded = await part();
    expect(loaded).toEqual({ n: 2 });
    expect(part.loaded).toBe(loaded);
    expect(await part()).toBe(loaded);
    expect(asked).toBe(2);
  });
});
