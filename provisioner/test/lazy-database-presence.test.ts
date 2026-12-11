// scripts/lib.sh's database_presence with the look's own text run for real (sh),
// its two paths (/var/lib/board/db and /proc/self/mountinfo) pointed at a folder of the test, under
// scripts/remove-workspace --delete-volumes. The stand-in docker only runs that text; it does not
// decide. Only an empty folder that is a mount counts as no database; everything else is copied, or
// nothing is removed.
//
//   pnpm --filter @tilee/provisioner exec vitest run test/lazy-database-presence.test.ts

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const made: string[] = [];
afterAll(() => {
  for (const d of made) {
    spawnSync('chmod', ['-R', 'u+rwx', d]);
    fs.rmSync(d, { recursive: true, force: true });
  }
});
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  made.push(d);
  return d;
};

const FAKE = String.raw`#!/bin/bash
S="$FAKE_STATE"
echo "docker $*" >> "$S/calls"
has() { [[ -e "$S/$1" ]]; }
run_look() {
  local look="$1"
  look="@{look//\/var\/lib\/board\/db/$S/vol}"
  look="@{look//\/proc\/self\/mountinfo/$S/mountinfo}"
  sh -c "$look"
}
arg_after_c() { local prev=""; for a in "$@"; do if [[ "$prev" == -c ]]; then printf '%s' "$a"; return; fi; prev="$a"; done; }
case "$1" in
  container)
    shift; [[ "$1" == inspect ]] || exit 2; shift
    fmt=""; if [[ "$1" == -f ]]; then fmt="$2"; shift 2; fi
    if [[ "$1" == board-hub ]]; then [[ "$fmt" == '{{.State.Running}}' ]] && echo true; exit 0; fi
    has container || { echo "Error: No such container: $1" >&2; exit 1; }
    case "$fmt" in
      '{{.State.Running}}') if has running; then echo true; else echo false; fi ;;
      *StopTimeout*) echo 10 ;;
      '{{.State.ExitCode}}') echo 0 ;;
      *) echo "" ;;
    esac
    exit 0 ;;
  volume)
    case "$2" in
      inspect) [[ -e "$S/vol-$3" ]] && exit 0; exit 1 ;;
      rm) rm -f "$S/vol-$3"; exit 0 ;;
      ls) for f in "$S"/vol-*; do [[ -e "$f" ]] && basename "$f" | sed 's/^vol-//'; done; exit 0 ;;
    esac; exit 2 ;;
  network) exit 1 ;;
  image) [[ "$3" == board-workspace:latest ]] && { has image && exit 0; exit 1; }; exit 0 ;;
  pause|unpause) exit 0 ;;
  stop) rm -f "$S/running"; exit 0 ;;
  rm) rm -f "$S/container" "$S/running"; exit 0 ;;
  exec)
    [[ "$*" == *hub/dist/admin.js* ]] && exit 0
    has exec_fails && { echo "Error response from daemon: container is paused" >&2; exit 1; }
    if [[ "$*" == *board-db-presence* ]]; then run_look "$(arg_after_c "$@")"; exit $?; fi
    if [[ "$*" == *pg_dump* ]]; then has dump_ok && { echo DUMP; exit 0; }; exit 1; fi
    exit 2 ;;
  run)
    shift; args=("$@"); bind=""
    for ((i = 0; i < @{#args[@]}; i++)); do
      if [[ "@{args[$i]}" == --mount ]]; then m="@{args[$((i+1))]}"; [[ "$m" == type=bind,* ]] && { bind="@{m#type=bind,source=}"; bind="@{bind%%,target=*}"; }; fi
    done
    if [[ "$*" == *board-workspace:latest* ]] && ! has image; then echo "Unable to find image 'board-workspace:latest' locally" >&2; exit 125; fi
    if [[ "$*" == *board-db-presence* ]]; then run_look "$(arg_after_c "$@")"; exit $?; fi
    if [[ "$*" == *"tar -czf"* ]]; then n=@{#args[@]}; touch "$bind/@{args[$((n-2))]}.tar.gz"; exit 0; fi
    exit 2 ;;
esac
echo "fake docker: $*" >&2; exit 2
`.replaceAll('@{', '$' + '{');

