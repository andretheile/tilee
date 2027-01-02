// scripts/remove-workspace --delete-volumes and scripts/backup take "there is no database" only
// from a positive finding (the volume was looked at and is empty); when the look itself fails,
// remove-workspace dumps, or archives the stopped files, or removes nothing; backup says that the
// dump failed. Each case runs the scripts against a small stand-in docker (bash) that keeps its
// state in a folder; nothing real is touched. A dump holds the schema public and every project's
// schema, and restore-database puts back both (against a stand-in server).
//
//   pnpm scripts:test lazy-database-scripts

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  made.push(d);
  return d;
};

const PR = path.join(ROOT, 'scripts');

const FAKE = `#!/bin/bash
# A stand-in docker for these scenarios only. State: files in $FAKE_STATE.
S="$FAKE_STATE"
echo "docker $*" >> "$S/calls"
has() { [[ -e "$S/$1" ]]; }
case "$1" in
  container)
    shift
    [[ "$1" == inspect ]] || exit 2
    shift
    fmt=""
    if [[ "$1" == -f ]]; then fmt="$2"; shift 2; fi
    name="$1"
    if [[ "$name" == board-hub ]]; then
      [[ "$fmt" == '{{.State.Running}}' ]] && echo true
      exit 0
    fi
    has container || { echo "Error: No such container: $name" >&2; exit 1; }
    case "$fmt" in
      '{{.State.Running}}') if has running; then echo true; else echo false; fi ;;
      '{{.State.Restarting}}') if has restarting; then echo true; else echo false; fi ;;
      *StopTimeout*) echo 10 ;;
      '{{.State.ExitCode}}') echo 0 ;;
      '') echo '[{}]' ;;
      *) echo "" ;;
    esac
    exit 0 ;;
  volume)
    case "$2" in
      inspect) [[ -e "$S/vol-$3" ]] && exit 0; exit 1 ;;
      rm) rm -f "$S/vol-$3"; echo "$3"; exit 0 ;;
      ls) for f in "$S"/vol-*; do [[ -e "$f" ]] && basename "$f" | sed 's/^vol-//'; done; exit 0 ;;
    esac
    exit 2 ;;
  network) exit 1 ;;
  image)
    [[ "$2" == inspect ]] || exit 2
    if [[ "$3" == board-workspace:latest ]]; then has image && exit 0; echo "Error: No such image: $3" >&2; exit 1; fi
    exit 0 ;;
  pause)
    [[ "$2" == board-ws-ann ]] && has restarting && { echo "Error response from daemon: Container 411d is restarting, wait until the container is running" >&2; exit 1; }
    [[ "$2" == board-ws-ann ]] && has ends_now && { mv "$S/ends_now" "$S/restarting"; echo "Error response from daemon: Container 411d is restarting, wait until the container is running" >&2; exit 1; }
    [[ "$2" == board-ws-ann ]] && has unpausable && { echo "Error response from daemon: cannot pause container 411d" >&2; exit 1; }
    exit 0 ;;
  unpause) exit 0 ;;
  stop) rm -f "$S/running"; exit 0 ;;
  rm) rm -f "$S/container" "$S/running"; exit 0 ;;
  exec)
    if [[ "$*" == *"tilee-hub admin"* ]]; then exit 0; fi
    if has exec_fails; then echo "Error response from daemon: Container board-ws-ann is paused, unpause the container before exec" >&2; exit 1; fi
    if [[ "$*" == *board-db-presence* ]]; then has look_fails && exit 1; if has cluster; then echo present; else echo absent; fi; exit 0; fi
    if [[ "$*" == *PG_VERSION* ]]; then has cluster && exit 0; exit 1; fi
    if [[ "$*" == *board-db\\ schemas* ]]; then has cluster || exit 1; cat "$S/schemas" 2>/dev/null; exit 0; fi
    if [[ "$*" == *pg_dump* ]]; then has locked && { echo "pg_dump: error: canceling statement due to statement timeout" >&2; exit 1; }; has cluster && { echo DUMP; exit 0; }; exit 1; fi
    if [[ "$*" == *board-db\\ drop-empty* ]]; then echo dropped >> "$S/dropped"; echo "removed empty database"; exit 0; fi
    if [[ "$*" == *--user\\ work*python3* ]]; then code="\${@: -1}"; python3 -I -c "\${code//\\/workspace\\/widgets/$S/widgets}"; exit $?; fi
    exit 2 ;;
  run)
    shift
    image="" bind=""
    args=("$@")
    for ((i = 0; i < \${#args[@]}; i++)); do
      a="\${args[$i]}"
      if [[ "$a" == --mount ]]; then m="\${args[$((i+1))]}"; [[ "$m" == type=bind,* ]] && bind="\${m#type=bind,source=}" && bind="\${bind%%,target=*}"; fi
      if [[ "$a" == board-workspace:latest || "$a" == board-hub:latest ]]; then image="$a"; fi
    done
    if [[ "$image" == board-workspace:latest ]] && ! has image; then
      echo "Unable to find image 'board-workspace:latest' locally" >&2
      echo "docker: Error response from daemon: pull access denied for board-workspace" >&2
      exit 125
    fi
    if [[ "$*" == *board-db-presence* ]]; then has look_fails && exit 1; if has cluster; then echo present; else echo absent; fi; exit 0; fi
    if [[ "$*" == *PG_VERSION* ]]; then has cluster && exit 0; exit 1; fi
    if [[ "$*" == *tar\\ *-czf* ]]; then
      for ((i = 0; i < \${#args[@]}; i++)); do [[ "\${args[$i]}" == sh && "\${args[$((i-2))]}" == -c ]] && name="\${args[$((i+1))]}"; done
      for code in 2 124; do has "ends-$code-$name" && { echo "part of it" > "$bind/$name.tar.gz"; exit "$code"; }; done
      touch "$bind/$name.tar.gz"; echo "archived $name" >> "$S/archived"; exit 0
    fi
    if [[ "$bind" == */files/* ]]; then
      # The copy of a file space, by the script's own commands: the volume is the folder "files".
      volume="\${bind##*/}" here=()
      has "fails-$volume" && { echo "cp: cannot open" >&2; exit 1; }
      for a in "\${args[@]: -6}"; do a="\${a//\/source/$S/files}"; here+=("\${a//\/copy/$bind}"); done
      exec sh -c "\${here[@]}"
    fi
    exit 2 ;;
esac
echo "fake docker: $*" >&2
exit 2
`;

