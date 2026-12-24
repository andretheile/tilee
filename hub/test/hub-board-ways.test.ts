// Every way a board goes to and from the hub, each through the one method that changes an account's
// mode; what the hand-over carries, its end, an upload on its way, bounds, and a tile just placed.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { boardCameToHub, seedHubBoard } from '../src/hub-board.ts';
import type { JudgedCopy } from '../src/library-check.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';
import { Browser, codeIn, createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
let mailWorld: MailWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
  await mailWorld?.close();
  mailWorld = null;
});
afterAll(removeTempDirs);

const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
type Handed = { id: string; files: Record<string, string>; left: Record<string, string>; fromOthers: string[] };

async function openSignUp(w: MailWorld, handle: string): Promise<Browser> {
  const address = `${handle}@example.org`;
  const browser = w.browser();
  expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address, language: 'en' })).status).toBe(202);
  const code = codeIn((await w.mailsTo(address)).at(-1));
  expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  expect((await browser.api('POST', '/api/signup', { handle, name: handle, password: PASSWORD, language: 'en' })).status).toBe(201);
  return browser;
}

async function handoverOf(w: MailWorld | World, token: string): Promise<Handed | null> {
  const res = await w.request('GET', '/api/workspace/handover', { headers: bearer(token) });
  return ((await res.json()) as { handover: Handed | null }).handover;
}

async function put(w: MailWorld | World, token: string, kind: 'draft' | 'published', files: Record<string, string>, id?: string) {
  const res = await w.request('PUT', `/api/workspace/snapshot/${kind}`, {
    headers: { ...bearer(token), 'content-type': 'application/json', ...(id ? { 'x-board-handover': id } : {}) },
    body: JSON.stringify({ commit: 'abc1234', files }),
  });
  return { status: res.status, body: (await res.json()) as { error?: { code: string } } };
}

/**
 * An account opened on the hub that connected a workspace of its own, which took the board over and
 * then committed one widget and left another, `wip`, uncommitted: its draft and its published view
 * differ. Returns the person's browser and the workspace's token.
 */
async function workspaceThatTookOver(w: MailWorld, handle: string): Promise<{ browser: Browser; token: string }> {
  const browser = await openSignUp(w, handle);
  const made = await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD });
  expect(made.status).toBe(201);
  const token = made.body.token as string;
  const handed = (await handoverOf(w, token))!;
  const published = { ...handed.files, 'widgets/notes/index.html': '<p>notes</p>', 'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }) };
  const draft = { ...published, 'widgets/wip/index.html': '<p>half built</p>', 'widgets/wip/widget.json': JSON.stringify({ version: 1, title: 'WIP' }) };
  expect((await put(w, token, 'draft', draft, handed.id)).status).toBe(200);
  expect((await put(w, token, 'published', published, handed.id)).status).toBe(200);
  const accounts = w.hub.context.server!.accounts;
  expect(accounts.boardHandover(idFor(handle))).toBeNull();
  expect(accounts.user(idFor(handle))?.workspaceMode).toBe('byo');
  return { browser, token };
}

/** What holds once the board is back on the hub: the draft is the published view, the history begins with it. */
async function cameBack(w: MailWorld, browser: Browser, handle: string): Promise<void> {
  const accounts = w.hub.context.server!.accounts;
  expect(accounts.user(idFor(handle))?.workspaceMode).toBe('hub');
  expect(accounts.boardHandover(idFor(handle))).toBeNull();
  expect(accounts.workspaceTokenInfo(idFor(handle)).hasToken).toBe(false);
  expect((await browser.api('GET', '/api/board?view=draft')).body.widgets.wip).toBeUndefined();
  expect((await browser.api('GET', '/api/board?view=draft')).body.widgets.notes).toBeDefined();
  const history = await browser.api('GET', '/api/history');
  expect(history.body.commits.map((c: { message: string }) => c.message)).toEqual(['The board as it was published by the workspace']);
}

