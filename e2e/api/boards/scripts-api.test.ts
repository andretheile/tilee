// A person's own scripts on the page, without an AI (scripts-api.ts): the hub hands one to the workspace
// and keeps nothing of it, shows the one that is there, and takes it from the person alone. What a
// script printed reaches its owner's page and nobody else, whatever is shared.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TileScript } from '../../../rules/tile-script.ts';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { accessFor, createMcpWorld } from '../support/mcp-world.ts';
import type { BoardResponse, RefreshStatus, ScriptWrittenResponse } from '../support/types.ts';
import type { World } from '../support/world.ts';

const SECRET = 'heron-7731';
const SCRIPT: TileScript = { title: 'Files', language: 'python', code: `print("${SECRET}")`, every: '1h', whileAsleep: true, secrets: ['API_KEY'] };
const BASE = 'a'.repeat(64);
const MANIFEST = { version: 1, title: 'Files', kind: 'script', refresh: { command: './refresh.py', every: '1h' } };
const FILES = boardFiles({ 'widgets/files/widget.json': JSON.stringify(MANIFEST) });
const KNOWS = 'scripts';

let world: World;
beforeEach(async () => {
  world = await createMcpWorld({ env: { ADMINS: 'bob' } });
  await world.addUser('alice', undefined, { password: PASSWORD });
  await world.addUser('bob');
  await publish(world, 'alice', FILES);
});
afterEach(() => world.close());

const write = (script: unknown, init: Record<string, unknown> = { as: 'alice' }) => world.api<ScriptWrittenResponse>('POST', '/api/scripts', { ...init, body: { script } });
const change = (widget: string, body: unknown) => world.api<ScriptWrittenResponse>('PUT', `/api/scripts/${widget}`, { as: 'alice', body });
const code = (res: { status: number; body: unknown }) => [res.status, (res.body as { error?: { code?: string } }).error?.code];
const answer = (id: unknown, body: Record<string, unknown>) => world.request('POST', `/api/workspace/triggers/${String(id)}/result`, { token: 'alice', body });

describe('writing one', () => {
  it('goes to the workspace as it was written, and the page hears which tile it became', async () => {
    const page = await world.shell('alice');
    const runner = await world.runner('alice', KNOWS);
    // A tile had the name `files-2` once, and what it held is kept.
    await publish(world, 'alice', { ...FILES, 'widgets/files-2/index.html': '<p></p>', 'widgets/files-2/widget.json': JSON.stringify({ version: 1, title: 'Files' }) });
    expect((await world.api('PUT', '/api/data/files-2', { as: 'alice', body: {} })).status).toBe(200);
    await publish(world, 'alice', FILES);
    const sent = await write({ ...SCRIPT, more: 'left out' });
    expect(sent.status, sent.text).toBe(202);
    const trigger = (await runner.waitFor((e) => e.event === 'trigger')).data as Record<string, unknown>;
    expect(trigger).toEqual({ id: sent.body.trigger, type: 'script-write', script: SCRIPT, avoid: ['files-2'] });
    expect((await answer(trigger.id, { ok: true, message: '', widget: 'files-3' })).status).toBe(200);
    expect((await page.waitFor((e) => e.event === 'trigger')).data).toEqual({ id: sent.body.trigger, type: 'script-write', ok: true, message: '', widget: 'files-3' });
    // Nothing of it stays at the hub.
    const { db } = world;
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
      expect(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all(), (_, value) => (value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : typeof value === 'bigint' ? String(value) : value)), name).not.toContain(SECRET);
    }
  });

  it('names what is wrong with it before the workspace hears of it', async () => {
    const runner = await world.runner('alice', KNOWS);
    expect(code(await write({ ...SCRIPT, title: '' }))).toEqual([400, 'script_title']);
    expect(code(await write({ ...SCRIPT, every: 'often' }))).toEqual([400, 'script_every']);
    expect(code(await write({ ...SCRIPT, secrets: ['BOARD_TOKEN'] }))).toEqual([400, 'script_secrets']);
    expect(code(await change('files', { script: SCRIPT }))).toEqual([400, 'invalid_body']);
    expect(code(await change('Files', { script: SCRIPT, base: BASE }))).toEqual([400, 'invalid_widget_name']);
    expect(runner.events.filter((e) => e.event === 'trigger')).toEqual([]);
  });

  it('is the person\'s alone: no token, no app, not without the builder, and only in a workspace that can', async () => {
    expect(code(await write(SCRIPT))).toEqual([409, 'workspace_offline']);
    const old = await world.runner('alice', 'a newer word');
    expect(code(await write(SCRIPT))).toEqual([409, 'runner_before_scripts']);
    old.close();
    const runner = await world.runner('alice', KNOWS);
    expect((await write(SCRIPT, {})).status).toBe(401);
    expect((await write(SCRIPT, { token: 'alice' })).status).toBe(403);
    const app = (await accessFor(world, 'alice', ['board:read', 'board:write', 'board:assistant'])).accessToken;
    expect([401, 403]).toContain((await write(SCRIPT, { token: app })).status);
    expect((await world.api('PUT', '/api/admin/accounts/alice/builder', { as: 'bob', body: { on: false } })).status).toBe(200);
    expect(code(await write(SCRIPT))).toEqual([403, 'builder_off']);
    expect(runner.events.filter((e) => e.event === 'trigger')).toEqual([]);
  });
});

