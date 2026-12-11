// A database made at its first need, on a real PostgreSQL 17 in the workspace image: set up alone and
// opened after, a drop that loses nothing, a failed making tried again, and the sizes of a new
// workspace measured. runner/exec/board-db as it is here, bind-mounted, is started as db by
// a small harness (fixtures/lazy-database-harness.py) that plays board-start's part (a socket pair,
// the runner's end) and the workspace's users work and quiet. Opt-in, because it builds the
// workspace image (or takes BOARD_LAZY_DB_IMAGE) and starts a container:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/lazy-database-pg.test.ts
//
// Every Docker object it makes is named board-lazy-<pid>-... and removed at the end.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUNNER_DIR } from './helpers.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const ROOT = path.resolve(RUNNER_DIR, '..');
const P = `board-lazy-${process.pid}`;
const made = { containers: [] as string[], volumes: [] as string[], images: [] as string[] };
const docker = (args: string[], timeout = 600_000) => {
  const r = spawnSync('docker', args, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
};
let image = process.env.BOARD_LAZY_DB_IMAGE ?? '';

interface Racer {
  attempts: number;
  connected: boolean;
  at_first_connection?: string;
  plant?: { ok: boolean; error?: string };
  errors: Record<string, number>;
}

describe.skipIf(!ON)('a database made at its first need, on a real PostgreSQL 17: set up alone, opened after; a drop that loses nothing; a failed making tried again', () => {
  beforeAll(() => {
    if (image) return;
    image = `${P}-img`;
    made.images.push(image);
    const built = docker(['build', '-q', '-f', path.join(ROOT, 'docker/workspace.Dockerfile'), '-t', image, ROOT], 40 * 60_000);
    if (built.code !== 0) throw new Error(`docker build failed: ${(built.err || built.out).slice(-3000)}`);
  }, 40 * 60_000);

  afterAll(() => {
    for (const c of made.containers) docker(['rm', '-f', c]);
    for (const v of made.volumes) docker(['volume', 'rm', '-f', v]);
    for (const i of made.images) docker(['image', 'rm', '-f', i]);
  });

  it('runs the harness', () => {
    const vol = `${P}-db`;
    made.volumes.push(vol);
    expect(docker(['volume', 'create', vol]).code).toBe(0);
    const prep = docker(['run', '--rm', '--user', '0', '--entrypoint', 'sh', '-v', `${vol}:/var/lib/board/db`, image, '-c', 'chown db:db /var/lib/board/db && chmod 700 /var/lib/board/db']);
    expect(prep.code, prep.err).toBe(0);
    const name = `${P}-h`;
    made.containers.push(name);
    const r = docker(
      ['run', '--name', name, '--user', '0', '--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--security-opt', 'no-new-privileges:true', '--network', 'none',
        '--entrypoint', '/usr/bin/python3', '-v', `${vol}:/var/lib/board/db`,
        '-v', `${path.join(RUNNER_DIR, 'exec', 'board-db')}:/lazy/board-db:ro`,
        '-v', `${path.join(RUNNER_DIR, 'test', 'fixtures', 'lazy-database-harness.py')}:/lazy/harness.py:ro`,
        image, '-I', '/lazy/harness.py'],
      15 * 60_000,
    );
    const log = docker(['logs', name]);
    const line = r.out.split('\n').find((l) => l.startsWith('SUMMARY '));
    expect(line, `${r.out.slice(-3000)}\n${r.err.slice(-3000)}`).toBeTruthy();
    const s = JSON.parse(line!.slice(8)) as Record<string, any>;
    console.log(JSON.stringify(s, null, 2));
    void log;

    // Nothing there, nothing running, nothing to connect to; nothing of the workspace can
    // put anything into the socket's folder.
    expect(s.start_state).toBe('absent');
    expect(s.start_volume).toEqual([]);
    expect(s.start_postgres).toBe(0);
    expect(String(s.work_connect_while_absent.connect_error)).toMatch(/No such file or directory/);
    for (const [file, what] of Object.entries(s.work_plant_in_socket_dir as Record<string, string>)) expect(what, file).toBe('Permission denied');

    // A process of work that keeps trying while the database is made gets in only once
    // the guard and all eight roles are there, and then cannot plant a default for board_ro; the
    // socket the set-up ran on was never reachable.
    expect(s.ensure_answer).toMatchObject({ ok: true, state: 'ready', created: true });
    const racer = s.racer as Racer;
    expect(racer.connected, JSON.stringify(racer)).toBe(true);
    expect(racer.at_first_connection).toBe('1 8');
    expect(racer.plant?.ok).toBe(false);
    expect(racer.plant?.error).toMatch(/not allowed in this workspace/);
    expect(s.alone_racer.connected).toBe(0);
    expect(s.alone_racer.attempts).toBeGreaterThan(10);
    expect(s.alone_dir).toBe('0o700');
    expect(s.work_alone_dir).toBe('Permission denied');
    expect(JSON.stringify(s.default_acl)).not.toMatch(/board_ro=\w*[awdDxt]/);
    expect(s.work_create_table_after).toEqual([{ ok: true, rows: [] }, { ok: true, rows: [] }]);

    // Three first needs at once make one database.
    expect(s.drop_before_concurrent).toMatchObject({ ok: true, dropped: true });
    expect(s.concurrent_first_setups).toBe(1);
    expect([s.concurrent_a, s.concurrent_b]).toEqual(expect.arrayContaining([expect.objectContaining({ ok: true })]));
    expect(String(s.concurrent_control)).toMatch(/^0 /);

    // A table refuses the drop, the database stays open, and a session that was open before the drop
    // goes on after it; a wake keeps it.
    expect(s.drop_with_table).toMatchObject({ ok: false });
    expect(String(s.drop_with_table.error)).toContain('not empty');
    expect(s.state_after_refused_drop).toBe('ready');
    expect(s.held_session).toEqual([{ ok: true, rows: [['1']] }, { ok: true, rows: [['42']] }]);
    expect(s.work_after_refused_drop).toEqual([{ ok: true, rows: [['42']] }]);
    expect(s.wake_with_db_state).toBe('ready');
    expect(s.wake_with_db_first_setups).toBe(0);
    expect(s.wake_with_db_row).toEqual([{ ok: true, rows: [['42']] }]);
    expect(s.drop_after_drop_table).toMatchObject({ ok: true, dropped: true });
    expect(s.wake_without_db_state).toBe('absent');
    expect(s.wake_without_db_volume).toEqual([]);
    expect(s.wake_without_db_postgres).toBe(0);

    // A making cut off during initdb leaves nothing that counts, and is made at the next need.
    expect(s.cut_initdb_seen).toBeTruthy();
    expect(s.cut_initdb_restart_state).toBe('absent');
    expect(s.cut_initdb_restart_volume).toEqual([]);
    expect(s.cut_initdb_ensure).toMatchObject({ ok: true, created: true });
    // Cut off after the cluster was there and before its set-up was done: the next start sets it up
    // alone too, and what keeps trying gets in only after the guard.
    expect(s.cut_setup_seen_cluster).toBe(true);
    expect(s.cut_setup_restart_state).toBe('ready');
    const cut = s.cut_setup_racer as Racer;
    expect(cut.connected, JSON.stringify(cut)).toBe(true);
    expect(cut.at_first_connection).toBe('1 8');
    expect(cut.plant?.ok).toBe(false);
    expect(s.cut_setup_alone_racer.connected).toBe(0);
    expect(s.cut_setup_guard).toEqual([{ ok: true, rows: [['1 8']] }]);
    expect(s.cut_setup_work_ddl).toEqual([{ ok: true, rows: [] }, { ok: true, rows: [] }]);

    // Whatever the timing, a table committed is never removed: either the drop is
    // refused and the table is there, or the drop went first and the table was never committed.
    for (const t of s.drop_while_creating as Array<Record<string, any>>) {
      expect(t.dropped && t.racer_committed, JSON.stringify(t)).toBeFalsy();
      if (t.racer_committed_before_answer) expect(t.kept, JSON.stringify(t)).toEqual([{ ok: true, rows: [['1']] }]);
    }

    // A making that failed is tried again without a restart, but at most once a minute: a need right
    // after gets the last reason at once, and nothing is tried.
    expect(s.failed_ensure).toMatchObject({ ok: false });
    expect(s.state_after_failed).toBe('failed');
    expect(s.soon_ensure).toMatchObject({ ok: false, state: 'failed' });
    expect(String(s.soon_ensure.error)).toContain('the first set-up of the database failed');
    expect(s.soon_ensure_seconds).toBeLessThan(1);
    expect(s.soon_ensure_tries).toBe(0);
    expect(s.retried_ensure).toMatchObject({ ok: true, created: true });
    expect(s.state_after_retry).toBe('ready');

    // A drop that waited behind a making removes nothing; the database the need was told of stays.
    expect(s.drop_before_race).toMatchObject({ ok: true, dropped: true });
    expect(s.race_ensure).toMatchObject({ ok: true, created: true });
    expect(String(s.race_drop)).toMatch(/^1 .*it is in use/);
    expect(s.race_state).toBe('ready');
    expect(s.race_cluster).toBe(true);

    // Measured and printed: the empty volume of a new workspace, and after the first need the
    // cluster's files and the server's memory.
    console.log(`database sizes: fresh volume ${JSON.stringify(s.start_volume)}, ${s.start_postgres} processes; after the first need ${s.ready_volume_kb} KB of files, ${s.ready_postgres} processes, ${s.ready_postgres_pss_kb} KB PSS; making took ${s.ensure_seconds} s`);
  }, 20 * 60_000);
});