async function signedInAgain(w: MailWorld, handle: string, password: string): Promise<Browser> {
  const browser = w.browser();
  expect((await browser.api('POST', '/api/session', { login: handle, password })).status).toBe(200);
  return browser;
}

async function hybrid(handle: string): Promise<{ browser: Browser; jobs: { id: string }[] }> {
  const sockDir = await tempDir('ways-sock');
  mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'hybrid', maxWorkspaces: 1, provisionerSocket: path.join(sockDir, 'hub.sock') } });
  const browser = await openSignUp(mailWorld, handle);
  mailWorld.clock.advance(10_000);
  expect((await browser.api('PUT', '/api/theme', THEME)).status).toBe(202);
  expect((await browser.api('POST', '/api/me/workspace/request-managed', {})).status).toBe(202);
  return { browser, jobs: [] };
}

describe('one way to change a mode', () => {
  it('nothing but AccountStore.#move writes users.workspace_mode', () => {
    const dir = path.join(import.meta.dirname, '..', 'src');
    const writers: string[] = [];
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      for (const m of text.matchAll(/UPDATE users SET workspace_mode/g)) writers.push(`${name}:${text.slice(0, m.index).split('\n').length}`);
    }
    const store = fs.readFileSync(path.join(dir, 'accounts.ts'), 'utf8');
    const move = store.slice(store.indexOf('  #move(id: string, to: UserWorkspaceMode)'), store.indexOf('\n  }\n', store.indexOf('  #move(id: string, to: UserWorkspaceMode)')));
    expect(writers.length).toBe(2);
    expect(writers.every((w) => w.startsWith('accounts.ts:'))).toBe(true);
    expect(move.match(/UPDATE users SET workspace_mode/g)).toHaveLength(2);
  });
});

