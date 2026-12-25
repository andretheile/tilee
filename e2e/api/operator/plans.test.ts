// What the server asks its database, on its rounds and for the requests that every open page makes, reads the rows that
// are live and not a whole table that grows with the accounts: such a question is as quick as any other on a
// developer's machine, and holds everybody up once a server has a hundred thousand people. No statement is copied
// here: everything the server asked meanwhile is there with the steps in which SQLite answers it, in a database without
// statistics, as nothing runs ANALYZE. So another round, or another statement in one, is held to this without a line added.
//
// A statement fails when it reads every row of a table, or an index that has an entry for every row, or searches an
// index by nothing but a value that many rows share, such as `enabled = 1`. It may read the whole of an index with a
// WHERE: that is how a table's live rows are kept apart (crates/storage/src/directory/hub.sql). The tables that stay
// small, and the statements that read a whole table on purpose, are named below, each with the reason.

import { afterEach, describe, expect, it } from 'vitest';
import { haveClaude, publish } from '../support/board.ts';
import type { Round } from '../support/trial.ts';
import { createMailWorld, type MailWorld } from '../support/mail-world.ts';
import { DAY_MS } from '../support/world.ts';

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
  'FROM instance_shares WHERE owner_id <> ?': 'what is shared with everyone on this server is shown to each of them',
  'FROM instance_shares s JOIN users u ON u.id = ?1': 'the same, and since when it is',
  'FROM library_entries e JOIN standing u ON u.id = e.user_id WHERE e.removed_at IS NULL': 'the library is shown whole',
};

/** Every round there is. A name that is missing here is a mistake of types. */
const ROUNDS = Object.keys({
  routines: 0, 'line-tells': 0, asks: 0, fits: 0, devices: 0, 'device-waits': 0, jobs: 0, uploads: 0, 'given-files': 0, runs: 0, provisioning: 0, sleep: 0,
  invitations: 0, galleries: 0, snapshots: 0, libraries: 0, playbooks: 0, index: 0, oauth: 0, files: 0, deletions: 0, mail: 0,
} satisfies Record<Round, 0>) as Round[];

/** What a page asks as it opens. */
const OPENS = ['me', 'board', 'now', 'notices', 'chat?conversation=assistant', 'agents', 'routines', 'jobs', 'asks', 'shares', 'lists', 'channels', 'shown-notes', 'data/todo', 'library'];

let world: MailWorld;
afterEach(() => world.close());

/** What these statements read whole of the tables that may grow, as SQLite says it; a step that is not understood here counts too. */
function readWhole(plans: Record<string, string[]>): string[] {
  const live = new Set((world.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql LIKE '% WHERE %'").all() as { name: string }[]).map(({ name }) => name));
  const faults: string[] = [];
  for (const [text, steps] of Object.entries(plans)) {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (Object.keys(ON_PURPOSE).some((part) => sql.includes(part))) continue;
    // A step names a table by the alias it has in the statement.
    const tables = new Map([...sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)\s+(?:AS\s+)?(\w+)/gi)].map(([, table, alias]) => [alias!, table!]));
    for (const step of steps) {
      const [, how, name, rest] = /^(SCAN|SEARCH) (\S+)(.*)$/.exec(step) ?? [];
      // No table: a subquery (what it reads has a step of its own), a row of constants, a JSON list.
      if (!how || !name || name.startsWith('(') || step === 'SCAN CONSTANT ROW' || rest!.includes('VIRTUAL TABLE')) continue;
      // A SEARCH that names nothing it searches by is the least or the greatest value, found by reading all.
      const by = /\(([^()]*)\)(?: LEFT-JOIN)?$/.exec(rest!)?.[1]!.split(' AND ') ?? [];
      if (how === 'SEARCH' && by.some((term) => !SHARED_BY_MANY.has(/^(\w+)=\?$/.exec(term)?.[1] ?? ''))) continue;
      if (live.has(/USING (?:COVERING )?INDEX (\w+)/.exec(rest!)?.[1] ?? '') || Object.hasOwn(SMALL, tables.get(name) ?? name)) continue;
      faults.push(`${step}: ${sql}`);
    }
  }
  return faults;
}

describe('no table that grows with the accounts is read whole', () => {
  it('in a round, nor for what a page asks as it opens and a message to the assistant', async () => {
    // With mail and notifications, so that it has every round.
    world = await createMailWorld({ at: '2026-12-24T10:00:00Z', env: { DEVICE_NOTIFICATIONS: 'on', PUBLIC_ORIGIN: 'https://board.example.org' } });
    await world.addUsers('alice', 'bob');
    for (const handle of ['alice', 'bob']) await publish(world, handle);
    await haveClaude(world, 'alice', 'bob');
    await world.runner('alice');
    await world.shell('alice');
    await world.plans();

    for (const path of OPENS) expect((await world.api('GET', `/api/${path}`, { as: 'alice' })).status, path).toBe(200);
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'assistant' } })).status).toBe(202);
    const asked = await world.plans();
    expect(Object.keys(asked).length).toBeGreaterThan(20);
    expect(readWhole(asked)).toEqual([]);

    for (let day = 0; day < 2; day++) {
      await world.pass(DAY_MS / 2);
      for (const round of ROUNDS) await world.round(round);
    }
    const inRounds = await world.plans();
    expect(Object.keys(inRounds).length).toBeGreaterThan(20);
    expect(readWhole(inRounds)).toEqual([]);
  });
});
