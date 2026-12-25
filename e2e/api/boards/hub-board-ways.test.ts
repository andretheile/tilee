// Every way a board goes to and from the hub, each through the one method that changes an account's
// mode; what the hand-over carries, its end, an upload on its way, bounds, and a tile just placed.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { handover, hubPerson, olderEntry, pair, placeOf, putView, storedFile, take, tryTake, unpair, workspaceOf } from '../support/hub-board.ts';
import { Browser, codeIn, createMailWorld, PASSWORD, type MailWorld } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import { StandInProvisioner } from '../support/stand-in-provisioner.ts';
import type { BoardView } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { heldBody } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World | null = null;
let mailWorld: MailWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
  await mailWorld?.close();
  mailWorld = null;
});

const START = Date.parse('2026-12-03T10:00:00Z');
const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };
async function openSignUp(w: MailWorld, handle: string, invite?: string): Promise<Browser> {
  const address = `${handle}@example.org`;
  const browser = w.browser();
  expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address, language: 'en', invite })).status).toBe(202);
  const code = codeIn((await w.mailsTo(address)).at(-1));
  expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  expect((await browser.api('POST', '/api/signup', { handle, name: handle, password: PASSWORD, language: 'en' })).status).toBe(201);
  return browser;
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
  const handed = (await handover(w, token))!;
  const published = { ...handed.files, 'widgets/notes/index.html': '<p>notes</p>', 'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }) };
  const draft = { ...published, 'widgets/wip/index.html': '<p>half built</p>', 'widgets/wip/widget.json': JSON.stringify({ version: 1, title: 'WIP' }) };
  expect((await putView(w, token, 'draft', draft, handed.id)).status).toBe(200);
  expect((await putView(w, token, 'published', published, handed.id)).status).toBe(200);
  expect(await workspaceOf(w, handle)).toEqual({ mode: 'byo', handover: false });
  return { browser, token };
}

