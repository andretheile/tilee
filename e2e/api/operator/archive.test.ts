// The archive of an account: what the scripts for it write, read and are told. What each part of a board brings along
// is tested with that part.

import { createHash } from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import type { AdminRun } from '../support/trial.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

/** A server on which these people have workspaces that it runs. */
async function serverOf(...handles: string[]): Promise<World> {
  const world = await createWorld();
  for (const handle of handles) {
    await world.addUser(handle);
    await world.workspace(handle, 'provisioned');
  }
  return world;
}

/** An export: `hub.json` as it was written, and what was said of it. */
async function exported(world: World, handle: string) {
  const { code, out, err } = await world.tryAdmin('export-account', handle);
  expect(err.length, err.join('\n')).toBe(1);
  expect(code).toBe(0);
  return { text: out.join('\n'), summary: JSON.parse(err[0]!).summary };
}

/** The archive with its manifest before it, as scripts/import-workspace sends it. The server that `signs` it says that it is its own. */
async function framed(text: string, signs: World | null, change: object = {}): Promise<string> {
  const { account, server } = JSON.parse(text);
  const parts = { 'hub.json': { sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) } };
  const manifest = JSON.stringify({ handle: account.handle, accountCreatedAt: account.createdAt, server, parts, ...change });
  const mac = signs ? JSON.parse((await signs.adminReading(manifest, 'archive-mac')).out.join('')).mac : 'none';
  return `board-archive-import 1\nmac ${mac}\nmanifest ${Buffer.byteLength(manifest)}\n${manifest}\n${text}`;
}

function planOf({ code, out, err }: AdminRun) {
  expect(code, err.join('\n')).toBe(0);
  return JSON.parse(out.join('\n'));
}

test('an account is written into another one of another server, which it does not change until then', async () => {
  const [here, there] = [await serverOf('alice'), await serverOf('bob')];
  const { text, summary } = await exported(here, 'alice');
  const file = JSON.parse(text);
  expect(file).toMatchObject({ version: 2, withTokens: false, withLogins: false, account: { handle: 'alice', timezone: null, language: null } });
  expect(summary).toMatchObject({ handle: 'alice', accountCreatedAt: file.account.createdAt, server: file.server, exportedAt: file.exportedAt });

  file.account = { ...file.account, timezone: 'Europe/Berlin', language: 'de' };
  const changed = JSON.stringify(file);
  const plan = planOf(await there.adminReading(changed, 'import-account', 'bob', '--check-only'));
  expect(plan).toMatchObject({ target: 'bob', archiveHandle: 'alice', sameServer: false, archiveServer: file.server, signed: false, encrypted: false, restore: false, replaces: false });
  expect(plan.notRestore).toBe('this server did not sign it (no MAC of this server, or its hub secret changed since)');
  const me = async () => (await there.api('GET', '/api/me', { as: 'bob' })).body;
  expect(await me()).toMatchObject({ user: { handle: 'bob' }, timezone: null, language: null });
  expect(planOf(await there.adminReading(changed, 'import-account', 'bob'))).toMatchObject({ target: 'bob', restore: false });
  expect(await me()).toMatchObject({ user: { handle: 'bob' }, timezone: 'Europe/Berlin', language: 'de' });
});

test('only what this server signed for the same account brings everything back', async () => {
  const world = await serverOf('alice', 'bob');
  const { text } = await exported(world, 'alice');
  const plan = async (input: string, handle = 'alice') => planOf(await world.adminReading(input, 'import-account', handle, '--check-only', '--framed'));
  expect(await plan(await framed(text, world))).toMatchObject({ sameServer: true, signed: true, restore: true, notRestore: null });
  expect(await plan(await framed(text, null))).toMatchObject({ sameServer: true, signed: false, restore: false });
  expect(await plan(await framed(text, await serverOf()))).toMatchObject({ signed: false, restore: false });
  expect(await plan(await framed(text, world), 'bob')).toMatchObject({ signed: true, restore: false, notRestore: 'it is of "alice", not of "bob"' });

  // Whoever had the handle before is somebody else.
  const { account, ...file } = JSON.parse(text);
  const earlier = JSON.stringify({ ...file, account: { ...account, id: '1'.repeat(15) } });
  expect(await plan(await framed(earlier, world))).toMatchObject({ signed: true, restore: false, notRestore: 'it is of another account, which had the handle "alice" before this one' });
});

test('parts that do not belong together, and what is no archive, change nothing', async () => {
  const world = await serverOf('alice');
  const { text } = await exported(world, 'alice');
  const file = JSON.parse(text);
  const refused = async (input: string, ...how: string[]) => {
    const { code, err } = await world.adminReading(input, 'import-account', 'alice', ...how);
    expect(code).toBe(1);
    return err.join('\n');
  };
  expect(await refused(await framed(text, world, { handle: 'bob' }), '--framed')).toContain('name different accounts or servers');
  expect(await refused(await framed(text, world, { parts: { 'hub.json': { sha256: 'a'.repeat(64) } } }), '--framed')).toContain('are not the ones its manifest names');
  expect(await refused(text, '--framed')).toContain('is not what scripts/import-workspace sends');
  expect(await refused('')).toContain('hub.json');
  expect(await refused('[]')).toContain('hub.json');
  expect(await refused(JSON.stringify({ ...file, version: 1 }))).toContain('version');
  expect(await refused(JSON.stringify({ ...file, sessions: ['x'] }))).toContain('sessions');
  expect(await refused(JSON.stringify({ ...file, account: { ...file.account, timezone: 'Mars/Base' } }))).toContain('timezone');
  expect(await refused(JSON.stringify({ ...file, account: { ...file.account, id: 'alice' } }))).toContain('account.id');
  expect(await refused(JSON.stringify({ ...file, server: 'elsewhere' }))).toContain('server');
});

test('there is an archive of a workspace that the server runs, and of no other', async () => {
  const world = await serverOf('alice');
  expect(JSON.parse(await world.admin('archive-target', 'alice'))).toMatchObject({ handle: 'alice', exists: true, kind: 'person', workspaceMode: 'provisioned', handover: false, hubContent: false });
  const { text } = await exported(world, 'alice');
  for (const [mode, why] of [
    ['byo', "on the person's own machine"],
    ['hub', 'its board lives on the hub'],
  ] as const) {
    const handle = `with${mode}`;
    await world.addUser(handle);
    await world.workspace(handle, mode);
    expect(JSON.parse(await world.admin('archive-target', handle))).toMatchObject({ handle, workspaceMode: mode });
    for (const run of [await world.tryAdmin('export-account', handle), await world.adminReading(text, 'import-account', handle)]) {
      expect(run).toMatchObject({ code: 1, out: [] });
      expect(run.err.join('\n')).toContain(why);
    }
  }
  expect((await world.tryAdmin('export-account', 'nobody')).code).toBe(1);
});
