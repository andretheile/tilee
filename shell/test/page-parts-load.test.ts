// The page loads in parts (shell/src/chunks.ts): the main script holds what a visitor needs, the board's
// code comes in two halves. One `import` in the wrong file would bring a half back into the main script
// without anything looking different, so this walks the imports as the bundler does.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunk, loadSoon, whenBuildServed } from '../src/chunks.ts';
import { circleOf } from '../vite.config.ts';
import { SHELL_SRC } from './i18n-scan.ts';

/** The names in the braces of a statement that are more than types, as the other file calls them. */
const named = (braces: string): string[] =>
  braces
    .split(',')
    .map((one) => one.trim())
    .filter((one) => one && !one.startsWith('type '))
    .map((one) => one.split(' as ')[0]!);

/**
 * Every file of the shell that `from` brings along: all it imports as a value, and what those import. Of an area's
 * index.ts only what is taken there, as the bundler does (vite.config.ts, `moduleSideEffects`).
 */
function brought(from: string): Set<string> {
  const seen = new Set<string>();
  // Of a door all is brought by `import *`, also after somebody took one name there.
  const whole = new Set<string>();
  const taken = new Set<string>();
  const visit = (file: string, names?: string[]) => {
    const door = names && /^\w+\/index\.ts$/.test(file);
    if (!door && whole.has(file)) return;
    if (!door) whole.add(file);
    seen.add(file);
    // `import type` goes away in the build and `import()` is a part of its own; `import { type X }` keeps the import.
    for (const [, how, braces, spec] of fs.readFileSync(path.join(SHELL_SRC, file), 'utf8').matchAll(/^(import|export)\s+(?!type\b)(?:(?:[^;'{]*(?:\{([^}]*)\})?)\sfrom\s+)?'(\.[^']+\.tsx?)';/gms)) {
      const wanted = braces === undefined ? undefined : named(braces);
      if (door && how === 'export' && wanted && !wanted.some((name) => names.includes(name))) continue;
      const to = path.relative(SHELL_SRC, path.resolve(SHELL_SRC, path.dirname(file), spec!));
      const key = `${to} ${wanted?.join() ?? ''}`;
      if (taken.has(key)) continue;
      taken.add(key);
      visit(to, wanted);
    }
  };
  visit(from);
  return seen;
}

describe('which code a page loads', () => {
  it('a visitor of a public link or a page does without the session, the sign-in and the board', () => {
    const main = brought('main.tsx');
    expect([...main]).toEqual(expect.arrayContaining(['App.tsx', 'visitors/PublicPage.tsx', 'visitors/PageView.tsx', 'tile/WidgetFrame.tsx']));
    for (const file of ['page/session.ts', 'error-sentence.ts', 'i18n/errors.ts', 'BoardApp.tsx', 'SignedIn.tsx', 'entry/signing-in/SignInPage.tsx', 'board/TopBar.tsx', 'board/Board.tsx', 'help/index.ts']) expect(main).not.toContain(file);
  });

  it('the sign-in page does without the board, and has the first tiles to try', () => {
    const board = brought('BoardApp.tsx');
    expect([...board]).toEqual(expect.arrayContaining(['page/session.ts', 'entry/signing-in/SignInPage.tsx', 'gallery/StartersToTry.tsx']));
    for (const file of ['SignedIn.tsx', 'board/Board.tsx', 'tile/card/Tile.tsx', 'chat/ChatPanel.tsx', 'board/TopBar.tsx', 'gallery/GalleryPage.tsx', 'gallery/TakeDialog.tsx', 'look/LookSettings.tsx']) expect(board).not.toContain(file);
  });

  it('a signed-in page has the button and the head of its chat, and what an open chat needs comes after it', () => {
    const page = brought('SignedIn.tsx');
    expect([...page]).toEqual(expect.arrayContaining(['chat/ChatDock.tsx', 'chat/ChatHead.tsx', 'chat/conversations.ts', 'chat/sending.ts']));
    for (const file of ['chat/OpenConversation.tsx', 'chat/ConversationView.tsx', 'chat/Composer.tsx', 'chat/attachments.ts', 'chat/voice/use-voice.ts']) expect(page).not.toContain(file);
  });

  it('what a settings window shows comes after the page too, but not who is offered which entry', () => {
    const page = brought('SignedIn.tsx');
    expect([...page]).toEqual(expect.arrayContaining(['settings/SettingsFrame.tsx', 'settings/offered.ts']));
    for (const file of ['page/settings.tsx', 'settings/SettingsWindow.tsx', 'settings/entries.ts', 'look/LookSettings.tsx', 'day/RoutinesPanel.tsx', 'entry/admin/Accounts.tsx']) expect(page).not.toContain(file);
    expect([...brought('page/settings.tsx')]).toEqual(expect.arrayContaining(['settings/SettingsWindow.tsx', 'look/LookSettings.tsx', 'day/RoutinesPanel.tsx']));
  });

  it('of the notes a page has the tile at rest, and what shows only once somebody opens it comes after it', () => {
    const page = brought('SignedIn.tsx');
    expect([...page]).toEqual(expect.arrayContaining(['notes/MemoryTile.tsx', 'notes/hub.ts', 'parts/Late.tsx']));
    const opened = ['notes/KnowsDialog.tsx', 'notes/MemoryOpen.tsx', 'notes/NotebookGraph.tsx', 'notes/NotesOfDialog.tsx', 'notes/NotesShared.tsx', 'notes/ShowDialog.tsx'];
    for (const file of ['page/notes-opened.tsx', ...opened]) expect(page).not.toContain(file);
    expect([...brought('page/notes-opened.tsx')]).toEqual(expect.arrayContaining(opened));
  });

  it('the windows of sharing come after the page, and what a tile shows of it at once is there', () => {
    const page = brought('SignedIn.tsx');
    expect([...page]).toEqual(expect.arrayContaining(['sharing/windows.ts', 'sharing/TileAsks.tsx', 'sharing/who-sees.tsx', 'sharing/like-folder.ts']));
    const windows = ['sharing/ShareDialog.tsx', 'sharing/FolderShareDialog.tsx', 'sharing/AskWindow.tsx', 'sharing/AsksDialog.tsx', 'sharing/ShareLikeFolder.tsx', 'sharing/Lists.tsx'];
    for (const file of ['sharing/opened.ts', ...windows]) expect(page).not.toContain(file);
    expect([...brought('sharing/opened.ts')]).toEqual(expect.arrayContaining(windows));
  });

  it('what stands under an answer comes with the conversation', () => {
    const page = brought('SignedIn.tsx');
    const cards = ['day/RoutineProposal.tsx', 'day/Fits.tsx', 'sharing/PreparedAsk.tsx', 'workbench/JobRequests.tsx', 'workbench/AskedKeys.tsx', 'gallery/OfferCards.tsx', 'gallery/ChatCopies.tsx'];
    for (const file of ['page/answers.tsx', ...cards]) expect(page).not.toContain(file);
    expect([...brought('page/answers.tsx')]).toEqual(expect.arrayContaining(cards));
  });

  it('the windows of the workbench, the page of the gallery with what opens from it, and the history of a tile come after the page', () => {
    const page = brought('SignedIn.tsx');
    expect([...page]).toEqual(expect.arrayContaining(['workbench/windows.tsx', 'workbench/connect.ts', 'gallery/windows.ts', 'gallery/SuggestTiles.tsx', 'tile/windows.ts']));
    const windows = {
      'workbench/opened.ts': ['workbench/ConnectDialog.tsx', 'workbench/PushAddressDialog.tsx', 'workbench/ScriptDialog.tsx'],
      'gallery/opened.ts': ['gallery/GalleryPage.tsx', 'gallery/EntryCard.tsx', 'gallery/ShareCopies.tsx', 'gallery/TakeDialog.tsx', 'gallery/TileUpdate.tsx'],
      'tile/WidgetHistory.tsx': ['tile/WidgetHistory.tsx', 'tile/TileContents.tsx'],
    };
    for (const [part, files] of Object.entries(windows)) {
      for (const file of [part, ...files]) expect(page).not.toContain(file);
      expect([...brought(part)]).toEqual(expect.arrayContaining(files));
    }
  });

  it('the first script is small: it brings the language rule and the note of a board shown before, nothing else', () => {
    expect([...brought('early.ts')].sort()).toEqual(['board-shown.ts', 'early.ts', 'i18n/which.ts']);
  });
});

describe('a part that loads on its own', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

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

  it('comes soon after the page without being opened, unless the page goes before, and quietly when it does not come', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => new Response(''));
    let asked = 0;
    const part = chunk(async () => {
      asked++;
      if (asked === 1) throw new Error('gone');
      return asked;
    });
    loadSoon(part)();
    await vi.runAllTimersAsync();
    expect(asked).toBe(0);
    loadSoon(part);
    expect(asked).toBe(0);
    await vi.runAllTimersAsync();
    expect([asked, part.loaded]).toEqual([1, null]);
    loadSoon(part);
    await vi.runAllTimersAsync();
    expect(part.loaded).toBe(2);
  });
});

describe('the files of the build', () => {
  it('may share a file, and are named when they import each other in a circle', () => {
    expect(circleOf({ page: ['board', 'words'], board: ['words'], words: [] })).toBeNull();
    expect(circleOf({ page: ['board'], board: ['words'], words: ['stream'], stream: ['board'] })).toEqual(['board', 'words', 'stream']);
    expect(circleOf({ page: [], board: ['board'] })).toEqual(['board']);
  });
});