/** What holds once the board is back on the hub: the draft is the published view, the history begins with it. */
async function cameBack(w: MailWorld, browser: Browser, handle: string): Promise<void> {
  expect((await browser.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'hub', handover: false, hasToken: false });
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

/** A person who asked for a managed workspace, on a server whose one machine is `provisioner`. */
async function hybrid(handle: string): Promise<{ browser: Browser; provisioner: StandInProvisioner }> {
  const socket = path.join(await tempDir('ways-sock'), 'hub.sock');
  mailWorld = await createMailWorld({ at: START, env: { REGISTRATION: 'open', WORKSPACE_MODE: 'hybrid', MAX_WORKSPACES: '1', PROVISIONER_SOCKET: socket } });
  const provisioner = new StandInProvisioner(socket, (await mailWorld.admin('provisioner-token')).trim());
  const browser = await openSignUp(mailWorld, handle);
  expect((await browser.api('PUT', '/api/theme', THEME)).status).toBe(202);
  expect((await browser.api('POST', '/api/me/workspace/request-managed', {})).status).toBe(202);
  expect(await workspaceOf(mailWorld, handle)).toEqual({ mode: 'provisioned', handover: true });
  return { browser, provisioner };
}

describe('the ways from a workspace back to the server', () => {
  it('the person removes their token', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const { browser } = await workspaceThatTookOver(mailWorld, 'alice');
    expect((await browser.api('DELETE', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(200);
    await cameBack(mailWorld, browser, 'alice');
  });

  it('a new password set with a code mail ends the own token', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    await workspaceThatTookOver(mailWorld, 'alice');
    // The mail that a workspace was connected is on its way still. The code's is the last one only after it.
    await mailWorld.settled();
    await mailWorld.pass(11 * 60_000);
    const reset = mailWorld.browser();
    expect((await reset.api('POST', '/api/codes', { purpose: 'reset', address: 'alice@example.org' })).status).toBe(202);
    const code = codeIn((await mailWorld.mailsTo('alice@example.org')).at(-1));
    expect((await reset.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    expect((await reset.api('POST', '/api/password-reset', { password: 'another long password 2' })).status).toBe(200);
    await cameBack(mailWorld, reset, 'alice');
  });

  it('a new password from the administrator\'s link ends it too', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    await workspaceThatTookOver(mailWorld, 'alice');
    const link = new URL(await mailWorld.admin('reset-password', 'alice'));
    expect((await mailWorld.browser().api('POST', `/api/password-resets/${link.pathname.split('/').at(-1)}`, { password: 'another long password 2' })).status).toBe(200);
    await cameBack(mailWorld, await signedInAgain(mailWorld, 'alice', 'another long password 2'), 'alice');
  });

  it('a managed workspace whose making fails for good: back on the hub with its mark cleared, the board and its history as the hub held them', async () => {
    const { browser, provisioner } = await hybrid('alice');
    expect(await provisioner.connect()).toBe(200);
    const job = await provisioner.waitForJob(({ type, handle }) => type === 'create' && handle === 'alice');
    expect((await provisioner.done(job.id, false, 'full', 'the machine is full', null)).status).toBe(200);
    await waitFor(async () => (await workspaceOf(mailWorld!, 'alice')).mode === 'hub');
    expect(await workspaceOf(mailWorld!, 'alice')).toEqual({ mode: 'hub', handover: false });
    expect((await browser.api('GET', '/api/board')).body.theme.accent).toBe('#2f9e44');
    expect((await browser.api('GET', '/api/history')).body.commits.map((c: { message: string }) => c.message)).toEqual(['Change the look of the board', 'Initial board']);
    expect((await browser.api('PUT', '/api/theme', { ...THEME, radius: 3 })).body.applied).toBe('hub');
  });

  it('a request whose create still waits after a day: the same', async () => {
    const { browser } = await hybrid('alice');
    await mailWorld!.pass(24 * 60 * 60_000 + 1000);
    await mailWorld!.round('provisioning');
    await waitFor(async () => (await workspaceOf(mailWorld!, 'alice')).mode === 'hub');
    expect(await workspaceOf(mailWorld!, 'alice')).toEqual({ mode: 'hub', handover: false });
    expect((await browser.api('GET', '/api/history')).body.commits).toHaveLength(2);
  });

  it('`hub admin revoke-token` and a suspension change no mode, and leave the mark as it is', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(201);
    for (const command of ['revoke-token', 'suspend', 'unsuspend']) await mailWorld.admin(command, 'alice');
    expect(await workspaceOf(mailWorld, 'alice')).toEqual({ mode: 'byo', handover: true });
  });

  it('a board that comes back before its workspace took it over keeps the hub\'s board and history; a draft the workspace sent meanwhile goes', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('PUT', '/api/theme', THEME)).status).toBe(202);
    const token = (await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).body.token as string;
    const handed = (await handover(mailWorld, token))!;
    // The workspace's folder (the hand-over and a widget of its own) went up as the draft; the published view is still the hub's.
    expect((await putView(mailWorld, token, 'draft', { ...handed.files, 'widgets/wip/index.html': '<p>w</p>', 'widgets/wip/widget.json': JSON.stringify({ version: 1, title: 'W' }) }, handed.id)).status).toBe(200);
    expect((await browser.api('GET', '/api/me/workspace')).body.handover).toBe(true);
    expect((await browser.api('DELETE', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(200);
    // It is brought back after the answer; the page hears it then.
    await mailWorld.settled();
    expect((await browser.api('GET', '/api/board?view=draft')).body.widgets.wip).toBeUndefined();
    expect((await browser.api('GET', '/api/history')).body.commits.map((c: { message: string }) => c.message)).toEqual(['Change the look of the board', 'Initial board']);
  });
});

describe('the ways from the hub to a workspace, each marking the board', () => {
  it('the person\'s first token; `GET /api/me/workspace` says that the hand-over waits', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('GET', '/api/me/workspace')).body.handover).toBe(false);
    expect((await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(201);
    expect((await browser.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'byo', handover: true });
  });

  it('`hub admin workspace-token` makes a board on the hub managed and marks it; the workspace\'s template is refused until it takes the board', async () => {
    world = await createWorld({ env: { WORKSPACE_MODE: 'hybrid' } });
    await hubPerson(world, 'alice');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    const token = (await world.admin('workspace-token', 'alice')).split('\n')[0]!;
    expect(await workspaceOf(world, 'alice')).toEqual({ mode: 'provisioned', handover: true });
    const template = { 'board.json': JSON.stringify({ version: 1, title: 'My board', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, accent: '#4f7cff' }) };
    expect((await putView(world, token, 'draft', template)).body.error?.code).toBe('handover_pending');
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.theme.accent).toBe('#2f9e44');
    expect((await handover(world, token))!.files['theme.json']).toContain('#2f9e44');
  });

  it('a first board that cannot be made, for an invited person on a byo server, leaves the account and its session', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'invite', WORKSPACE_MODE: 'byo' } });
    // The account's folder cannot be made while a file has its name.
    const inTheWay = path.join(mailWorld.dataDir, 'users', idFor('zoe'));
    fs.mkdirSync(path.dirname(inTheWay), { recursive: true });
    fs.writeFileSync(inTheWay, 'in the way');
    const zoe = await openSignUp(mailWorld, 'zoe', (await mailWorld.admin('invite')).trim().split('/').at(-1));
    expect((await zoe.api('GET', '/api/me')).status).toBe(200);
  });
});