interface World {
  state: string;
  bin: string;
  removed: string;
}
function world(opts: { container?: boolean; running?: boolean; restarting?: boolean; endsNow?: boolean; unpausable?: boolean; image?: boolean; cluster?: boolean; execFails?: boolean; lookFails?: boolean }): World {
  const state = tmp('rv4-state-');
  const bin = tmp('rv4-bin-');
  const removed = tmp('rv4-removed-');
  fs.writeFileSync(path.join(bin, 'docker'), FAKE, { mode: 0o755 });
  for (const v of ['repo', 'home', 'db', 'files']) fs.writeFileSync(path.join(state, `vol-board-ws-ann-${v}`), '');
  fs.writeFileSync(path.join(state, 'vol-board-hub-data'), '');
  if (opts.container !== false) fs.writeFileSync(path.join(state, 'container'), '');
  if (opts.running) fs.writeFileSync(path.join(state, 'running'), '');
  if (opts.restarting) fs.writeFileSync(path.join(state, 'restarting'), '');
  if (opts.endsNow) fs.writeFileSync(path.join(state, 'ends_now'), '');
  if (opts.unpausable) fs.writeFileSync(path.join(state, 'unpausable'), '');
  if (opts.image) fs.writeFileSync(path.join(state, 'image'), '');
  if (opts.cluster) fs.writeFileSync(path.join(state, 'cluster'), '');
  if (opts.execFails) fs.writeFileSync(path.join(state, 'exec_fails'), '');
  if (opts.lookFails) fs.writeFileSync(path.join(state, 'look_fails'), '');
  return { state, bin, removed };
}
function run(scripts: string, name: string, args: string[], w: World) {
  const r = spawnSync('/bin/bash', [path.join(scripts, name), ...args], {
    encoding: 'utf8',
    env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('rv4-home-'), LANG: 'C', FAKE_STATE: w.state, BOARD_REMOVED_DIR: w.removed },
    timeout: 30_000,
  });
  return { code: r.status, out: r.stdout + r.stderr, dbKept: fs.existsSync(path.join(w.state, 'vol-board-ws-ann-db')), copies: fs.readdirSync(w.removed) };
}

describe('remove-workspace --delete-volumes when the look at the database fails', () => {
  it('a stopped workspace with a database, the image missing: it refuses and keeps everything', () => {
    const opts = { running: false, image: false, cluster: true };
    const after = run(PR, 'remove-workspace', ['ann', '--delete-volumes', '--yes', '--no-revoke'], world(opts));
    expect(after.code, after.out).not.toBe(0);
    expect(after.dbKept).toBe(true);
    expect(after.out).toMatch(/nothing was removed/);
    expect(after.out).not.toMatch(/No database yet/);
  });

  it('a running workspace with a database whose docker exec fails (paused): its files are archived before the volume goes', () => {
    const opts = { running: true, image: true, cluster: true, execFails: true };
    const after = run(PR, 'remove-workspace', ['ann', '--delete-volumes', '--yes', '--no-revoke'], world(opts));
    expect(after.copies.some((f) => f.endsWith('.tar.gz')), after.out).toBe(true);
    expect(after.out).not.toMatch(/No database yet/);
  });

  it('a workspace whose volume cannot be looked at is copied as one with a database, running or stopped', () => {
    for (const running of [false, true]) {
      const after = run(PR, 'remove-workspace', ['ann', '--delete-volumes', '--yes', '--no-revoke'], world({ running, image: true, cluster: true, lookFails: true }));
      expect(after.out).not.toMatch(/No database yet/);
      expect(after.copies.length, after.out).toBe(1);
    }
  });

  it('a stopped workspace with a database and the image there is archived', () => {
    const opts = { running: false, image: true, cluster: true };
    const after = run(PR, 'remove-workspace', ['ann', '--delete-volumes', '--yes', '--no-revoke'], world(opts));
    expect(after.copies.some((f) => f.endsWith('.tar.gz')), after.out).toBe(true);
  });

  it('a running workspace with a database is dumped by its own server', () => {
    const opts = { running: true, image: true, cluster: true };
    const after = run(PR, 'remove-workspace', ['ann', '--delete-volumes', '--yes', '--no-revoke'], world(opts));
    expect(after.code, after.out).toBe(0);
    expect(after.copies.some((f) => f.endsWith('.dump')), after.out).toBe(true);
  });

  it('a workspace whose volume was looked at and is empty (it never made a database) is not copied, running or stopped', () => {
    for (const running of [false, true]) {
      const after = run(PR, 'remove-workspace', ['ann', '--delete-volumes', '--yes', '--no-revoke'], world({ running, image: true, cluster: false }));
      expect(after.out).toMatch(/No database yet in board-ws-ann-db: it was looked at and is empty/);
      expect(after.code, after.out).toBe(0);
      expect(after.copies).toEqual([]);
      expect(after.dbKept).toBe(false);
    }
  });
});

