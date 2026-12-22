import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadWorkspace, readWidgetHtml, widgetExists } from '../src/workspace.ts';
import { DEFAULT_THEME } from '../src/shared/theme.ts';
import { entryKey } from '../src/shared/types.ts';
import { copyFixture, FIXTURE, removeTempDirs, tempDir, writeJson } from './helpers.ts';

afterAll(removeTempDirs);

const messages = (problems: { message: string }[]) => problems.map((p) => p.message);

describe('loadWorkspace on the fixture', () => {
  it('reads the board, the theme and the valid widgets', async () => {
    const snapshot = await loadWorkspace(FIXTURE);
    expect(snapshot.board.title).toBe('Fixture board');
    expect(snapshot.board.pinned.map((p) => entryKey(p))).toEqual(['todo', 'notes', 'broken']);
    // The Now zone is data: the board itself has no Now entries of its own.
    expect(snapshot.board.now).toEqual([]);
    // The fixture names no style: its mode, accent, radius and font over the standard look.
    expect(snapshot.theme).toEqual({ ...DEFAULT_THEME, mode: 'auto', accent: '#4f7cff', radius: 14, font: 'system' });
    expect(Object.keys(snapshot.widgets).sort()).toEqual(['notes', 'todo']);
    expect(snapshot.widgets.todo?.manifest).toEqual({
      version: 1,
      title: 'Todo',
      description: 'Things to do today',
      size: { w: 4, h: 3 },
      dataVersion: 1,
      refresh: { command: './refresh.mjs', every: '15m' },
    });
    // Defaults for a minimal manifest.
    expect(snapshot.widgets.notes?.manifest).toEqual({ version: 1, title: 'Notes', size: { w: 4, h: 3 }, dataVersion: 1 });
    expect(snapshot.widgets.todo?.revision).toMatch(/^[0-9a-f]{12}$/);
    expect(snapshot.widgetDirs).toEqual(['broken', 'notes', 'todo']);
  });

  it('reports a manifest without a title and leaves the widget out', async () => {
    const snapshot = await loadWorkspace(FIXTURE);
    expect(snapshot.problems).toContainEqual({ level: 'error', file: 'widgets/broken/widget.json', message: 'title is required' });
    expect(snapshot.widgets.broken).toBeUndefined();
  });
});

describe('loadWorkspace never fails', () => {
  it('handles a missing workspace directory', async () => {
    const snapshot = await loadWorkspace('/definitely/not/here');
    expect(snapshot.board.pinned).toEqual([]);
    expect(snapshot.theme).toEqual(DEFAULT_THEME);
    expect(snapshot.problems[0]?.message).toMatch(/workspace directory not found/);
  });

  it('handles an empty workspace', async () => {
    const dir = await tempDir();
    const snapshot = await loadWorkspace(dir);
    expect(snapshot.board).toEqual({ version: 1, title: 'My board', now: [], pinned: [] });
    // With their codes.
    expect(snapshot.problems).toContainEqual({ level: 'error', file: 'board.json', message: 'file not found', messageSaid: { code: 'problem.file_missing' } });
    expect(snapshot.problems).toContainEqual({
      level: 'warning',
      file: 'theme.json',
      message: 'file not found; using the default theme',
      messageSaid: { code: 'problem.theme_missing' },
    });
  });

  it('handles board.json and theme.json that are not JSON', async () => {
    const dir = await copyFixture();
    await writeJson(dir, 'board.json', '{ "title": ');
    await writeJson(dir, 'theme.json', 'nope');
    const snapshot = await loadWorkspace(dir);
    expect(snapshot.board.pinned).toEqual([]);
    expect(snapshot.theme).toEqual(DEFAULT_THEME);
    expect(snapshot.problems.find((p) => p.file === 'board.json')?.message).toMatch(/^is not valid JSON/);
    expect(snapshot.problems.find((p) => p.file === 'theme.json')?.message).toMatch(/^is not valid JSON/);
    // Widgets are still read.
    expect(Object.keys(snapshot.widgets).sort()).toEqual(['notes', 'todo']);
  });

  it('handles a board.json that is an array, and a widgets path that is a file', async () => {
    const dir = await tempDir();
    await writeJson(dir, 'board.json', []);
    await writeJson(dir, 'widgets', 'not a directory');
    const snapshot = await loadWorkspace(dir);
    expect(snapshot.problems).toContainEqual({ level: 'error', file: 'board.json', message: 'must be a JSON object', messageSaid: { code: 'problem.not_object' } });
    expect(snapshot.widgets).toEqual({});
  });
});

