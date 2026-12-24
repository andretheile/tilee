// The table of confirmed mail addresses in hub.sqlite: one address for at most one account, only
// for an account that exists, and it goes with its account.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { openHubDb } from '../src/accounts.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

describe('account_addresses', () => {
  it('has its four columns, a unique address, and goes with its account', async () => {
    const dataDir = await tempDir('hub-addresses-');
    openHubDb(dataDir).close();
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    try {
      expect(db.prepare("SELECT name, \"notnull\", pk FROM pragma_table_info('account_addresses') ORDER BY cid").all()).toEqual([
        { name: 'user_id', notnull: 1, pk: 1 },
        { name: 'address', notnull: 1, pk: 0 },
        { name: 'display', notnull: 1, pk: 0 },
        { name: 'verified_at', notnull: 1, pk: 0 },
      ]);
      db.exec('PRAGMA foreign_keys = ON');
      const user = db.prepare("INSERT INTO users (id, handle, name, password, created_at) VALUES (?, ?, ?, 'not used', '2026-11-27T12:00:00.000Z')");
      user.run(idFor('anna'), 'anna', 'Anna Example');
      user.run(idFor('ben'), 'ben', 'Ben Example');
      const insert = db.prepare("INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, '2026-11-27T12:00:00.000Z')");
      insert.run(idFor('anna'), 'anna@example.org', 'Anna@example.org');
      expect(() => insert.run(idFor('ben'), 'anna@example.org', 'anna@example.org')).toThrow(/UNIQUE/);
      expect(() => insert.run(idFor('nobody'), 'n@example.org', 'n@example.org')).toThrow(/FOREIGN KEY/);
      db.prepare(`DELETE FROM users WHERE id = '${idFor('anna')}'`).run();
      expect(db.prepare('SELECT COUNT(*) AS n FROM account_addresses').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});
