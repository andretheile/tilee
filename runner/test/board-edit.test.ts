// Editing the board from the page: the board-edit trigger end to end (mock hub, runner, fake CLIs,
// real git), what happens when it meets a builder or an assistant run, and the pieces of
// runner/src/board-edit.ts on their own.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BoardEditor, EDIT_MESSAGE, NO_RUNS, formatJson, mergePinned, parseEdit, type EditTimings, type PinnedTile } from '../src/board-edit.ts';
import { Git } from '../src/git.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, until, write } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const FAST_EDITS: EditTimings = { joinMs: 500, joinMaxMs: 5000, seenMs: 1500 };

/** board.json of the test workspace: extra fields the edit must keep, in this order. */
const BOARD = {
  version: 1,
  title: 'Ann',
  pinned: [
    { widget: 'notes', x: 0, y: 0, w: 4, h: 3 },
    { widget: 'todo', x: 4, y: 0, w: 4, h: 3 },
  ],
  custom: { kept: true },
};

async function setup(edit: Partial<EditTimings> = {}) {
  const hub = new MockHub({ routineTickMs: 0 });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  for (const name of ['todo', 'clock']) {
    write(ws.dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name }));
    write(ws.dir, `widgets/${name}/index.html`, `<p>${name}</p>`);
  }
  write(ws.dir, 'board.json', JSON.stringify(BOARD, null, 2));
  const base = commitAll(ws.dir, ws.env, 'Add todo and clock');
  signIn(ws.home, 'claude');
  const log = memoryLogger();
  const { runner } = await startAgentRunner(ws, hub, token, cleanups, { log, timings: { edit: { ...FAST_EDITS, ...edit } } });
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history?.head === base && user.snapshots.draft, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie, token, base };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function edit(s: Setup, route: '/api/layout' | '/api/theme', body: unknown) {
  const res = await call(s.hub, s.cookie, 'PUT', route, body);
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === res.json.trigger), 10_000, 'the board-edit answer');
}
const layout = (s: Setup, pinned: PinnedTile[]) => edit(s, '/api/layout', { pinned });
const theme = (s: Setup, value: Record<string, unknown>) => edit(s, '/api/theme', value);

