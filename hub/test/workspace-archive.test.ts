// The hub's part of an archive: `hub admin export-account`, `import-account`, `archive-target` and
// `hold`. What travels and what never does; a restore on the same server and a move to another; the
// hub's own limits.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { FitRule } from '@tilee/rules/fits';
import type { DeclaredSetting } from '@tilee/rules/project-settings';
import { AccountFiles } from '../src/account-files.ts';
import { AccountRecords } from '../src/account-records.ts';
import { AccountStore, openHubDb } from '../src/accounts.ts';
import { runCommand } from '../src/admin-commands.ts';
import { AGENT_ACCESS } from '../src/agent-access.ts';
import { chooseAgent, chosenAgent } from '../src/agents.ts';
import { ChatStore } from '../src/chat-store.ts';
import { EntryShares } from '../src/entry-shares.ts';
import { FIT_RULE, newFitRule, type FitRuleRecord } from '../src/fits.ts';
import { INTERNET, internetSettings, runSettings, setInternet, setRunSettings } from '../src/models.ts';
import { PageStore } from '../src/pages.ts';
import { PROJECT_SETTINGS } from '../src/project-settings.ts';
import { PROJECT, PROJECT_REQUEST } from '../src/projects.ts';
import { hashPassword, hashSecret } from '../src/secrets.ts';
import { SecretReports } from '../src/secret-reports.ts';
import { AGENT_CHOSEN_BY, type ChatMessage, type AgentChosenBy, type AgentName } from '../src/shared/types.ts';
import { SharingStore } from '../src/sharing.ts';
import { checkSnapshotUpload, SnapshotStore } from '../src/snapshots.ts';
import { DataStore } from '../src/store.ts';
import { hubJsonMaxBytes, validateAccountArchive, type HubAccountArchiveInput as HubAccountArchive } from '../src/workspace-archive.ts';
import { archiveMac, heldNow, serverId } from '../src/workspace-hold.ts';
import { allMessages, aMessage, inChatOf } from './chat-records.ts';
import { boardFiles, createInvite, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { WISH } from '../src/notes-api.ts';
import { ROUTINE } from '../src/routines.ts';
import { newTileChat, TILE_CHAT } from '../src/tile-chats.ts';
import { aProject, aProjectRequest, aRepositoryProject, aRoutine, putRecords, recordsIn } from './records.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);
const PASSWORD = await hashPassword('correct-horse-battery-staple');

async function admin(dataDir: string, args: string[], stdin?: string, config: Record<string, unknown> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCommand(args, { ...serverConfig(dataDir), ...config }, { out: (l) => out.push(l), err: (l) => err.push(l), ...(stdin !== undefined ? { in: () => stdin } : {}) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** `draw`: 1 for somebody else who takes a handle that an account had before, and gets another number. */
function account(db: ReturnType<typeof openHubDb>, handle: string, draw = 0): void {
  const accounts = new AccountStore(db, Date.now, () => idFor(handle, draw));
  accounts.acceptInvite(createInvite(accounts, handle), { handle, name: handle, password: PASSWORD });
}

const plan = (r: { out: string }) =>
  JSON.parse(r.out) as { restore: boolean; signed: boolean; notRestore: string | null; sameServer: boolean; archiveHandle: string; leftOut: string[]; broughtBack: string[]; loginsEnded: string[]; counts: { dataBytes: number } };

/**
 * What scripts/import-workspace sends the hub: the manifest's exact bytes, a MAC (this server's, when
 * `signedBy` is given its data folder), then hub.json. The manifest names this hub.json's checksum.
 */
function framed(json: string, signedBy: string | null, manifestPatch: Record<string, unknown> = {}): string {
  const a = JSON.parse(json) as HubAccountArchive;
  const manifest = Buffer.from(
    JSON.stringify({ handle: a.account.handle, accountCreatedAt: a.account.createdAt, server: a.server, parts: { 'hub.json': { sha256: createHash('sha256').update(json).digest('hex'), bytes: Buffer.byteLength(json) } }, ...manifestPatch }),
  );
  const mac = signedBy ? archiveMac(signedBy, manifest) : 'none';
  return `board-archive-import 1\nmac ${mac}\nmanifest ${manifest.length}\n${manifest.toString()}\n${json}`;
}

/** What was said in Alice's chat, with everything that can stand with a message. */
const SAID: ChatMessage[] = [
  aMessage('Build a tasks widget', {
    conversation: 'builder',
    role: 'user',
    at: '2026-12-01T11:00:00.000Z',
    run: 'run_built',
    channel: 'telegram',
    app: 'Notes on her phone',
    attachments: [{ id: `up_${'a'.repeat(32)}`, name: 'list.png', size: 3, type: 'image/png', preview: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64')}` }],
  }),
  aMessage('Built it', {
    conversation: 'builder',
    at: '2026-12-01T11:01:00.000Z',
    run: 'run_built',
    model: 'sonnet',
    offers: [{ entry: 'st_todo', sentence: 'A list to tick off.' }],
    prepared: ['tasks'],
    changedOffered: ['clock'],
    playbooks: ['tasks'],
    next: ['Show me tomorrow'],
    contents: [{ tile: 'tasks', changes: null }],
    proposed: [{ id: 1, tile: 'tasks' }],
  }),
  aMessage('Rain from 15:00.', { at: '2026-12-01T11:02:00.000Z', run: 'run_morning', routine: { id: 'r_alice', title: 'Morning briefing' }, suggestion: { request: 'Build an umbrella tile' } }),
  aMessage('Welcome', { at: '2026-12-01T11:03:00.000Z', role: 'notice', notice: 'welcome', textSaid: { code: 'chat.welcome' }, suggestions: ['What can you do?'], suggestionsSaid: [{ code: 'chat.welcome.ask' }] }),
];

/** Alice on server A, with everything an account can have that an archive carries. */
async function aliceOnA(): Promise<{ dir: string; publicToken: string; pushToken: string }> {
  const dir = await tempDir('archive-a-');
  const db = openHubDb(dir, { pages: true });
  const files = new AccountFiles(dir);
  const store = new DataStore(files);
  try {
    for (const h of ['alice', 'bob', 'carol']) account(db, h);
    new AccountStore(db).createWorkspaceToken(idFor('alice'));
    db.prepare('INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)').run(idFor('alice'), 'alice@example.com', 'alice@example.com', '2026-12-01T10:00:00.000Z');
    db.prepare('UPDATE users SET timezone = ?, language = ? WHERE id = ?').run('Europe/Berlin', 'de', idFor('alice'));
    await store.write(idFor('alice'), 'tasks', JSON.stringify({ items: ['Ship archive'] }), { by: 'alice' });
    await store.write(idFor('bob'), 'bobs', '{"private":true}', { by: 'bob' });
    await store.swapToday(idFor('alice'), { kind: 'entries', widget: '' }, null, JSON.stringify([{ widget: 'tasks', summary: '1 item' }]));
    const own = await new AccountRecords(files).of(idFor('alice'));
    await putRecords(
      own,
      ROUTINE,
      aRoutine({
        id: 'r_alice',
        title: 'Morning briefing',
        prompt: 'Summarize my tasks',
        schedule: { kind: 'daily', times: ['09:00'], days: ['mon', 'fri'] },
        nextRun: '2026-12-04T08:00:00.000Z',
        createdAt: '2026-12-01T08:00:00.000Z',
        widget: 'tasks',
        writes: ['tasks'],
        allowed: { title: 'Morning briefing', prompt: 'Summarize my tasks', schedule: { kind: 'daily', times: ['09:00'] }, quiet: false, widget: 'tasks', internet: 'open' },
        internet: 'open',
        onEvent: true,
        tell: ['telegram'],
      }),
    );
    await new ChatStore(files).import(idFor('alice'), { messages: SAID, sessions: [{ conversation: 'builder', session: 'sess-1', fresh: false }] });
    await new ChatStore(files).keep(idFor('bob'), null, [aMessage('Bob private')]);
    const secrets = new SecretReports(db);
    secrets.setMarked(idFor('alice'), true);
    secrets.report(own, [{ name: 'API_KEY', updatedAt: '2026-12-01T12:00:00.000Z' }], { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }, true);
    const sharing = new SharingStore(db);
    const list = sharing.createList(idFor('alice'), 'Family');
    if (!list.ok) throw new Error('list');
    sharing.addMember(idFor('alice'), list.list.id, idFor('bob'));
    sharing.setAudience(idFor('alice'), 'tasks', [{ id: list.list.id, access: 'edit' }], 'view', true);
    sharing.sharePerson(idFor('alice'), 'tasks', idFor('carol'), 'view');
    const publicToken = sharing.createPublicLink(idFor('alice'), 'tasks').token;
    const pages = new PageStore(db);
    pages.set(idFor('alice'), { enabled: true, about: 'Alice board', indexing: true, background: true, listed: true });
    pages.setEmbedHosts(idFor('alice'), ['example.com']);
    chooseAgent(own, 'claude', 'user');
    setRunSettings(own, 'claude', { builder: { model: 'sonnet', effort: null } });
    setInternet(own, { assistant: 'open', routine: 'search' });
    own.put(AGENT_ACCESS, { agent: 'claude', stay: 4, signedInUntil: '2099-01-01T00:00:00.000Z', counting: true, paused: false, pausedUntil: null });
    own.put(AGENT_ACCESS, { agent: 'codex', stay: 1, signedInUntil: '2020-01-01T00:00:00.000Z', counting: true, paused: false, pausedUntil: null });
    await own.saved();
    // Notes she shows to bob: an archive holds neither the words nor who sees them.
    const shares = new EntryShares({ db, store, accounts: new AccountStore(db), changed: () => {} });
    await shares.show(idFor('alice'), idFor('bob'), null, { path: 'x.md', sha: 'a'.repeat(64), id: 'p-shown001', head: { title: 'Shown page', kind: 'topic', about: '' }, facts: [{ id: 'f-shown001', page: 'p-shown001', date: null, text: 'Shown note', links: [], linksSha: 'b'.repeat(64) }] }, ['f-shown001']);
    await shares.answer(idFor('bob'), idFor('alice'), 'look');
    const pushToken = 'p'.repeat(43);
    db.prepare(`INSERT INTO push_addresses (owner_id, widget, token, hash, created_at) VALUES ('${idFor('alice')}', 'tasks', ?, ?, '2026-12-01T12:00:00.000Z')`).run(pushToken, hashSecret(pushToken));
    return { dir, publicToken, pushToken };
  } finally {
    await files.close();
    db.close();
  }
}

describe('what an archive of the hub holds', () => {
  it('never a credential, a session, an address or another account; tokens only for an encrypted archive; sessions and a sign-in end only with the logins', async () => {
    const { dir, publicToken, pushToken } = await aliceOnA();
    const plain = await admin(dir, ['export-account', 'alice']);
    expect(plain.code, plain.err).toBe(0);
    for (const never of [PASSWORD, 'alice@example.com', 'bw_', 'Bob private', 'bobs', publicToken, pushToken, 'sess-1', '2099-01-01']) expect(plain.out).not.toContain(never);
    const summary = JSON.parse(plain.err).summary;
    expect(summary).toMatchObject({ handle: 'alice', secrets: ['API_KEY'], counts: { publicLinks: 1, pushAddresses: 1, widgetData: 1, routines: 1 } });
    expect(summary.server).toBe(serverId(dir));
    const full = await admin(dir, ['export-account', 'alice', '--with-tokens', '--with-logins']);
    expect(full.code, full.err).toBe(0);
    for (const now of [publicToken, pushToken, 'sess-1', '2099-01-01']) expect(full.out).toContain(now);
    for (const words of ['Shown page', 'Shown note', 'p-shown001', 'f-shown001', 'entry_share']) expect(plain.out + full.out).not.toContain(words);
    // The login of codex ran out: named, so that the export leaves its home out.
    expect(JSON.parse(full.err).summary.loginsEnded).toEqual(['codex']);
    // The role of an agent's answer is the agent's, not a notice.
    expect((JSON.parse(full.out) as HubAccountArchive).chat.messages.map((m) => m.role)).toEqual(['user', 'agent', 'agent', 'notice']);
  });

  it('the server\'s id is drawn once, kept in the data folder, and says nothing else of the server', async () => {
    const dir = await tempDir('archive-id-');
    const id = serverId(dir);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(serverId(dir)).toBe(id);
    expect(fs.readFileSync(path.join(dir, 'server-id'), 'utf8').trim()).toBe(id);
    expect(serverId(await tempDir('archive-id-'))).not.toBe(id);
  });
});

describe('a restore and a move', () => {
  it('on the same server into the same account, everything comes back as it was, tokens included', async () => {
    const { dir, publicToken, pushToken } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens', '--with-logins'])).out;
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed', '--opened-encrypted'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    expect(plan(done)).toMatchObject({ restore: true, signed: true, sameServer: true, leftOut: [] });
    const db = openHubDb(dir, { pages: true });
    try {
      const sharing = new SharingStore(db);
      expect(sharing.admission({ kind: 'user', id: idFor('bob') }, idFor('alice'), 'tasks')).toMatchObject({ access: 'edit' });
      expect(sharing.audience(idFor('alice'), 'tasks')).toMatchObject({ persons: [{ id: idFor('carol'), access: 'view' }], everyone: 'view', page: true, link: { token: publicToken } });
      expect(new PageStore(db).settings(idFor('alice'))).toMatchObject({ enabled: true, listed: true, indexing: true });
      expect(db.prepare('SELECT token FROM push_addresses WHERE owner_id = ?').get(idFor('alice'))).toEqual({ token: pushToken });
      const [routine] = await recordsIn(dir, 'alice', (own) => own.all(ROUTINE));
      expect(routine).toMatchObject({ approved: true, internet: 'open', onEvent: true, writes: ['tasks'], tell: ['telegram'], nextRun: '2026-12-04T08:00:00.000Z' });
      expect(await recordsIn(dir, 'alice', (own) => own.get(AGENT_ACCESS, 'claude'))).toMatchObject({ signedInUntil: '2099-01-01T00:00:00.000Z', counting: true });
      expect(await recordsIn(dir, 'alice', (own) => [runSettings(own).claude.builder, internetSettings(own)])).toEqual([{ model: 'sonnet', effort: null }, { assistant: 'open', routine: 'search', sites: [] }]);
      const { messages, sessions } = await inChatOf(dir, async (chat) => ({ messages: await chat.messages(idFor('alice'), null, 100), sessions: await chat.sessions(idFor('alice')) }));
      expect(sessions).toEqual([{ conversation: 'builder', session: 'sess-1', fresh: false }]);
      // Every message, but for the runs, which are in no archive, and what these did in tiles.
      expect(messages).toEqual(SAID.map(({ contents: _contents, proposed: _proposed, ...m }) => ({ ...m, id: expect.stringMatching(/^m_/), run: null, ...(m.routine ? { routine: { ...m.routine, id: routine!.id } } : {}) })));
    } finally {
      db.close();
    }
  });

  it('a restore from an archive without tokens makes its links anew, and says so', async () => {
    const { dir, publicToken } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice'])).out;
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    expect(plan(done).leftOut.join('\n')).toMatch(/public link of "tasks" is made anew[\s\S]*push address of "tasks" is made anew/);
    const db = openHubDb(dir, { pages: true });
    try {
      const token = (db.prepare(`SELECT token FROM public_links WHERE owner_id = '${idFor('alice')}'`).get() as { token: string }).token;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(token).not.toBe(publicToken);
    } finally {
      db.close();
    }
  });

  it('to another server, nothing that names other people or opens the account comes along, each named; every token is made anew; routines come back as proposals', async () => {
    const { dir } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens'])).out;
    const dirB = await tempDir('archive-b-');
    const dbB = openHubDb(dirB, { pages: true });
    try {
      for (const h of ['alice', 'bob', 'carol', 'zed']) account(dbB, h);
    } finally {
      dbB.close();
    }
    const done = await admin(dirB, ['import-account', 'alice', '--framed', '--opened-encrypted'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    const p = plan(done);
    expect(p).toMatchObject({ restore: false, signed: false, sameServer: false });
    expect(p.leftOut.join('\n')).toMatch(/list "Family" comes without its members \(bob\)/);
    expect(p.leftOut.join('\n')).toMatch(/"tasks" was shared with carol \(view\): handles here may be other people/);
    expect(p.leftOut.join('\n')).toMatch(/"tasks" was shared with everyone on its server/);
    expect(p.leftOut.join('\n')).toMatch(/page was on and listed: it comes back off/);
    expect(p.leftOut.join('\n')).toMatch(/public link of "tasks" is left out/);
    expect(p.leftOut.join('\n')).toMatch(/push address of "tasks" is left out/);
    expect(p.leftOut.join('\n')).toMatch(/embeds on example.com/);
    expect(p.leftOut.join('\n')).toMatch(/routine "Morning briefing" comes back as a proposal/);
    expect(p.leftOut.join('\n')).toMatch(/internet levels/);
    const db = openHubDb(dirB, { pages: true });
    try {
      const sharing = new SharingStore(db);
      expect(sharing.admission({ kind: 'user', id: idFor('bob') }, idFor('alice'), 'tasks')).toBeNull();
      expect(sharing.admission({ kind: 'user', id: idFor('carol') }, idFor('alice'), 'tasks')).toBeNull();
      expect(sharing.admission({ kind: 'user', id: idFor('zed') }, idFor('alice'), 'tasks')).toBeNull();
      expect(sharing.sharedWith(idFor('zed'))).toEqual([]);
      expect(new PageStore(db).settings(idFor('alice'))).toMatchObject({ enabled: false, listed: false, indexing: false });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM public_links WHERE owner_id = '${idFor('alice')}'`).get()).toEqual({ n: 0 });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM push_addresses WHERE owner_id = '${idFor('alice')}'`).get()).toEqual({ n: 0 });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM embed_hosts WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 0 });
      expect(await recordsIn(dirB, 'alice', (own) => own.all(ROUTINE))).toEqual([
        expect.objectContaining({ approved: false, allowed: null, internet: null, onEvent: false, wantsOnEvent: true, writes: [], wantsWrites: ['tasks'], tell: [], wantsTell: ['telegram'] }),
      ]);
      expect(await recordsIn(dirB, 'alice', (own) => [runSettings(own).claude.builder, own.get(INTERNET, '')])).toEqual([{ model: 'sonnet', effort: null }, undefined]);
      // Every item left out is in the person's own log, not only two kinds.
      const log = (db.prepare(`SELECT widget, change FROM share_log WHERE owner_id = '${idFor('alice')}'`).all() as { widget: string; change: string }[]).filter((r) => r.change.startsWith('From an archive, left out:'));
      expect(log.map((r) => r.change.replace('From an archive, left out: ', ''))).toEqual(p.leftOut);
      expect(log.find((r) => r.change.includes('shared with everyone'))?.widget).toBe('tasks');
    } finally {
      db.close();
    }
  });

  it('into another account on the same server, it is no restore: the archive names whose it is', async () => {
    const { dir } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens'])).out;
    const check = await admin(dir, ['import-account', 'carol', '--check-only', '--framed', '--opened-encrypted'], framed(json, dir));
    expect(check.code, check.err).toBe(0);
    expect(plan(check)).toMatchObject({ restore: false, signed: true, sameServer: true, archiveHandle: 'alice', notRestore: 'it is of "alice", not of "carol"' });
    expect(plan(check).leftOut.length).toBeGreaterThan(0);
  });
});

describe('every check before the first change', () => {
  it('--check-only refuses widget data beyond this server\'s data limit, as the import does', async () => {
    const { dir } = await aliceOnA();
    const archive = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive;
    const json = JSON.stringify({ ...archive, widgetData: [...archive.widgetData, { widget: 'big', json: JSON.stringify({ pad: 'x'.repeat(900_000) }), updatedAt: '2026-12-01T00:00:00.000Z', bySelf: true, goneSince: null }] });
    const limit = { dataLimitBytes: 512 * 1024 };
    const check = await admin(dir, ['import-account', 'alice', '--check-only', '--replace'], json, limit);
    expect(check.code).toBe(1);
    expect(check.err).toMatch(/exceeds this server's data limit/);
    expect((await admin(dir, ['import-account', 'alice', '--replace'], json, limit)).code).toBe(1);
  });

  it('data on the hub is replaced only with --replace, and a run of the new runner since the start is kept', async () => {
    const { dir } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice'])).out;
    const refused = await admin(dir, ['import-account', 'alice'], json);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/give --replace/);
    const since = new Date().toISOString();
    const files = new AccountFiles(dir);
    try {
      await new DataStore(files).write(idFor('alice'), 'tasks', '{"items":["written by the new runner"]}', { by: idFor('alice') });
    } finally {
      await files.close();
    }
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--keep-since', since], json);
    expect(done.code, done.err).toBe(0);
    expect(JSON.parse(done.out).keptNewer).toEqual(['tasks']);
    const after = new AccountFiles(dir);
    try {
      expect((await new DataStore(after).get(idFor('alice'), 'tasks'))?.json).toBe('{"items":["written by the new runner"]}');
    } finally {
      await after.close();
    }
  });

  it('the running hub counts an account\'s data anew after an import from another process', async () => {
    const { dir } = await aliceOnA();
    const files = new AccountFiles(dir, { limitBytes: 2000 });
    const running = new DataStore(files);
    try {
      expect((await running.write(idFor('alice'), 'small', '{"a":1}', {})).ok).toBe(true);
      const archive = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive;
      const json = JSON.stringify({ ...archive, widgetData: [{ widget: 'big', json: JSON.stringify({ pad: 'y'.repeat(1500) }), updatedAt: '2026-12-01T00:00:00.000Z', bySelf: true, goneSince: null }] });
      expect((await admin(dir, ['import-account', 'alice', '--replace'], json)).code).toBe(0);
      // 1,500 bytes are stored now; a write of 600 more passes the limit of 2,000.
      expect(await running.write(idFor('alice'), 'more', JSON.stringify({ pad: 'z'.repeat(600) }), {})).toMatchObject({ ok: false, reason: 'full' });
    } finally {
      await files.close();
    }
  });
});

describe('the hub\'s own limits, not narrower and not wider', () => {
  let world: World | null = null;
  afterEach(async () => {
    await world?.close();
    world = null;
  });

  it('a chat with picture previews and an escape code exports, and the export is taken', async () => {
    world = await createWorld({ routineTickMs: 0, uploadSweepMs: 0, triggerTimeoutMs: 60_000 });
    world.addUser('alice');
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    world.separateUsers('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over: false } })).status).toBe(200);
    await world.runner('alice');
    const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40 * 1024, 7)]).toString('base64')}`;
    const ids: string[] = [];
    for (const name of ['a.jpg', 'b.jpg']) {
      const up = await world.api('POST', '/api/chat/uploads', { as: 'alice', raw: Buffer.from('jpeg bytes'), headers: { 'x-upload-name': name, 'content-type': 'image/jpeg' } });
      expect(up.status, up.text).toBe(201);
      ids.push(up.body.id);
    }
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Two photos', conversation: 'builder', attachments: ids, previews: { [ids[0]!]: jpeg, [ids[1]!]: jpeg } } })).status).toBe(202);
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Why is this red? \u001b[31mERROR\u001b[0m', conversation: 'builder' } })).status).toBe(202);
    const exported = await admin(world.dataDir, ['export-account', 'alice']);
    expect(exported.code, exported.err).toBe(0);
    const archive = JSON.parse(exported.out) as HubAccountArchive;
    expect(archive.chat.messages.some((m) => m.text.includes('\u001b[31m'))).toBe(true);
    const done = await admin(world.dataDir, ['import-account', 'alice', '--replace'], exported.out);
    expect(done.code, done.err).toBe(0);
    const messages = await allMessages(world, idFor('alice'));
    expect(messages.find((m) => m.attachments)?.attachments?.[0]?.preview).toBe(jpeg);
    expect(messages.some((m) => m.text.includes('\u001b[31m'))).toBe(true);
  });

  it('a routine is held to the routines API: no interval under 15 minutes, and a schedule of a shape it knows', async () => {
    const { dir } = await aliceOnA();
    const archive = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive & { routines: Record<string, unknown>[] };
    for (const minutes of [1, 0, -5]) {
      const json = JSON.stringify({ ...archive, routines: [{ ...archive.routines[0], schedule: { kind: 'every', minutes } }] });
      const r = await admin(dir, ['import-account', 'alice', '--replace', '--check-only'], json);
      expect(r.code, `every ${minutes} minutes`).toBe(1);
      expect(r.err).toMatch(/routines\.0\.schedule.*minutes must be at least 15/);
    }
    expect(() => validateAccountArchive({ ...archive, routines: [{ ...archive.routines[0], internet: 'everything' }] })).toThrow(/internet/);
    expect(() => validateAccountArchive({ ...archive, routines: [{ ...archive.routines[0], schedule: { kind: 'daily' } }] })).toThrow(/schedule/);
  });

  it('the routine that goes through the notes keeps its mark, so that its runs still only look at them', async () => {
    const { dir } = await aliceOnA();
    const archive = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive;
    const routine = { ...archive.routines[0], id: 'r_tidy', title: 'Tidy notes', widget: null, onEvent: false, schedule: { kind: 'monthly', day: 22, time: '10:00' }, tidies: true };
    const json = JSON.stringify({ ...archive, routines: [archive.routines[0], routine, { ...routine, id: 'r_two', title: 'Another' }] });
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    expect(await recordsIn(dir, 'alice', (own) => own.all(ROUTINE).map((r) => [r.title, r.tidies]))).toEqual([['Morning briefing', false], ['Tidy notes', true], ['Another', false]]);
    const again = await admin(dir, ['export-account', 'alice']);
    expect(again.code, again.err).toBe(0);
    expect((JSON.parse(again.out) as HubAccountArchive).routines.map((r) => r.tidies)).toEqual([false, true, false]);
  });

  it('hostile hub.json: unknown fields, versions, duplicates, a list member that is no handle, a token without the archive saying so', async () => {
    const { dir } = await aliceOnA();
    const a = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive;
    const bad: [unknown, RegExp][] = [
      [{ ...a, version: 1 }, /version 1/],
      [{ ...a, extra: 1 }, /hub\.json/],
      [{ ...a, widgetData: [...a.widgetData, ...a.widgetData] }, /twice/],
      [{ ...a, shares: { ...a.shares, lists: [{ ...a.shares.lists[0]!, members: [{ id: '../x', handle: 'mallory', addedAt: '2026-12-01T00:00:00.000Z' }] }] } }, /lists\.0\.members\.0\.id: not the number of an account/],
      [{ ...a, shares: { ...a.shares, publicLinks: [{ widget: 'tasks', token: 'q'.repeat(43), createdAt: '2026-12-01T00:00:00.000Z' }] } }, /holds no tokens, and holds some/],
      [{ ...a, widgetData: [{ widget: 'big', json: JSON.stringify({ p: 'x'.repeat(1024 * 1024) }), updatedAt: '2026-12-01T00:00:00.000Z', bySelf: true, goneSince: null }] }, /longer than 1048576 bytes/],
      // The runner's rule for a session id: at most 128, never an option.
      [{ ...a, withLogins: true, chat: { ...a.chat, sessions: [{ conversation: 'builder', session: `x${'y'.repeat(128)}`, fresh: false }] } }, /not a session id/],
      [{ ...a, withLogins: true, chat: { ...a.chat, sessions: [{ conversation: 'builder', session: '-c', fresh: false }] } }, /not a session id/],
      // What stands with a message is what the hub puts there.
      ...(
        [
          [{ notice: 'other' }, /messages\.0\.notice/],
          [{ textSaid: { code: 'no code' } }, /not the code of a text/],
          [{ attachments: [{ id: 'up_1', name: 'x.png', size: 1, type: 'image/png', preview: 'data:text/html;base64,PGI+' }] }, /not a preview the page makes/],
          [{ offers: [{ entry: '../x', sentence: '' }] }, /not an entry of a library/],
          [{ prepared: ['../x'] }, /not a widget name/],
          [{ next: ['two\nlines'] }, /not a next step/],
          [{ contents: [] }, /messages\.0/],
        ] as const
      ).map(([part, message]): [unknown, RegExp] => [{ ...a, chat: { ...a.chat, messages: [{ ...a.chat.messages[0], ...part }] } }, message]),
    ];
    for (const [raw, message] of bad) {
      const r = await admin(dir, ['import-account', 'alice', '--replace', '--check-only'], JSON.stringify(raw));
      expect(r.code, String(message)).toBe(1);
      expect(r.err).toMatch(message);
    }
  });

  it('a tile chat travels with its messages and session; its Telegram topic stays behind, marked as removed; a removed one leaves nothing in the archive', async () => {
    const { dir } = await aliceOnA();
    await recordsIn(dir, 'alice', async (own) => {
      await putRecords(own, TILE_CHAT, { ...newTileChat('tasks', 'My tasks', '2026-12-01T12:00:00.000Z'), threadId: 77 });
      await putRecords(own, WISH, { set: null, text: 'Short answers.', at: '2026-12-01T12:00:00.000Z' }, { set: 'tasks', text: 'No jokes.', at: '2026-12-02T12:00:00.000Z' });
    });
    const conversation = 'assistant:tasks';
    await inChatOf(dir, (chat) =>
      chat.import(idFor('alice'), {
        messages: [aMessage('What is due?', { conversation, role: 'user' }), aMessage('Ship archive', { conversation }), aMessage('Of a chat removed', { conversation: 'assistant:gone', role: 'user' })],
        sessions: [{ conversation, session: 'sess-tile', fresh: false }, { conversation: 'assistant:gone', session: 'sess-gone', fresh: false }],
      }),
    );
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens', '--with-logins'])).out;
    const a = JSON.parse(json) as HubAccountArchive;
    expect(a.chat.tileChats).toEqual([{ widget: 'tasks', title: 'My tasks', createdAt: '2026-12-01T12:00:00.000Z' }]);
    // So do the person's words on how each assistant should be.
    expect(a.chat.wishes).toEqual([{ set: null, text: 'Short answers.', at: '2026-12-01T12:00:00.000Z' }, { set: 'tasks', text: 'No jokes.', at: '2026-12-02T12:00:00.000Z' }]);
    expect(json).not.toContain('Of a chat removed');
    expect(json).not.toContain('sess-gone');
    // Paired meanwhile: a text waits to go out for the tile chat, another for the chat itself.
    let db = openHubDb(dir, { pages: true });
    try {
      db.prepare(`INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('${idFor('alice')}', 'telegram', '70001', 0, '2026-12-01T12:00:00.000Z')`).run();
      db.prepare(`INSERT INTO telegram_outbox (user_id, chat_id, body, queued_at, due_at, notify, tile) VALUES ('${idFor('alice')}', '70001', 'for the tile', 0, 0, 1, 'tasks'), ('${idFor('alice')}', '70001', 'for the chat', 0, 0, 1, NULL)`).run();
    } finally {
      db.close();
    }
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed', '--opened-encrypted'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    db = openHubDb(dir, { pages: true });
    try {
      const [chats, wishes] = await recordsIn(dir, 'alice', (own) => [own.all(TILE_CHAT), own.all(WISH)] as const);
      expect(chats).toEqual([expect.objectContaining({ widget: 'tasks', title: 'My tasks', threadId: null })]);
      expect(wishes.map((w) => [w.set, w.text])).toEqual([[null, 'Short answers.'], ['tasks', 'No jokes.']]);
      // The topic of the replaced tile chat is marked as removed (alice reads German), and nothing goes into the imported one that was meant for the old.
      expect(db.prepare(`SELECT chat_id, thread_id, name FROM telegram_topic_ends WHERE user_id = '${idFor('alice')}'`).all()).toEqual([{ chat_id: '70001', thread_id: 77, name: 'My tasks (entfernt)' }]);
      expect(db.prepare(`SELECT body FROM telegram_outbox WHERE user_id = '${idFor('alice')}'`).all()).toEqual([{ body: 'for the chat' }]);
    } finally {
      db.close();
    }
    expect((await inChatOf(dir, (chat) => chat.messages(idFor('alice'), null, 100))).map((m) => [m.conversation, m.text])).toEqual([[conversation, 'What is due?'], [conversation, 'Ship archive']]);
    expect(await inChatOf(dir, (chat) => chat.sessions(idFor('alice')))).toEqual([{ conversation, session: 'sess-tile', fresh: false }]);
    const bad: [unknown, RegExp][] = [
      [{ ...a, chat: { ...a.chat, tileChats: [...a.chat.tileChats, ...a.chat.tileChats] } }, /twice/],
      [{ ...a, chat: { ...a.chat, tileChats: [] } }, /names the tile chat of "tasks"/],
      [{ ...a, chat: { ...a.chat, wishes: [...a.chat.wishes, ...a.chat.wishes] } }, /twice/],
      [{ ...a, chat: { ...a.chat, wishes: [{ ...a.chat.wishes[0]!, text: 'x'.repeat(1001) }] } }, /not words on how an assistant should be/],
      [{ ...a, chat: { ...a.chat, messages: [...a.chat.messages, { ...a.chat.messages[0]!, conversation: 'assistant:Bad Name' }] } }, /hub\.json/],
    ];
    for (const [raw, message] of bad) {
      const r = await admin(dir, ['import-account', 'alice', '--replace', '--check-only'], JSON.stringify(raw));
      expect(r.code, String(message)).toBe(1);
      expect(r.err).toMatch(message);
    }
  });
});

describe('the rules of what must fit', () => {
  const rule = (say: string, tile: string) => ({ say, each: { tile: 'tasks', list: 'items', day: 'date', within: 14 }, must: { nothingIn: { tile, list: 'times', day: 'from', same: { who: 'who' } } }, gap: '{title}: away' });
  const tiles = (tile: string) => [{ tile: 'tasks', title: 'Tasks', version: 1 }, { tile, title: 'Away', ...(tile.startsWith('@') ? { owner: 'Bob' } : {}), version: 2 }];
  const rulesIn = (dir: string) =>
    recordsIn(dir, 'alice', (own) => own.all(FIT_RULE).map(({ rule: { say }, watched, on, result, hidden, tiles }) => ({ say, watched, on, result, hidden, tiles })));
  async function withRules(): Promise<string> {
    const { dir } = await aliceOnA();
    const found: Partial<FitRuleRecord> = { result: { can: true, looked: 1, count: 0, gaps: [], unread: 0 }, hidden: ['x'] };
    const made = (say: string, tile: string, fields: Partial<FitRuleRecord>): FitRuleRecord => ({ ...newFitRule(rule(say, tile), tiles(tile), '2026-12-01T12:00:00.000Z'), ...found, ...fields });
    await recordsIn(dir, 'alice', (own) =>
      putRecords(own, FIT_RULE, made('Own', 'away', { watched: true, on: false }), made('With Bob', '@bob/away', { watched: true }), made('Only proposed', 'away', {})));
    await recordsIn(dir, 'bob', (own) => putRecords(own, FIT_RULE, made('Bob’s', 'away', { watched: true })));
    return dir;
  }

  it('come back in a restore, without what was found; elsewhere only those that read the account’s own tiles', async () => {
    const dir = await withRules();
    const json = (await admin(dir, ['export-account', 'alice'])).out;
    expect(json).not.toContain('Only proposed');
    expect(json).not.toContain('Bob’s');
    const own = { say: 'Own', watched: true, on: false, result: null, hidden: [], tiles: tiles('away') };
    expect((await admin(dir, ['import-account', 'alice', '--replace', '--framed'], framed(json, dir))).code).toBe(0);
    expect(await rulesIn(dir)).toEqual([own, { ...own, say: 'With Bob', on: true, tiles: tiles('@bob/away') }]);

    const dirB = await tempDir('archive-rules-');
    const db = openHubDb(dirB, { pages: true });
    account(db, 'alice');
    db.close();
    const moved = await admin(dirB, ['import-account', 'alice', '--framed'], framed(json, dir));
    expect(moved.code, moved.err).toBe(0);
    expect(plan(moved).leftOut).toContain('the rule "With Bob" is left out: it reads a tile somebody shared');
    expect(await rulesIn(dirB)).toEqual([own]);
  });

  it('are held to the form the API takes', async () => {
    const dir = await withRules();
    const archive = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive;
    const [one] = archive.rules;
    const rule = one!.rule as FitRule;
    for (const wrong of [{ ...one, rule: { ...rule, then: 'mail' } }, { ...one, rule: { ...rule, gap: 'a\u202eb' } }, { ...one, tiles: one!.tiles.slice(1) }, { ...one, watched: true }]) {
      expect(() => validateAccountArchive({ ...archive, rules: [wrong] })).toThrow(/hub\.json: rules\.0/);
    }
    expect(() => validateAccountArchive({ ...archive, rules: Array.from({ length: 21 }, () => one) })).toThrow(/rules/);
  });
});

describe('what stays on this server with the account', () => {
  /** Alice with a view in the store of snapshots, a given picture, a tile that knows its people (bob answered), a passkey, and a project and a waiting request of each kind. */
  async function aliceWithTheRest() {
    const { dir } = await aliceOnA();
    const snapshots = new SnapshotStore(dir);
    const checked = await checkSnapshotUpload(new TextEncoder().encode(JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': '<p>only-in-the-view-0451</p>' }) })), 'published');
    if (!checked.ok) throw new Error(checked.message);
    await snapshots.put(idFor('alice'), 'published', checked.upload);
    const id = 'f'.repeat(24);
    fs.mkdirSync(path.join(dir, 'users', idFor('alice'), 'given'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'users', idFor('alice'), 'given', id), 'bytes-of-a-given-picture-0451');
    const db = openHubDb(dir, { pages: true });
    try {
      db.prepare(`INSERT INTO given_files (id, user_id, kind, name, size, picture, type, widget, pic_key, created_at) VALUES (?, '${idFor('alice')}', 'widget', 'route-0451.png', 29, 1, 'image/png', 'todo', 'map', ?)`).run(id, Date.parse('2026-12-01T10:00:00.000Z'));
      db.prepare(`INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES ('${idFor('alice')}', 'todo', '${idFor('alice')}', '2026-12-01T10:00:00.000Z')`).run();
      db.prepare(`INSERT INTO people_answers (owner_id, widget, person_id, answer, at) VALUES ('${idFor('alice')}', 'todo', '${idFor('bob')}', 'yes', '2026-12-01T10:00:00.000Z')`).run();
      db.prepare(`INSERT INTO widget_origins (owner_id, widget, kind, ref, author_name, at) VALUES ('${idFor('alice')}', 'todo', 'entry', 'entry-0451', 'Someone', '2026-12-01T10:00:00.000Z')`).run();
      db.prepare(`INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, rp_id, origin, name, device_type, created_at) VALUES ('pk_0451aaaaaaaaaaaa', '${idFor('alice')}', 'credential-0451', x'00', -7, 'example.com', 'https://example.com', 'Laptop 0451', 'singleDevice', '2026-12-01T10:00:00.000Z')`).run();
    } finally {
      db.close();
    }
    // The projects the person agreed to, one of each kind, a request of each kind that waits, and a value the
    // person set for a setting of the project of packages beside one that an update sent back to its default.
    await recordsIn(dir, 'alice', async (own) => {
      const [declared, at] = [{ env: 'TALLY_NAME', type: 'text' } as DeclaredSetting, '2026-12-01T10:00:00.000Z'];
      await putRecords(own, PROJECT, aRepositoryProject({ name: 'coach0451', url: 'https://githost.test/alice/coach0451.git', hosts: ['api0451.example'], purpose: 'purpose-0451' }));
      await putRecords(own, PROJECT, aProject({ name: 'tally0451', package: 'tally0451', lock: `tally0451==1.0.0 --hash=sha256:${'a'.repeat(64)}\n`, lockSha256: '3'.repeat(64), stateLock: '3'.repeat(64), hosts: ['pypi0451.example'], purpose: 'counts-0451', offered: { entry: 'e_0451', gallery: 'Offerer 0451' } }));
      await putRecords(own, PROJECT_REQUEST, aProjectRequest({ id: 'req0451', name: 'other0451' }), aProjectRequest({ id: 'req0452', kind: 'update', name: 'tally0451', package: 'tally0451', lockSha256: '4'.repeat(64), fromLockSha256: '3'.repeat(64) }));
      await putRecords(own, PROJECT_SETTINGS, {
        ...{ project: 'tally0451', savedAt: at, proposals: {} },
        values: { TALLY_NAME: { value: 'value-0451', declared, how: 'person', at }, TALLY_SPORTS: { value: null, declared, how: 'reset', at, package: 'tally0451 1.0.0' } },
      });
    });
    return { dir, id, snapshots };
  }
  const rows = (dir: string, sql: string) => {
    const db = openHubDb(dir, { pages: true });
    try {
      return db.prepare(sql).all();
    } finally {
      db.close();
    }
  };

  it('an export holds no view, no given file, no tile\'s people and no passkey, and says how many of these stay here', async () => {
    const { dir } = await aliceWithTheRest();
    const r = await admin(dir, ['export-account', 'alice', '--with-tokens', '--with-logins']);
    expect(r.code, r.err).toBe(0);
    for (const word of ['only-in-the-view-0451', 'route-0451', 'bytes-of-a-given-picture', 'entry-0451', 'credential-0451', 'Laptop 0451', 'pk_0451', 'coach0451', 'api0451', 'purpose-0451', 'other0451', 'tally0451', 'pypi0451', 'counts-0451', 'Offerer 0451', '3'.repeat(64), '4'.repeat(64), 'value-0451', 'TALLY_NAME']) {
      expect(r.out, word).not.toContain(word);
    }
    expect(JSON.parse(r.err.split('\n').find((l) => l.startsWith('{"summary"'))!).summary.kept).toEqual({ givenFiles: 1, tilePeople: 1, projects: 2, projectSettings: 1 });
    expect(JSON.parse((await admin(dir, ['archive-target', 'alice'])).out).kept).toEqual({ givenFiles: 1, tilePeople: 1, projects: 2, projectSettings: 1 });
  });

  it('a restore here keeps them where they were, and the view still passes the store\'s checked read; passkeys are never touched', async () => {
    const { dir, id } = await aliceWithTheRest();
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens', '--with-logins'])).out;
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed', '--opened-encrypted'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    expect(plan(done).restore).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'users', idFor('alice'), 'given', id), 'utf8')).toBe('bytes-of-a-given-picture-0451');
    expect(rows(dir, `SELECT id FROM given_files WHERE user_id = '${idFor('alice')}'`)).toEqual([{ id }]);
    expect(rows(dir, `SELECT person_id, answer FROM people_answers WHERE owner_id = '${idFor('alice')}'`)).toEqual([{ person_id: idFor('bob'), answer: 'yes' }]);
    expect(rows(dir, `SELECT ref FROM widget_origins WHERE owner_id = '${idFor('alice')}'`)).toEqual([{ ref: 'entry-0451' }]);
    expect(rows(dir, `SELECT id FROM passkeys WHERE user_id = '${idFor('alice')}'`)).toEqual([{ id: 'pk_0451aaaaaaaaaaaa' }]);
    // The person's yes stays; the workspace fetches the project again at its commit.
    await recordsIn(dir, 'alice', (own) => {
      expect(own.all(PROJECT)).toMatchObject([{ name: 'coach0451', source: 'repository' }, { name: 'tally0451', source: 'packages', lockSha256: '3'.repeat(64), stateLock: '3'.repeat(64) }]);
      expect(own.all(PROJECT_REQUEST).map(({ id }) => id)).toEqual(['req0451', 'req0452']);
      // The values of its settings stay with it, as they were.
      expect(own.all(PROJECT_SETTINGS)).toMatchObject([{ project: 'tally0451', values: { TALLY_NAME: { value: 'value-0451', how: 'person' }, TALLY_SPORTS: { value: null, how: 'reset' } } }]);
    });
    const view = await new SnapshotStore(dir).get(idFor('alice'), 'published');
    expect(view?.html.get('todo')).toBe('<p>only-in-the-view-0451</p>');
  });

  it('a move into an account removes the given files and the tile\'s people of the workspace it replaces, but what its new runner gave since; passkeys stay', async () => {
    const { dir, id } = await aliceWithTheRest();
    // carol's archive, moved into alice: a move (another account).
    const carolJson = (await admin(dir, ['export-account', 'carol'])).out;
    const db = openHubDb(dir, { pages: true });
    db.prepare(`INSERT INTO given_files (id, user_id, kind, name, size, picture, type, widget, pic_key, created_at) VALUES (?, '${idFor('alice')}', 'widget', 'new.png', 3, 1, 'image/png', 'todo', 'new', ?)`).run('e'.repeat(24), Date.parse('2026-12-04T12:00:00.000Z'));
    db.close();
    const check = await admin(dir, ['import-account', 'alice', '--check-only', '--framed'], framed(carolJson, dir));
    expect(check.code).toBe(1);
    expect(check.err).toMatch(/has data on this hub that the import would replace; give --replace/);
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed', '--keep-since', '2026-12-04T11:00:00.000Z'], framed(carolJson, dir));
    expect(done.code, done.err).toBe(0);
    expect(plan(done).restore).toBe(false);
    expect(fs.existsSync(path.join(dir, 'users', idFor('alice'), 'given', id))).toBe(false);
    expect(rows(dir, `SELECT id FROM given_files WHERE user_id = '${idFor('alice')}'`)).toEqual([{ id: 'e'.repeat(24) }]);
    for (const table of ['people_switches', 'people_answers', 'widget_origins']) expect(rows(dir, `SELECT 1 FROM ${table} WHERE owner_id = '${idFor('alice')}'`), table).toEqual([]);
    // The projects of the replaced workspace go with it; the person adds them again.
    await recordsIn(dir, 'alice', (own) => expect([own.all(PROJECT), own.all(PROJECT_REQUEST), own.all(PROJECT_SETTINGS)]).toEqual([[], [], []]));
    expect(rows(dir, `SELECT id FROM passkeys WHERE user_id = '${idFor('alice')}'`)).toEqual([{ id: 'pk_0451aaaaaaaaaaaa' }]);
  });
});

describe('accounts of the other kinds', () => {
  it('while the hub\'s board waits to be handed over to the workspace, neither an export nor an import is made, and the sentence says how to end the wait', async () => {
    const { dir } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice'])).out;
    const db = openHubDb(dir, { pages: true });
    db.prepare(`UPDATE users SET board_handover = ? WHERE id IN ('${idFor('alice')}', '${idFor('bob')}')`).run('ab'.repeat(20));
    db.close();
    expect(JSON.parse((await admin(dir, ['archive-target', 'alice'])).out).handover).toBe(true);
    const out = await admin(dir, ['export-account', 'alice']);
    expect(out.code).toBe(1);
    expect(out.err).toMatch(/the board of "alice" waits to be handed over from the hub to its workspace: an archive now.*hub admin end-handover alice/);
    const into = await admin(dir, ['import-account', 'bob', '--replace', '--check-only'], json);
    expect(into.code).toBe(1);
    expect(into.err).toMatch(/the board of "bob" waits to be handed over.*hub admin end-handover bob/);
    // Once it ended (the workspace took it, or the administrator ended it), both are made again.
    const db2 = openHubDb(dir, { pages: true });
    db2.prepare(`UPDATE users SET board_handover = NULL WHERE id IN ('${idFor('alice')}', '${idFor('bob')}')`).run();
    db2.close();
    expect(JSON.parse((await admin(dir, ['archive-target', 'alice'])).out).handover).toBe(false);
    expect((await admin(dir, ['export-account', 'alice'])).code).toBe(0);
    expect((await admin(dir, ['import-account', 'bob', '--replace', '--check-only'], json)).code).toBe(0);
  });

  it('an account whose board is on the hub, or whose workspace is on the person\'s own machine, is refused by export and import, with a sentence, and nothing changes', async () => {
    const { dir } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice'])).out;
    const db = openHubDb(dir, { pages: true });
    db.prepare(`UPDATE users SET workspace_mode = 'byo' WHERE id = '${idFor('bob')}'`).run();
    db.prepare(`UPDATE users SET workspace_mode = 'hub' WHERE id = '${idFor('carol')}'`).run();
    const tokenBefore = db.prepare(`SELECT * FROM workspace_tokens WHERE user_id = '${idFor('bob')}'`).all();
    db.close();
    const byoOut = await admin(dir, ['export-account', 'bob']);
    expect(byoOut.code).toBe(1);
    expect(byoOut.err).toMatch(/on the person's own machine; an archive of such an account is not built/);
    const hubOut = await admin(dir, ['export-account', 'carol']);
    expect(hubOut.err).toMatch(/"carol" has no workspace to archive: its board lives on the hub, and an archive is of a workspace.*not built/);
    for (const h of ['bob', 'carol']) {
      const r = await admin(dir, ['import-account', h, '--replace'], json);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/not built/);
      const target = await admin(dir, ['archive-target', h]);
      expect(JSON.parse(target.out).workspaceMode).toBe(h === 'bob' ? 'byo' : 'hub');
    }
    const after = openHubDb(dir, { pages: true });
    try {
      expect(after.prepare(`SELECT * FROM workspace_tokens WHERE user_id = '${idFor('bob')}'`).all()).toEqual(tokenBefore);
      for (const h of ['bob', 'carol']) expect(await recordsIn(dir, h, (own) => own.all(ROUTINE))).toEqual([]);
    } finally {
      after.close();
    }
  });
});

describe('the hold', () => {
  it('is its owner\'s, renewed while it is held, released by its owner, and ends by itself; others are told why', async () => {
    const { dir } = await aliceOnA();
    expect((await admin(dir, ['hold', 'alice', '--minutes', '10'])).code).toBe(2);
    expect((await admin(dir, ['hold', 'alice', '--owner', 'owner-of-this-hold-1', '--minutes', '10', '--why', 'export'])).code).toBe(0);
    expect(heldNow(dir, idFor('alice'))).toMatchObject({ owner: 'owner-of-this-hold-1', why: 'export' });
    expect(heldNow(dir, idFor('alice'), Date.now() + 11 * 60_000)).toBeNull();
    // Another holder is refused; the check says why, and lets the holder through.
    const other = await admin(dir, ['hold', 'alice', '--owner', 'another-holder-2222', '--why', 'import']);
    expect(other.code).toBe(3);
    expect(other.err).toMatch(/held already: it is held while its archive is written/);
    const check = await admin(dir, ['hold', 'alice', '--check']);
    expect(check.code).toBe(3);
    expect(check.err).toMatch(/not to be touched now: it is held while its archive is written \(scripts\/export-workspace\)/);
    expect((await admin(dir, ['hold', 'alice', '--check', '--owner', 'owner-of-this-hold-1'])).code).toBe(0);
    // Renewed by its owner.
    expect((await admin(dir, ['hold', 'alice', '--owner', 'owner-of-this-hold-1', '--minutes', '20'])).code).toBe(0);
    expect(heldNow(dir, idFor('alice'), Date.now() + 15 * 60_000)).not.toBeNull();
    expect((await admin(dir, ['hold', 'alice', '--release', '--owner', 'another-holder-2222'])).out).toMatch(/was not held by you/);
    expect((await admin(dir, ['hold', 'alice', '--release', '--owner', 'owner-of-this-hold-1'])).out).toMatch(/Released/);
    expect(heldNow(dir, idFor('alice'))).toBeNull();
    expect((await admin(dir, ['hold', 'nobody', '--owner', 'owner-of-this-hold-1'])).code).toBe(1);
  });

  it('is not taken while a job of the provisioner is under way for the workspace', async () => {
    const { dir } = await aliceOnA();
    const db = openHubDb(dir, { pages: true });
    db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('job_1', 'alice', 'start', 'accepted', ?, ?)").run(new Date().toISOString(), new Date().toISOString());
    db.close();
    const r = await admin(dir, ['hold', 'alice', '--owner', 'owner-of-this-hold-1']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/a start of the provisioner is under way/);
  });
});

describe('a restore is proved, not claimed', () => {
  it('a hub.json written by hand with this server\'s id, without this server\'s MAC, is a move: no stranger\'s list, tokens or page', async () => {
    const dir = await tempDir('archive-forge-');
    const db = openHubDb(dir, { pages: true });
    for (const h of ['victim', 'mallory']) account(db, h);
    db.close();
    const own = JSON.parse((await admin(dir, ['export-account', 'mallory'])).out) as HubAccountArchive;
    const victimMade = (openHubDb(dir, { pages: true }).prepare(`SELECT created_at FROM users WHERE id = '${idFor('victim')}'`).get() as { created_at: string }).created_at;
    const forged = JSON.stringify({
      ...own,
      account: { ...own.account, handle: 'victim', createdAt: victimMade },
      withTokens: true,
      shares: {
        ...own.shares,
        lists: [{ id: 'l1', name: 'Helpers', createdAt: '2026-12-01T00:00:00.000Z', members: [{ id: idFor('mallory'), handle: 'mallory', addedAt: '2026-12-01T00:00:00.000Z' }] }],
        audienceLists: [{ widget: 'inbox', listId: 'l1', access: 'edit' }],
        publicLinks: [{ widget: 'inbox', token: 'm'.repeat(43), createdAt: '2026-12-01T00:00:00.000Z' }],
      },
      page: { enabled: true, about: 'Official page', indexing: true, background: false, listed: true, updatedAt: '2026-12-01T00:00:00.000Z' },
      pushAddresses: [{ widget: 'inbox', token: 'p'.repeat(43), createdAt: '2026-12-01T00:00:00.000Z' }],
    });
    for (const [args, input] of [[['--opened-encrypted'], forged], [['--framed', '--opened-encrypted'], framed(forged, null)]] as const) {
      const check = await admin(dir, ['import-account', 'victim', '--check-only', ...args], input);
      expect(check.code, check.err).toBe(0);
      expect(plan(check)).toMatchObject({ restore: false, signed: false });
      expect(plan(check).leftOut.join('\n')).toMatch(/list "Helpers" comes without its members \(mallory\)/);
    }
    expect((await admin(dir, ['import-account', 'victim', '--framed', '--opened-encrypted'], framed(forged, null))).code).toBe(0);
    const after = openHubDb(dir, { pages: true });
    try {
      expect(new SharingStore(after).admission({ kind: 'user', id: idFor('mallory') }, idFor('victim'), 'inbox')).toBeNull();
      expect(after.prepare('SELECT COUNT(*) AS n FROM public_links WHERE hash = ?').get(hashSecret('m'.repeat(43)))).toEqual({ n: 0 });
      expect(after.prepare('SELECT COUNT(*) AS n FROM push_addresses WHERE hash = ?').get(hashSecret('p'.repeat(43)))).toEqual({ n: 0 });
      expect(new PageStore(after).settings(idFor('victim'))).toMatchObject({ enabled: false, listed: false });
    } finally {
      after.close();
    }
  });

  it('a handle given up and registered again by someone else: the old archive, signed by this server, is no restore into the new account', async () => {
    const { dir } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens'])).out;
    let db = openHubDb(dir, { pages: true });
    db.prepare(`DELETE FROM users WHERE id = '${idFor('alice')}'`).run();
    db.close();
    await new Promise((r) => setTimeout(r, 5));
    db = openHubDb(dir, { pages: true });
    account(db, 'alice', 1);
    db.close();
    const check = await admin(dir, ['import-account', 'alice', '--replace', '--check-only', '--framed', '--opened-encrypted'], framed(json, dir));
    expect(check.code, check.err).toBe(0);
    expect(plan(check)).toMatchObject({ restore: false, signed: true });
    expect(plan(check).notRestore).toMatch(/it is of another account, which had the handle "alice" before this one/);
  });

  it('a list member whose handle is another account now, made after they were added, is left out of a restore and named; the others come back', async () => {
    const { dir } = await aliceOnA();
    let db = openHubDb(dir, { pages: true });
    const sharing = new SharingStore(db);
    sharing.addMember(idFor('alice'), sharing.lists(idFor('alice')).owned[0]!.id, idFor('carol'));
    db.close();
    const json = (await admin(dir, ['export-account', 'alice'])).out;
    // Later: bob's account is deleted, and once its handle is free again a stranger registers it.
    db = openHubDb(dir, { pages: true });
    db.prepare(`DELETE FROM users WHERE id = '${idFor('bob')}'`).run();
    db.close();
    await new Promise((r) => setTimeout(r, 5));
    db = openHubDb(dir, { pages: true });
    account(db, 'bob', 1);
    db.close();
    const check = await admin(dir, ['import-account', 'alice', '--replace', '--check-only', '--framed'], framed(json, dir));
    expect(check.code, check.err).toBe(0);
    expect(plan(check).restore).toBe(true);
    expect(plan(check).leftOut.join('\n')).toMatch(/the list "Family" comes back without bob: that handle is another account now/);
    expect(plan(check).broughtBack.join('\n')).not.toMatch(/bob/);
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    db = openHubDb(dir, { pages: true });
    try {
      expect((db.prepare('SELECT m.user_id FROM list_members m JOIN lists l ON l.id = m.list_id WHERE l.owner_id = ?').all(idFor('alice')) as { user_id: string }[]).map((r) => r.user_id)).toEqual([idFor('carol')]);
      const after = new SharingStore(db);
      expect(after.admission({ kind: 'user', id: idFor('carol') }, idFor('alice'), 'tasks')).toMatchObject({ access: 'edit' });
      expect(after.admission({ kind: 'user', id: idFor('bob', 1) }, idFor('alice'), 'tasks')).not.toMatchObject({ access: 'edit' });
    } finally {
      db.close();
    }
  });

  it('a signed archive that the import did not open encrypted gives no token, no session and no sign-in, whatever it says; a manifest that names another hub.json is refused', async () => {
    const { dir, publicToken } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens', '--with-logins'])).out;
    const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed'], framed(json, dir));
    expect(done.code, done.err).toBe(0);
    expect(plan(done)).toMatchObject({ restore: true });
    expect(plan(done).leftOut.join('\n')).toMatch(/public link of "tasks" is made anew \(the archive was not encrypted/);
    const db = openHubDb(dir, { pages: true });
    try {
      expect((db.prepare(`SELECT token FROM public_links WHERE owner_id = '${idFor('alice')}'`).get() as { token: string }).token).not.toBe(publicToken);
      expect(await inChatOf(dir, (chat) => chat.sessions(idFor('alice')))).toEqual([]);
      expect(await recordsIn(dir, 'alice', (own) => own.get(AGENT_ACCESS, 'claude'))).toMatchObject({ signedInUntil: null, counting: false });
    } finally {
      db.close();
    }
    const other = await admin(dir, ['import-account', 'alice', '--replace', '--check-only', '--framed'], framed(json, dir, { parts: { 'hub.json': { sha256: '0'.repeat(64), bytes: 1 } } }));
    expect(other.code).toBe(1);
    expect(other.err).toMatch(/not the ones its manifest names/);
    const mixed = await admin(dir, ['import-account', 'alice', '--replace', '--check-only', '--framed'], framed(json, dir, { handle: 'bob' }));
    expect(mixed.err).toMatch(/name different accounts or servers/);
  });

  it('a restore names what it brings back that the account took away since, before it is confirmed and in the share log', async () => {
    const { dir } = await aliceOnA();
    const json = (await admin(dir, ['export-account', 'alice', '--with-tokens'])).out;
    let db = openHubDb(dir, { pages: true });
    const sharing = new SharingStore(db);
    const family = sharing.lists(idFor('alice')).owned[0]!;
    sharing.removeMember(idFor('alice'), family.id, idFor('bob'));
    sharing.stopPerson(idFor('alice'), 'tasks', idFor('carol'));
    sharing.setAudience(idFor('alice'), 'tasks', [{ id: family.id, access: 'edit' }], null, false);
    db.prepare(`DELETE FROM public_links WHERE owner_id = '${idFor('alice')}'`).run();
    db.prepare(`DELETE FROM push_addresses WHERE owner_id = '${idFor('alice')}'`).run();
    new PageStore(db).set(idFor('alice'), { enabled: false, about: 'Alice board', indexing: false, background: true, listed: false });
    db.close();
    const check = await admin(dir, ['import-account', 'alice', '--replace', '--check-only', '--framed', '--opened-encrypted'], framed(json, dir));
    expect(check.code, check.err).toBe(0);
    const back = plan(check).broughtBack.join('\n');
    expect(back).toMatch(/bob is on the list "Family" again/);
    expect(back).toMatch(/"tasks" is shared with carol again \(view\)/);
    expect(back).toMatch(/"tasks" is shared with everyone on this server again \(view\)/);
    expect(back).toMatch(/"tasks" is on the page again/);
    expect(back).toMatch(/the page is on again, and listed/);
    expect(back).toMatch(/the public link of "tasks" that the archive holds works again/);
    expect(back).toMatch(/the push address of "tasks" that the archive holds works again/);
    expect((await admin(dir, ['import-account', 'alice', '--replace', '--framed', '--opened-encrypted'], framed(json, dir))).code).toBe(0);
    db = openHubDb(dir, { pages: true });
    try {
      const log = (db.prepare(`SELECT change FROM share_log WHERE owner_id = '${idFor('alice')}'`).all() as { change: string }[]).map((r) => r.change).filter((c) => c.startsWith('From an archive, brought back:'));
      expect(log.length).toBe(plan(check).broughtBack.length);
    } finally {
      db.close();
    }
  });

  it('hub.json is read only up to what the data limit and the chat may hold, within what one text can be', async () => {
    expect(hubJsonMaxBytes(10 * 1024 * 1024)).toBe(20 * 1024 * 1024 + 256 * 1024 * 1024);
    expect(hubJsonMaxBytes(200 * 1024 * 1024)).toBe(500 * 1024 * 1024);
    const { dir } = await aliceOnA();
    let asked = 0;
    const err: string[] = [];
    const code = await runCommand(['import-account', 'alice', '--check-only'], { ...serverConfig(dir), dataLimitBytes: 1024 }, {
      out: () => {},
      err: (l) => err.push(l),
      inBytes: (max) => {
        asked = max;
        throw new Error(`standard input has more than ${max} bytes`);
      },
    });
    expect(code).toBe(1);
    expect(asked).toBe(hubJsonMaxBytes(1024) + 1024 * 1024 + 256);
    expect(err.join('\n')).toMatch(/more than \d+ bytes/);
  });
});

describe('the agent that answers the chat, and how it was chosen', () => {
  it('comes back chosen the same way, each way the hub writes; an archive that names the agent without how it was chosen is refused', async () => {
    const { dir } = await aliceOnA();
    const choose = (agent: AgentName, by: AgentChosenBy) => recordsIn(dir, 'alice', (own) => (chooseAgent(own, agent, by), own.saved()));
    for (const by of AGENT_CHOSEN_BY) {
      await choose('claude', by);
      const json = (await admin(dir, ['export-account', 'alice'])).out;
      await choose('codex', 'user');
      const done = await admin(dir, ['import-account', 'alice', '--replace', '--framed'], framed(json, dir));
      expect(done.code, done.err).toBe(0);
      expect(await recordsIn(dir, 'alice', chosenAgent)).toEqual({ agent: 'claude', by });
    }

    const a = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive;
    const check = (chosen: unknown) => admin(dir, ['import-account', 'alice', '--replace', '--check-only'], JSON.stringify({ ...a, agents: { ...a.agents, chosen } }));
    for (const by of [null, 'auto']) {
      const refused = await check({ agent: 'claude', by });
      expect(refused.code).toBe(1);
      expect(refused.err).toMatch(/hub\.json: agents\.chosen\.by: /);
    }
    expect((await check(null)).code).toBe(0);
  });

  it('a model or a thinking level that this hub does not know falls to the default', async () => {
    const { dir } = await aliceOnA();
    const a = JSON.parse((await admin(dir, ['export-account', 'alice'])).out) as HubAccountArchive;
    const settings = [{ agent: 'claude', settings: { builder: { model: 'opus', effort: 'endless' }, assistant: { model: '--help me', effort: null }, routine: { model: 'sonnet', effort: 'low' } } }];
    const done = await admin(dir, ['import-account', 'alice', '--replace'], JSON.stringify({ ...a, agents: { ...a.agents, settings } }));
    expect(done.code, done.err).toBe(0);
    expect((await recordsIn(dir, 'alice', runSettings)).claude).toEqual({ builder: { model: null, effort: null }, assistant: { model: null, effort: null }, routine: { model: 'sonnet', effort: 'low' } });
  });
});

describe('the builder switch is this server\'s', () => {
  it('an export does not carry it; an import into an account on another server, and a restore with --replace, leave the account\'s own as it is', async () => {
    const { dir } = await aliceOnA();
    const builderOf = (dataDir: string) => {
      const db = openHubDb(dataDir);
      try {
        return new AccountStore(db).hasBuilder(idFor('alice'));
      } finally {
        db.close();
      }
    };
    let db = openHubDb(dir, { pages: true });
    new AccountStore(db).setBuilderOff(idFor('alice'), true);
    db.close();
    const json = (await admin(dir, ['export-account', 'alice'])).out;
    expect(json).not.toMatch(/builder_?off|noBuilder|new_builder/i);
    // On B, alice was made with the builder; B's default for new persons changes nothing for her.
    const dirB = await tempDir('archive-b-');
    db = openHubDb(dirB, { pages: true });
    try {
      for (const h of ['alice', 'bob']) account(db, h);
      new AccountStore(db).setNewAccountsWithoutBuilder(true);
    } finally {
      db.close();
    }
    const moved = await admin(dirB, ['import-account', 'alice', '--framed'], framed(json, dir));
    expect(moved.code, moved.err).toBe(0);
    expect(builderOf(dirB)).toBe(true);
    // On A, switched on again since the export: a restore keeps it on.
    db = openHubDb(dir, { pages: true });
    new AccountStore(db).setBuilderOff(idFor('alice'), false);
    db.close();
    const restored = await admin(dir, ['import-account', 'alice', '--replace'], json);
    expect(restored.code, restored.err).toBe(0);
    expect(builderOf(dir)).toBe(true);
  });
});
