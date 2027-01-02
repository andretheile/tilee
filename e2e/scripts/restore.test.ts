// Bringing a backup back (scripts/restore), run for real with bash on folders that stand in for Docker's volumes. The
// scripts that it starts have tests of their own, and only say here that they were started.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, ROOT, tmpDir } from './support/docker.ts';

afterEach(() => cleanupTmp());

const HUB = 'board-hub-data';
const STAMP = '2026-12-30T020000Z';

/**
 * Answers as Docker for what the script asks. A volume is a folder, and a program in one is run by this machine's own
 * shell, with `faults` before the others. `containers` has a file for each, with its state in it.
 */
const DOCKER = `#!/bin/bash
here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
echo "docker \${*//$'\\n'/ }" >>calls
case "$1 $2" in
  "container ls") ls containers ;;
  "container inspect")
    [[ -f "containers/\${@: -1}" ]] || exit 1
    case "$*" in
      *State.Running*) grep -q running "containers/\${@: -1}" && echo true || echo false ;;
      *HostConfig*) echo "1073741824 1000000000 512" ;;
      *Config.Env*) echo "BOARD_ALLOWANCE=4000000000" ;;
    esac ;;
  "volume inspect") [[ -d "volumes/\${@: -1}" ]] || exit 1; [[ "$*" != *board.provisioned* ]] || echo main ;;
  "volume create") mkdir -p "volumes/\${@: -1}" ;;
  "image inspect" | "logs --tail") ;;
  "stop board-"*) echo exited >"containers/$2" ;;
  "start board-"*) echo running >"containers/$2" ;;
  "rm --force") [[ -f "containers/$3" ]] && rm "containers/$3" ;;
  "exec board-hub")
    case "$*" in
      *try-itself*) [[ ! -f broken ]] || { echo "bob: file is not a database"; exit 1; } ;;
      *users*) cat users.json ;;
    esac ;;
  "run --rm")
    [[ "$*" =~ type=volume,source=([a-z0-9-]+), ]] && volume="$here/volumes/\${BASH_REMATCH[1]}" || exit 64
    if [[ "$*" == */copy,readonly* ]]; then
      [[ "$*" =~ type=bind,source=([^,]+), ]]
      program="\${@: -1}"
      program="\${program//\\/files/$volume}"
      PATH="$here/faults:$PATH" exec bash -euc "\${program//\\/copy/\${BASH_REMATCH[1]}}"
    fi
    cd "$volume"
    PATH="$here/faults:$PATH" exec sh -euc "\${@: -1}" ;;
  *) exit 64 ;;
esac
`;
const SAYS = `#!/bin/bash
here="$(cd "$(dirname "$0")/.." && pwd)"
echo "$(basename "$0") $*\${BOARD_WS_MEMORY:+ with $BOARD_WS_MEMORY, $BOARD_WS_CPUS, $BOARD_WS_PIDS, $BOARD_WS_ALLOWANCE}" >>"$here/calls"
[[ ! -f "$here/no-$(basename "$0")" ]] || exit 1
[[ "$(basename "$0")" != up ]] || echo running >"$here/containers/board-hub"
[[ "$(basename "$0")" != add-workspace ]] || echo running >"$here/containers/board-ws-$1"
`;

type Files = Record<string, string>;
const BACKED_UP: Record<string, Files> = {
  [HUB]: { 'hub.sqlite': 'of the backup', 'users/1/data.sqlite': 'of the backup', takedowns: 'older' },
  'board-ws-bob-repo': { 'board.json': 'of the backup', '.board/note': 'of the backup' },
};
const THERE: Record<string, Files> = {
  [HUB]: { 'hub.sqlite': 'new', 'users/2/data.sqlite': 'new', 'retired-handles': 'eve\n', takedowns: 'newer', '.hidden': 'new' },
  'board-ws-bob-repo': { 'board.json': 'new', 'new.txt': 'new', '.board/venvs/lamp/python': 'made once' },
  'board-ws-bob-home': { 'signed-in': 'to an AI' },
  'board-ws-bob-db': { PG_VERSION: '18' },
  'board-ws-bob-files': { 'photo.jpg': 'new', 'later.txt': 'new' },
};