describe('changing one', () => {
  it('shows it as the workspace has it, and hands the new one on with what was shown', async () => {
    const page = await world.shell('alice');
    const runner = await world.runner('alice', KNOWS);
    const shown = world.api('GET', '/api/scripts/files', { as: 'alice' });
    const asked = (await runner.waitFor((e) => e.event === 'trigger')).data as Record<string, unknown>;
    expect(asked).toEqual({ id: asked.id, type: 'script-read', widget: 'files' });
    await answer(asked.id, { ok: true, message: '', script: { script: SCRIPT, base: BASE } });
    expect((await shown).body).toEqual({ script: SCRIPT, base: BASE });
    const sent = await change('files', { script: { ...SCRIPT, every: '1d' }, base: BASE });
    expect(sent.status).toBe(202);
    const written = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'script-write')).data;
    expect(written).toEqual({ id: sent.body.trigger, type: 'script-write', script: { ...SCRIPT, every: '1d' }, widget: 'files', base: BASE });
    // The question for the script was the form's, and no page hears an answer to it.
    expect(page.events.filter((e) => e.event === 'trigger')).toEqual([]);
  });

  it('passes on why there is none, and no answer that is no script', async () => {
    const runner = await world.runner('alice', KNOWS);
    const said = { code: 'script.other_form', values: { name: 'files' } };
    for (const [body, status] of [[{ ok: false, message: 'no', messageSaid: said }, 422], [{ ok: true, message: '', script: { script: { ...SCRIPT, code: '' }, base: BASE } }, 422]] as const) {
      const before = runner.events.length;
      const shown = world.api('GET', '/api/scripts/files', { as: 'alice' });
      const asked = (await runner.waitFor((e) => e.event === 'trigger' && runner.events.indexOf(e) >= before)).data as { id: string };
      await answer(asked.id, body);
      expect((await shown).status).toBe(status);
    }
  });
});

describe('its tile', () => {
  const run: RefreshStatus = { ok: true, lastRun: '2026-12-23T10:00:00.000Z', lastSuccess: '2026-12-23T10:00:00.000Z', nextRun: null, message: '', output: SECRET };
  const report = (widgets: Record<string, unknown>) => world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets } });

  it('is a tile of the board without a page, with the end of what it printed', async () => {
    expect((await report({ files: { ...run, output: `${'x'.repeat(5000)}${SECRET}` } })).status).toBe(200);
    const { files } = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.widgets;
    expect(files).toMatchObject({ url: '', manifest: { kind: 'script', refresh: { command: './refresh.py', every: '1h' } } });
    expect(files!.refresh!.output).toHaveLength(4000);
    expect(files!.refresh!.output!.endsWith(SECRET)).toBe(true);
  });

  it('can be shared with nobody', async () => {
    await report({ files: run });
    const refused = { status: 409, body: { error: { code: 'owner_only' } } };
    expect(await world.api('PUT', '/api/shares/files', { as: 'alice', body: { lists: [], instance: 'view' } })).toMatchObject(refused);
    expect(await world.api('PUT', '/api/shares/files/people/bob', { as: 'alice', body: { access: 'view' } })).toMatchObject(refused);
    expect(JSON.stringify((await world.api('GET', '/api/board', { as: 'bob' })).body)).not.toContain(SECRET);
  });

  it('needs its script, and ignores what only a tile with a page has', async () => {
    const withTile = (manifest: unknown) => boardOf(world, 'alice', boardFiles({ 'widgets/files/widget.json': JSON.stringify(manifest) }));
    const none = await withTile({ version: 1, title: 'Files', kind: 'script' });
    expect(none.widgets.files).toBeUndefined();
    expect(none.problems[0]!.messageSaid?.code).toBe('problem.script_none');
    const more = await withTile({ ...MANIFEST, queries: { a: { sql: 'select 1' } }, takes: 'x' });
    expect(more.widgets.files!.manifest).toEqual({ version: 1, title: 'Files', size: { w: 4, h: 3 }, dataVersion: 1, kind: 'script', refresh: { command: './refresh.py', every: '1h' } });
    expect(more.problems.map((p) => p.messageSaid?.code)).toEqual(['problem.script_ignored']);
  });
});