describe('the ways from a workspace back to the hub, each awaiting boardCameToHub', () => {
  it('the person removes their token', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const { browser } = await workspaceThatTookOver(mailWorld, 'alice');
    expect((await browser.api('DELETE', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(200);
    await cameBack(mailWorld, browser, 'alice');
  });

  it('a new password set with a code mail ends the own token', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    await workspaceThatTookOver(mailWorld, 'alice');
    mailWorld.clock.advance(11 * 60_000);
    const reset = mailWorld.browser();
    expect((await reset.api('POST', '/api/codes', { purpose: 'reset', address: 'alice@example.org' })).status).toBe(202);
    const code = codeIn((await mailWorld.mailsTo('alice@example.org')).at(-1));
    expect((await reset.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    expect((await reset.api('POST', '/api/password-reset', { password: 'another long password 2' })).status).toBe(200);
    await cameBack(mailWorld, reset, 'alice');
  });

  it('a new password from the administrator\'s link ends it too', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    await workspaceThatTookOver(mailWorld, 'alice');
    const link = mailWorld.hub.context.server!.accounts.createPasswordReset(idFor('alice'));
    expect((await mailWorld.browser().api('POST', `/api/password-resets/${link}`, { password: 'another long password 2' })).status).toBe(200);
    await cameBack(mailWorld, await signedInAgain(mailWorld, 'alice', 'another long password 2'), 'alice');
  });

  it('a managed workspace whose making fails for good: back on the hub with its mark cleared, the board and its history as the hub held them', async () => {
    const { browser } = await hybrid('alice');
    const server = mailWorld!.hub.context.server!;
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('provisioned');
    expect(server.accounts.boardHandover(idFor('alice'))).toMatch(/^[0-9a-f]{40}$/);
    const jobs: { id: string }[] = [];
    server.provisioning!.connect('main', { send: (job) => jobs.push(job), close: () => {} });
    expect(server.provisioning!.report('main', jobs[0]!.id, { kind: 'done', ok: false, code: 'full', message: 'the machine is full', image: null })).toBe('ok');
    await server.hubBoards.serial(idFor('alice'), async () => {});
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('hub');
    expect(server.accounts.boardHandover(idFor('alice'))).toBeNull();
    expect((await browser.api('GET', '/api/board')).body.theme.accent).toBe('#2f9e44');
    expect((await browser.api('GET', '/api/history')).body.commits.map((c: { message: string }) => c.message)).toEqual(['Change the look of the board', 'Initial board']);
    expect((await browser.api('PUT', '/api/theme', { ...THEME, radius: 3 })).body.applied).toBe('hub');
  });

  it('a request whose create still waits after a day: the same', async () => {
    const { browser } = await hybrid('alice');
    const server = mailWorld!.hub.context.server!;
    mailWorld!.clock.advance(24 * 60 * 60_000 + 1000);
    server.provisioning!.tick();
    await server.hubBoards.serial(idFor('alice'), async () => {});
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('hub');
    expect(server.accounts.boardHandover(idFor('alice'))).toBeNull();
    expect((await browser.api('GET', '/api/history')).body.commits).toHaveLength(2);
  });

  it('`hub admin revoke-token` and a suspension change no mode, and leave the mark as it is', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(201);
    const accounts = mailWorld.hub.context.server!.accounts;
    const mark = accounts.boardHandover(idFor('alice'));
    expect(mark).toMatch(/^[0-9a-f]{40}$/);
    const quiet = { out: () => {}, err: () => {} };
    expect(runAdmin(['revoke-token', 'alice'], mailWorld.hub.config, quiet)).toBe(0);
    expect(accounts.user(idFor('alice'))?.workspaceMode).toBe('byo');
    expect(runAdmin(['suspend', 'alice'], mailWorld.hub.config, quiet)).toBe(0);
    expect(runAdmin(['unsuspend', 'alice'], mailWorld.hub.config, quiet)).toBe(0);
    expect(accounts.user(idFor('alice'))?.workspaceMode).toBe('byo');
    expect(accounts.boardHandover(idFor('alice'))).toBe(mark);
  });

  it('a board that comes back before its workspace took it over keeps the hub\'s board and history; a draft the workspace sent meanwhile goes', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('PUT', '/api/theme', THEME)).status).toBe(202);
    const token = (await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).body.token as string;
    const handed = (await handoverOf(mailWorld, token))!;
    // The workspace's folder (the hand-over and a widget of its own) went up as the draft; the published view is still the hub's.
    expect((await put(mailWorld, token, 'draft', { ...handed.files, 'widgets/wip/index.html': '<p>w</p>', 'widgets/wip/widget.json': JSON.stringify({ version: 1, title: 'W' }) }, handed.id)).status).toBe(200);
    expect(mailWorld.hub.context.server!.accounts.boardHandover(idFor('alice'))).toBe(handed.id);
    expect((await browser.api('DELETE', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(200);
    expect((await browser.api('GET', '/api/board?view=draft')).body.widgets.wip).toBeUndefined();
    expect((await browser.api('GET', '/api/history')).body.commits.map((c: { message: string }) => c.message)).toEqual(['Change the look of the board', 'Initial board']);
  });
});

describe('the ways from the hub to a workspace, each marking the board', () => {
  it('the person\'s first token; `GET /api/me/workspace` says that the hand-over waits', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('GET', '/api/me/workspace')).body.handover).toBe(false);
    expect((await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(201);
    expect(mailWorld.hub.context.server!.accounts.boardHandover(idFor('alice'))).toMatch(/^[0-9a-f]{40}$/);
    expect((await browser.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'byo', handover: true });
  });

  it('a request for a managed workspace', async () => {
    await hybrid('alice');
    expect(mailWorld!.hub.context.server!.accounts.boardHandover(idFor('alice'))).toMatch(/^[0-9a-f]{40}$/);
  });

  it('`hub admin workspace-token` makes a board on the hub managed and marks it; the workspace\'s template is refused until it takes the board', async () => {
    world = await createWorld();
    world.addUser('alice');
    world.hub.context.server!.accounts.moveWorkspace(idFor('alice'), 'hub');
    await seedHubBoard(world.hub.context, idFor('alice'), 'en');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    const out: string[] = [];
    expect(runAdmin(['workspace-token', 'alice'], world.hub.config, { out: (l) => out.push(l), err: () => {} })).toBe(0);
    const token = out[0]!;
    expect(world.hub.context.server!.accounts.user(idFor('alice'))?.workspaceMode).toBe('provisioned');
    const template = { 'board.json': JSON.stringify({ version: 1, title: 'My board', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, accent: '#4f7cff' }) };
    expect((await put(world, token, 'draft', template)).body.error?.code).toBe('handover_pending');
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.theme.accent).toBe('#2f9e44');
    expect((await handoverOf(world, token))!.files['theme.json']).toContain('#2f9e44');
  });

  it('a first board that cannot be made, for an invited person on a byo server, leaves the account and its session', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'invite', workspaceMode: 'byo' } });
    fs.mkdirSync(path.join(mailWorld.dataDir, 'users'), { recursive: true });
    fs.writeFileSync(path.join(mailWorld.dataDir, 'users', idFor('zoe')), 'in the way');
    const invitation = mailWorld.hub.context.server!.accounts.createInvite(null);
    const zoe = mailWorld.browser();
    expect((await zoe.api('POST', '/api/codes', { purpose: 'signup', invite: invitation, address: 'zoe@example.org' })).status).toBe(202);
    const code = codeIn((await mailWorld.mailsTo('zoe@example.org')).at(-1));
    expect((await zoe.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    expect((await zoe.api('POST', '/api/signup', { handle: 'zoe', name: 'Zoe', password: PASSWORD })).status).toBe(201);
    expect((await zoe.api('GET', '/api/me')).status).toBe(200);
  });
});