describe('what the hand-over carries', () => {
  it('the account\'s own embed and site tiles, and its own copy its builder extended, go as they are; a tile the hub took from the library is judged', async () => {
    world = await createWorld({ env: { WORKSPACE_MODE: 'byo' } });
    await world.addUser('mallory');
    await hubPerson(world, 'alice');
    const first = await pair(world, 'alice');
    await world.admin('end-handover', 'alice');
    const files = {
      'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/budget/widget.json': JSON.stringify({ version: 1, title: 'Budget', kind: 'embed', embed: { url: 'https://notes.example.org/' }, size: { w: 12, h: 8 } }),
      'widgets/runs/index.html': '<p>my runs</p>',
      'widgets/runs/widget.json': JSON.stringify({ version: 1, title: 'Runs', from: { entry: 'le_AAAAAAAAAAAA', version: 1, by: 'Someone' }, queries: { all: { sql: 'select * from runs' } } }),
    };
    for (const view of ['published', 'draft'] as const) expect((await putView(world, first, view, files)).status).toBe(200);
    await unpair(world, 'alice');
    // On the server, a take from the library: someone else's, and judged.
    await take(world, 'alice', olderEntry(world, 'mallory', 'tally', { title: 'Tally' }).id);
    const handed = (await handover(world, await pair(world, 'alice')))!;
    expect(handed.left).toEqual({});
    expect(handed.fromOthers).toEqual(['tally']);
    expect(Object.keys(handed.files).sort()).toEqual(['board.json', 'theme.json', 'widgets/budget/widget.json', 'widgets/runs/index.html', 'widgets/runs/widget.json', 'widgets/tally/index.html', 'widgets/tally/widget.json']);
  });
});

describe('the end of the hand-over and an upload on its way', () => {
  it('an upload that names the id but does not hold the hand-over ends nothing; the published view that holds it ends the mark', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const browser = await openSignUp(mailWorld, 'alice');
    expect((await browser.api('PUT', '/api/theme', THEME)).status).toBe(202);
    const token = (await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD })).body.token as string;
    const handed = (await handover(mailWorld, token))!;
    const other = { 'board.json': JSON.stringify({ version: 1, title: 'Not the hub board', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, accent: '#ff0000' }) };
    const refused = await putView(mailWorld, token, 'published', other, handed.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code).toBe('handover_not_held');
    const waits = async () => (await browser.api('GET', '/api/me/workspace')).body.handover;
    expect(await waits()).toBe(true);
    expect(fs.existsSync(path.join(mailWorld.dataDir, 'users', idFor('alice'), 'hub-history'))).toBe(true);
    // The workspace's draft that names it is taken, and ends nothing either.
    expect((await putView(mailWorld, token, 'draft', { ...handed.files, 'widgets/x/index.html': '<p/>', 'widgets/x/widget.json': '{"version":1,"title":"X"}' }, handed.id)).status).toBe(200);
    expect(await waits()).toBe(true);
    expect((await putView(mailWorld, token, 'published', { ...handed.files, 'widgets/x/index.html': '<p/>', 'widgets/x/widget.json': '{"version":1,"title":"X"}' }, handed.id)).status).toBe(200);
    expect(await waits()).toBe(false);
    expect(fs.existsSync(path.join(mailWorld.dataDir, 'users', idFor('alice'), 'hub-history'))).toBe(false);
  });

  it('an upload on its way when the person disconnects is not written', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const { browser, token } = await workspaceThatTookOver(mailWorld, 'alice');
    const { body, end } = heldBody(JSON.stringify({ commit: 'abc1234', files: { 'board.json': JSON.stringify({ version: 1, title: 'B2', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, accent: '#222222' }) } }));
    const inFlight = mailWorld.request('PUT', '/api/workspace/snapshot/published', { token, headers: { 'content-type': 'application/json' }, raw: body });
    await new Promise((r) => setTimeout(r, 100));
    expect((await browser.api('DELETE', '/api/me/workspace/token', { password: PASSWORD })).status).toBe(200);
    end();
    expect((await inFlight).status).toBe(401);
    expect(storedFile(mailWorld, 'alice', 'published', 'theme.json')).not.toContain('#222222');
    await cameBack(mailWorld, browser, 'alice');
  });
});