const tile = (widget: string, x: number, y: number, w = 4, h = 3): PinnedTile => ({ widget, x, y, w, h });
const read = (s: Setup, rel: string) => fs.readFileSync(path.join(s.ws.dir, rel), 'utf8');
const board = (s: Setup) => JSON.parse(read(s, 'board.json'));
const subjects = (s: Setup) => git(s.ws.dir, s.ws.env, 'log', '--format=%s', `${s.base}..HEAD`).split('\n').filter(Boolean);
const draftPinned = (s: Setup) => JSON.parse(s.user.snapshots.draft!.files['board.json']!).pinned;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(s: Setup, text: string, conversation: 'assistant' | 'builder'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt && run, 20_000, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;
const stateFile = (s: Setup, name: string) => path.join(s.ws.home, '.fake-agents', name);
const marked = (s: Setup, name: string) => s.hub.waitFor(() => fs.existsSync(stateFile(s, name)), 15_000, `mark ${name}`);
const release = (s: Setup, name: string) => fs.writeFileSync(stateFile(s, name), 'go');

describe('board-edit', () => {
  it('writes pinned into board.json and keeps every other field, uploads the draft at once, and commits board.json alone', async () => {
    const s = await setup();
    write(s.ws.dir, 'widgets/notes/index.html', '<p>the builder is in the middle of something</p>'); // uncommitted
    const pinned = [tile('todo', 0, 0, 6, 4), tile('notes', 6, 0, 6, 4)];
    const answer = await layout(s, pinned);
    expect(answer).toMatchObject({ ok: true, message: '' });
    expect(answer.trigger).toEqual({ id: answer.trigger.id, type: 'board-edit', layout: { pinned } });
    // The hub has it as soon as the trigger is answered.
    expect(draftPinned(s)).toEqual(pinned);
    // Every other field, in its place; the template's format.
    expect(read(s, 'board.json')).toBe(
      '{\n  "version": 1,\n  "title": "Ann",\n' +
        '  "pinned": [\n    { "widget": "todo", "x": 0, "y": 0, "w": 6, "h": 4 },\n    { "widget": "notes", "x": 6, "y": 0, "w": 6, "h": 4 }\n  ],\n' +
        '  "custom": { "kept": true }\n}\n',
    );
    expect(subjects(s)).toEqual([]);

    await until(() => subjects(s).length === 1, 5000, 'the commit');
    expect(subjects(s)).toEqual([EDIT_MESSAGE.layout]);
    expect(EDIT_MESSAGE.layout).toBe('Rearrange the board');
    expect(git(s.ws.dir, s.ws.env, 'show', '--name-only', '--format=', 'HEAD')).toBe('board.json');
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('M widgets/notes/index.html');
    const head = git(s.ws.dir, s.ws.env, 'rev-parse', 'HEAD');
    await s.hub.waitFor(() => s.user.history?.head === head && s.user.snapshots.published?.commit === head, 5000, 'history and published snapshot');
    expect(JSON.parse(s.user.snapshots.published!.files['board.json']!).pinned).toEqual(pinned);
    expect(s.log.events.find((e) => e.event === 'edit.committed')?.fields).toMatchObject({ kind: 'layout', message: 'Rearrange the board' });
  });

  it('replaces theme.json, and joins edits of one kind within the window into one commit, apart from the other kind', async () => {
    // A window far longer than the time between two edits, which on a busy machine is more than the 150 ms waited here.
    const s = await setup({ joinMs: 3000 });
    expect((await layout(s, [tile('notes', 0, 0), tile('todo', 4, 0)])).ok).toBe(true); // as it is: nothing to do
    await layout(s, [tile('notes', 0, 0), tile('todo', 0, 3)]);
    await sleep(150);
    await layout(s, [tile('notes', 0, 0), tile('todo', 0, 6)]);
    const look = { version: 1, mode: 'dark', style: 'neon', accent: '#ff3d81', fontSize: 'large', background: { kind: 'gradient', preset: 'aurora', dim: 0.2, blur: 0 }, tileOpacity: 0.85 };
    await theme(s, look);
    await sleep(150);
    await theme(s, { ...look, mode: 'light' });
    expect(read(s, 'theme.json')).toBe(
      '{\n  "version": 1,\n  "mode": "light",\n  "style": "neon",\n  "accent": "#ff3d81",\n  "fontSize": "large",\n' +
        '  "background": { "kind": "gradient", "preset": "aurora", "dim": 0.2, "blur": 0 },\n  "tileOpacity": 0.85\n}\n',
    );
    await until(() => subjects(s).length === 2, 10_000, 'two commits');
    expect([...subjects(s)].sort()).toEqual(['Change the look of the board', 'Rearrange the board']);
    for (const [message, file] of [['Rearrange the board', 'board.json'], ['Change the look of the board', 'theme.json']]) {
      const sha = git(s.ws.dir, s.ws.env, 'log', '--format=%H', `--grep=^${message}$`, '-1');
      expect(git(s.ws.dir, s.ws.env, 'show', '--name-only', '--format=', sha)).toBe(file);
    }
    expect(JSON.parse(git(s.ws.dir, s.ws.env, 'show', 'HEAD:board.json')).pinned).toEqual([tile('notes', 0, 0), tile('todo', 0, 6)]);

    // The commits closed both windows: an edit now makes a commit of its own.
    await layout(s, [tile('notes', 0, 0), tile('todo', 4, 0)]);
    await until(() => subjects(s).length === 3, 10_000, 'a third commit');
    expect(subjects(s)[0]).toBe('Rearrange the board');
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('');
  });

  it('refuses an edit when board.json is not valid JSON, and the hub refuses invalid edits and other callers', async () => {
    const s = await setup();
    write(s.ws.dir, 'board.json', '{ "version": 1, "pinned": [ ');
    const answer = await layout(s, [tile('notes', 0, 0)]);
    expect(answer.ok).toBe(false);
    expect(answer.message).toContain('board.json is not valid JSON right now');
    expect(read(s, 'board.json')).toBe('{ "version": 1, "pinned": [ ');

    const bad = async (route: string, body: unknown) => (await call(s.hub, s.cookie, 'PUT', route, body)).json.error.code;
    expect(await bad('/api/layout', { pinned: [tile('notes', 0, 0), tile('todo', 2, 1)] })).toBe('invalid_layout');
    expect(await bad('/api/layout', { pinned: [tile('nothere', 0, 0)] })).toBe('invalid_layout');
    expect(await bad('/api/layout', { pinned: [tile('notes', 10, 0)] })).toBe('invalid_layout');
    expect(await bad('/api/theme', { mode: 'dark', style: 'glitter' })).toBe('invalid_theme');
    expect(await bad('/api/theme', { background: { kind: 'gradient', preset: 'aurora', dim: 0.9 } })).toBe('invalid_theme');
    expect(await bad('/api/theme', { tileOpacity: 0.5 })).toBe('invalid_theme');
    const asToken = await fetch(`${s.hub.url}/api/layout`, { method: 'PUT', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ pinned: [] }) });
    expect(asToken.status).toBe(403);
    const { run, token: runToken } = s.hub.issueRunToken('ann');
    const asRun = await fetch(`${s.hub.url}/api/theme`, { method: 'PUT', headers: { authorization: `Bearer ${runToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'dark' }) });
    expect(asRun.status).toBe(403);
    s.hub.endTestRun('ann', run);
    const offline = s.hub.createSession('bob');
    expect((await call(s.hub, offline, 'PUT', '/api/theme', { mode: 'dark' })).json.error.code).toBe('workspace_offline');

    // The runner checks the trigger itself too.
    const direct = (body: Record<string, unknown>) => s.hub.sendTrigger('ann', { type: 'board-edit', ...body }).outcome;
    expect(await direct({})).toMatchObject({ ok: false, message: 'board-edit needs exactly one of "layout", "page" or "theme"' });
    expect(await direct({ layout: { pinned: [] }, theme: {} })).toMatchObject({ ok: false });
    expect(await direct({ layout: { pinned: [tile('notes', 0, 0), tile('todo', 3, 2)] } })).toMatchObject({ ok: false, message: 'pinned[1]: "todo" overlaps "notes"' });
    expect(await direct({ theme: { version: 2 } })).toMatchObject({ ok: false, message: '"theme.version" must be 1' });
    expect(subjects(s)).toEqual([]);
  });

  it('commits a waiting edit before a restore, and when the runner stops', async () => {
    const s = await setup({ joinMs: 30_000 });
    await layout(s, [tile('todo', 0, 0), tile('notes', 4, 0)]);
    const restore = await call(s.hub, s.cookie, 'POST', '/api/history/restore', { sha: s.base });
    expect(restore.status).toBe(202);
    const outcome = await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === restore.json.trigger), 10_000, 'restore');
    expect(outcome.ok).toBe(true);
    expect(subjects(s)).toEqual([expect.stringMatching(/^Restore the board from /), 'Rearrange the board']);
    expect(board(s).pinned).toEqual(BOARD.pinned);

    await theme(s, { version: 1, mode: 'dark' });
    expect(subjects(s)).toHaveLength(2);
    await s.runner.stop();
    expect(subjects(s)[0]).toBe('Change the look of the board');
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('');
  });
});

describe('board-edit meets a builder run', () => {
  it('applies the edit at once and leaves the commit to the builder run that is going', async () => {
    const s = await setup();
    const build = await send(s, 'Add a clock\n[fake:edit widgets/clock/index.html] [fake:mark b-running] [fake:wait-for b-go]', 'builder');
    await marked(s, 'b-running');
    const answer = await layout(s, [tile('notes', 0, 0), tile('todo', 0, 3)]);
    expect(answer).toMatchObject({ ok: true, message: 'The builder run that is going commits it when it ends.' });
    expect(draftPinned(s)).toEqual([tile('notes', 0, 0), tile('todo', 0, 3)]);
    await sleep(900); // longer than the join window
    expect(subjects(s)).toEqual([]);
    release(s, 'b-go');
    await ended(s, build);
    expect(subjects(s)).toEqual(['Add a clock']);
    expect(JSON.parse(git(s.ws.dir, s.ws.env, 'show', 'HEAD:board.json')).pinned).toEqual([tile('notes', 0, 0), tile('todo', 0, 3)]);
    expect(endOf(s, build).commit).toBe(git(s.ws.dir, s.ws.env, 'rev-parse', 'HEAD'));
    await sleep(900);
    expect(subjects(s)).toEqual(['Add a clock']); // nothing left for a commit of its own
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('');
  });

  it('keeps a tile the builder pinned a moment before the edit, below the user\'s tiles, and removes it once the page has shown it', async () => {
    const s = await setup();
    const build = await send(s, 'Add a clock\n[fake:pin clock 8 0 4 3] [fake:mark b-pinned] [fake:wait-for b-go]', 'builder');
    await marked(s, 'b-pinned');
    // Arranged on a page that has not had the clock yet: todo goes where the builder put the clock.
    const first = await layout(s, [tile('notes', 0, 0), tile('todo', 8, 0)]);
    expect(first).toMatchObject({ ok: true, message: expect.stringContaining('Kept "clock", which the builder pinned a moment ago.') });
    expect(board(s).pinned).toEqual([tile('notes', 0, 0), tile('todo', 8, 0), tile('clock', 8, 3)]);
    expect(board(s).title).toBe('Ann');
    expect(s.log.events.find((e) => e.event === 'edit.applied')?.fields).toMatchObject({ kept: 'clock' });

    // Once the page has shown it, leaving it out takes it off the board.
    await s.hub.waitFor(() => draftPinned(s).some((t: PinnedTile) => t.widget === 'clock'), 5000, 'the clock in the draft');
    await sleep(FAST_EDITS.seenMs + 200);
    const second = await layout(s, [tile('notes', 0, 0), tile('todo', 8, 0)]);
    expect(second.message).not.toContain('Kept');
    expect(board(s).pinned).toEqual([tile('notes', 0, 0), tile('todo', 8, 0)]);
    release(s, 'b-go');
    await ended(s, build);
    expect(subjects(s)).toEqual(['Add a clock']);
  });

  it('a builder that reads board.json fresh after the edit keeps the user\'s arrangement', async () => {
    const s = await setup();
    const build = await send(s, 'Add a clock [fake:mark b-running] [fake:wait-for b-go] [fake:pin-later clock 0 3 4 3]', 'builder');
    await marked(s, 'b-running');
    await layout(s, [tile('notes', 8, 0), tile('todo', 4, 0)]);
    release(s, 'b-go');
    await ended(s, build);
    expect(JSON.parse(git(s.ws.dir, s.ws.env, 'show', 'HEAD:board.json')).pinned).toEqual([tile('notes', 8, 0), tile('todo', 4, 0), tile('clock', 0, 3)]);
    expect(subjects(s)).toHaveLength(1);
  });

  it('leaves out a tile whose widget the builder deleted meanwhile', async () => {
    const s = await setup();
    fs.rmSync(path.join(s.ws.dir, 'widgets/clock'), { recursive: true }); // the hub's draft still has it for a moment
    const answer = await layout(s, [tile('notes', 0, 0), tile('clock', 4, 0)]);
    expect(answer).toMatchObject({ ok: true, message: 'Left out "clock": no longer in the workspace.' });
    expect(board(s).pinned).toEqual([tile('notes', 0, 0)]);
  });
});

describe('board-edit meets an assistant run', () => {
  it('is not put back by the check after the run, which still puts back what the assistant changed; the commit follows the run', async () => {
    const s = await setup();
    const ask = await send(s, 'What now? [fake:shell-edit widgets/notes/widget.json] [fake:mark a-edited] [fake:wait-for a-go]', 'assistant');
    await marked(s, 'a-edited');
    await layout(s, [tile('todo', 0, 0), tile('notes', 4, 0)]);
    await theme(s, { version: 1, mode: 'dark', style: 'paper' });
    await sleep(900);
    expect(subjects(s)).toEqual([]); // the commit waits for the run
    release(s, 'a-go');
    await ended(s, ask);
    expect(endOf(s, ask).reverted).toEqual(['widgets/notes/widget.json']);
    expect(board(s).pinned).toEqual([tile('todo', 0, 0), tile('notes', 4, 0)]);
    expect(JSON.parse(read(s, 'theme.json'))).toEqual({ version: 1, mode: 'dark', style: 'paper' });
    await until(() => subjects(s).length === 2, 5000, 'the two commits after the run');
    expect([...subjects(s)].sort()).toEqual(['Change the look of the board', 'Rearrange the board']);
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('');
  });

  it('puts back an assistant\'s write to board.json after the edit, to the user\'s version', async () => {
    const s = await setup();
    const ask = await send(s, 'Hm [fake:mark a-running] [fake:wait-for a-go] [fake:shell-edit-later board.json]', 'assistant');
    await marked(s, 'a-running');
    await layout(s, [tile('todo', 0, 0), tile('notes', 4, 0)]);
    const users = read(s, 'board.json');
    release(s, 'a-go');
    await ended(s, ask);
    expect(endOf(s, ask).reverted).toEqual(['board.json']);
    expect(read(s, 'board.json')).toBe(users);
  });
});

describe('formatJson', () => {
  it('writes the template\'s board.json and theme.json exactly as they are', () => {
    for (const rel of ['board.json', 'theme.json']) {
      const text = fs.readFileSync(path.join(TEMPLATE_DIR, rel), 'utf8');
      expect(formatJson(JSON.parse(text))).toBe(text);
    }
  });

  it('is stable: the same content gives the same text', () => {
    const value = { a: [1, 2], b: [], c: {}, d: { e: { f: 1 } }, g: [{ h: [1] }] };
    expect(formatJson(value)).toBe('{\n  "a": [1, 2],\n  "b": [],\n  "c": {},\n  "d": {\n    "e": { "f": 1 }\n  },\n  "g": [\n    {\n      "h": [1]\n    }\n  ]\n}\n');
    expect(formatJson(JSON.parse(formatJson(value)))).toBe(formatJson(value));
  });
});

describe('parseEdit and mergePinned', () => {
  it('check the trigger', () => {
    expect(parseEdit({ layout: { pinned: [tile('a', 0, 0), tile('@alex/shopping', 4, 0)] } })).toEqual({ kind: 'layout', pinned: [tile('a', 0, 0), tile('@alex/shopping', 4, 0)] });
    expect(parseEdit({ layout: { pinned: [{ ...tile('a', 0, 0), extra: 1 }] } })).toEqual({ kind: 'layout', pinned: [tile('a', 0, 0)] });
    const errors = [
      { layout: { pinned: [tile('A', 0, 0)] } },
      { layout: { pinned: [tile('a', 0, 0), tile('a', 4, 0)] } },
      { layout: { pinned: [{ widget: 'a', x: 0.5, y: 0, w: 1, h: 1 }] } },
      { layout: { pinned: [tile('a', -1, 0)] } },
      { layout: {} },
      { theme: [] },
      { theme: { note: 'x'.repeat(20_000) } },
    ];
    for (const e of errors) expect(parseEdit(e), JSON.stringify(e).slice(0, 80)).toHaveProperty('error');
  });

  it("keep the phone's order on a tile, a folder and a tile in a folder; refuse one that is not a whole number from 0 to 200, and one on the page", () => {
    const pinned = [{ ...tile('a', 0, 0), phone: 1 }, { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, phone: 0, subTiles: [{ ...tile('b', 0, 0), phone: 200 }] }];
    expect(parseEdit({ layout: { pinned } })).toEqual({ kind: 'layout', pinned });
    expect(parseEdit({ layout: { pinned: [{ ...tile('a', 0, 0), phone: 201 }] } })).toEqual({ error: 'pinned[0] (a): "phone" must be a whole number from 0 to 200' });
    expect(parseEdit({ layout: { pinned: [{ ...pinned[1], phone: -1 }] } })).toEqual({ error: 'pinned[0] (f): "phone" must be a whole number from 0 to 200' });
    expect(parseEdit({ page: { pinned: [{ ...tile('a', 0, 0), phone: 0 }] } })).toEqual({ error: 'page.pinned[0] (a): a tile of the page has no "phone"' });
  });

  it('keep a tile\'s collapse on the board and in a folder; refuse one that is not true or false, and one on the page', () => {
    const pinned = [{ ...tile('a', 0, 0), collapsed: true }, { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, subTiles: [{ ...tile('b', 0, 0), phone: 0, collapsed: false }] }];
    expect(parseEdit({ layout: { pinned } })).toEqual({ kind: 'layout', pinned });
    expect(parseEdit({ layout: { pinned: [{ ...tile('a', 0, 0), collapsed: 'yes' }] } })).toEqual({ error: 'pinned[0] (a): "collapsed" must be true or false' });
    expect(parseEdit({ layout: { pinned: [{ ...pinned[1], subTiles: [{ ...tile('b', 0, 0), collapsed: 1 }] }] } })).toEqual({ error: 'pinned[0].subTiles[0] (b): "collapsed" must be true or false' });
    expect(parseEdit({ page: { pinned: [{ ...tile('a', 0, 0), collapsed: false }] } })).toEqual({ error: 'page.pinned[0] (a): a tile of the page has no "collapsed"' });
  });

  it('keep the page\'s tiles, the file\'s unseen ones moved down, and nothing the page left out', () => {
    const fromFile = [tile('a', 0, 0), tile('b', 4, 0), tile('new', 0, 3), { widget: 'odd', x: 'x' }, 'junk'];
    const unseen = (w: string) => w === 'new' || w === 'odd';
    const merged = mergePinned(fromFile, [tile('a', 0, 3, 4, 2), tile('gone', 8, 0)], unseen, (w) => w !== 'gone');
    expect(merged).toEqual({ pinned: [tile('a', 0, 3, 4, 2), tile('new', 0, 5), { widget: 'odd', x: 'x' }], kept: ['new', 'odd'], dropped: ['gone'] });
  });
});

describe('BoardEditor on its own', () => {
  it('commits at the latest joinMaxMs after the first edit, also while edits keep coming', async () => {
    const dir = tmpDir('edit-');
    const env = gitEnv(tmpDir('home-'));
    initRepo(dir, env);
    write(dir, 'board.json', JSON.stringify({ version: 1, pinned: [] }));
    write(dir, 'widgets/a/widget.json', '{"title":"a"}');
    commitAll(dir, env, 'Initial board');
    const g = new Git(dir, env);
    let lock: Promise<unknown> = Promise.resolve();
    const editor = new BoardEditor({
      dir, git: g, log: memoryLogger(), runs: NO_RUNS, uploadDraft: async () => {}, afterCommit: () => {},
      withGitLock: <T>(fn: () => Promise<T>) => {
        const run = lock.then(fn, fn);
        lock = run.catch(() => {});
        return run;
      },
      // Edits come every 200 ms, far more often than joinMs, so only joinMaxMs can start a commit.
      timings: { joinMs: 10_000, joinMaxMs: 900, seenMs: 0 },
    });
    await editor.start();
    const count = () => git(dir, env, 'log', '--format=%s').split('\n').filter((l) => l === 'Rearrange the board').length;
    const started = Date.now();
    let i = 0;
    while (count() < 2) {
      expect((await editor.apply({ layout: { pinned: [tile('a', 0, i++)] } })).ok).toBe(true);
      await sleep(200);
    }
    // Each of the two commits came at least joinMaxMs after the first edit it holds.
    expect(Date.now() - started).toBeGreaterThanOrEqual(2 * 900);
    await editor.stop();
    expect(git(dir, env, 'status', '--porcelain')).toBe('');
    expect(JSON.parse(git(dir, env, 'show', 'HEAD:board.json')).pinned).toEqual([tile('a', 0, i - 1)]);
  });
});