describe('board.json validation', () => {
  it('drops invalid and overlapping tiles but keeps the rest', async () => {
    const dir = await copyFixture();
    await writeJson(dir, 'board.json', {
      version: 1,
      title: 'Checks',
      pinned: [
        { widget: 'todo', x: 0, y: 0, w: 4, h: 3 },
        { widget: 'notes', x: 2, y: 1, w: 4, h: 2 },
        { widget: 'notes', x: 10, y: 0, w: 4, h: 2 },
        { widget: 'notes', x: 4.5, y: 0, w: 2, h: 2 },
        { widget: 'Bad Name', x: 0, y: 5, w: 2, h: 2 },
        { widget: 'ghost', x: 0, y: 8, w: 2, h: 2 },
        { widget: 'notes', x: 6, y: 0, w: 2, h: 2 },
      ],
    });
    const snapshot = await loadWorkspace(dir);
    expect(snapshot.board.pinned.map((p) => `${entryKey(p)}@${p.x},${p.y}`)).toEqual(['todo@0,0', 'ghost@0,8', 'notes@6,0']);
    const board = messages(snapshot.problems.filter((p) => p.file === 'board.json'));
    expect(board).toContain('pinned[1] ("notes") overlaps pinned[0] ("todo"); it is not shown');
    expect(board).toContain('pinned[2] x + w must be at most 12; the tile is not shown');
    expect(board).toContain('pinned[3].x must be an integer; the tile is not shown');
    expect(board.some((m) => m.startsWith('pinned[4].widget must be a widget name'))).toBe(true);
    expect(board).toContain('pinned[5].widget: unknown widget "ghost" (no widgets/ghost/ directory)');
  });

  it('reads a "now" field in board.json as any unknown field', async () => {
    const dir = await copyFixture();
    await writeJson(dir, 'board.json', { version: 1, title: 'Now', now: [{ widget: 'todo', until: '2099-01-01T00:00:00Z' }], pinned: [] });
    const snapshot = await loadWorkspace(dir);
    expect(snapshot.board.now).toEqual([]);
    expect(snapshot.problems.filter((p) => p.file === 'board.json')).toEqual([
      { level: 'warning', file: 'board.json', message: 'now is not a known field and is ignored', messageSaid: { code: 'problem.unknown_field', values: { field: 'now' } } },
    ]);
  });

  it('warns about unknown fields, accepts a missing version and rejects another one', async () => {
    const dir = await copyFixture();
    await writeJson(dir, 'board.json', { title: 'T', pinned: [], colour: 'red' });
    let snapshot = await loadWorkspace(dir);
    expect(snapshot.problems.filter((p) => p.file === 'board.json')).toEqual([
      { level: 'warning', file: 'board.json', message: 'colour is not a known field and is ignored', messageSaid: { code: 'problem.unknown_field', values: { field: 'colour' } } },
    ]);
    await writeJson(dir, 'board.json', { version: 2, title: 'T' });
    snapshot = await loadWorkspace(dir);
    expect(snapshot.problems).toContainEqual({ level: 'error', file: 'board.json', message: 'version must be 1, found 2', messageSaid: { code: 'problem.version', values: { found: '2' } } });
  });
});