describe('scripts/backup when the look at the database fails', () => {
  const backupRun = (scripts: string, w: World, env: Record<string, string> = {}) =>
    spawnSync('/bin/bash', [path.join(scripts, 'backup'), tmp('rv4-backup-')], { encoding: 'utf8', env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('rv4-home-'), LANG: 'C', FAKE_STATE: w.state, ...env } });
  const backup = (scripts: string, w: World) => {
    const r = backupRun(scripts, w);
    return r.stdout + r.stderr;
  };

  it('a running workspace whose docker exec fails: the dump failed, not "no database yet"', () => {
    const opts = { running: true, image: true, cluster: true, execFails: true };
    const after = backup(PR, world(opts));
    expect(after).toMatch(/board-ws-ann-db: the dump failed/);
    expect(after).not.toMatch(/no database yet/);
  });

  it('a stopped workspace whose volume cannot be looked at is archived as one with a database, not skipped', () => {
    const w = world({ running: false, image: true, cluster: true, lookFails: true });
    const after = backupRun(PR, w);
    expect(after.stdout + after.stderr).not.toMatch(/no database yet/);
    expect(after.stdout + after.stderr).toMatch(/board-ws-ann-db\.tar\.gz/);
  });

  it('a running workspace whose volume cannot be looked at is dumped as one with a database, not skipped', () => {
    const after = backup(PR, world({ running: true, image: true, cluster: true, lookFails: true }));
    expect(after).not.toMatch(/no database yet/);
    expect(after).toMatch(/board-ws-ann-db\.dump/);
  });

  it('a workspace whose volume was looked at and is empty is skipped, running or stopped', () => {
    for (const running of [false, true]) expect(backup(PR, world({ running, image: true, cluster: false }))).toMatch(/board-ws-ann-db: no database yet \(skipped\)/);
  });

  it('a workspace that keeps ending and is started again is archived as it is, database and all, and the backup is whole', () => {
    // Also when it ends just as it is to be paused.
    for (const when of [{ restarting: true }, { endsNow: true }]) {
      const w = world({ running: true, image: true, cluster: true, ...when });
      const r = backupRun(PR, w);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('board-ws-ann keeps ending and is started again: board-ws-ann-repo is taken as it is');
      expect(fs.readFileSync(path.join(w.state, 'archived'), 'utf8')).toBe('archived board-hub-data\narchived board-ws-ann-repo\narchived board-ws-ann-db\n');
    }
  });

  // A deployment begins with a backup and stops when it ends with an error.
  it('a workspace that cannot be paused or read, or not in time, or that locks its database, is named and does not keep the others from their backup', () => {
    const cases: [why: string, missing: string, says: string, options?: Parameters<typeof world>[0]][] = [
      ['', 'board-ws-ann-repo', 'board-ws-ann could not be paused: Error response from daemon: cannot pause container', { unpausable: true }],
      ['ends-2-board-ws-ann-repo', 'board-ws-ann-repo', 'board-ws-ann-repo: not in this backup'],
      ['ends-124-board-ws-ann-repo', 'board-ws-ann-repo', 'board-ws-ann-repo was not read within 1800 seconds'],
      ['locked', 'board-ws-ann-db', 'board-ws-ann-db: the dump failed: pg_dump: error: canceling statement'],
      ['ends-2-board-ws-ann-db', 'board-ws-ann-db', 'board-ws-ann-db: not in this backup', { running: false }],
    ];
    for (const [why, missing, says, options] of cases) {
      const w = world({ running: true, image: true, cluster: true, ...options });
      fs.writeFileSync(path.join(w.state, 'vol-board-ws-bob-repo'), '');
      if (why) fs.writeFileSync(path.join(w.state, why), '');
      const target = tmp('rv4-backup-');
      const r = spawnSync('/bin/bash', [path.join(PR, 'backup'), target], { encoding: 'utf8', env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('rv4-home-'), LANG: 'C', FAKE_STATE: w.state } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toContain(says);
      expect(r.stderr.trim().split('\n').at(-1)).toBe(`Warning: not in this backup, or not whole (above is why): ${missing}`);
      const dir = path.join(target, fs.readdirSync(target)[0]!);
      const kept = fs.readdirSync(dir).map((name) => name.replace(/\.(tar\.gz|dump)$/, ''));
      expect(kept.sort()).toEqual(['SHA256SUMS', 'board-hub-data', 'board-ws-ann-db', 'board-ws-ann-repo', 'board-ws-bob-repo'].filter((name) => name !== missing));
      const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8');
      expect(sums).toContain('board-ws-bob-repo.tar.gz');
      expect(sums).not.toContain(missing);
    }
  });

  it('the hub\'s data that cannot be read ends the backup with an error', () => {
    const w = world({ running: true, image: true, cluster: true });
    fs.writeFileSync(path.join(w.state, 'ends-2-board-hub-data'), '');
    const r = backupRun(PR, w);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("the hub's data could not be backed up");
  });

  it('brings the copy of a file space up to date whatever stands there by now, and keeps what was deleted', () => {
    const w = world({ image: true });
    const [target, files] = [tmp('rv4-backup-'), path.join(w.state, 'files')];
    const again = () => spawnSync('/bin/bash', [path.join(PR, 'backup'), target, '--files'], { encoding: 'utf8', env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('rv4-home-'), LANG: 'C', FAKE_STATE: w.state } });
    const put = (name: string, text: string, day = 1) => {
      fs.mkdirSync(path.dirname(path.join(files, name)), { recursive: true });
      fs.writeFileSync(path.join(files, name), text);
      fs.utimesSync(path.join(files, name), new Date(2026, 0, day), new Date(2026, 0, day));
    };
    const link = (name: string, to: string) => fs.symlinkSync(to, path.join(files, name));
    const gone = (name: string) => fs.rmSync(path.join(files, name), { recursive: true });
    put('kept/a', 'original');
    put('notes/one', 'in a folder');
    put('trip', 'a file');
    put('report', 'the report');
    put('put back', 'newer', 5);
    put('deleted', 'still there');
    link('latest', 'report');
    link('nowhere', '/files/none');
    const first = again();
    expect(first.status, first.stderr).toBe(0);
    // The two would have the same second in their names.
    for (const name of fs.readdirSync(target)) if (name !== 'files') fs.rmSync(path.join(target, name), { recursive: true });

    for (const name of ['notes', 'trip', 'put back', 'deleted', 'latest', 'nowhere']) gone(name);
    put('notes', 'a file now', 2);
    put('trip/day one', 'a folder now', 2);
    put('put back', 'older', 1);
    put('latest', 'no link now', 2);
    put('nowhere', 'here now', 2);
    const second = again();
    expect(second.status, second.stderr).toBe(0);
    const copy = path.join(target, 'files', 'board-ws-ann-files');
    const text = (name: string) => fs.readFileSync(path.join(copy, name), 'utf8');
    expect(['kept/a', 'notes', 'trip/day one', 'report', 'put back', 'deleted', 'latest', 'nowhere'].map(text)).toEqual(['original', 'a file now', 'a folder now', 'the report', 'older', 'still there', 'no link now', 'here now']);
    expect(fs.lstatSync(path.join(copy, 'latest')).isSymbolicLink()).toBe(false);
    const beside = (name: string) => fs.readdirSync(copy).find((one) => one.startsWith(`${name}.before-`))!;
    expect([text(`${beside('notes')}/one`), text(beside('trip'))]).toEqual(['in a folder', 'a file']);
  });

  it('a server that is just the chat is backed up with its file spaces, of which it has none, and without the image that copies them', () => {
    const w = world({});
    for (const volume of fs.readdirSync(w.state).filter((name) => name.startsWith('vol-board-ws-'))) fs.rmSync(path.join(w.state, volume));
    const target = tmp('rv4-backup-');
    const r = spawnSync('/bin/bash', [path.join(PR, 'backup'), target, '--files'], { encoding: 'utf8', env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('rv4-home-'), LANG: 'C', FAKE_STATE: w.state } });
    expect(r.status, r.stderr).toBe(0);
    const [dir] = fs.readdirSync(target).filter((name) => name !== 'files');
    expect(fs.existsSync(path.join(target, dir!, 'board-hub-data.tar.gz'))).toBe(true);
  });

  it('a file space that cannot be copied whole is named, and everything else is backed up', () => {
    const w = world({ image: true });
    fs.mkdirSync(path.join(w.state, 'files'));
    fs.writeFileSync(path.join(w.state, 'vol-board-ws-bob-files'), '');
    fs.writeFileSync(path.join(w.state, 'fails-board-ws-ann-files'), '');
    const target = tmp('rv4-backup-');
    const r = spawnSync('/bin/bash', [path.join(PR, 'backup'), target, '--files'], { encoding: 'utf8', env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('rv4-home-'), LANG: 'C', FAKE_STATE: w.state } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('Warning: not in this backup, or not whole (above is why): board-ws-ann-files');
    expect(r.stdout).toContain('board-ws-bob-files -> files/board-ws-bob-files');
    const [dir] = fs.readdirSync(target).filter((name) => name !== 'files');
    expect(fs.existsSync(path.join(target, dir!, 'SHA256SUMS'))).toBe(true);
  });

  it('the dump of a running workspace takes the schema public and each project\'s schema board-db names, nothing else', () => {
    const w = world({ running: true, image: true, cluster: true });
    fs.writeFileSync(path.join(w.state, 'schemas'), 'coach\nsleep_log\n');
    expect(backup(PR, w)).toMatch(/board-ws-ann-db\.dump/);
    const dumps = fs.readFileSync(path.join(w.state, 'calls'), 'utf8').split('\n').filter((l) => l.includes('pg_dump'));
    expect(dumps).toEqual(['docker exec --user db board-ws-ann timeout -k 10 1800 pg_dump --username=backup --dbname=board --schema=public --schema=coach --schema=sleep_log --large-objects --format=custom --compress=6 --lock-wait-timeout=60s']);
  });
});

