// A widget's own history and its restore, in real temporary git repositories.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { MAX_HISTORY } from '../src/limits.ts';
import { SAVE_MESSAGE, restoreWidget, withTile } from '../src/restore.ts';
import { MAX_HISTORY_BODY_BYTES, MAX_WIDGET_COMMITS, historyBody, versionsOf, widgetHistory } from '../src/widget-history.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, runBoard, TEMPLATE_DIR, tmpDir, write } from './helpers.ts';

afterEach(cleanupTmp);

function setup() {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  return { dir, env, g: new Git(dir, env) };
}

const manifest = (title: string, dataVersion?: number, size?: { w: number; h: number }) =>
  JSON.stringify({ version: 1, title, ...(dataVersion === undefined ? {} : { dataVersion }), ...(size ? { size } : {}) });

function widget(dir: string, name: string, title: string, html: string, dataVersion?: number) {
  write(dir, `widgets/${name}/widget.json`, manifest(title, dataVersion));
  write(dir, `widgets/${name}/index.html`, html);
}

async function report(g: Git) {
  const head = (await g.head())!;
  const commits = await g.history(MAX_HISTORY, head);
  return { head, commits, ...(await widgetHistory(g, head, commits)) };
}

const shas = (list: readonly { sha: string }[] | undefined) => (list ?? []).map((c) => c.sha);
const tree = (dir: string, env: NodeJS.ProcessEnv, rev: string, folder: string) => git(dir, env, 'rev-parse', `${rev}:${folder}`);

