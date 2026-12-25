// The board in a workspace's repository and what the pages show of it: the owner's at every change, everybody
// else's at every commit; and what the owner changes on the page, which comes back into the repository.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { BoardResponse, BoardView } from '../api/support/types.ts';
import { waitFor } from './support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { Page } from './support/page.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
  workspace = await newWorkspace(world, 'alice');
  await workspace.start();
  page = await Page.open(world, 'alice');
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

const board = (view: BoardView = 'draft') => page.get<BoardResponse>(`/api/board?view=${view}`);
/** Waits until the board of this view is as `is` says, and gives it. */
const shows = (is: (board: BoardResponse) => boolean, view: BoardView = 'draft') => waitFor(async () => [await board(view)].find(is), 15_000);
const titles = ({ widgets }: BoardResponse) => Object.fromEntries(Object.entries(widgets).map(([name, { manifest }]) => [name, manifest.title]));
/** The tiles on the board with their places. */
const placed = ({ board }: BoardResponse) => board.pinned.map((entry) => ('widget' in entry ? `${entry.widget} ${entry.x},${entry.y} ${entry.w}x${entry.h}` : entry.folder));

/** Shell that writes a tile into the repository. */
const tile = (name: string, title = name, text = title) => `
  mkdir -p widgets/${name}
  printf '%s' '${JSON.stringify({ version: 1, title })}' > widgets/${name}/widget.json
  printf '%s' '<!doctype html><p>${text}</p>' > widgets/${name}/index.html`;
const pinned = (...tiles: string[]) => `printf '%s' '${JSON.stringify({ version: 1, title: 'Mine', pinned: tiles.map((widget, i) => ({ widget, x: 4 * i, y: 0, w: 4, h: 3 })) })}' > board.json`;
const commit = (message: string) => `git add --all && git commit --quiet -m '${message}'`;
const commits = async () => (await workspace.sh('git log --format=%s')).trim().split('\n');
const boardFile = async (at = '') => JSON.parse(await workspace.sh(at ? `git show ${at}:board.json` : 'cat board.json'));

describe('what somebody writes into the repository', () => {
  test('is on their own page at once, and on every other with the commit', async () => {
    await workspace.sh(`${tile('weather', 'Weather')}; ${pinned('weather')}`);
    const draft = await shows(({ widgets }) => 'weather' in widgets);
    expect([titles(draft).weather, placed(draft), draft.hasUnpublishedChanges]).toEqual(['Weather', ['weather 0,0 4x3'], true]);
    expect(Object.keys((await board('published')).widgets)).not.toContain('weather');

    await workspace.sh(commit('Add a weather tile'));
    const published = await shows(({ widgets }) => 'weather' in widgets, 'published');
    expect(placed(published)).toEqual(['weather 0,0 4x3']);
    await shows(({ hasUnpublishedChanges }) => !hasUnpublishedChanges);

    await workspace.sh('rm -r widgets/weather');
    await shows(({ widgets }) => !('weather' in widgets));
    expect(titles(await board('published')).weather).toBe('Weather');
  });

  test('that is too large is left out by itself, and holds back the commit that has it', async () => {
    await workspace.sh(`${tile('small')}; ${commit('A small one')}`);
    await shows(({ widgets }) => 'small' in widgets, 'published');
    await workspace.sh(`${tile('large')}; head -c 1200000 /dev/zero | tr '\\0' x > widgets/large/index.html; ${tile('small', 'Smaller')}; ${commit('A large one')}`);
    const { problems } = await shows(({ problems }) => problems.some(({ message }) => message.startsWith('Commit ')));
    const about = problems.filter(({ file, message }) => file === 'widgets/large/index.html' && message !== 'file not found').map(({ message }) => message);
    const at = (await workspace.sh('git rev-parse HEAD')).slice(0, 7);
    expect(about).toEqual(['Not uploaded: larger than 1 MB (1.14 MB)', `Commit ${at} was not published because this file could not be uploaded (larger than 1 MB (1.14 MB)); viewers still see the last published version`]);
    expect([titles(await board()).small, titles(await board('published')).small]).toEqual(['Smaller', 'small']);

    await workspace.sh(`${tile('large')}; ${commit('No longer')}`);
    expect(titles(await shows(({ widgets }) => 'large' in widgets, 'published')).small).toBe('Smaller');
    await shows(({ problems }) => problems.length === 0);
  });

  test('is never what lies behind a link', async () => {
    await workspace.sh(`${tile('real')}; ${tile('linked')}; ln -sf /etc/passwd widgets/linked/index.html; ln -s real widgets/other; ${commit('Links')}`);
    for (const view of ['draft', 'published'] as const) {
      const { widgets, problems } = await shows(({ widgets }) => 'real' in widgets, view);
      expect(Object.keys(widgets)).not.toEqual(expect.arrayContaining(['other']));
      expect(Object.keys(widgets)).not.toContain('linked');
      expect(JSON.stringify(problems)).not.toContain('root:');
    }
  });
});