// scripts/restore-database against a stand-in server (support/restore-server.py): docker exec runs
// here, with stand-ins for psql, pg_restore and pg_dump; board-db's own commands are played.
describe('scripts/restore-database and the projects\' schemas', () => {
  const STAND_IN = path.join(import.meta.dirname, 'support', 'restore-server.py');
  const TOC_HEAD = [';', '; Archive created at 2026-12-01 10:00:00 UTC', ';'];
  const PUBLIC = ['215; 1259 16400 TABLE public runs board_rw', '3400; 0 16400 TABLE DATA public runs board_rw', '3501; 0 0 ACL public FUNCTION km(numeric) board_rw'];
  const COACH = [
    '6; 2615 16389 SCHEMA - coach board_rw',
    '216; 1259 16401 TABLE coach activities board_rw',
    '217; 1259 16402 SEQUENCE coach activities_id_seq board_rw',
    '3401; 0 16401 TABLE DATA coach activities board_rw',
    '3500; 0 0 ACL - SCHEMA coach board_rw',
    '3502; 0 0 ACL coach FUNCTION doubled(numeric) board_rw',
    '3503; 0 0 ACL coach TABLE activities board_rw',
  ];
  // What is no project's: the schema board (db's), a schema of board_rw's under no project's name.
  const OTHERS = ['7; 2615 16390 SCHEMA - board db', '218; 1259 16403 TABLE board settled db', '8; 2615 16391 SCHEMA - Odd board_rw', '219; 1259 16404 TABLE Odd x board_rw', '3504; 0 0 ACL board FUNCTION guard() db'];
  type Options = { fails?: boolean; tablesNow?: string; project?: string; slot?: string; dependents?: string; restoreFails?: boolean; putBackFails?: boolean; lendFails?: boolean };
  const server = (toc: string[], now: string[], o: Options = {}) => {
    const state = tmp('restore-state-');
    const bin = tmp('restore-bin-');
    for (const name of ['docker', 'psql', 'pg_restore', 'pg_dump']) fs.symlinkSync(STAND_IN, path.join(bin, name));
    fs.writeFileSync(path.join(state, 'toc'), [...TOC_HEAD, ...toc].join('\n') + '\n');
    fs.writeFileSync(path.join(state, 'schemas-now'), now.map((n) => `${n}\n`).join(''));
    if (o.fails) fs.writeFileSync(path.join(state, 'schema-fails'), '');
    if (o.restoreFails) fs.writeFileSync(path.join(state, 'restore-fails'), '');
    if (o.putBackFails) fs.writeFileSync(path.join(state, 'put-back-fails'), '');
    if (o.lendFails) fs.writeFileSync(path.join(state, 'lend-fails'), '');
    fs.writeFileSync(path.join(state, 'tables-now'), o.tablesNow ?? '');
    fs.writeFileSync(path.join(state, 'slot'), o.slot ?? '');
    fs.writeFileSync(path.join(state, 'dependents'), o.dependents ?? '');
    const dump = path.join(state, 'given.dump');
    fs.writeFileSync(dump, 'PGDMP a dump');
    const r = spawnSync('/bin/bash', [path.join(PR, 'restore-database'), 'ann', dump, '--yes', ...(o.project ? ['--project', o.project] : [])], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: tmp('restore-home-'), LANG: 'C', FAKE_STATE: state, BOARD_REMOVED_DIR: tmp('restore-removed-'), BOARD_RESTORE_WATCH_SECONDS: '0.05' },
      timeout: 60_000,
    });
    const read = (f: string) => (fs.existsSync(path.join(state, f)) ? fs.readFileSync(path.join(state, f), 'utf8') : '');
    return { code: r.status, out: r.stdout + r.stderr, log: read('log').trim().split('\n'), restored: read('restored-list').trim().split('\n'), restoreTemp: read('restore-temp') };
  };
  const RESTORED_AS = (who: string, lines: string[]) => lines.map((l) => `${who}: ${l}`);

  it('removes every project\'s schema there now as db, makes each again with the set-up before and after, and puts back each project\'s schema as restore with its owner role lent, then public as backup', () => {
    const r = server([...PUBLIC, ...COACH, ...OTHERS], ['coach', 'tides']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('removed:  counts of public,coach,tides; 0 large objects; 8 kB in all');
    expect(r.out).toContain('put back: public: 1 tables, 0 views, 0 sequences, 0 functions, 0 types; project coach: 1 tables, 0 views, 1 sequences, 0 functions, 0 types; 6 entries of the dump in all');
    expect(r.out).toContain("functions: those of the schema public the dump opens to the tiles' queries are opened to them again, nothing else of the dump's rights; a project's are open to the workspace's readers");
    expect(r.out).toContain('each project\'s schema is put back as the role restore acting as the project\'s owner role (proj_<name>)');
    expect(r.out).toContain("Opened again to the tiles' queries, as the dump had them: 2 function(s)");
    expect(r.out).toContain('the schema of each project (coach, tides)');
    expect(r.out).toContain("not in a dump: a project's environment (its runner builds it again) and its sign-in");
    // A loan a run cut off left is taken back first; tides, which the dump lacks, is looked at; it
    // has no table now, so no line names it; the dump of the database as it was holds the projects' schemas too.
    expect(r.log.slice(0, 3)).toEqual(['lend back', 'tables of tides', 'pg_dump --username=backup --dbname=board --schema=public --schema=coach --schema=tides --large-objects --format=custom --compress=6 --lock-wait-timeout=60s']);
    expect(r.out).not.toMatch(/nothing of project/);
    expect(r.log.slice(3)).toEqual([
      'remove schemas=coach,tides',
      'board-db schema coach',
      'board-db schema tides',
      'lend coach',
      'pg_restore --dbname=board --verbose --username=restore --role=proj_coach --no-owner --no-privileges',
      'lend back',
      'pg_restore --dbname=board --verbose --username=backup --no-owner',
      'unlimit',
      'functions of public',
      'board-db schema coach',
      'board-db schema tides',
    ]);
    // The schemas' own entries and what is no project's stay out; of the rights only public's functions' come.
    expect(r.restored).toEqual([...RESTORED_AS('role=proj_coach', [COACH[1]!, COACH[2]!, COACH[3]!]), ...RESTORED_AS('username=backup', PUBLIC)]);
  });

  it('a dump from before the projects had owner roles names board_rw as a schema\'s owner, and one made since its owner role: both are a project\'s by name', () => {
    const owned = COACH.map((l) => l.replace(/ board_rw$/, ' proj_coach'));
    const r = server([...PUBLIC, ...owned, '9; 2615 16392 SCHEMA - tides'], []);
    expect(r.code, r.out).toBe(0);
    expect(r.log).toContain('board-db schema tides');
    expect(r.log).toContain('pg_restore --dbname=board --verbose --username=restore --role=proj_coach --no-owner --no-privileges');
    expect(r.restored.filter((l) => l.startsWith('role=proj_coach'))).toHaveLength(3);
  });

  it('a dump without a project\'s schema (taken before backups held them) puts back the schema public; the projects\' schemas are made again, empty, and each one that has tables now is named before the confirmation', () => {
    const r = server(PUBLIC, ['coach', 'tides'], { tablesNow: 'coach 3\ntides 0\n' });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('put back: public: 1 tables, 0 views, 0 sequences, 0 functions, 0 types; 3 entries of the dump in all');
    expect(r.out).toMatch(/\nThe dump holds nothing of project coach: its 3 tables are removed and not put back; the dump taken before the restore, \S+\/board-ws-ann-db-\S+-before-restore\.dump, holds them\.\n/);
    expect(r.out).not.toMatch(/nothing of project tides/);
    // Said before anything is removed, and the dump it names is the one then written.
    expect(r.out.indexOf('nothing of project coach')).toBeLessThan(r.out.indexOf('Dumped the database as it was to'));
    const named = /the dump taken before the restore, (\S+), holds them/.exec(r.out)![1];
    expect(r.out).toContain(`Dumped the database as it was to ${named}`);
    expect(r.log[1]).toBe('tables of coach,tides');
    expect(r.log.slice(3)).toEqual(['remove schemas=coach,tides', 'board-db schema coach', 'board-db schema tides', 'pg_restore --dbname=board --verbose --username=backup --no-owner', 'unlimit', 'functions of public', 'board-db schema coach', 'board-db schema tides']);
    expect(r.restored).toEqual(RESTORED_AS('username=backup', PUBLIC));
  });

  it('names the dump\'s functions of the schema public that have no rights in it, which come back closed; one with rights in the dump, and a project\'s, are not named', () => {
    const fns = [
      '230; 1255 16500 FUNCTION public km(numeric) board_rw',
      '231; 1255 16501 FUNCTION public open_to_all(text, integer) board_rw',
      '232; 1255 16502 FUNCTION coach doubled(numeric) board_rw',
      '233; 1255 16503 AGGREGATE coach total(numeric) board_rw',
      '235; 1255 16505 AGGREGATE public total(numeric) board_rw',
      '234; 1255 16504 FUNCTION board guard() db',
    ];
    const r = server([...PUBLIC, ...COACH, ...fns], []);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("  2 function(s) of the dump have no rights in it (open to everyone when it was taken, or from before functions were closed), so they come back closed to the tiles' queries; the builder opens one a tile needs with GRANT EXECUTE ON FUNCTION <name> TO board_ro: public.open_to_all(text, integer), public.total(numeric)\n");
    expect(server([...PUBLIC, ...COACH], []).out).not.toMatch(/have no rights in it/);
  });

  it('a workspace without a project puts back the dump\'s projects\' schemas, made first by the set-up', () => {
    const r = server([...PUBLIC, ...COACH], []);
    expect(r.code, r.out).toBe(0);
    expect(r.log.slice(2)).toEqual(['remove schemas=', 'board-db schema coach', 'lend coach', 'pg_restore --dbname=board --verbose --username=restore --role=proj_coach --no-owner --no-privileges', 'lend back', 'pg_restore --dbname=board --verbose --username=backup --no-owner', 'unlimit', 'functions of public', 'board-db schema coach']);
    expect(r.out).not.toMatch(/The dump holds nothing of project/);
  });

  it('when the set-up cannot make a project\'s schema, nothing is put back, and it says where the database as it was is', () => {
    const r = server([...PUBLIC, ...COACH], ['coach'], { fails: true });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/the projects' schemas could not be made, so the dump was not put back; the database is now empty, and \S+before-restore\.dump holds what was in it:\n {2}coach: board-db: the schema could not be made/);
    expect(r.log.some((l) => l.startsWith('pg_restore'))).toBe(false);
  });

  describe('--project <name>: one project\'s schema of a dump, in place of that project\'s schema', () => {
    const LEDGER = [
      '5; 2615 16388 SCHEMA - ledger pat',
      '216; 1259 16401 TABLE ledger activities pat',
      '217; 1259 16402 VIEW ledger weekly pat',
      '3401; 0 16401 TABLE DATA ledger activities pat',
      '3502; 0 0 ACL ledger TABLE activities pat',
    ];
    it('takes only that schema: sets the schema there now aside as db (its slot\'s sessions ended), makes it anew, puts the dump\'s back in one transaction as restore with the owner role lent, and drops what was set aside', () => {
      const r = server([...LEDGER, ...PUBLIC, ...COACH], ['coach', 'ledger'], { project: 'ledger', slot: '2', dependents: 'view public.over_runs' });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain('This puts the schema ledger of');
      expect(r.out).toContain('replaced: counts of ledger');
      expect(r.out).toContain('put back: 1 tables, 1 views, 0 sequences, 0 functions, 0 types; 3 entries of the dump in all, in one transaction, as the role restore acting as the project\'s owner role proj_ledger');
      expect(r.out).toContain('removed with the project\'s schema as it is, since they depend on it (the builder makes them again): view public.over_runs');
      expect(r.out).toContain('the sessions of the project\'s runs (project2, projcmd2) are ended');
      expect(r.out).toMatch(/Dumped the project's schema ledger as it was to \S+\/board-ws-ann-db-\S+-ledger-before-restore\.dump/);
      expect(r.out).toMatch(/Put back all 3 entries of the schema ledger, as restore acting as proj_ledger; the project's next refresh migrates it to the package's version, which must be the dump's or newer\. What was there before is in /);
      expect(r.log).toEqual([
        'lend back',
        'pg_dump --username=backup --dbname=board --schema=ledger --format=custom --compress=6',
        'set aside ledger slot=2',
        'board-db schema ledger',
        'lend ledger',
        'pg_restore --dbname=board --verbose --username=restore --role=proj_ledger --no-owner --no-privileges --single-transaction',
        'lend back',
        'unlimit',
        'drop aside ledger-before-restore',
        'board-db schema ledger',
      ]);
      // The bound on temporary files reaches restore's loan too (what --max-bytes leaves, less a sixteenth).
      expect(r.out).toContain('Temporary files of the restore are limited to 91551 kB');
      expect(r.restoreTemp).toBe('91551kB');
      expect(r.restored).toEqual(RESTORED_AS('role=proj_ledger', [LEDGER[1]!, LEDGER[2]!, LEDGER[3]!]));
    });

    it('a project that has no schema yet gets one; nothing is set aside or dumped', () => {
      const r = server(LEDGER, [], { project: 'ledger' });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain('replaced: nothing (there is no schema ledger yet; the set-up makes it)');
      expect(r.log).toEqual(['lend back', 'board-db schema ledger', 'lend ledger', 'pg_restore --dbname=board --verbose --username=restore --role=proj_ledger --no-owner --no-privileges --single-transaction', 'lend back', 'unlimit', 'board-db schema ledger']);
    });

    it('when the putting back fails (a run made a table meanwhile), the new schema goes and the one set aside comes back: nothing was changed, and it says so', () => {
      const r = server(LEDGER, ['ledger'], { project: 'ledger', slot: '1', restoreFails: true });
      expect(r.code).toBe(1);
      expect(r.out).toContain('A run of the project (its refresh or a job) made something in the schema ledger while the dump was put back, so the putting back failed whole, and nothing was changed: the project\'s schema ledger is as it was. Run this again while the tile is idle.');
      expect(r.log.slice(-5)).toEqual(['pg_restore --dbname=board --verbose --username=restore --role=proj_ledger --no-owner --no-privileges --single-transaction', 'lend back', 'unlimit', 'put aside back ledger-before-restore', 'board-db schema ledger']);
    });

    it('when the schema set aside cannot be put back either, it says where it is and how to put it back, and nothing runs after; when only the set-up fails afterwards, it says that the schema has its name but is closed', () => {
      const r = server(LEDGER, ['ledger'], { project: 'ledger', slot: '1', restoreFails: true, putBackFails: true });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/The dump's schema ledger could not be put back, and the project's schema as it was could not be put back in its place either: it is in the schema "ledger-before-restore", and \S+-ledger-before-restore\.dump holds it \(to put it back, as db: drop schema ledger cascade; alter schema "ledger-before-restore" rename to ledger; then \/opt\/board\/runner\/exec\/board-db schema ledger \(scripts\/ws ann --as db \.\.\.\)\)\. ERROR: {2}canceling statement due to lock timeout/);
      expect(r.out).not.toMatch(/nothing was changed|is as it was|Interrupted/);
      // Neither the set-up nor a second try on the way out.
      expect(r.log.slice(-3)).toEqual(['lend back', 'unlimit', 'put aside back ledger-before-restore']);

      const closed = server(LEDGER, ['ledger'], { project: 'ledger', slot: '1', fails: true });
      expect(closed.code).toBe(1);
      expect(closed.out).toMatch(/The dump's schema ledger could not be put back\. The project's schema as it was has its name again, but it is still closed: \/opt\/board\/runner\/exec\/board-db schema ledger, as db in board-ws-ann, gives it its owner and rights back; \S+-ledger-before-restore\.dump holds it as it was\. board-db: the schema could not be made/);
      expect(closed.out).not.toMatch(/nothing was changed|is as it was before|Interrupted/);
      expect(closed.log.slice(-3)).toEqual(['board-db schema ledger', 'put aside back ledger-before-restore', 'board-db schema ledger']);
    });

    it('cut off while the schema is set aside, it puts it back on the way out and says how that went; the bound and the loan are taken back all the same', () => {
      const back = server(LEDGER, ['ledger'], { project: 'ledger', slot: '1', lendFails: true });
      expect(back.code).not.toBe(0);
      expect(back.out).toContain("Interrupted: the project's schema ledger is as it was before.");
      expect(back.log.slice(-6)).toEqual(['board-db schema ledger', 'lend ledger', 'put aside back ledger-before-restore', 'board-db schema ledger', 'unlimit', 'lend back']);

      const stuck = server(LEDGER, ['ledger'], { project: 'ledger', slot: '1', lendFails: true, putBackFails: true });
      expect(stuck.code).not.toBe(0);
      expect(stuck.out).toMatch(/Interrupted: the project's schema ledger could not be put back as it was; it is in the schema "ledger-before-restore", and \S+-ledger-before-restore\.dump holds it \(to put it back, as db: drop schema ledger cascade; alter schema "ledger-before-restore" rename to ledger; then \/opt\/board\/runner\/exec\/board-db schema ledger/);
      expect(stuck.out).not.toMatch(/is as it was before/);
      expect(stuck.log.slice(-4)).toEqual(['lend ledger', 'put aside back ledger-before-restore', 'unlimit', 'lend back']);
    });

    it('refuses a dump without that schema, a name that is no project\'s, and changes nothing', () => {
      const none = server([...PUBLIC, ...COACH], ['coach'], { project: 'ledger' });
      expect(none.code).toBe(1);
      expect(none.out).toContain('holds no schema ledger, so nothing was replaced (a database of your own: rename the schema that holds its tables to ledger and dump only it with pg_dump -Fc -n ledger --no-owner --no-privileges; docs/operator-guide.md)');
      expect(none.log).toEqual(['lend back']);
      for (const name of ['public', 'Ledger', 'pg_x', 'board']) {
        const bad = server(LEDGER, [], { project: name });
        expect(bad.code).toBe(1);
        expect(bad.out).toContain(`"${name}" is not a project's name`);
      }
    });
  });
});

describe('scripts/ws --drop-empty-database refuses while a widget declares the database', () => {
  const widget = (w: World, name: string, manifest: unknown) => {
    fs.mkdirSync(path.join(w.state, 'widgets', name), { recursive: true });
    fs.writeFileSync(path.join(w.state, 'widgets', name, 'widget.json'), JSON.stringify(manifest));
  };
  const ws = (w: World) => {
    const r = spawnSync('/bin/bash', [path.join(PR, 'ws'), 'ann', '--drop-empty-database'], { encoding: 'utf8', env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('rv4-home-'), LANG: 'C', FAKE_STATE: w.state } });
    return { code: r.status, out: r.stdout + r.stderr, dropped: fs.existsSync(path.join(w.state, 'dropped')) };
  };

  it('names the widgets that declare it and drops nothing; without one it asks board-db', () => {
    const w = world({ running: true, image: true, cluster: true });
    widget(w, 'notes', { version: 1, title: 'Notes', refresh: { command: './r.mjs', every: '1h', database: false } });
    widget(w, 'weekly', { version: 1, title: 'Weekly', queries: { weeks: { sql: 'select 1' } } });
    widget(w, 'importer', { version: 1, title: 'Importer', jobs: { all: { command: './a.mjs', database: true } } });
    widget(w, 'page', { version: 1, title: 'Page', kind: 'embed', queries: { x: { sql: 'select 1' } } });
    const refused = ws(w);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain('refused: the widgets importer weekly declare the database');
    expect(refused.dropped).toBe(false);
    fs.rmSync(path.join(w.state, 'widgets', 'weekly'), { recursive: true });
    fs.rmSync(path.join(w.state, 'widgets', 'importer'), { recursive: true });
    const done = ws(w);
    expect(done.code, done.out).toBe(0);
    expect(done.dropped).toBe(true);
  });
});