describe('bounds and a tile just placed', () => {
  it('an edit writes only what it changed: every other file of both views stays the file it was', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    await take(world, 'alice', 'st_todo');
    const inode = (view: BoardView, rel: string) => fs.statSync(placeOf(world!, 'alice', view, rel)).ino;
    const before = { pubTodo: inode('published', 'widgets/todo/index.html'), draftTodo: inode('draft', 'widgets/todo/widget.json'), pubBoard: inode('published', 'board.json'), pubTheme: inode('published', 'theme.json') };
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect(inode('published', 'widgets/todo/index.html')).toBe(before.pubTodo);
    expect(inode('draft', 'widgets/todo/widget.json')).toBe(before.draftTodo);
    expect(inode('published', 'board.json')).toBe(before.pubBoard);
    expect(inode('published', 'theme.json')).not.toBe(before.pubTheme);
    expect(JSON.parse(storedFile(world, 'alice', 'draft', 'theme.json')!).accent).toBe('#2f9e44');
    // A removal takes the folder away in both views, and nothing else.
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).status).toBe(202);
    for (const view of ['published', 'draft'] as const) expect(fs.existsSync(placeOf(world, 'alice', view, 'widgets/todo'))).toBe(false);
    // What the hub keeps in memory and on disk agree after a restart.
    const theme = (await world.api('GET', '/api/board', { as: 'alice' })).body.theme;
    await world.restart();
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.theme).toEqual(theme);
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.todo).toBeUndefined();
  });

  it('what a board on the hub keeps counts toward UPLOADS_LIMIT_MB: a take beyond it is refused (board_full); a removal is always taken', async () => {
    world = await createWorld({ env: { UPLOADS_LIMIT_MB: '1' } });
    await hubPerson(world, 'alice');
    await world.addUser('mallory');
    // Room for one of them in both views, and not for two.
    const [one, two] = ['one', 'two'].map((name) => olderEntry(world!, 'mallory', name, { title: name }, { 'index.html': `<p>${'x'.repeat(200 * 1024)}${name}</p>` }).id);
    const widget = await take(world, 'alice', one!);
    const refused = await tryTake(world, 'alice', two!);
    expect(refused.status).toBe(413);
    expect(refused.body.error.code).toBe('board_full');
    expect(refused.body.error.message).toContain('a board on the hub');
    expect((await world.api('DELETE', `/api/widgets/${widget}`, { as: 'alice' })).status).toBe(202);
  });

  it('an arrangement sent right after a take, from a page that has not shown the new tile yet, keeps it', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    await take(world, 'alice', 'st_todo');
    const before = (await world.api('GET', '/api/board', { as: 'alice' })).body.board.pinned;
    await take(world, 'alice', 'st_shopping');
    const stale = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: before.map((t: Record<string, unknown>) => ({ ...t, x: 1 })) } });
    expect(stale.status).toBe(202);
    expect(stale.body.outcome.messageSaid).toMatchObject({ code: 'hubboard.kept' });
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.board.pinned.map((t: { widget: string }) => t.widget)).toEqual(['todo', 'shopping']);
  });
});
