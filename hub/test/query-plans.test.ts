// What the hub asks its database on its timers, and for the requests every open page makes, reads the
// rows that are live and not a whole table that grows with the accounts: such a statement is as quick
// as any other on a developer's machine, and holds up the hub's one loop once a server has a hundred
// thousand people. No statement is copied here. A hub with everything switched on runs with a clock that
// is moved past all its timers, every SQL text it prepares on hub.sqlite meanwhile is kept, and SQLite
// says how it answers each in a database without statistics (the hub never runs ANALYZE). So another
// timer, or another statement on one of them, is held to this without a line added here.
//
// A statement fails when it reads every row of a table, or an index that has an entry for every row, or
// searches an index by nothing but a value that many rows share, such as `enabled = 1`. It may read the
// whole of an index with a WHERE: that is how a table's live rows are kept apart (crates/storage/src/directory/hub.sql).
// The tables that stay small, and the statements that read a whole table on purpose, are named below,
// each with the reason.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { Database } from '../src/sqlite-db.ts';
import { boardFiles, freePort, tempDir } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

/** The tables that stay small however many accounts there are, and why. */
const SMALL: Record<string, string> = {
  account_deletions: 'the accounts being deleted now: a row goes with the end of the deletion',
  managed_requests: 'the requests for a workspace that wait: a row goes with the answer',
  telegram_outbox: 'a queue: a row goes once it is sent or given up',
  telegram_inbox: 'a queue: a row goes once it is answered',
  telegram_topic_ends: 'a queue: a row goes once the topic is closed',
  device_outbox: 'a queue: a row goes once it is sent or given up',
  invites: 'an administrator makes each, and one that ended goes after 90 days',
  gallery_marks: 'one row for an idea of the galleries, of which there are some hundreds',
  provisioners: 'one row for each machine that workspaces run on',
  library_starters: 'one row for a starter, of which the build has a few dozen',
};

/** The columns that hold one of a few values, so that a great part of a table's rows has the same. */
const SHARED_BY_MANY = new Set(['approved', 'channel', 'enabled', 'ending', 'kind', 'origin', 'sending', 'state', 'status', 'type', 'view', 'watched']);

/** The statements that read the whole of a table that grows, by a part of their text, and why they may. */
const ON_PURPOSE: Record<string, string> = {
  'FROM workspace_sleep GROUP BY state': 'the load report counts the workspaces this server made, of which a machine holds far fewer than accounts',
  'SELECT * FROM workspace_sleep ORDER BY user_id': 'the round of sleep.ts looks at each workspace this server made',
  'SELECT DISTINCT entry FROM taken_playbooks': 'one entry of a short index for each tile taken with instructions: 100 000 are read in milliseconds',
  "FROM channel_links l WHERE l.channel = 'device'": 'every 10 minutes, before each of the accounts it finds is looked at one by one',
  'DELETE FROM oauth_codes': 'every 10 minutes; a code lives for minutes',
  'DELETE FROM oauth_tokens': 'every 10 minutes; a few rows for each app that somebody let in',
  'FROM oauth_grants g WHERE NOT EXISTS': 'every 10 minutes; a row for each app that somebody let in',
  'DELETE FROM oauth_clients': 'every 10 minutes; a row for each app that registered here',
  'DELETE FROM tile_library_days': 'once an hour; a row for each day of the last week on which an account needed a library',
  'NOT IN (SELECT user_id FROM tile_library_views': 'once an hour, for the accounts whose stored pages were never read; it ends after 500',
  'FROM instance_shares WHERE owner_id <> ?': 'what is shared with everyone on this server is shown to each of them',
  'ORDER BY v.offered_at DESC, e.id': 'the library is shown whole',
};

let world: World;
const asked = { byTimers: new Set<string>(), byRequests: new Set<string>() };