describe('what the owner changes on the page', () => {
  test('is written into the repository, and committed for itself', async () => {
    await workspace.sh(`${tile('one')}; ${tile('two')}; ${pinned('one', 'two')}; ${commit('Two tiles')}; echo mine > notes.md`);
    await shows(({ widgets }) => 'two' in widgets);
    const arranged = [{ widget: 'two', x: 0, y: 0, w: 6, h: 2 }, { widget: 'one', x: 6, y: 0, w: 6, h: 4 }];
    expect(await page.asks('PUT', '/api/layout', { pinned: arranged })).toMatchObject({ type: 'board-edit', ok: true, message: '' });
    expect(placed(await board())).toEqual(['two 0,0 6x2', 'one 6,0 6x4']);
    expect(await boardFile()).toEqual({ version: 1, title: 'Mine', pinned: arranged });
    const theme = { version: 1, mode: 'dark', style: 'day', fontSize: 'large', density: 'comfortable', background: { kind: 'gradient', preset: 'mist' }, tileOpacity: 1 };
    expect(await page.asks('PUT', '/api/theme', theme)).toMatchObject({ ok: true });
    expect((await board()).theme).toMatchObject({ mode: 'dark', fontSize: 'large' });

    // An edit waits a while for the next one, and is committed at the latest when the workspace stops.
    expect((await commits())[0]).toBe('Two tiles');
    expect(await workspace.stop()).toBe(0);
    await workspace.start();
    expect(await commits()).toEqual(['Change the look of the board', 'Rearrange the board', 'Two tiles', 'Initial board']);
    expect(await workspace.sh('git status --porcelain; git show --format= --name-only HEAD~1')).toBe('?? notes.md\nboard.json\n');
    await shows((board) => placed(board).join() === 'two 0,0 6x2,one 6,0 6x4', 'published');
  });

  test('does not take away a tile that the page has not shown yet', async () => {
    await workspace.sh(`${tile('one')}; ${pinned('one')}; ${commit('One tile')}`);
    await shows(({ widgets }) => 'one' in widgets);
    await workspace.sh(`${tile('new')}; ${pinned('one', 'new')}`);
    const { ok, message } = await page.asks('PUT', '/api/layout', { pinned: [{ widget: 'one', x: 0, y: 0, w: 12, h: 3 }] });
    expect([ok, message]).toEqual([true, expect.stringContaining('"new"')]);
    expect((await boardFile()).pinned).toEqual([{ widget: 'one', x: 0, y: 0, w: 12, h: 3 }, { widget: 'new', x: 4, y: 3, w: 4, h: 3 }]);
  });

  test('keeps what else is in the file, and changes none that cannot be read', async () => {
    await workspace.sh(`${tile('one')}; printf '%s' '{"version":1,"title":"Mine","later":{"a":1},"pinned":[]}' > board.json`);
    await shows(({ widgets }) => 'one' in widgets);
    const layout = { pinned: [{ widget: 'one', x: 0, y: 0, w: 4, h: 3 }] };
    expect(await page.asks('PUT', '/api/layout', layout)).toMatchObject({ ok: true });
    expect(await boardFile()).toEqual({ version: 1, title: 'Mine', later: { a: 1 }, ...layout });
    await workspace.sh('echo "{ not yet" > board.json');
    expect(await page.asks('PUT', '/api/layout', { pinned: [] })).toMatchObject({ ok: false, message: expect.stringContaining('board.json') });
    expect(await workspace.sh('cat board.json')).toBe('{ not yet\n');
  });

  test('takes a look of their own away, and off the board that wears it', async () => {
    const light = { bg: '#f3e9d7', surface: '#fffaf0', fg: '#2b1a10', muted: '#5a4332', border: '#dccdb3' };
    const dark = { bg: '#1c130d', surface: '#271b13', fg: '#f6ead8', muted: '#cbb69c', border: '#46342a' };
    const look = { title: 'Dusk', base: 'day', light, dark };
    await workspace.sh(`mkdir -p looks; printf '%s' '${JSON.stringify(look)}' > looks/dusk.json; printf '%s' '{"version":1,"style":"day","look":"dusk"}' > theme.json; ${commit('A look')}`);
    await shows(({ looks }) => looks?.some(({ name }) => name === 'dusk') === true);
    expect(await page.asks('DELETE', '/api/looks/dusk')).toMatchObject({ type: 'board-edit', ok: true });
    await shows(({ looks }) => !looks?.length);
    expect((await commits())[0]).toBe('Remove looks/dusk.json');
    expect(await workspace.sh('ls looks 2> /dev/null; git status --porcelain')).toBe('');
    expect(JSON.parse(await workspace.sh('cat theme.json'))).toEqual({ version: 1, style: 'day' });
  });
});