describe('theme.json validation', () => {
  it('falls back per field', async () => {
    const dir = await copyFixture();
    await writeJson(dir, 'theme.json', { version: 1, mode: 'dark', accent: 'blue', radius: 40, font: 'mono', density: 'compact' });
    const snapshot = await loadWorkspace(dir);
    // The file names no style: a bad accent falls back to the standard look's, a bad radius to its style's own (day: 16 px).
    expect(snapshot.theme).toEqual({ ...DEFAULT_THEME, mode: 'dark', font: 'mono', density: 'compact' });
    const theme = messages(snapshot.problems.filter((p) => p.file === 'theme.json'));
    expect(theme).toContain('accent must be a hex colour such as "#4f7cff"; using the style\'s own, "#26303d"');
    expect(theme).toContain('radius must be from 0 to 24; using the style\'s own, 16');
  });

  it('normalizes short hex colours', async () => {
    const dir = await copyFixture();
    await writeJson(dir, 'theme.json', { version: 1, accent: '#F80' });
    expect((await loadWorkspace(dir)).theme.accent).toBe('#ff8800');
  });
});

describe('widgets', () => {
  it('reports bad directory names, invalid JSON, a missing index.html and bad refresh intervals', async () => {
    const dir = await copyFixture();
    await writeJson(dir, 'widgets/Weather/widget.json', { title: 'Weather' });
    await writeJson(dir, 'widgets/json/widget.json', '{ title: nope }');
    await writeJson(dir, 'widgets/json/index.html', '<p>');
    await writeJson(dir, 'widgets/nohtml/widget.json', { version: 1, title: 'No HTML' });
    await writeJson(dir, 'widgets/fast/widget.json', { version: 1, title: 'Fast', refresh: { command: 'x', every: '0m' } });
    await writeJson(dir, 'widgets/fast/index.html', '<p>');
    const snapshot = await loadWorkspace(dir);
    const byFile = (file: string) => snapshot.problems.filter((p) => p.file === file).map((p) => p.message);
    expect(byFile('widgets/Weather')[0]).toMatch(/is not a valid widget name/);
    expect(byFile('widgets/json/widget.json')[0]).toMatch(/^is not valid JSON/);
    expect(byFile('widgets/nohtml/index.html')).toEqual(['file not found']);
    expect(byFile('widgets/fast/widget.json')[0]).toMatch(/^refresh\.every must be a number followed by m, h or d/);
    expect(Object.keys(snapshot.widgets).sort()).toEqual(['notes', 'todo']);
    expect(snapshot.widgetDirs).toContain('nohtml');
  });

  it('changes the revision when index.html changes', async () => {
    const dir = await copyFixture();
    const before = (await loadWorkspace(dir)).widgets.todo?.revision;
    await fs.appendFile(path.join(dir, 'widgets/todo/index.html'), '<!-- changed -->');
    const after = (await loadWorkspace(dir)).widgets.todo?.revision;
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
  });

  it('refuses files that link outside the workspace', async () => {
    const dir = await copyFixture();
    const outside = await tempDir();
    await fs.writeFile(path.join(outside, 'secret.html'), 'secret');
    await fs.rm(path.join(dir, 'widgets/notes/index.html'));
    await fs.symlink(path.join(outside, 'secret.html'), path.join(dir, 'widgets/notes/index.html'));
    const snapshot = await loadWorkspace(dir);
    expect(snapshot.widgets.notes).toBeUndefined();
    expect(snapshot.problems).toContainEqual({
      level: 'error',
      file: 'widgets/notes/index.html',
      message: 'links to a file outside the workspace',
    });
    expect(await readWidgetHtml(dir, 'notes')).toBeNull();
  });

  it('checks existence by directory and rejects bad names', async () => {
    expect(await widgetExists(FIXTURE, 'todo')).toBe(true);
    expect(await widgetExists(FIXTURE, 'broken')).toBe(true);
    expect(await widgetExists(FIXTURE, 'ghost')).toBe(false);
    expect(await widgetExists(FIXTURE, '..')).toBe(false);
    expect(await widgetExists(FIXTURE, '../widgets')).toBe(false);
  });
});