describe('the history report of each widget', () => {
  it('lists, for each widget, the commits that changed its folder, also two widgets changed by one commit', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '{"version":1,"pinned":[]}');
    widget(dir, 'todo', 'Todo', 'T1', 1);
    widget(dir, 'weather', 'Weather', 'W1');
    const first = commitAll(dir, env, 'Add todo and weather');
    write(dir, 'widgets/todo/index.html', 'T2');
    const todoOnly = commitAll(dir, env, 'Change the todo list');
    write(dir, 'board.json', '{"version":1,"pinned":[{"widget":"todo","x":0,"y":0,"w":4,"h":3}]}');
    const boardOnly = commitAll(dir, env, 'Rearrange the board');
    widget(dir, 'todo', 'Todo', 'T3', 2);
    write(dir, 'widgets/weather/index.html', 'W2');
    const both = commitAll(dir, env, 'Change both');

    const r = await report(g);
    expect(shas(r.widgets.todo)).toEqual([both, todoOnly, first]);
    expect(shas(r.widgets.weather)).toEqual([both, first]);
    expect(r.widgets.todo?.[0]).toMatchObject({ message: 'Change both', author: 'Test', dataVersion: 2 });
    expect(r.widgets.todo?.map((c) => c.dataVersion)).toEqual([2, 1, 1]);
    // A widget.json without dataVersion means 1, as the hub reads it.
    expect(r.widgets.weather?.map((c) => c.dataVersion)).toEqual([1, 1]);
    expect(r.widgets.todo?.[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(r.removedWidgets).toEqual({});
    // Which widgets each commit changed: none for a commit of board.json alone.
    expect(r.changed.get(both)).toEqual(['todo', 'weather']);
    expect(r.changed.get(todoOnly)).toEqual(['todo']);
    expect(r.changed.get(boardOnly)).toBeUndefined();
    expect(r.changed.get(first)).toEqual(['todo', 'weather']);
  });

  it('reports a removed widget with the commit that removed it and the title it last had', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '{}');
    widget(dir, 'notes', 'Notes', 'N1');
    widget(dir, 'clock', 'Clock', 'C1');
    const added = commitAll(dir, env, 'Add notes and a clock');
    widget(dir, 'clock', 'World clock', 'C2', 3);
    const renamedTitle = commitAll(dir, env, 'Call it a world clock');
    fs.rmSync(path.join(dir, 'widgets/clock'), { recursive: true });
    const removed = commitAll(dir, env, 'Remove the clock');
    // A folder that lost only some of its files is not removed.
    widget(dir, 'notes', 'Notes', 'N2');
    write(dir, 'widgets/notes/extra.txt', 'x');
    commitAll(dir, env, 'Notes with an extra file');
    fs.rmSync(path.join(dir, 'widgets/notes/extra.txt'));
    const lessNotes = commitAll(dir, env, 'Notes without it');

    const r = await report(g);
    expect(r.removedWidgets).toEqual({ clock: { removed, title: 'World clock' } });
    expect(shas(r.widgets.clock)).toEqual([removed, renamedTitle, added]);
    // The commit that removed it has no version of the widget.
    expect(r.widgets.clock?.map((c) => c.dataVersion)).toEqual([null, 3, 1]);
    expect(r.widgets.notes?.[0]?.sha).toBe(lessNotes);
    expect(Object.keys(r.widgets).sort()).toEqual(['clock', 'notes']);
  });

  it('follows a renamed folder: its history goes on with the old name, which is not a removed widget', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '{}');
    widget(dir, 'todo', 'Todo', 'T1');
    const first = commitAll(dir, env, 'Add todo');
    write(dir, 'widgets/todo/index.html', 'T2');
    const second = commitAll(dir, env, 'Change todo');
    git(dir, env, 'mv', 'widgets/todo', 'widgets/tasks');
    write(dir, 'widgets/tasks/widget.json', manifest('Tasks')); // renamed and retitled in one commit
    const renamed = commitAll(dir, env, 'Rename todo to tasks');
    write(dir, 'widgets/tasks/index.html', 'T3');
    const later = commitAll(dir, env, 'Change tasks');

    const r = await report(g);
    expect(shas(r.widgets.tasks)).toEqual([later, renamed, second, first]);
    expect(r.removedWidgets).toEqual({});
    expect(r.widgets.todo).toBeUndefined();
    expect(r.changed.get(renamed)).toEqual(['tasks', 'todo']);
    const versions = await versionsOf(g, r.head, 'tasks');
    expect(versions.map((v) => v.path)).toEqual(['tasks', 'tasks', 'todo', 'todo']);
  });

  it('a widget made again under the name of a removed one keeps the commits of that folder', async () => {
    const { dir, env, g } = setup();
    widget(dir, 'news', 'News', 'old');
    const old = commitAll(dir, env, 'Add news');
    fs.rmSync(path.join(dir, 'widgets/news'), { recursive: true });
    const gone = commitAll(dir, env, 'Remove news');
    widget(dir, 'news', 'News again', 'new');
    const again = commitAll(dir, env, 'Add news again');
    const r = await report(g);
    expect(shas(r.widgets.news)).toEqual([again, gone, old]);
    expect(r.widgets.news?.map((c) => c.dataVersion)).toEqual([1, null, 1]);
    expect(r.removedWidgets).toEqual({});
  });

  it('keeps the limits: 50 commits per widget, removals among the 200 reported, names that are widget names', async () => {
    const { dir, env, g } = setup();
    widget(dir, 'busy', 'Busy', 'v0');
    widget(dir, 'early', 'Early', 'e');
    write(dir, 'widgets/Not_A_Name/widget.json', manifest('Bad'));
    commitAll(dir, env, 'Start');
    fs.rmSync(path.join(dir, 'widgets/early'), { recursive: true });
    commitAll(dir, env, 'Remove early');
    for (let i = 1; i <= 205; i++) {
      write(dir, 'widgets/busy/index.html', `v${i}`);
      commitAll(dir, env, `Busy ${i}`);
    }
    const r = await report(g);
    expect(r.commits).toHaveLength(200);
    expect(r.widgets.busy).toHaveLength(MAX_WIDGET_COMMITS);
    expect(r.widgets.busy?.[0]?.message).toBe('Busy 205');
    // "early" was removed by a commit older than the 200 reported.
    expect(r.removedWidgets).toEqual({});
    expect(Object.keys(r.widgets)).toEqual(['busy']);
    // The whole list is still there for a restore.
    expect(await versionsOf(g, r.head, 'busy')).toHaveLength(206);
    expect(await versionsOf(g, r.head, '../busy')).toEqual([]);
  });

  it('the upload carries each commit with its widgets, and shrinks the lists to stay within the hub\'s limit', async () => {
    const { dir, env, g } = setup();
    widget(dir, 'a', 'A', '1');
    commitAll(dir, env, 'Add a');
    write(dir, 'board.json', '{}');
    commitAll(dir, env, 'Board only');
    const head = (await g.head())!;
    const commits = await g.history(MAX_HISTORY, head);
    const body = await historyBody(g, head, commits);
    expect(body.commits.map((c) => c.widgets)).toEqual([[], ['a']]);
    expect(Object.keys(body.widgets ?? {})).toEqual(['a']);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(MAX_HISTORY_BODY_BYTES);
  });

  it('an upload that would be over 7 MB reports fewer of each widget\'s newest commits, and stays below', async () => {
    const { dir, env, g } = setup();
    // 200 widgets, each changed by 51 commits with a subject of 500 characters and a long author:
    // 50 commits each would be about 8.5 MB. Made with git fast-import, which is quick.
    const subject = (i: number) => `Change ${i} `.padEnd(500, 'x');
    const author = 'A'.repeat(190);
    const lines: string[] = [];
    const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
    for (let i = 0; i <= 50; i++) {
      const files: string[] = [];
      for (let w = 0; w < 200; w++) {
        const name = `w${String(w).padStart(3, '0')}`;
        if (i === 0) files.push(`M 100644 inline widgets/${name}/widget.json\n${data(JSON.stringify({ version: 1, title: name, dataVersion: 1 }))}`);
        files.push(`M 100644 inline widgets/${name}/index.html\n${data(`<p>${name} ${i}</p>`)}`);
      }
      lines.push(`commit refs/heads/main\nauthor ${author} <a@example.invalid> ${1_700_000_000 + i * 60} +0000\ncommitter ${author} <a@example.invalid> ${1_700_000_000 + i * 60} +0000\n${data(subject(i))}${files.join('')}`);
    }
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, env, input: lines.join('\n') });
    const head = (await g.head())!;
    const commits = await g.history(MAX_HISTORY, head);
    const full = await widgetHistory(g, head, commits);
    expect(full.widgets.w000).toHaveLength(MAX_WIDGET_COMMITS);
    expect(Buffer.byteLength(JSON.stringify({ head, commits, widgets: full.widgets, removedWidgets: full.removedWidgets }))).toBeGreaterThan(MAX_HISTORY_BODY_BYTES);

    const body = await historyBody(g, head, commits);
    const size = Buffer.byteLength(JSON.stringify(body));
    expect(size).toBeLessThanOrEqual(MAX_HISTORY_BODY_BYTES);
    expect(Object.keys(body.widgets ?? {})).toHaveLength(200);
    for (const list of Object.values(body.widgets ?? {})) {
      expect(list).toHaveLength(25);
      expect(list[0]?.message).toBe(subject(50));
      expect(list[24]?.message).toBe(subject(26));
    }
    // The board's own commits are all there, each with the widgets it changed.
    expect(body.commits).toHaveLength(51);
    expect(body.commits[0]?.widgets).toHaveLength(200);
  }, 120_000);

  it('a board of 50 widgets with a long history: one walk, measured', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '{}');
    for (let w = 0; w < 50; w++) widget(dir, `w${w}`, `Widget ${w}`, '0', 1);
    commitAll(dir, env, 'Fifty widgets');
    // 600 more commits: each changes one or two widgets, some only the board.
    const script = [];
    for (let i = 1; i <= 600; i++) {
      script.push(`printf '%s' ${i} > widgets/w${i % 50}/index.html`);
      if (i % 7 === 0) script.push(`printf '%s' ${i} > widgets/w${(i * 3) % 50}/index.html`);
      if (i % 11 === 0) script.push(`printf '{"v":%s}' ${i} > board.json`);
      script.push(`git add -A && git commit -q -m 'Change ${i}'`);
    }
    fs.writeFileSync(path.join(dir, 'many.sh'), script.join('\n'));
    git(dir, env, 'config', 'core.excludesFile', '/dev/null');
    fs.writeFileSync(path.join(dir, '.git/info/exclude'), 'many.sh\n');
    const { execFileSync } = await import('node:child_process');
    execFileSync('sh', ['many.sh'], { cwd: dir, env });

    const head = (await g.head())!;
    const commits = await g.history(MAX_HISTORY, head);
    const started = performance.now();
    const fresh = new Git(dir, env); // no cache: what the runner does after a start
    const body = await historyBody(fresh, head, commits);
    const ms = performance.now() - started;
    // eslint-disable-next-line no-console
    console.log(`history report, 50 widgets, 601 commits: ${ms.toFixed(0)} ms, ${Buffer.byteLength(JSON.stringify(body))} bytes`);
    expect(Object.keys(body.widgets ?? {})).toHaveLength(50);
    for (const list of Object.values(body.widgets ?? {})) expect(list.length).toBeGreaterThan(10);
    expect(ms).toBeLessThan(5000);

    // The next commit: only the commits since the last walk are read.
    write(dir, 'widgets/w7/index.html', 'one more');
    commitAll(dir, env, 'One more');
    const next = (await fresh.head())!;
    const nextCommits = await fresh.history(MAX_HISTORY, next);
    const again = performance.now();
    const nextBody = await historyBody(fresh, next, nextCommits);
    const nextMs = performance.now() - again;
    // eslint-disable-next-line no-console
    console.log(`history report after one more commit: ${nextMs.toFixed(0)} ms`);
    expect(nextBody.widgets?.w7?.[0]?.message).toBe('One more');
    expect(nextBody).toEqual(await historyBody(new Git(dir, env), next, nextCommits));
  }, 120_000);

  it('the walk of a new HEAD on top of the last one equals a fresh one, also after a reset and a merge', async () => {
    const { dir, env, g } = setup();
    widget(dir, 'a', 'A', '1');
    widget(dir, 'b', 'B', '1');
    commitAll(dir, env, 'Start');
    const same = async () => {
      const head = (await g.head())!;
      const commits = await g.history(MAX_HISTORY, head);
      expect(await historyBody(g, head, commits)).toEqual(await historyBody(new Git(dir, env), head, commits));
    };
    await same();
    write(dir, 'widgets/a/index.html', '2');
    commitAll(dir, env, 'a 2');
    git(dir, env, 'mv', 'widgets/b', 'widgets/c');
    commitAll(dir, env, 'b to c');
    await same();
    git(dir, env, 'reset', '--hard', '-q', 'HEAD~1');
    await same();
    git(dir, env, 'checkout', '-q', '-b', 'side');
    write(dir, 'widgets/b/index.html', 'side');
    commitAll(dir, env, 'side b');
    git(dir, env, 'checkout', '-q', 'main');
    write(dir, 'widgets/a/index.html', 'main');
    commitAll(dir, env, 'main a');
    git(dir, env, 'merge', '-q', '--no-edit', 'side');
    await same();
    const head = (await g.head())!;
    const r = await widgetHistory(g, head, await g.history(MAX_HISTORY, head));
    expect(r.widgets.b?.map((c) => c.message)).toEqual(['side b', 'Start']);
    expect(r.widgets.a?.map((c) => c.message)).toEqual(['main a', 'a 2', 'Start']);
  });
});

