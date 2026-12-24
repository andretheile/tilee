// A runner's uploads on their way in, and what one account's uploads keep (runner-uploads.ts).

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { RUNNER_ARRIVING_PER_ACCOUNT, RunnerUploads } from '../src/runner-uploads.ts';
import { idFor, tempDir } from './helpers.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const done of cleanup.splice(0)) done();
});

async function uploads(limitBytes = 1024, arrivingBytes = 100): Promise<{ uploads: RunnerUploads; dir: string; db: DatabaseSync }> {
  const dir = await tempDir('runner-uploads-');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workspace_state (user_id TEXT PRIMARY KEY, history TEXT)');
  cleanup.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { uploads: new RunnerUploads({ dataDir: dir, db, limitBytes, arrivingBytes }), dir, db };
}

describe('runner uploads', () => {
  it('at most 2 of an account’s uploads arrive at once, within the hub’s room; a place given back is free again', async () => {
    const { uploads: gate } = await uploads();
    expect(RUNNER_ARRIVING_PER_ACCOUNT).toBe(2);
    const held = [gate.arrive(idFor('alice'), 10), gate.arrive(idFor('alice'), 10)];
    expect(held.every(Boolean)).toBe(true);
    expect(gate.arrive(idFor('alice'), 10)).toBeNull();
    // The room: 20 of 100 are held.
    expect(gate.arrive(idFor('bob'), 90)).toBeNull();
    expect(gate.arrive(idFor('bob'), 80)).not.toBeNull();
    held[0]!();
    expect(gate.arrive(idFor('alice'), 0)).not.toBeNull();
  });

  it('counts the snapshots, sites and history an account keeps, and what an upload replaces does not count', async () => {
    const { uploads: gate, dir, db } = await uploads(1000);
    const write = (rel: string, bytes: number) => {
      const file = path.join(dir, 'users', idFor('alice'), rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'x'.repeat(bytes));
    };
    write('snapshots/draft/board.json', 300);
    write('snapshots/published/board.json', 200);
    write('sites/draft/sim/files/index.html', 100);
    db.prepare(`INSERT INTO workspace_state (user_id, history) VALUES ('${idFor('alice')}', ?)`).run('h'.repeat(50));
    const usage = await gate.usage(idFor('alice'));
    expect(usage.total).toBe(650);
    expect(usage.of({ kind: 'site', view: 'draft', name: 'sim' })).toBe(100);
    // 650 - 300 (the draft it replaces) + 600 = 950: fits; 700 would be 1,050.
    expect(await gate.refusal(idFor('alice'), { kind: 'snapshot', view: 'draft' }, 600)).toBeNull();
    expect(await gate.refusal(idFor('alice'), { kind: 'snapshot', view: 'draft' }, 700)).toMatch(/at most 1 MB/);
    // A new site adds to it: 650 + 400 = 1,050.
    expect(await gate.refusal(idFor('alice'), { kind: 'site', view: 'published', name: 'other' }, 400)).not.toBeNull();
    expect((await gate.usage('../etc')).total).toBe(0);
  });
});