class Server {
  readonly dir = tmpDir('bp-restore-');
  readonly #scripts = path.join(this.dir, 'scripts');
  readonly backup = path.join(this.dir, 'backups', STAMP);

  constructor({ backedUp = BACKED_UP, there = THERE, runs = ['board-hub', 'board-provisioner', 'board-ws-bob'], users = ['bob'] } = {}) {
    for (const folder of ['bin', 'containers', 'faults', 'scripts', 'volumes']) fs.mkdirSync(path.join(this.dir, folder));
    fs.writeFileSync(path.join(this.dir, 'bin/docker'), DOCKER, { mode: 0o755 });
    for (const name of ['lib.sh', 'subnets.sh', 'restore']) fs.copyFileSync(path.join(ROOT, 'scripts', name), path.join(this.#scripts, name));
    for (const name of ['up', 'add-workspace', 'restore-database', 'start-provisioner']) fs.writeFileSync(path.join(this.#scripts, name), SAYS, { mode: 0o755 });
    fs.writeFileSync(path.join(this.dir, '.env'), 'PROVISIONER_SOCKET=/run/board-provision/hub.sock\nPROVISION_MEMORY=1500m\nPROVISION_CPUS=2\nPROVISION_PIDS=1024\nPROVISION_ALLOWANCE=8g\n');
    this.#writes('volumes', there);
    for (const name of runs) fs.writeFileSync(path.join(this.dir, 'containers', name), 'running\n');
    this.has(users);
    this.#writes('archived', backedUp);
    fs.mkdirSync(this.backup, { recursive: true });
    for (const volume of Object.keys(backedUp)) execFileSync('tar', ['-czf', path.join(this.backup, `${volume}.tar.gz`), '-C', path.join(this.dir, 'archived', volume), '.']);
    fs.writeFileSync(path.join(this.backup, 'board-ws-bob-db.dump'), 'PGDMP of bob');
    this.sums();
  }

  #writes(under: string, volumes: Record<string, Files>): void {
    for (const [volume, files] of Object.entries(volumes)) for (const [file, text] of Object.entries(files)) this.write(path.join(under, volume, file), text);
  }
  write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(path.join(this.dir, file)), { recursive: true });
    fs.writeFileSync(path.join(this.dir, file), text);
  }
  sums(): void {
    fs.writeFileSync(path.join(this.backup, 'SHA256SUMS'), execFileSync('bash', ['-c', 'sha256sum *.gz *.dump'], { cwd: this.backup }));
  }
  /** Who has an account once the backup is back. */
  has(users: string[], state = 'active'): void {
    this.write('users.json', JSON.stringify(users.map((handle) => ({ handle, state }))));
  }
  /** From now on this program fails in a volume from its nth call on, or never again. */
  fails(program: string, from = 1): void {
    fs.writeFileSync(path.join(this.dir, 'faults', program), `#!/bin/sh\necho . >>"$0.calls"\n[ "$(wc -l <"$0.calls")" -lt ${from} ] || { echo "No space left on device" >&2; exit 1; }\nexec /bin/${program} "$@"\n`, { mode: 0o755 });
  }
  works(): void {
    for (const file of fs.readdirSync(path.join(this.dir, 'faults'))) fs.rmSync(path.join(this.dir, 'faults', file));
  }
  holds(volume: string): Files {
    const at = path.join(this.dir, 'volumes', volume);
    const files = fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter((file) => file.isFile());
    return Object.fromEntries(files.map((file) => path.join(file.parentPath, file.name)).sort().map((file) => [path.relative(at, file), fs.readFileSync(file, 'utf8')]));
  }
  runs = (name: string) => fs.existsSync(path.join(this.dir, 'containers', name)) && fs.readFileSync(path.join(this.dir, 'containers', name), 'utf8') === 'running\n';
  /** What it started, each script and what it did with containers. */
  did(): string[] {
    const calls = fs.readFileSync(path.join(this.dir, 'calls'), 'utf8').trim().split('\n');
    fs.rmSync(path.join(this.dir, 'calls'));
    return calls.filter((call) => /^(docker (stop|start) |up|add-|restore-|start-)/.test(call));
  }
  restore(from = this.backup, given = ['--yes'], input = ''): { code: number | null; out: string } {
    const r = spawnSync('/bin/bash', [path.join(this.#scripts, 'restore'), from, ...given], { input, encoding: 'utf8', timeout: 30_000, env: { PATH: `${path.join(this.dir, 'bin')}:/usr/bin:/bin`, HOME: this.dir, LANG: 'C.UTF-8' } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }
}

// As scripts/server-data, it is for the machine that the server runs on, which is Linux.
describe.skipIf(process.platform !== 'linux')('scripts/restore', () => {
  it('has the server and a workspace as in the backup, and keeps what no backup has', () => {
    const server = new Server();
    const { code, out } = server.restore(path.join(server.dir, 'backups'));
    expect(out).toContain('The backup of 2026-12-30, 02:00 UTC');
    expect(code).toBe(0);
    // What was taken down and who was deleted since stays so.
    expect(server.holds(HUB)).toEqual({ ...BACKED_UP[HUB], 'retired-handles': 'eve\n', takedowns: 'newer' });
    expect(server.holds('board-ws-bob-repo')).toEqual({ ...BACKED_UP['board-ws-bob-repo'], '.board/venvs/lamp/python': 'made once' });
    for (const volume of ['board-ws-bob-home', 'board-ws-bob-files']) expect(server.holds(volume)).toEqual(THERE[volume]);
    // No workspace hands the hub anything newer, and the hub starts with no provisioner that it does not know.
    expect(server.did()).toEqual([
      'docker stop board-provisioner',
      'docker stop board-ws-bob',
      'docker stop board-hub',
      'up --no-build',
      'add-workspace bob --managed main with 1073741824, 1, 512, 4000000000',
      `restore-database bob ${server.backup}/board-ws-bob-db.dump --yes`,
      'start-provisioner --no-build --new-token',
    ]);
  });

  it('a new server gets the workspaces that the backup has, as the provisioner makes them', () => {
    const server = new Server({ there: {}, runs: ['board-hub'] });
    expect(server.restore().code).toBe(0);
    expect(server.holds(HUB)).toEqual(BACKED_UP[HUB]);
    expect(server.holds('board-ws-bob-repo')).toEqual(BACKED_UP['board-ws-bob-repo']);
    expect(server.did()).toContain('add-workspace bob --managed main with 1500m, 2, 1024, 8g');
  });

  it('puts every file of the copy back, and leaves what came since', () => {
    const server = new Server();
    // Nobody can give files away here, so that only says to whom they go.
    fs.writeFileSync(path.join(server.dir, 'faults/chown'), '#!/bin/sh\necho "$@" >>"$(dirname "$0")/../owners"\n', { mode: 0o755 });
    const copy = 'backups/files/board-ws-bob-files';
    for (const [file, text] of Object.entries({ 'photo.jpg': 'old', 'notes.before-the-trip.md': 'old', [`photo.jpg.before-${STAMP}`]: 'aside', 'uploads/a.pdf': 'old', 'kept/.kept.jsonl': '{}', 'kept/one': 'old' })) server.write(path.join(copy, file), text);
    expect(server.restore().code).toBe(0);
    expect(server.holds('board-ws-bob-files')).toEqual({ 'kept/.kept.jsonl': '{}', 'kept/one': 'old', 'later.txt': 'new', 'notes.before-the-trip.md': 'old', 'photo.jpg': 'old', 'uploads/a.pdf': 'old' });
    const owners = fs.readFileSync(path.join(server.dir, 'owners'), 'utf8');
    for (const owns of ['job:files .*/photo.jpg', 'work:files .*/uploads', 'runner:files .*/kept']) expect(owners).toMatch(new RegExp(owns));
    expect(fs.statSync(path.join(server.dir, 'volumes/board-ws-bob-files/kept/one')).mode & 0o777).toBe(0o444);
  });

  it.each([
    ['whose hub does not start', (server: Server) => server.write('no-up', ''), 'does not start with the data of the backup'],
    ['whose data is broken', (server: Server) => server.write('broken', ''), 'bob: file is not a database'],
    ['that does not fit on the disk', (server: Server) => server.fails('tar'), 'No space left on device'],
  ])('a backup %s changes nothing', (_, happens, why) => {
    const server = new Server();
    happens(server);
    const { code, out } = server.restore();
    expect(out).toContain(why);
    expect(server.holds(HUB)).toEqual(THERE[HUB]);
    expect(server.holds('board-ws-bob-repo')).toEqual(THERE['board-ws-bob-repo']);
    if (!why.includes('start')) {
      expect(code).toBe(1);
      for (const name of ['board-hub', 'board-ws-bob']) expect(server.runs(name), name).toBe(true);
    } else expect(code).toBe(5);
  });

  it.each([1, 2, 3, 4, 5])('broken off at move %i, it does not lose anything, and the next one ends it', (at) => {
    const server = new Server();
    server.fails('mv', at);
    expect(server.restore().code).not.toBe(0);
    server.works();
    expect(server.restore().code).toBe(0);
    expect(server.holds(HUB)).toEqual({ ...BACKED_UP[HUB], 'retired-handles': 'eve\n', takedowns: 'newer' });
    expect(server.holds('board-ws-bob-repo')).toEqual({ ...BACKED_UP['board-ws-bob-repo'], '.board/venvs/lamp/python': 'made once' });
  });

  it('a workspace that it cannot restore stays as it was, and the others go on', () => {
    const server = new Server();
    server.write('no-restore-database', '');
    const { code, out } = server.restore();
    expect(code).toBe(4);
    expect(out).toContain('Not as in the backup (above is why): bob');
    expect(server.did().at(-1)).toBe('start-provisioner --no-build --new-token');
  });

  it('names who came after the backup, leaves out who is in it with no account, and waits for nobody who is suspended', () => {
    const server = new Server({ runs: ['board-hub', 'board-ws-bob', 'board-ws-dora'] });
    server.has(['bob'], 'suspended');
    fs.copyFileSync(path.join(server.backup, 'board-ws-bob-repo.tar.gz'), path.join(server.backup, 'board-ws-eve-repo.tar.gz'));
    server.sums();
    const { code, out } = server.restore();
    expect(code).toBe(0);
    expect(out).toContain('The backup has a workspace of eve and no account; it is left out');
    expect(out).toContain('Their workspaces are stopped, with everything in them: dora\n');
    expect(server.runs('board-ws-dora')).toBe(false);
    expect(server.did()).toContain('add-workspace bob --managed main --no-wait with 1073741824, 1, 512, 4000000000');
  });

  it('asks first, and takes nothing that is damaged or no backup', () => {
    const server = new Server();
    expect(server.restore(server.backup, [], 'no\n').out).toContain('not confirmed; nothing was changed');
    expect(server.restore(server.backup, [], 'restore\n').code).toBe(0);
    fs.appendFileSync(path.join(server.backup, 'board-hub-data.tar.gz'), 'x');
    fs.rmSync(path.join(server.dir, 'calls'));
    expect(server.restore()).toEqual({ code: 1, out: expect.stringContaining('is damaged') });
    expect(server.restore(server.dir).out).toContain('holds no backup');
    expect(fs.existsSync(path.join(server.dir, 'calls')) ? server.did() : []).toEqual([]);
    const { code, out } = server.restore('', []);
    expect(code).toBe(2);
    expect(out).toMatch(/^Brings a backup back.*provisioner runs\)\.\n$/s);
  });
});