beforeAll(async () => {
  const dir = await tempDir('hub-plans-');
  const file = (name: string, text: string) => {
    fs.writeFileSync(path.join(dir, name), text, { mode: 0o600 });
    return path.join(dir, name);
  };
  let into: Set<string> | null = null;
  const prepare = Database.prototype.prepare;
  vi.spyOn(Database.prototype, 'prepare').mockImplementation(function (this: Database, sql) {
    if (into && this === world.hub.context.server!.db) into.add(sql);
    return prepare.call(this, sql);
  });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  // Everything an operator can switch on, at addresses where nothing answers.
  const { mail, telegram, mcp, embedUrl, deviceNotifications, provisionerSocket } = loadConfig(
    {
      MODE: 'server',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '9',
      SMTP_USER: 'tilee',
      SMTP_PASSWORD_FILE: file('smtp-password', 'made up\n'),
      MAIL_FROM: 'Tilee <no-reply@example.org>',
      TELEGRAM_TOKEN_FILE: file('telegram-token', `123456:${'A'.repeat(35)}\n`),
      TELEGRAM_API_URL: 'http://127.0.0.1:9',
      EMBED_URL: 'http://embed.test',
      MCP: 'on',
      PROVISIONER_SOCKET: path.join(dir, 'hub.sock'),
    },
    [],
  );
  world = await createWorld({
    embedFetch: () => Promise.reject(new Error('nothing answers here')),
    galleryShared: dir,
    mailCheck: false,
    config: { mail, telegram, mcp, embedUrl, deviceNotifications, provisionerSocket, port: await freePort(), widgetPort: await freePort() },
  });
  for (const user of ['alice', 'bob']) {
    world.addUser(user);
    await world.api('PUT', '/api/workspace/agents', { token: user, body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: user, body: { agent: 'claude' } });
    for (const view of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: user, body: { commit: 'abc1234', files: boardFiles() } });
  }
  await world.hub.start();
  await world.runner('alice');
  await world.shell('alice');

  into = asked.byRequests;
  // What a page asks as it opens, and a message.
  for (const path of ['me', 'board', 'now', 'notices', 'chat?conversation=assistant', 'agents', 'routines', 'jobs', 'asks', 'shares', 'lists', 'channels', 'shown-notes', 'data/todo', 'library'])
    expect((await world.api('GET', `/api/${path}`, { as: 'alice' })).status, path).toBe(200);
  expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'assistant' } })).status).toBe(202);

  into = asked.byTimers;
  // Past the slowest timer, of six hours, a minute at a time; between two, what the timers began goes on.
  for (let minute = 0; minute < 6.5 * 60; minute++) {
    vi.advanceTimersByTime(60_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  into = null;
  vi.useRealTimers();
}, 120_000);

afterAll(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await world?.close();
});

/** What a statement reads whole of the tables that may grow, as SQLite says it; one that is not understood here counts too. */
function readWhole(sql: string): string[] {
  const { db } = world.hub.context.server!;
  // The plan names a table by the alias it has in the statement.
  const tables = new Map([...sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)\s+(?:AS\s+)?(\w+)/gi)].map(([, table, alias]) => [alias!, table!]));
  const places = sql.replace(/'[^']*'/g, '').match(/\?\d*/g) ?? [];
  const values = Array<null>(Math.max(0, ...places.map((place, i) => Number(place.slice(1)) || i + 1))).fill(null);
  const out: string[] = [];
  for (const { detail } of db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as { detail: string }[]) {
    const [, how, name, rest] = /^(SCAN|SEARCH) (\S+)(.*)$/.exec(detail) ?? [];
    // No table: a subquery (what it reads has a line of its own), a row of constants, a JSON list.
    if (!how || !name || name.startsWith('(') || detail === 'SCAN CONSTANT ROW' || rest!.includes('VIRTUAL TABLE')) continue;
    // A SEARCH that names nothing it searches by is the least or the greatest value, found by reading all.
    const by = /\(([^()]*)\)(?: LEFT-JOIN)?$/.exec(rest!)?.[1]!.split(' AND ') ?? [];
    if (how === 'SEARCH' && by.some((term) => !SHARED_BY_MANY.has(/^(\w+)=\?$/.exec(term)?.[1] ?? ''))) continue;
    const index = /USING (?:COVERING )?INDEX (\w+)/.exec(rest!)?.[1];
    const table = tables.get(name) ?? name;
    const partial = (db.prepare(`PRAGMA index_list(${table})`).all() as { name: string; partial: number }[]).some((i) => i.name === index && i.partial === 1);
    if (!partial && !Object.hasOwn(SMALL, table)) out.push(detail);
  }
  return out;
}

function faults(statements: ReadonlySet<string>): string[] {
  return [...statements]
    .map((sql) => sql.replace(/\s+/g, ' ').trim())
    .filter((sql) => !Object.keys(ON_PURPOSE).some((part) => sql.includes(part)))
    .flatMap((sql) => readWhole(sql).map((detail) => `${detail}: ${sql}`));
}

describe('no table that grows with the accounts is read whole', () => {
  it('on a timer', () => {
    // The clock did reach the timers, such as the look for the accounts with a device.
    expect([...asked.byTimers].some((sql) => sql.includes("FROM channel_links l WHERE l.channel = 'device'"))).toBe(true);
    expect(faults(asked.byTimers)).toEqual([]);
  });

  it('for what a page asks as it opens, and a message to the assistant', () => {
    expect(faults(asked.byRequests)).toEqual([]);
  });
});
