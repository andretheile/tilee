// Lazy PostgreSQL database handling on the hub side:
// - PUT /api/workspace/usage persists databasePresent: false and GET /api/me/storage returns it.
// - GET /api/db returns present: false, tables: [], bytes: null when the workspace has no database yet.
// - POST /api/queries/:widget/:query returns empty rows cleanly when the runner answers an absent DB,
//   and forgets cached empty answers as soon as usage reports databasePresent: true.
// - validateManifest accepts `database: true` on refresh, jobs, and connect, and warns on non-boolean.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { USAGE_REPORTS_PER_MINUTE } from '../src/db-api.ts';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import type { DbResponse, Problem, StorageResponse } from '../src/shared/types.ts';
import { usageOf } from '../src/usage.ts';
import { validateManifest } from '../src/validate.ts';
import { boardFiles, createInvite, freePort, idFor, readEvents, removeTempDirs, serverConfig, tempDir, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';

const hubs: Hub[] = [];
const streams: EventStream[] = [];

afterEach(async () => {
  for (const s of streams.splice(0)) s.close();
  await Promise.all(hubs.splice(0).map((h) => h.close()));
});
afterAll(removeTempDirs);

describe('hub lazy database support', () => {
  it('tracks databasePresent on usage, reports present=false on /api/db, and answers absent queries cleanly', async () => {
    const dataDir = await tempDir('hub-lazy-db-');
    const [p1, p2] = await Promise.all([freePort(), freePort()]);
    const cfg = serverConfig(dataDir, { port: p1, widgetPort: p2 });
    const hub = createHub(cfg, { routineTickMs: 0, workersInline: true, log: () => {} });
    await hub.start();
    hubs.push(hub);

    const server = hub.context.server!;
    const invite = createInvite(server.accounts, null);
    const made = server.accounts.acceptInvite(invite, { handle: 'alice', name: 'Alice Lazy', password: 'correct-horse-battery-staple' });
    if (!made.ok) throw new Error('failed to create alice');
    server.secretReports.setMarked(idFor('alice'), true);
    const session = server.accounts.createSession(idFor('alice'));
    const cookie = `board_session=${session}`;
    const token = server.accounts.createWorkspaceToken(idFor('alice'));

    const req = async (method: string, urlPath: string, init: { cookie?: string; token?: string; body?: unknown } = {}) => {
      const headers = new Headers();
      if (init.body !== undefined) headers.set('content-type', 'application/json');
      if (init.cookie) headers.set('cookie', init.cookie);
      if (init.token) headers.set('authorization', `Bearer ${init.token}`);
      if (method !== 'GET') headers.set('origin', cfg.publicOrigin);
      const res = await hub.shellApp.request(`${cfg.publicOrigin}${urlPath}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      return { status: res.status, body: await res.json() };
    };

    // Upload a widget declaring a SQL query.
    const files = boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: ['tracker'] }),
      'widgets/tracker/widget.json': JSON.stringify({
        version: 1,
        title: 'Tracker',
        queries: { latest: { sql: 'SELECT id, label FROM runs LIMIT 10', params: [] } },
      }),
      'widgets/tracker/index.html': '<p>Tracker</p>',
    });
    const up = await req('PUT', '/api/workspace/snapshot/draft', { token, body: { commit: 'abc1234', files } });
    expect(up.status).toBe(200);

    // Connect runner trigger stream (with protected=true so DB queries are enabled).
    const ctrl = new AbortController();
    const trigRes = await hub.shellApp.request(`${cfg.publicOrigin}/api/workspace/triggers`, {
      headers: { authorization: `Bearer ${token}` },
      signal: ctrl.signal,
    });
    const trigStream = await readEvents(trigRes, ctrl);
    streams.push(trigStream);
    // Report protected=true via secrets report (how a workspace reports separate users).
    const secRes = await req('PUT', '/api/workspace/secrets', {
      token,
      body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true },
    });
    expect(secRes.status).toBe(200);

    // 1. Runner reports usage with databasePresent: false and database: 0.
    const usageAbsent = await req('PUT', '/api/workspace/usage', {
      token,
      body: { files: 4096, database: 0, databasePresent: false, limit: 8_000_000_000, over: false },
    });
    expect(usageAbsent.status).toBe(200);

    const storage1 = await req('GET', '/api/me/storage', { cookie });
    expect(storage1.status).toBe(200);
    expect((storage1.body as StorageResponse).workspace).toMatchObject({
      files: 4096,
      database: 0,
      databasePresent: false,
      over: false,
    });

    // 2. GET /api/db asks the runner (`db-info`); runner answers present: false -> hub returns present: false, bytes: null.
    const dbReq1 = req('GET', '/api/db', { cookie });
    const infoTrig1 = await trigStream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'db-info');
    const infoId1 = (infoTrig1.data as { id: string }).id;
    await req('POST', `/api/workspace/db-answers/${infoId1}`, { token, body: { tables: [], bytes: 0, present: false } });
    const dbRes1 = await dbReq1;
    expect(dbRes1.status).toBe(200);
    expect(dbRes1.body as DbResponse).toMatchObject({
      available: true,
      present: false,
      reason: null,
      tables: [],
      bytes: null,
    });

    // 3. Widget query against an absent DB answers empty rows without error.
    const qReq1 = req('POST', '/api/queries/tracker/latest?view=draft', { cookie, body: { params: [] } });
    const qTrig1 = await trigStream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'db-query');
    const qId1 = (qTrig1.data as { id: string }).id;
    await req('POST', `/api/workspace/db-answers/${qId1}`, { token, body: { columns: [], rows: [], more: false } });
    const qRes1 = await qReq1;
    expect(qRes1.status).toBe(200);
    expect(qRes1.body).toMatchObject({ columns: [], rows: [], more: false, stale: false });

    // 4. Once the DB is lazily created, runner reports databasePresent: true -> hub forgets cached empty answer!
    const usagePresent = await req('PUT', '/api/workspace/usage', {
      token,
      body: { files: 4096, database: 8_400_000, databasePresent: true, limit: 8_000_000_000, over: false },
    });
    expect(usagePresent.status).toBe(200);

    const storage2 = await req('GET', '/api/me/storage', { cookie });
    expect((storage2.body as StorageResponse).workspace).toMatchObject({
      files: 4096,
      database: 8_400_000,
      databasePresent: true,
    });

    // Next query hits the runner (cache was invalidated when databasePresent flipped false -> true).
    const qReq2 = req('POST', '/api/queries/tracker/latest?view=draft', { cookie, body: { params: [] } });
    const qTrig2 = await trigStream.waitFor(
      (e) => e.event === 'trigger' && (e.data as { type?: string; id?: string }).type === 'db-query' && (e.data as { id?: string }).id !== qId1,
    );
    const qId2 = (qTrig2.data as { id: string }).id;
    await req('POST', `/api/workspace/db-answers/${qId2}`, {
      token,
      body: { columns: [{ name: 'id', type: 'int4' }, { name: 'label', type: 'text' }], rows: [[1, 'Morning run']], more: false },
    });
    const qRes2 = await qReq2;
    expect(qRes2.status).toBe(200);
    expect(qRes2.body).toMatchObject({ rows: [[1, 'Morning run']] });
  });

  it('a board kept on the hub has no workspace and no database yet: GET /api/db says so (present: false), and a widget\'s query is refused as having no database', async () => {
    const dataDir = await tempDir('hub-lazy-db-hub-');
    const [p1, p2] = await Promise.all([freePort(), freePort()]);
    const cfg = serverConfig(dataDir, { port: p1, widgetPort: p2 });
    const hub = createHub(cfg, { routineTickMs: 0, workersInline: true, log: () => {} });
    await hub.start();
    hubs.push(hub);
    const server = hub.context.server!;
    const invite = createInvite(server.accounts, null);
    const made = server.accounts.acceptInvite(invite, { handle: 'hana', name: 'Hana Hub', password: 'correct-horse-battery-staple' });
    if (!made.ok) throw new Error('failed to create hana');
    server.accounts.moveWorkspace(idFor('hana'), 'hub');
    const cookie = `board_session=${server.accounts.createSession(idFor('hana'))}`;
    const res = await hub.shellApp.request(`${cfg.publicOrigin}/api/db`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ available: false, present: false, reason: 'no_workspace', tables: null, bytes: null, usage: null });
    expect(await server.queries.available(idFor('hana'))).toEqual({ ok: false, reason: 'no_workspace' });
  });

  it('a runner\'s usage reports, databasePresent with them, are at most USAGE_REPORTS_PER_MINUTE a minute', async () => {
    const dataDir = await tempDir('hub-lazy-db-bound-');
    const [p1, p2] = await Promise.all([freePort(), freePort()]);
    const cfg = serverConfig(dataDir, { port: p1, widgetPort: p2 });
    const hub = createHub(cfg, { routineTickMs: 0, workersInline: true, log: () => {} });
    await hub.start();
    hubs.push(hub);
    const server = hub.context.server!;
    const invite = createInvite(server.accounts, null);
    const made = server.accounts.acceptInvite(invite, { handle: 'rita', name: 'Rita Runner', password: 'correct-horse-battery-staple' });
    if (!made.ok) throw new Error('failed to create rita');
    const token = server.accounts.createWorkspaceToken(idFor('rita'));
    const put = (present: boolean) =>
      hub.shellApp.request(`${cfg.publicOrigin}/api/workspace/usage`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ files: 1, database: 0, databasePresent: present, limit: 1024, over: false }),
      });
    for (let i = 0; i < USAGE_REPORTS_PER_MINUTE; i++) expect((await put(i % 2 === 0)).status, `report ${i + 1}`).toBe(200);
    const refused = await put(true);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(usageOf(await server.accountRecords.of(idFor('rita')))?.databasePresent).toBe(false);
  });

  it('accepts database: true on refresh, jobs, and connect in validateManifest without warnings', () => {
    const problems: Problem[] = [];
    const manifest = validateManifest(
      {
        version: 1,
        title: 'Runs',
        refresh: { command: './refresh.mjs', every: '15m', database: true },
        connect: { command: './connect.mjs', title: 'Connect', database: true },
        jobs: { sync: { command: './sync.mjs', title: 'Sync all', database: true } },
      },
      'widgets/runs/widget.json',
      problems,
    );
    expect(manifest).not.toBeNull();
    expect(problems).toEqual([]);

    const badProblems: Problem[] = [];
    validateManifest(
      {
        version: 1,
        title: 'Bad',
        refresh: { command: './refresh.mjs', every: '15m', database: 'yes' },
        connect: { command: './connect.mjs', database: 'yes' },
        jobs: { sync: { command: './sync.mjs', title: 'Sync', database: 1 } },
      },
      'widgets/bad/widget.json',
      badProblems,
    );
    expect(badProblems.map((p) => p.message).join('\n')).toContain('refresh.database');
    expect(badProblems.map((p) => p.message).join('\n')).toContain('jobs.sync.database');
    expect(badProblems.map((p) => p.message).join('\n')).toContain('connect.database');
    // The hub's warning says what the runner does with it (it refuses the script).
    for (const p of badProblems.filter((q) => q.message.includes('.database'))) expect(p.message).toMatch(/does not (run|start) the (script|job) until it is/);
  });
});