interface Opts { running?: boolean; container?: boolean; image?: boolean; mounted?: boolean; entries?: string[]; unreadable?: boolean; execFails?: boolean; dumpOk?: boolean }
function world(o: Opts) {
  const state = tmp('presence-');
  const bin = tmp('presence-bin-');
  const removed = tmp('presence-removed-');
  fs.writeFileSync(path.join(bin, 'docker'), FAKE, { mode: 0o755 });
  for (const v of ['repo', 'home', 'db', 'files']) fs.writeFileSync(path.join(state, `vol-board-ws-ann-${v}`), '');
  fs.writeFileSync(path.join(state, 'vol-board-hub-data'), '');
  if (o.container !== false) fs.writeFileSync(path.join(state, 'container'), '');
  if (o.running) fs.writeFileSync(path.join(state, 'running'), '');
  if (o.image !== false) fs.writeFileSync(path.join(state, 'image'), '');
  if (o.execFails) fs.writeFileSync(path.join(state, 'exec_fails'), '');
  if (o.dumpOk) fs.writeFileSync(path.join(state, 'dump_ok'), '');
  const vol = path.join(state, 'vol');
  fs.mkdirSync(vol);
  for (const e of o.entries ?? []) fs.mkdirSync(path.join(vol, e));
  if (o.unreadable) fs.chmodSync(vol, 0);
  fs.writeFileSync(path.join(state, 'mountinfo'), o.mounted === false ? '1 0 0:1 / / rw - overlay overlay rw\n' : `1 0 0:1 / / rw - overlay overlay rw\n2 1 8:1 /x ${vol} rw - ext4 /dev/sda1 rw\n`);
  return { state, bin, removed };
}
function remove(o: Opts) {
  const w = world(o);
  const r = spawnSync('/bin/bash', [path.join(ROOT, 'scripts', 'remove-workspace'), 'ann', '--delete-volumes', '--yes', '--no-revoke'], {
    encoding: 'utf8', env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: tmp('presence-home-'), LANG: 'C', FAKE_STATE: w.state, BOARD_REMOVED_DIR: w.removed }, timeout: 30_000,
  });
  return { code: r.status, out: (r.stdout + r.stderr).trim().split('\n').slice(0, 3).join(' | '), dbKept: fs.existsSync(path.join(w.state, 'vol-board-ws-ann-db')), copies: fs.readdirSync(w.removed) };
}
const copiedOrKept = (r: ReturnType<typeof remove>) => r.dbKept || r.copies.length > 0;

describe('database_presence, the real look text', () => {
  const cases: Array<[string, Opts, 'absent' | 'kept']> = [
    ['running, mounted and empty', { running: true, entries: [] }, 'absent'],
    ['stopped, mounted and empty', { running: false, entries: [] }, 'absent'],
    ['container gone, volume empty', { container: false, entries: [] }, 'absent'],
    ['running, only lost+found', { running: true, entries: ['lost+found'] }, 'kept'],
    ['stopped, only lost+found', { running: false, entries: ['lost+found'] }, 'kept'],
    ['running, a half-made cluster (.17.init-9)', { running: true, entries: ['.17.init-9'], dumpOk: false }, 'kept'],
    ['running, the volume not mounted there', { running: true, mounted: false, entries: [] }, 'kept'],
    ['stopped, the volume not mounted there', { running: false, mounted: false, entries: [] }, 'kept'],
    ['running, the folder cannot be read', { running: true, unreadable: true }, 'kept'],
    ['running, docker exec fails', { running: true, execFails: true, entries: [] }, 'kept'],
    ['stopped, the image missing', { running: false, image: false, entries: [] }, 'kept'],
    ['container gone, the image missing', { container: false, image: false, entries: [] }, 'kept'],
  ];
  for (const [name, o, want] of cases) {
    it(`${name}: ${want === 'absent' ? 'removed as having none' : 'copied, or nothing removed'}`, () => {
      const r = remove(o);
      console.log(name, JSON.stringify(r));
      if (want === 'absent') {
        expect(r.out).toMatch(/No database yet/);
        expect(r.dbKept).toBe(false);
      } else {
        expect(r.out).not.toMatch(/No database yet/);
        expect(copiedOrKept(r)).toBe(true);
      }
    });
  }
});