describe('what the hand-over carries', () => {
  it('the account\'s own embed and site tiles, and its own copy its builder extended, go as they are; a tile the hub took from the library is judged', async () => {
    world = await createWorld();
    world.addUser('mallory');
    world.addUser('alice');
    const accounts = world.hub.context.server!.accounts;
    accounts.moveWorkspace(idFor('alice'), 'byo');
    const files = {
      'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/budget/widget.json': JSON.stringify({ version: 1, title: 'Budget', kind: 'embed', embed: { url: 'https://notes.example.org/' }, size: { w: 12, h: 8 } }),
      'widgets/runs/index.html': '<p>my runs</p>',
      'widgets/runs/widget.json': JSON.stringify({ version: 1, title: 'Runs', from: { entry: 'le_AAAAAAAAAAAA', version: 1, by: 'Someone' }, queries: { all: { sql: 'select * from runs' } } }),
    };
    expect((await world.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
    accounts.revokeWorkspaceToken(idFor('alice'));
    await boardCameToHub(world.hub.context, idFor('alice'), accounts.moveWorkspace(idFor('alice'), 'hub'));
    // On the hub, a take from the library: someone else's, and judged.
    const copy: JudgedCopy = {
      project: null,
      projectName: null,
      files: [
        { path: 'index.html', content: '<p>tally</p>' },
        { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Tally' }) },
        { path: 'example.json', content: '{}' },
      ],
      manifest: null,
      example: {},
      title: 'Tally',
      description: '',
      contacts: [],
      wantsSecrets: [],
      hasScript: false,
      size: 10,
      shown: 'x'.repeat(64),
      problems: [],
    };
    const entry = world.hub.context.server!.library.offer(idFor('mallory'), 'tally', copy, '1', idFor('mallory'));
    expect((await world.api('POST', `/api/library/${entry.id}/take`, { as: 'alice', body: { version: entry.version } })).status).toBe(202);
    accounts.moveWorkspace(idFor('alice'), 'byo');
    const token = accounts.createWorkspaceToken(idFor('alice'));
    const res = await world.request('GET', '/api/workspace/handover', { headers: bearer(token) });
    const handed = ((await res.json()) as { handover: Handed }).handover;
    expect(handed, `${res.status}`).not.toBeNull();
    expect(handed.left).toEqual({});
    expect(handed.fromOthers).toEqual(['tally']);
    expect(Object.keys(handed.files).sort()).toEqual(['board.json', 'theme.json', 'widgets/budget/widget.json', 'widgets/runs/index.html', 'widgets/runs/widget.json', 'widgets/tally/index.html', 'widgets/tally/widget.json']);
  });
});

describe('the end of the hand-over and an upload on its way', () => {
  it('an upload that names the id but does not hold the hand-over ends nothing; the published view that holds it ends the mark', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('PUT', '/api/theme', THEME)).status).toBe(202);
    const token = (await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).body.token as string;
    const handed = (await handoverOf(mailWorld, token))!;
    const other = { 'board.json': JSON.stringify({ version: 1, title: 'Not the hub board', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, accent: '#ff0000' }) };
    const refused = await put(mailWorld, token, 'published', other, handed.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code).toBe('handover_not_held');
    const accounts = mailWorld.hub.context.server!.accounts;
    expect(accounts.boardHandover(idFor('alice'))).toBe(handed.id);
    expect(fs.existsSync(path.join(mailWorld.dataDir, 'users', idFor('alice'), 'hub-history'))).toBe(true);
    // The workspace's draft that names it is taken, and ends nothing either.
    expect((await put(mailWorld, token, 'draft', { ...handed.files, 'widgets/x/index.html': '<p/>', 'widgets/x/widget.json': '{"version":1,"title":"X"}' }, handed.id)).status).toBe(200);
    expect(accounts.boardHandover(idFor('alice'))).toBe(handed.id);
    expect((await put(mailWorld, token, 'published', { ...handed.files, 'widgets/x/index.html': '<p/>', 'widgets/x/widget.json': '{"version":1,"title":"X"}' }, handed.id)).status).toBe(200);
    expect(accounts.boardHandover(idFor('alice'))).toBeNull();
    expect(fs.existsSync(path.join(mailWorld.dataDir, 'users', idFor('alice'), 'hub-history'))).toBe(false);
  });

  it('an upload on its way when the person disconnects is not written', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const { browser, token } = await workspaceThatTookOver(mailWorld, 'alice');
    const big: Record<string, string> = { 'board.json': JSON.stringify({ version: 1, title: 'B2', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, accent: '#222222' }) };
    for (let i = 0; i < 150; i++) {
      big[`widgets/w${i}/index.html`] = `<p>${'x'.repeat(40_000)}</p>`;
      big[`widgets/w${i}/widget.json`] = JSON.stringify({ version: 1, title: `W${i}` });
    }
    // Something of the account's queue is going: the upload waits behind it, as one would behind an edit.
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    void mailWorld.hub.context.server!.hubBoards.serial(idFor('alice'), () => gate);
    const inFlight = put(mailWorld, token, 'published', big);
    await new Promise((r) => setTimeout(r, 300));
    const disconnected = browser.api('DELETE', '/api/me/workspace/token', { password: PASSWORD });
    // The disconnect has ended the token (its password checked) before the upload's turn comes.
    const accounts = mailWorld.hub.context.server!.accounts;
    for (let i = 0; i < 200 && accounts.workspaceTokenInfo(idFor('alice')).hasToken; i++) await new Promise((r) => setTimeout(r, 20));
    expect(accounts.workspaceTokenInfo(idFor('alice')).hasToken).toBe(false);
    open();
    const answer = await inFlight;
    expect((await disconnected).status).toBe(200);
    expect(answer.status).toBe(401);
    expect(JSON.parse(fs.readFileSync(path.join(mailWorld.dataDir, 'users', idFor('alice'), 'snapshots', 'published', 'theme.json'), 'utf8')).accent).not.toBe('#222222');
    await cameBack(mailWorld, browser, 'alice');
  }, 60_000);
});

