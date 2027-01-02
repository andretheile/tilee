// The copy of the server's own data that an update can go back to (scripts/server-data), run for real with bash on
// folders that stand in for Docker's volumes: what its containers would do there is done by the same shell.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, ROOT, tmpDir } from './support/docker.ts';

afterEach(() => cleanupTmp());

const HUB = 'board-hub-data';
const STATE = 'board-provisioner-state';

/** Answers as Docker for what the script asks. A volume is a folder, and `faults` names programs that fail in it. */
const DOCKER = `#!/bin/bash
cd "$(dirname "$0")/.."
echo "\${*//$'\\n'/ }" >>calls
case "$1 $2" in
  "container inspect" | "stop board-"*) exit 0 ;;
  "volume inspect") [[ -d "volumes/$3" ]] ;;
  "rm --force") exit 1 ;;
  "run --rm")
    [[ "$*" =~ source=([a-z-]+), ]] && cd "volumes/\${BASH_REMATCH[1]}" || exit 64
    PATH="$OLDPWD/faults:$PATH" exec sh -euc "\${@: -1}"
    ;;
  *) exit 64 ;;
esac
`;

class Volumes {
  readonly dir = tmpDir('bp-server-data-');

  constructor(volumes: Record<string, Record<string, string>>) {
    for (const folder of ['bin', 'faults']) fs.mkdirSync(path.join(this.dir, folder));
    fs.writeFileSync(path.join(this.dir, 'bin/docker'), DOCKER, { mode: 0o755 });
    for (const [volume, files] of Object.entries(volumes)) for (const [file, text] of Object.entries(files)) this.write(volume, file, text);
  }

  at = (volume: string, file = '') => path.join(this.dir, 'volumes', volume, file);
  write(volume: string, file: string, text: string): void {
    fs.mkdirSync(path.dirname(this.at(volume, file)), { recursive: true });
    fs.writeFileSync(this.at(volume, file), text);
  }
  /** Every file of a volume with what is in it. */
  holds(volume: string): Record<string, string> {
    const files = fs.readdirSync(this.at(volume), { recursive: true, withFileTypes: true }).filter((file) => file.isFile());
    return Object.fromEntries(files.map((file) => path.join(file.parentPath, file.name)).sort().map((file) => [path.relative(this.at(volume), file), fs.readFileSync(file, 'utf8')]));
  }
  /** From now on this program fails there from its nth call on, or never again. */
  fails(program: string, from = 1): void {
    fs.writeFileSync(path.join(this.dir, 'faults', program), `#!/bin/sh\necho . >>"$0.calls"\n[ "$(wc -l <"$0.calls")" -lt ${from} ] || { echo "No space left on device" >&2; exit 1; }\nexec /bin/${program} "$@"\n`, { mode: 0o755 });
  }
  works(): void {
    fs.rmSync(path.join(this.dir, 'faults'), { recursive: true });
  }
  run(command: string): { code: number | null; out: string } {
    const r = spawnSync('/bin/bash', [path.join(ROOT, 'scripts/server-data'), command], { encoding: 'utf8', timeout: 30_000, env: { PATH: `${path.join(this.dir, 'bin')}:/usr/bin:/bin`, HOME: this.dir, LANG: 'C.UTF-8' } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }
  calls = () => fs.readFileSync(path.join(this.dir, 'calls'), 'utf8').split('\n');
}

const BEFORE = { 'hub.sqlite': 'version 29', 'hub.sqlite-wal': 'the last seconds', 'users/1/data.sqlite': 'version 5', '.hidden': 'too', 'retired-handles': 'ben\n' };

// It is for the machine that the server runs on, which is Linux: it needs GNU's cp.
describe.skipIf(process.platform !== 'linux')('scripts/server-data', () => {
  it('has everything as it was, and only the handles that were retired meanwhile stay so', () => {
    const server = new Volumes({ [HUB]: BEFORE, [STATE]: { 'state.json': '{"version":5}' } });
    fs.linkSync(server.at(HUB, 'users/1/data.sqlite'), server.at(HUB, 'the-same'));
    expect(server.run('keep')).toEqual({ code: 0, out: '' });
    const calls = server.calls();
    expect(calls.findIndex((call) => call.startsWith('run'))).toBeGreaterThan(Math.max(calls.indexOf('stop board-hub'), calls.indexOf('stop board-provisioner')));

    // The new version writes into a file that is there, makes others and removes some.
    fs.appendFileSync(server.at(HUB, 'users/1/data.sqlite'), ', then 6');
    server.write(HUB, 'hub.sqlite', 'version 30');
    server.write(HUB, 'new.sqlite', 'of the new version');
    server.write(HUB, 'retired-handles', 'ben\ncarl\n');
    fs.rmSync(server.at(HUB, 'hub.sqlite-wal'));
    server.write(STATE, 'state.json', '{"version":6}');

    expect(server.run('back')).toEqual({ code: 0, out: '' });
    expect(server.holds(HUB)).toEqual({ ...BEFORE, 'the-same': 'version 5', 'retired-handles': 'ben\ncarl\n' });
    expect(server.holds(STATE)).toEqual({ 'state.json': '{"version":5}' });
    // One file under two names is that again, or the boards' files would take their room twice.
    expect(fs.statSync(server.at(HUB, 'the-same')).ino).toBe(fs.statSync(server.at(HUB, 'users/1/data.sqlite')).ino);
    // And there is no copy any more.
    server.write(HUB, 'hub.sqlite', 'later');
    expect(server.run('back').code).toBe(0);
    expect(server.holds(HUB)['hub.sqlite']).toBe('later');
  });

  it('a copy that did not get done is none', () => {
    const server = new Volumes({ [HUB]: BEFORE });
    server.fails('cp');
    const { code, out } = server.run('keep');
    expect(code).toBe(1);
    expect(out).toContain('No space left on device');
    expect(out).toContain('copying the data in board-hub-data failed');
    server.works();
    expect(server.run('back').code).toBe(0);
    expect(server.holds(HUB)).toEqual(BEFORE);
  });

  it.each([1, 3, 5])('broken off on the way back at file %i, it goes on from there', (at) => {
    const server = new Volumes({ [HUB]: BEFORE });
    server.run('keep');
    server.write(HUB, 'hub.sqlite', 'version 30');
    server.fails('mv', at);
    expect(server.run('back').code).toBe(at < 5 ? 1 : 0);
    server.works();
    expect(server.run('back').code).toBe(0);
    expect(server.holds(HUB)).toEqual(BEFORE);
  });

  it('forgets the copy, and says how it is used when it is asked for anything else', () => {
    const server = new Volumes({ [HUB]: BEFORE });
    server.run('keep');
    expect(Object.keys(server.holds(HUB))).toContain('.before-update/hub.sqlite');
    expect(server.run('forget')).toEqual({ code: 0, out: '' });
    expect(server.holds(HUB)).toEqual(BEFORE);
    const { code, out } = server.run('');
    expect(code).toBe(2);
    expect(out).toMatch(/^Keeps a copy of what the server itself has stored.*scripts\/start-provisioner\.\n$/s);
  });
});
