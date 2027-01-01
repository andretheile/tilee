// Copies of the backups in another place (scripts/copies), run for real with bash against stand-ins: a docker that
// answers as rclone, as age (stand-in-age) and as the machine's volumes do, and a backup of one small file
// (copies-docker.cjs). The place is a folder of the test's, whatever it is said to be.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, ROOT, tmpDir, until } from './support/docker.ts';

afterEach(() => cleanupTmp());

const S3 = '[cloud]\ntype = s3\nendpoint = https://s3.example.org\naccess_key_id = AK\nsecret_access_key = s3cret\n';

class Installation {
  readonly dir = tmpDir('bp-copies-');
  readonly root = path.join(this.dir, 'tilee');
  /** What is there: for a storage, its bucket and folder are folders in it. */
  readonly place = path.join(this.dir, 'place');

  constructor() {
    for (const folder of ['tilee/scripts', 'place', 'bin']) fs.mkdirSync(path.join(this.dir, folder), { recursive: true });
    for (const script of ['copies', 'lib.sh', 'subnets.sh']) fs.copyFileSync(path.join(ROOT, 'scripts', script), path.join(this.root, 'scripts', script));
    fs.writeFileSync(path.join(this.root, '.env'), 'ADMINS=ann\n', { mode: 0o600 });
    for (const file of ['bin/docker', 'tilee/scripts/backup']) {
      fs.writeFileSync(path.join(this.dir, file), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(import.meta.dirname, 'support/copies-docker.cjs'))})(${JSON.stringify(path.basename(file))}, ${JSON.stringify(this.dir)});\n`, { mode: 0o755 });
    }
  }

  /** What goes wrong from now on: offline, breaks (a file arrives cut off), full, backup-fails, backup-lacks. */
  faults(...faults: string[]): void {
    fs.writeFileSync(path.join(this.dir, 'faults'), faults.join('\n'));
  }
  #command(args: string[]): [string, string[]] {
    return ['/bin/bash', [path.join(this.root, 'scripts/copies'), ...args]];
  }
  readonly env = { PATH: `${path.join(this.dir, 'bin')}:/usr/bin:/bin`, HOME: this.dir, LANG: 'C.UTF-8' };
  run(args: string[], input = ''): { code: number | null; out: string } {
    const r = spawnSync(...this.#command(args), { encoding: 'utf8', input, timeout: 30_000, env: this.env });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }
  start(args: string[]) {
    return spawn(...this.#command(args), { env: this.env, stdio: 'ignore' });
  }
  /** A place that works, with this many copies to stay. */
  chosen(keep = 3): this {
    const { code, out } = this.run(['set', '--folder', this.place, '--keep', String(keep)]);
    expect(code, out).toBe(0);
    return this;
  }
  there(folder = ''): string[] {
    return fs.readdirSync(path.join(this.place, folder)).filter((name) => name.endsWith('.age')).sort();
  }
  get state(): { place: string; kept: number; last?: { at: string; name: string; bytes: number }; failed?: { at: string; why: string } } {
    return JSON.parse(fs.readFileSync(path.join(this.root, 'copies/state.json'), 'utf8'));
  }
  calls(): string[] {
    return fs.readFileSync(path.join(this.dir, 'calls'), 'utf8').trim().split('\n');
  }
}

// It is for the machine that the server runs on, which is Linux: it needs flock and GNU's tar.
describe.skipIf(process.platform !== 'linux')('scripts/copies', () => {
  it('a copy holds the backup, the file spaces and the settings, opens with the key alone, and leaves nothing behind', () => {
    const server = new Installation().chosen();
    const { code, out } = server.run(['now']);
    expect(code, out).toBe(0);
    const [name] = server.there();
    expect(name).toMatch(/^tilee-[0-9a-f]{6}-\d{4}-\d\d-\d\dT\d{6}Z\.tar\.age$/);
    expect(server.state).toEqual({ place: server.place, kept: 3, last: { at: expect.any(String), name, bytes: fs.statSync(path.join(server.place, name!)).size } });
    expect(fs.existsSync(path.join(server.root, 'copies/work'))).toBe(false);
    for (const file of ['', 'key', 'settings', 'state.json']) expect(fs.statSync(path.join(server.root, 'copies', file)).mode & 0o077, file).toBe(0);
    expect(server.run(['list']).out).toBe(`${name} ${server.state.last!.bytes} this server\n`);

    const back = path.join(server.dir, 'back');
    expect(server.run(['fetch', name!, back]).out).toContain('open and whole');
    expect(fs.readdirSync(back).sort()).toEqual(['backup', 'files', 'settings']);
    expect(fs.readdirSync(path.join(back, 'backup')).sort()).toEqual(['SHA256SUMS', 'board-hub-data.tar.gz']);
    expect(fs.readFileSync(path.join(back, 'settings/.env'), 'utf8')).toBe('ADMINS=ann\n');
    expect(fs.readlinkSync(path.join(back, 'files/board-ws-ann-files/link'))).toBe('./files/of-ann');
    // It is never put over something.
    expect(server.run(['fetch', name!, back]).code).toBe(1);

    fs.writeFileSync(path.join(server.root, 'copies/key'), 'another-key\n');
    const { code: refused, out: why } = server.run(['fetch', name!, path.join(server.dir, 'no')]);
    expect(refused).toBe(1);
    expect(why).toContain('it does not open');
    expect(fs.existsSync(path.join(server.dir, 'no'))).toBe(false);
  });

  it('only the newest stay, and those of another server are not touched', () => {
    const server = new Installation().chosen(2);
    const other = 'tilee-ffffff-2020-01-01T000000Z.tar.age';
    fs.writeFileSync(path.join(server.place, other), 'of a server that is lost');
    for (let night = 0; night < 4; night++) expect(server.run(['now']).code).toBe(0);
    const own = server.there().filter((name) => name !== other);
    expect(server.there()).toContain(other);
    expect(own).toHaveLength(2);
    expect(server.run(['list']).out).toContain(`${other} 24 another server`);
  });

  it.each([
    ['offline', 'it did not get there: no route to the storage'],
    ['breaks', 'it did not arrive whole'],
    ['full', 'too little room on the server\'s disk'],
    ['backup-fails', 'the backup failed: backup: the hub\'s data could not be backed up'],
  ])('when something is wrong (%s) the older copies stay, and the reason is kept until the next one arrives', (fault, why) => {
    const server = new Installation();
    expect(server.run(['set', 'My cloud', 'bucket', '--keep', '1'], S3).code).toBe(0);
    expect(server.run(['now']).code).toBe(0);
    const there = () => server.there('bucket');
    const before = there();
    const { last } = server.state;
    server.faults(fault);
    const { code, out } = server.run(['now']);
    expect(code).toBe(1);
    expect(out).toContain(why);
    expect(there()).toEqual(before);
    expect(server.state).toMatchObject({ last, failed: { at: expect.any(String), why: expect.stringContaining(why) } });
    server.faults();
    expect(server.run(['now']).code).toBe(0);
    expect(server.state.failed).toBeUndefined();
    expect(there()).not.toEqual(before);
  });

  it('a copy that lacks a workspace is kept, and named', () => {
    const server = new Installation().chosen();
    server.faults('backup-lacks');
    expect(server.run(['now']).code).toBe(1);
    expect(server.there()).toHaveLength(1);
    expect(server.state).toMatchObject({ last: { bytes: expect.any(Number) }, failed: { why: 'not everything is in the last copy: board-ws-ann-repo' } });
  });

  it('a disk that is not connected is not taken for an empty one', () => {
    const server = new Installation().chosen();
    fs.renameSync(server.place, `${server.place}-away`);
    expect(server.run(['now']).out).toContain('is the disk connected?');
    // The folder that it is mounted on.
    fs.mkdirSync(server.place);
    expect(server.run(['now']).out).toContain('is the disk connected?');
    expect(server.there()).toEqual([]);
  });

  it.each([
    ['a section of rclone\'s file', S3],
    ['what rclone config dump prints', '{"cloud": {\n"type": "s3", "endpoint": "https://s3.example.org",\n"access_key_id": "AK", "secret_access_key": "s3cret"}}'],
    ['the same without a line break', '{"type": "s3", "endpoint": "https://s3.example.org", "access_key_id": "AK", "secret_access_key": "s3cret"}'],
  ])('a storage is given as %s', (_, given) => {
    const server = new Installation();
    fs.mkdirSync(path.join(server.place, 'bucket'));
    const { code, out } = server.run(['set', 'My cloud', '/bucket/tilee/'], given);
    expect(code, out).toBe(0);
    expect(fs.readFileSync(path.join(server.root, 'copies/place/rclone.conf'), 'utf8')).toBe(S3.replace('[cloud]', '[place]'));
    expect(server.state).toEqual({ place: 'My cloud', kept: 7 });
    expect(server.run(['now']).code).toBe(0);
    expect(server.there('bucket/tilee')).toHaveLength(1);
    // The sign-in and the key are in no command, and rclone gets nothing of the machine but the copy.
    expect(server.calls().join('\n')).not.toMatch(/s3cret/);
    expect(server.calls().join('\n')).not.toContain(fs.readFileSync(path.join(server.root, 'copies/key'), 'utf8').trim());
    const sends = server.calls().find((call) => call.includes(' copyto '))!;
    expect([...sends.matchAll(/source=([^,]+)/g)].map(([, source]) => path.relative(server.root, source!)).sort()).toEqual(['copies/place', 'copies/work/out']);
  });

  it.each([
    ['two storages', '{"a": {"type": "s3"}, "b": {"type": "drive"}}', 'there are 2: a, b'],
    ['half of it', '{"a": {"type":', 'that is not all of'],
    ['something else', 'my password', 'no section of a file of rclone'],
    ['one that leads to another', '[a]\ntype = crypt\nremote = b:\n', 'leads to another one'],
  ])('takes no storage from %s, and the place before stays', (_, given, why) => {
    const server = new Installation().chosen();
    const key = server.run(['key']).out;
    const { code, out } = server.run(['set', 'Other', 'bucket'], given);
    expect(code).toBe(1);
    expect(out).toContain(why);
    expect(server.run(['now']).code).toBe(0);
    expect(server.there()).toHaveLength(1);
    expect(server.run(['key']).out).toBe(key);
  });

  it('a place where nothing can be written is not taken', () => {
    const server = new Installation();
    expect(server.run(['set', '--folder', path.join(server.dir, 'nowhere')]).out).toContain('there is no folder');
    server.faults('offline');
    expect(server.run(['set', 'My cloud', 'bucket'], S3).out).toContain('nothing can be kept there: no route to the storage');
    expect(server.run(['now']).out).toContain('no place is set for copies');
  });

  it('switched off, it leaves the copies and what opens them; the same place later goes on with them', () => {
    const server = new Installation().chosen(1);
    server.run(['now']);
    const [name] = server.there();
    expect(server.run(['off']).code).toBe(0);
    expect(server.run(['now']).code).toBe(1);
    expect(server.there()).toEqual([name]);
    server.chosen(1);
    expect(server.run(['list']).out).toContain(`${name} `);
    expect(server.run(['list']).out).toContain('this server');
  });

  it('at night: makes up for a night that it missed, and makes one copy a night', async () => {
    const server = new Installation().chosen();
    const nightly = server.start(['nightly']);
    try {
      await until('the copy', () => server.state.last);
    } finally {
      nightly.kill();
      await new Promise((ended) => nightly.once('close', ended));
    }
    const again = server.start(['nightly']);
    // It has looked once it waits for the next look.
    await new Promise((seen) => setTimeout(seen, 1_000));
    again.kill();
    await new Promise((ended) => again.once('close', ended));
    expect(server.there()).toHaveLength(1);
  });

  it('one at a time, and none while the server is being changed', async () => {
    const server = new Installation().chosen();
    const holds = spawn('flock', [path.join(server.root, 'copies/lock'), 'sleep', '30'], { stdio: 'ignore' });
    await until('the lock', () => spawnSync('flock', ['--nonblock', path.join(server.root, 'copies/lock'), 'true']).status === 1);
    expect(server.run(['now']).out).toContain('another run of this is still going');
    holds.kill();
  });
});