/** The person takes the gallery's to-do list onto their board on the hub: a new board has no tile. */
async function takeTodo(w: World): Promise<void> {
  const version = (await w.api('GET', '/api/library/st_todo?lang=en', { as: 'alice' })).body.version;
  expect((await w.api('POST', '/api/library/st_todo/take?lang=en', { as: 'alice', body: { version } })).status).toBe(202);
}

describe('bounds and a tile just placed', () => {
  it('an edit writes only what it changed: every other file of both views stays the file it was', async () => {
    world = await createWorld();
    world.addUser('alice');
    world.hub.context.server!.accounts.moveWorkspace(idFor('alice'), 'hub');
    await seedHubBoard(world.hub.context, idFor('alice'), 'en');
    await takeTodo(world);
    const file = (view: string, rel: string) => path.join(world!.dataDir, 'users', idFor('alice'), 'snapshots', view, ...rel.split('/'));
    const inode = (view: string, rel: string) => fs.statSync(file(view, rel)).ino;
    const before = { pubTodo: inode('published', 'widgets/todo/index.html'), draftTodo: inode('draft', 'widgets/todo/widget.json'), pubBoard: inode('published', 'board.json'), pubTheme: inode('published', 'theme.json') };
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect(inode('published', 'widgets/todo/index.html')).toBe(before.pubTodo);
    expect(inode('draft', 'widgets/todo/widget.json')).toBe(before.draftTodo);
    expect(inode('published', 'board.json')).toBe(before.pubBoard);
    expect(inode('published', 'theme.json')).not.toBe(before.pubTheme);
    expect(JSON.parse(fs.readFileSync(file('draft', 'theme.json'), 'utf8')).accent).toBe('#2f9e44');
    // A removal takes the folder away in both views, and nothing else.
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).status).toBe(202);
    for (const view of ['published', 'draft']) expect(fs.existsSync(path.join(world.dataDir, 'users', idFor('alice'), 'snapshots', view, 'widgets', 'todo'))).toBe(false);
    // What the hub keeps in memory and on disk agree after a restart.
    const dataDir = world.dataDir;
    const theme = (await world.api('GET', '/api/board', { as: 'alice' })).body.theme;
    await world.close();
    world = await createWorld({ dataDir });
    world.session('alice');
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.theme).toEqual(theme);
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.todo).toBeUndefined();
  });

  it('what a board on the hub keeps counts toward UPLOADS_LIMIT_MB: a take beyond it is refused (board_full); a removal is always taken', async () => {
    // Room for To-do in both views (some 67 KB), and not for Shopping beside it.
    world = await createWorld({ config: { uploadsLimitBytes: 72 * 1024 } });
    world.addUser('alice');
    world.hub.context.server!.accounts.moveWorkspace(idFor('alice'), 'hub');
    await seedHubBoard(world.hub.context, idFor('alice'), 'en');
    await takeTodo(world);
    const version = (await world.api('GET', '/api/library/st_shopping?lang=en', { as: 'alice' })).body.version;
    const take = await world.api('POST', '/api/library/st_shopping/take?lang=en', { as: 'alice', body: { version } });
    expect(take.status).toBe(413);
    expect(take.body.error.code).toBe('board_full');
    expect(take.body.error.message).toContain('a board on the hub');
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).status).toBe(202);
  });

  it('an arrangement sent right after a take, from a page that has not shown the new tile yet, keeps it', async () => {
    world = await createWorld();
    world.addUser('alice');
    world.hub.context.server!.accounts.moveWorkspace(idFor('alice'), 'hub');
    await seedHubBoard(world.hub.context, idFor('alice'), 'en');
    await takeTodo(world);
    const before = (await world.api('GET', '/api/board', { as: 'alice' })).body.board.pinned;
    const version = (await world.api('GET', '/api/library/st_shopping?lang=en', { as: 'alice' })).body.version;
    expect((await world.api('POST', '/api/library/st_shopping/take?lang=en', { as: 'alice', body: { version } })).status).toBe(202);
    const stale = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: before.map((t: Record<string, unknown>) => ({ ...t, x: 1 })) } });
    expect(stale.status).toBe(202);
    expect(stale.body.outcome.messageSaid).toMatchObject({ code: 'hubboard.kept' });
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.board.pinned.map((t: { widget: string }) => t.widget)).toEqual(['todo', 'shopping']);
  });
});