describe('restoring one widget', () => {
  it('saves uncommitted work first, then one commit in which only that folder equals the chosen version', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', '{"v":1}');
    widget(dir, 'todo', 'Todo', 'T1', 1);
    write(dir, 'widgets/todo/refresh.mjs', '#!/usr/bin/env node\n', 0o755);
    widget(dir, 'weather', 'Weather', 'W1');
    const v1 = commitAll(dir, env, 'Add widgets');
    widget(dir, 'todo', 'Todo', 'T2', 2);
    write(dir, 'widgets/todo/added.js', 'added later');
    fs.rmSync(path.join(dir, 'widgets/todo/refresh.mjs'));
    write(dir, 'widgets/weather/index.html', 'W2');
    write(dir, 'board.json', '{"v":2}');
    commitAll(dir, env, 'Change both and the board');
    // Not committed yet: a change in the widget itself and one elsewhere.
    write(dir, 'widgets/todo/index.html', 'T2 edited');
    write(dir, 'theme.json', '{"mode":"dark"}');

    const head0 = git(dir, env, 'rev-parse', 'HEAD');
    const result = await restoreWidget(g, 'todo', v1);
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(new RegExp(`^Restore Todo from \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC(?:[+-]\\d{2}:\\d{2})? \\(${v1.slice(0, 7)}\\)$`));
    const log = git(dir, env, 'log', '--format=%s', '-3').split('\n');
    expect(log).toEqual([result.message, SAVE_MESSAGE, 'Change both and the board']);
    const saved = git(dir, env, 'rev-parse', 'HEAD~1');
    expect(git(dir, env, 'rev-parse', 'HEAD~2')).toBe(head0);
    expect(git(dir, env, 'show', `${saved}:widgets/todo/index.html`)).toBe('T2 edited');
    expect(git(dir, env, 'show', `${saved}:theme.json`)).toBe('{"mode":"dark"}');

    // The folder is the old one exactly, its file modes too; nothing else changed.
    expect(tree(dir, env, 'HEAD', 'widgets/todo')).toBe(tree(dir, env, v1, 'widgets/todo'));
    expect(git(dir, env, 'diff', '--name-only', saved, 'HEAD').split('\n').sort()).toEqual([
      'widgets/todo/added.js',
      'widgets/todo/index.html',
      'widgets/todo/refresh.mjs',
      'widgets/todo/widget.json',
    ]);
    expect(fs.existsSync(path.join(dir, 'widgets/todo/added.js'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'widgets/todo/index.html'), 'utf8')).toBe('T1');
    expect(fs.statSync(path.join(dir, 'widgets/todo/refresh.mjs')).mode & 0o111).not.toBe(0);
    expect(fs.readFileSync(path.join(dir, 'widgets/weather/index.html'), 'utf8')).toBe('W2');
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe('{"v":2}');
    expect(git(dir, env, 'status', '--porcelain')).toBe('');

    // The restore is a version of its own, and restoring the one before it undoes it.
    const r = await report(g);
    expect(r.widgets.todo?.[0]).toMatchObject({ sha: result.commit, message: result.message, dataVersion: 1 });
    const undo = await restoreWidget(g, 'todo', saved);
    expect(undo.ok).toBe(true);
    expect(tree(dir, env, 'HEAD', 'widgets/todo')).toBe(tree(dir, env, saved, 'widgets/todo'));
    expect(git(dir, env, 'merge-base', '--is-ancestor', head0, 'HEAD')).toBe('');
  });

  it('a version equal to the current folder makes no commit', async () => {
    const { dir, env, g } = setup();
    widget(dir, 'a', 'A', '1');
    const v1 = commitAll(dir, env, 'Add a');
    write(dir, 'board.json', '{}');
    commitAll(dir, env, 'Board');
    const before = git(dir, env, 'rev-parse', 'HEAD');
    const result = await restoreWidget(g, 'a', v1);
    expect(result).toMatchObject({ ok: true, commit: before });
    expect(result.message).toBe(`A already matches ${v1.slice(0, 7)}; nothing to restore.`);
    // A sentence for the person, with its code.
    expect(result.messageSaid).toEqual({ code: 'restore.widget.matches', values: { title: 'A', sha: v1.slice(0, 7) } });
    expect(git(dir, env, 'rev-parse', 'HEAD')).toBe(before);
  });

  it('brings a removed widget back from the last commit that had it, with its tile in the first free spot', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', JSON.stringify({ version: 1, title: 'B', pinned: [{ widget: 'a', x: 0, y: 0, w: 6, h: 2 }, { widget: 'gone', x: 6, y: 0, w: 6, h: 2 }] }));
    write(dir, 'widgets/a/widget.json', manifest('A'));
    write(dir, 'widgets/gone/widget.json', manifest('Gone', 1, { w: 6, h: 2 }));
    write(dir, 'widgets/gone/index.html', 'first');
    commitAll(dir, env, 'Two widgets');
    write(dir, 'widgets/gone/index.html', 'last');
    const last = commitAll(dir, env, 'Change gone');
    fs.rmSync(path.join(dir, 'widgets/gone'), { recursive: true });
    write(dir, 'board.json', JSON.stringify({ version: 1, title: 'B', pinned: [{ widget: 'a', x: 0, y: 0, w: 6, h: 2 }] }));
    const removal = commitAll(dir, env, 'Remove gone');
    write(dir, 'board.json', JSON.stringify({ version: 1, title: 'B', pinned: [{ widget: 'a', x: 0, y: 0, w: 6, h: 2 }, { widget: 'b', x: 6, y: 0, w: 6, h: 1 }] }));
    commitAll(dir, env, 'Place b');

    const r = await report(g);
    expect(r.removedWidgets.gone?.removed).toBe(removal);
    // "Bring back" sends the commit that removed it.
    const result = await restoreWidget(g, 'gone', removal);
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(new RegExp(`^Restore Gone from .+ \\(${last.slice(0, 7)}\\)$`));
    // The answer is the commit's message, as git has it: it has no code.
    expect(result.messageSaid).toBeUndefined();
    expect(tree(dir, env, 'HEAD', 'widgets/gone')).toBe(tree(dir, env, last, 'widgets/gone'));
    const board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) as { title: string; pinned: unknown[] };
    expect(board.title).toBe('B');
    expect(board.pinned).toEqual([
      { widget: 'a', x: 0, y: 0, w: 6, h: 2 },
      { widget: 'b', x: 6, y: 0, w: 6, h: 1 },
      { widget: 'gone', x: 6, y: 1, w: 6, h: 2 },
    ]);
    expect(git(dir, env, 'diff', '--name-only', 'HEAD~1', 'HEAD').split('\n').sort()).toEqual(['board.json', 'widgets/gone/index.html', 'widgets/gone/widget.json']);
    const after = await report(g);
    expect(after.removedWidgets).toEqual({});
    expect(after.widgets.gone?.[0]?.sha).toBe(result.commit);
  });

  it('a removed widget comes back without a tile when board.json is not a board to add to, and says so with its code', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', JSON.stringify({ pinned: [{ widget: 'x', x: 0, y: 0, w: 4, h: 3 }] }));
    widget(dir, 'x', 'X', '1');
    const had = commitAll(dir, env, 'Add x');
    fs.rmSync(path.join(dir, 'widgets/x'), { recursive: true });
    write(dir, 'board.json', '[]');
    const removal = commitAll(dir, env, 'Remove x');
    const result = await restoreWidget(g, 'x', removal);
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(new RegExp(`^Restore X from (.+) \\(${had.slice(0, 7)}\\)\\. Its tile could not be placed: board.json is not a board to add to\\.$`));
    const when = /^Restore X from (.+) \(/.exec(result.message)![1];
    expect(result.messageSaid).toEqual({ code: 'restore.widget.unplaced', values: { title: 'X', when, sha: had.slice(0, 7) } });
    expect(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).toBe('[]');
    expect(git(dir, env, 'log', '-1', '--format=%s')).toMatch(/^Restore X from .+\)$/);
  });

  it('a removed widget whose tile is still pinned gets no second one', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', JSON.stringify({ pinned: [{ widget: 'x', x: 0, y: 0, w: 4, h: 3 }] }));
    widget(dir, 'x', 'X', '1');
    commitAll(dir, env, 'Add x');
    fs.rmSync(path.join(dir, 'widgets/x'), { recursive: true });
    const removal = commitAll(dir, env, 'Remove the folder only');
    const result = await restoreWidget(g, 'x', removal);
    expect(result.ok).toBe(true);
    expect(git(dir, env, 'diff', '--name-only', 'HEAD~1', 'HEAD').split('\n')).toEqual(['widgets/x/index.html', 'widgets/x/widget.json']);
  });

  it('restores a version from before a rename into the folder of its new name', async () => {
    const { dir, env, g } = setup();
    widget(dir, 'todo', 'Todo', 'old content');
    const before = commitAll(dir, env, 'Add todo');
    git(dir, env, 'mv', 'widgets/todo', 'widgets/tasks');
    write(dir, 'widgets/tasks/index.html', 'new content');
    commitAll(dir, env, 'Rename and change');
    const result = await restoreWidget(g, 'tasks', before);
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'widgets/tasks/index.html'), 'utf8')).toBe('old content');
    expect(fs.existsSync(path.join(dir, 'widgets/todo'))).toBe(false);
    expect(tree(dir, env, 'HEAD', 'widgets/tasks')).toBe(tree(dir, env, before, 'widgets/todo'));
  });

  it('refuses a name that is not a widget name, a commit of another widget, and an unknown commit, and changes nothing', async () => {
    const { dir, env, g } = setup();
    widget(dir, 'a', 'A', '1');
    widget(dir, 'b', 'B', '1');
    commitAll(dir, env, 'Both');
    write(dir, 'widgets/b/index.html', '2');
    const onlyB = commitAll(dir, env, 'Only b');
    write(dir, 'widgets/a/index.html', 'uncommitted');
    const head = git(dir, env, 'rev-parse', 'HEAD');

    for (const name of ['../a', 'A', '', 'a/../../x', '-a', 'a b', 'a\nb']) {
      const r = await restoreWidget(g, name, onlyB);
      expect(r.ok, name).toBe(false);
      expect(r.message).toMatch(/is not a widget name/);
      expect(r.messageSaid).toEqual({ code: 'restore.widget.not_a_name', values: { name } });
    }
    const other = await restoreWidget(g, 'a', onlyB);
    expect(other).toEqual({
      ok: false,
      message: `commit ${onlyB.slice(0, 7)} did not change widgets/a/`,
      messageSaid: { code: 'restore.widget.not_changed', values: { sha: onlyB.slice(0, 7), name: 'a' } },
    });
    const unknown = await restoreWidget(g, 'a', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
    expect(unknown.message).toMatch(/does not exist/);
    expect(unknown.messageSaid).toEqual({ code: 'restore.no_commit', values: { sha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' } });
    expect((await restoreWidget(g, 'a', '--all')).ok).toBe(false);
    expect((await restoreWidget(g, 'zzz', onlyB)).message).toMatch(/did not change widgets\/zzz\//);
    // Nothing was saved or committed by a refusal.
    expect(git(dir, env, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(dir, env, 'status', '--porcelain')).toBe('M widgets/a/index.html');
  });
});

describe('the tile of a widget brought back', () => {
  it('goes to the first free spot at its size, between 2 and 12 columns wide', () => {
    const board = JSON.stringify({ version: 1, pinned: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3 }, { widget: 'b', x: 8, y: 0, w: 4, h: 3 }] });
    expect(JSON.parse(withTile(board, 'c', { w: 4, h: 2 }) as string).pinned.at(-1)).toEqual({ widget: 'c', x: 4, y: 0, w: 4, h: 2 });
    expect(JSON.parse(withTile(board, 'c', { w: 6, h: 2 }) as string).pinned.at(-1)).toEqual({ widget: 'c', x: 0, y: 3, w: 6, h: 2 });
    expect(JSON.parse(withTile(board, 'c', { w: 20, h: 1 }) as string).pinned.at(-1)).toEqual({ widget: 'c', x: 0, y: 3, w: 12, h: 1 });
    expect(JSON.parse(withTile('{}', 'c', null) as string).pinned).toEqual([{ widget: 'c', x: 0, y: 0, w: 4, h: 3 }]);
    expect(withTile(board, 'a', null)).toBe('pinned');
    expect(withTile('not json', 'c', null)).toBeNull();
    expect(withTile('{"pinned":3}', 'c', null)).toBeNull();
  });
});

describe('bin/board history <widget>', () => {
  /** The short shas bin/board prints, in its order. */
  const printed = (out: string) => [...out.matchAll(/^[* ] \d{4}-\d\d-\d\d \d\d:\d\d \S+ {2}([0-9a-f]{7}) {2}/gm)].map((m) => m[1]);

  it('prints what the board page shows: the same commits as the runner reports, the current one marked, renames followed', async () => {
    const { dir, env, g } = setup();
    write(dir, 'bin/board', fs.readFileSync(path.join(TEMPLATE_DIR, 'bin/board'), 'utf8'), 0o755);
    write(dir, 'board.json', '{"version":1,"pinned":[]}');
    widget(dir, 'todo', 'Todo', 'T1', 1);
    widget(dir, 'weather', 'Weather', 'W1');
    commitAll(dir, env, 'Add todo and weather');
    widget(dir, 'todo', 'Todo', 'T2', 2);
    write(dir, 'widgets/weather/index.html', 'W2');
    commitAll(dir, env, 'Change both');
    git(dir, env, 'mv', 'widgets/todo', 'widgets/tasks');
    commitAll(dir, env, 'Rename todo to tasks');
    fs.rmSync(path.join(dir, 'widgets/weather'), { recursive: true });
    const removal = commitAll(dir, env, 'Remove the weather');
    const r = await report(g);

    const tasks = await runBoard(dir, ['history', 'tasks'], env);
    expect(tasks.status, tasks.stderr).toBe(0);
    expect(printed(tasks.stdout)).toEqual(shas(r.widgets.tasks).map((s) => s.slice(0, 7)));
    expect(tasks.stdout).toContain('History of "Todo" (widgets/tasks/), newest first; its data version now is 2:');
    expect(tasks.stdout).toMatch(/^\* .+ Rename todo to tasks \(Test\) {2}\[current\]$/m);
    expect(tasks.stdout).toMatch(/Add todo and weather \(Test\) {2}\[as widgets\/todo\/, data version 1\]$/m);
    expect(tasks.stdout).toContain('git restore --source=<commit>^ --staged --worktree -- widgets/tasks');

    const weather = await runBoard(dir, ['history', 'weather'], env);
    expect(weather.status).toBe(0);
    expect(printed(weather.stdout)).toEqual(shas(r.widgets.weather).map((s) => s.slice(0, 7)));
    expect(weather.stdout).toContain(`"Weather" (widgets/weather/) was removed in ${removal.slice(0, 7)}.`);
    expect(weather.stdout).toContain('Removed widgets');

    expect((await runBoard(dir, ['history', 'clock'], env)).stdout).toContain('Widget "clock" has no saved versions yet');
    for (const bad of ['../todo', 'Todo', '-x']) expect((await runBoard(dir, ['history', bad], env)).status, bad).toBe(2);
    expect((await runBoard(dir, ['history'], env)).status).toBe(2);
    expect((await runBoard(dir, ['history', 'tasks', 'more'], env)).status).toBe(2);
  });

  it('says so in a folder that has no history', async () => {
    const dir = tmpDir();
    write(dir, 'bin/board', fs.readFileSync(path.join(TEMPLATE_DIR, 'bin/board'), 'utf8'), 0o755);
    const env = gitEnv(tmpDir('home-'));
    const r = await runBoard(dir, ['history', 'todo'], env);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('not a git repository');
    initRepo(dir, env);
    const empty = await runBoard(dir, ['history', 'todo'], env);
    expect(empty.status, empty.stderr).toBe(0);
    expect(empty.stdout).toContain('This folder has no commits yet');
  });
});