describe('the history', () => {
  /** The page's list of versions, once the first is `latest`. */
  const versions = (path: string, latest: string) =>
    waitFor(async () => {
      const { commits } = await page.get<{ commits: { sha: string; message: string }[] }>(path);
      return commits?.[0]?.message === latest && commits;
    }, 15_000);
  const goBack = (path: string, sha: string) => page.asks('POST', path, { sha });

  test('of the board goes back to an earlier version, and loses nothing', async () => {
    await workspace.sh(`${tile('one', 'First')}; ${pinned('one')}; ${commit('First')}; ${tile('one', 'Second')}; ${tile('two')}; ${pinned('one', 'two')}; ${commit('Second')}`);
    const [, first] = await versions('/api/history', 'Second');
    await workspace.sh('echo unfinished > draft.md');
    const done = await goBack('/api/history/restore', first!.sha);
    expect(done).toMatchObject({ ok: true, message: expect.stringMatching(/^Restore the board from \d{4}-\d\d-\d\d \d\d:\d\d UTC \([0-9a-f]{7}\)$/) });
    expect(await commits()).toEqual([done.message, 'Save changes before restore', 'Second', 'First', 'Initial board']);
    expect(await workspace.sh(`git diff ${first!.sha} HEAD; git status --porcelain`)).toBe('');
    const now = await shows(({ widgets }) => !('two' in widgets) && 'one' in widgets, 'published');
    expect(titles(now).one).toBe('First');
    expect(await workspace.sh('git show HEAD~:draft.md')).toBe('unfinished\n');
    expect(await goBack('/api/history/restore', first!.sha)).toMatchObject({ ok: true, message: expect.stringContaining('already') });
  });

  test('of a tile goes back for that tile alone, under a new name too, and brings back one that was removed', async () => {
    await workspace.sh(`${tile('clock', 'Clock')}; ${tile('notes', 'Notes')}; ${pinned('clock', 'notes')}; ${commit('Two tiles')}`);
    await workspace.sh(`git mv widgets/clock widgets/watch; ${pinned('watch', 'notes')}; ${commit('A better name')}; ${tile('watch', 'Watch')}; ${tile('notes', 'My notes')}; ${commit('Better words')}`);
    const [now, renamed, first] = await versions('/api/widgets/watch/history', 'Better words');
    expect([now, renamed, first].map((version) => version?.message)).toEqual(['Better words', 'A better name', 'Two tiles']);
    expect(await goBack('/api/widgets/watch/history/restore', first!.sha)).toMatchObject({ ok: true, message: expect.stringMatching(/^Restore Watch from /) });
    expect(await workspace.sh('git show --format= --name-only; cat widgets/watch/widget.json')).toBe('widgets/watch/index.html\nwidgets/watch/widget.json\n{"version":1,"title":"Clock"}');
    expect(titles(await shows((board) => titles(board).watch === 'Clock'))).toMatchObject({ notes: 'My notes' });

    await workspace.sh(`git rm --quiet -r widgets/notes; ${pinned('watch')}; ${commit('No notes')}`);
    const removed = await waitFor(async () => (await page.get('/api/history')).removedWidgets.notes, 15_000);
    expect(removed).toMatchObject({ title: 'My notes' });
    const [latest] = await versions('/api/widgets/notes/history', 'No notes');
    expect(await goBack('/api/widgets/notes/history/restore', latest!.sha)).toMatchObject({ ok: true });
    const back = await shows(({ widgets }) => 'notes' in widgets, 'published');
    expect([titles(back).notes, placed(back)]).toEqual(['My notes', ['watch 0,0 4x3', 'notes 4,0 4x3']]);
  });
});
