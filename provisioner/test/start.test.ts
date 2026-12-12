// How the provisioner's container is started: scripts/start-provisioner and scripts/up, run for
// real with bash against the stand-in docker program, and how a setting is read from .env. The
// container test (container.test.ts) starts it on a real Docker.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, FakeDocker, HUB, ROOT, runScript, SCRIPTS, tmpDir, type FakeCall } from './helpers.ts';

afterEach(() => cleanupTmp());

const PROVISIONER_IMAGE = 'board-provisioner:latest';
const BP = `bp_${'p'.repeat(43)}`;

function setUp(env = ''): { docker: FakeDocker; envFile: string } {
  const docker = new FakeDocker();
  docker.addHub();
  docker.update((s) => (s.images[PROVISIONER_IMAGE] = `sha256:${'b'.repeat(64)}`));
  docker.addVolume('board-provision');
  const envFile = path.join(tmpDir('bp-env-'), '.env');
  fs.writeFileSync(envFile, env);
  return { docker, envFile };
}

const start = (d: FakeDocker, envFile: string, ...args: string[]) => runScript(SCRIPTS, 'start-provisioner', args, { docker: d, env: { BOARD_ENV_FILE: envFile } });
const detached = (d: FakeDocker) => d.calls().filter((c) => c.args[0] === 'run' && c.args.includes('--detach'));

/** The values of every flag `name` in an argument array. */
function flag(args: string[], name: string): string[] {
  return args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));
}

describe('scripts/start-provisioner', () => {
  it('is off without PROVISIONER_SOCKET, and refuses a socket outside the volume board-provision', () => {
    for (const env of ['', 'PROVISIONER_SOCKET=\n', 'PROVISIONER_SOCKET=/data/hub.sock\n', 'PROVISIONER_SOCKET=/run/board-provision/../x\n', 'PROVISIONER_SOCKET="/run/board-provision/a b"\n']) {
      const { docker, envFile } = setUp(env);
      docker.clearCalls();
      const r = start(docker, envFile, '--no-build');
      expect(r.code, env).toBe(1);
      expect(docker.calls()).toEqual([]);
    }
  });

  it('starts the container with no network, read-only, no capability, not root, the socket\'s group and 4410', () => {
    const { docker, envFile } = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\nPROVISION_MEMORY=1g\nPROVISION_GRACE_DAYS=3 # three days\nPROVISION_IMAGE="board-workspace:next"\nPROVISION_REMOVE=on\n');
    docker.update((s) => (s.faults.socketGroup = 988));
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('The provisioner is connected to the hub.');
    const [run] = detached(docker);
    const a = run!.args;
    const name = flag(a, '--name');
    expect(name).toEqual(['board-provisioner']);
    expect(flag(a, '--network')).toEqual(['none']);
    expect(a).toContain('--read-only');
    expect(flag(a, '--tmpfs')).toEqual(['/tmp:rw,noexec,nosuid,nodev,size=64m']);
    expect(flag(a, '--security-opt')).toEqual(['no-new-privileges:true']);
    expect(flag(a, '--cap-drop')).toEqual(['ALL']);
    expect(flag(a, '--cap-add')).toEqual([]);
    expect(flag(a, '--user')).toEqual(['4411:4411']);
    expect(flag(a, '--group-add')).toEqual(['988', '4410']);
    expect(flag(a, '--pull')).toEqual(['never']);
    expect(flag(a, '--restart')).toEqual(['unless-stopped']);
    expect(flag(a, '--volume')).toEqual(['/var/run/docker.sock:/var/run/docker.sock']);
    expect(flag(a, '--mount')).toEqual([
      'type=volume,source=board-provision,target=/run/board-provision,volume-nocopy',
      'type=volume,source=board-provisioner-state,target=/var/lib/board-provisioner',
      'type=volume,source=board-provisioner-token,target=/run/secrets,readonly',
    ]);
    expect(flag(a, '--env').sort()).toEqual([
      'PROVISION_GRACE_DAYS=3',
      'PROVISION_HUB_CONTAINER=board-hub',
      'PROVISION_IMAGE=board-workspace:next',
      'PROVISION_MACHINE=main',
      'PROVISION_MEMORY=1g',
      'PROVISION_REMOVE=on',
      'PROVISION_ROUTES_CHECKED=10.84.0.0/16',
      'PROVISION_SOCKET=/run/board-provision/hub.sock',
      'PROVISION_TOKEN_FILE=/run/secrets/provisioner-token',
    ]);
    // Its log at most 3 files of 10 MB.
    expect(flag(a, '--log-driver')).toEqual(['json-file']);
    expect(flag(a, '--log-opt')).toEqual(['max-size=10m', 'max-file=3']);
    expect(a[a.length - 1]).toBe(PROVISIONER_IMAGE);
    expect(docker.read().containers['board-provisioner']!.labels).toEqual({ 'board.role': 'provisioner' });
    for (const v of ['board-provisioner-state', 'board-provisioner-token']) expect(docker.read().volumes[v]!.labels).toEqual({ 'board.role': 'provisioner' });
  });

  it('makes the token once with the hub\'s admin CLI and hands it only to the short-lived container\'s standard input', () => {
    const { docker, envFile } = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    const calls = docker.calls();
    expect(calls.filter((c) => c.args[0] === 'exec').map((c) => c.args.slice(1))).toEqual([[HUB, 'node', 'hub/dist/admin.js', 'provisioner-token', 'main']]);
    const withToken = calls.filter((c) => JSON.stringify(c).includes(BP));
    expect(withToken.map((c) => [c.args.slice(-2), c.stdin])).toEqual([[['board-provisioner', 'store-token'], `${BP}\n`]]);
    // The short-lived containers have the provisioner's own few rights.
    for (const c of calls.filter((x) => x.args[0] === 'run' && x.args.includes('--rm'))) {
      expect(flag(c.args, '--network')).toEqual(['none']);
      expect(flag(c.args, '--cap-drop')).toEqual(['ALL']);
      expect(flag(c.args, '--user')).toEqual(['4411:4411']);
      expect(c.args).toContain('--read-only');
    }
    expect(r.stdout + r.stderr).not.toContain(BP);
    expect(docker.read().storedToken).toBe(BP);
    // Again: the token is there, so none is made; the container is replaced.
    const firstId = docker.read().containers['board-provisioner']!.id;
    docker.clearCalls();
    expect(start(docker, envFile, '--no-build').code).toBe(0);
    expect(docker.calls().some((c) => c.args[0] === 'exec')).toBe(false);
    expect(docker.read().containers['board-provisioner']!.id).not.toBe(firstId);
    // --new-token makes a new one.
    expect(start(docker, envFile, '--no-build', '--new-token').code).toBe(0);
    expect(docker.read().tokensMade).toBe(2);
  });

  it('never stops or replaces a container of its name that it did not make, and --stop removes its own', () => {
    const { docker, envFile } = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
    docker.addContainer('board-provisioner', { labels: {} });
    const before = docker.read().containers['board-provisioner'];
    const r = start(docker, envFile, '--no-build');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('exists that scripts/start-provisioner did not make');
    expect(docker.read().containers['board-provisioner']).toEqual(before);
    expect(start(docker, envFile, '--stop').code).toBe(1);
    docker.update((s) => delete s.containers['board-provisioner']);
    expect(start(docker, envFile, '--no-build').code).toBe(0);
    expect(start(docker, envFile, '--stop').code).toBe(0);
    expect(docker.read().containers['board-provisioner']).toBeUndefined();
    expect(Object.keys(docker.read().volumes)).toEqual(expect.arrayContaining(['board-provisioner-state', 'board-provisioner-token']));
  });

  it('uses a volume of its names that exists already only when it carries its label', () => {
    for (const volume of ['board-provisioner-state', 'board-provisioner-token']) {
      const { docker, envFile } = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
      docker.addVolume(volume, { 'com.example.other': 'project' });
      const r = start(docker, envFile, '--no-build');
      expect(r.code, volume).toBe(1);
      expect(r.stderr).toContain(`a volume named ${volume} exists that scripts/start-provisioner did not make`);
      expect(docker.calls().filter((c) => c.args[0] === 'run' || c.args[0] === 'exec')).toEqual([]);
      // Its own, from an earlier start, is used again.
      const own = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
      own.docker.addVolume(volume, { 'board.role': 'provisioner' });
      expect(start(own.docker, own.envFile, '--no-build').code).toBe(0);
    }
  });

  it('needs the hub running and the volume board-provision, which the hub\'s side makes', () => {
    const a = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
    a.docker.update((s) => (s.containers[HUB]!.running = false));
    expect(start(a.docker, a.envFile, '--no-build')).toMatchObject({ code: 1, stderr: expect.stringContaining('is not running') });
    const b = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
    b.docker.update((s) => delete s.volumes['board-provision']);
    expect(start(b.docker, b.envFile, '--no-build')).toMatchObject({ code: 1, stderr: expect.stringContaining('the volume board-provision does not exist') });
    expect(b.docker.calls().filter((c) => c.args[0] === 'run')).toEqual([]);
  });
});

describe('scripts/start-provisioner and the routes', () => {
  const SOCKET = 'PROVISIONER_SOCKET=/run/board-provision/hub.sock\n';
  const routesChecked = (d: FakeDocker) => flag(detached(d)[0]!.args, '--env').filter((e) => e.startsWith('PROVISION_ROUTES_CHECKED='));
  const hostNetwork = (d: FakeDocker) => d.calls().filter((c) => c.args[0] === 'run' && c.args.includes('host'));

  it('checks the range on the host before anything changes, and refuses one that overlaps a route with exit code 2', () => {
    const { docker, envFile } = setUp(SOCKET);
    docker.update((s) => (s.hostRoutes = ['default via 10.0.2.2 dev eth0', '10.84.128.0/17 via 10.8.0.1 dev wg0']));
    docker.clearCalls();
    const r = start(docker, envFile, '--no-build');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('the range 10.84.0.0/16 (PROVISION_SUBNETS) overlaps these routes of this machine');
    expect(r.stderr).toContain('10.84.128.0/17 dev wg0');
    expect(docker.calls().filter((c) => c.args[0] === 'run' || c.args[1] === 'create' || c.args[0] === 'rm' || c.args[0] === 'stop' || c.args[0] === 'exec')).toEqual([]);
    expect(docker.ipCalls().length).toBeGreaterThan(0);
    // Another range in .env goes, and the word names it.
    fs.writeFileSync(envFile, `${SOCKET}PROVISION_SUBNETS=10.90.0.0/16\n`);
    const again = start(docker, envFile, '--no-build');
    expect(again.code, again.stderr).toBe(0);
    expect(again.stdout).toContain('Checked the range 10.90.0.0/16 against this machine\'s routes');
    expect(routesChecked(docker)).toEqual(['PROVISION_ROUTES_CHECKED=10.90.0.0/16']);
    expect(hostNetwork(docker)).toEqual([]);
  });

  it('a range that is free: started with the word that it was checked, and nothing on the host\'s network', () => {
    const { docker, envFile } = setUp(SOCKET);
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('Checked the range 10.84.0.0/16 against this machine\'s routes: none that is not Docker\'s own overlaps it');
    expect(routesChecked(docker)).toEqual(['PROVISION_ROUTES_CHECKED=10.84.0.0/16']);
    expect(hostNetwork(docker)).toEqual([]);
    // A wrong range stops it before Docker is asked, as the provisioner would.
    fs.writeFileSync(envFile, `${SOCKET}PROVISION_SUBNETS=10.90.1.0/16\n`);
    docker.clearCalls();
    const wrong = start(docker, envFile, '--no-build');
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain('PROVISION_SUBNETS="10.90.1.0/16"');
    expect(docker.calls()).toEqual([]);
  });

  it('on a Mac with Docker Desktop it leaves the check out, saying so, and tells the provisioner (left-out)', () => {
    const { docker, envFile } = setUp(SOCKET);
    fs.writeFileSync(path.join(docker.dir, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 });
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('This machine has no ip of the machine Docker runs on (Docker Desktop), so the range 10.84.0.0/16 was not checked against routes');
    expect(routesChecked(docker)).toEqual(['PROVISION_ROUTES_CHECKED=left-out']);
    expect(docker.ipCalls()).toEqual([]);
  });

  it('does not start where it cannot read the routes of the machine Docker runs on', () => {
    const { docker, envFile } = setUp(SOCKET);
    docker.clearCalls();
    const r = runScript(SCRIPTS, 'start-provisioner', ['--no-build'], { docker, env: { BOARD_ENV_FILE: envFile, DOCKER_HOST: 'tcp://docker.example:2376' } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('run scripts/start-provisioner on that machine; nothing was changed');
    expect(docker.calls()).toEqual([]);
  });

  it('a PROVISION_ROUTES_CHECKED in .env is not handed on: only its own word is', () => {
    const { docker, envFile } = setUp(`${SOCKET}PROVISION_ROUTES_CHECKED=left-out\n`);
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    expect(routesChecked(docker)).toEqual(['PROVISION_ROUTES_CHECKED=10.84.0.0/16']);
  });
});

describe('scripts/start-provisioner and the runtime', () => {
  const SOCKET = 'PROVISIONER_SOCKET=/run/board-provision/hub.sock\n';
  const changing = (c: FakeCall) => ['run', 'rm', 'stop', 'start', 'exec'].includes(c.args[0]!) || ['create', 'connect', 'disconnect', 'rm'].includes(c.args[1]!);

  it('takes a runtime of the provisioner\'s list that Docker has, hands it on and says so; refuses any other before anything changes', () => {
    const { docker, envFile } = setUp(`${SOCKET}PROVISION_RUNTIME=runc\n`);
    docker.update((s) => (s.runtimes = ['io.containerd.runc.v2', 'runc', 'runsc']));
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('PROVISION_RUNTIME=runc is Docker\'s default: the provisioner names no runtime, and a workspace moved to another by hand keeps it');
    expect(flag(detached(docker)[0]!.args, '--env')).toContain('PROVISION_RUNTIME=runc');
    // Not on the list, Docker's or not: gVisor's runsc too.
    for (const value of ['runsc', 'io.containerd.runc.v2', 'kata-runtime', '--privileged']) {
      fs.writeFileSync(envFile, `${SOCKET}PROVISION_RUNTIME=${value}\n`);
      docker.clearCalls();
      const refused = start(docker, envFile, '--no-build');
      expect(refused.code, value).toBe(1);
      expect(refused.stderr).toContain('PROVISION_RUNTIME names no runtime the provisioner takes (runc); leave it out for Docker\'s default; nothing was changed');
      expect(docker.calls().filter(changing)).toEqual([]);
    }
    // On the list, and Docker does not have it.
    docker.update((s) => (s.runtimes = ['io.containerd.runc.v2']));
    fs.writeFileSync(envFile, `${SOCKET}PROVISION_RUNTIME=runc\n`);
    docker.clearCalls();
    const missing = start(docker, envFile, '--no-build');
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('Docker on this machine has no runtime runc (PROVISION_RUNTIME; docker info lists the runtimes it has); nothing was changed');
    expect(docker.calls().filter(changing)).toEqual([]);
  });

  it('without it Docker is not asked for its runtimes, nothing is said, and the provisioner is given none', () => {
    const { docker, envFile } = setUp(SOCKET);
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/runtime/);
    expect(docker.calls().some((c) => c.args[0] === 'info' && c.args.join(' ').includes('.Runtimes'))).toBe(false);
    expect(flag(detached(docker)[0]!.args, '--env').some((e) => e.startsWith('PROVISION_RUNTIME'))).toBe(false);
  });
});

describe('scripts/start-provisioner and the memory limit', () => {
  const SOCKET = 'PROVISIONER_SOCKET=/run/board-provision/hub.sock\n';
  const changing = (c: FakeCall) => ['run', 'rm', 'stop', 'start', 'exec', 'build'].includes(c.args[0]!) || ['create', 'connect', 'disconnect', 'rm'].includes(c.args[1]!);

  it('does not start where Docker cannot limit a container\'s memory, before anything changes', () => {
    const { docker, envFile } = setUp(SOCKET);
    docker.update((s) => (s.memoryLimit = false));
    docker.clearCalls();
    const r = start(docker, envFile);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Docker on this machine cannot limit a container\'s memory (docker info: "No memory limit support"; the kernel\'s memory controller is off): every workspace the provisioner makes would run without its limit (PROVISION_MEMORY)');
    expect(r.stderr).toContain('nothing was changed');
    expect(docker.calls().filter(changing)).toEqual([]);
    expect(detached(docker)).toEqual([]);
  });

  it('where it can, it asks and starts', () => {
    const { docker, envFile } = setUp(SOCKET);
    const r = start(docker, envFile, '--no-build');
    expect(r.code, r.stderr).toBe(0);
    expect(docker.calls().some((c) => c.args[0] === 'info' && c.args.includes('{{.MemoryLimit}}'))).toBe(true);
    expect(detached(docker)).toHaveLength(1);
  });
});

describe('scripts/up', () => {
  const line = (c: FakeCall) => c.args.join(' ');

  it('without PROVISIONER_SOCKET starts no provisioner', () => {
    const { docker, envFile } = setUp('APP_NAME=Tilee\n');
    docker.addNetwork('board-ws-ann', { 'board.workspace': 'ann' });
    runScript(SCRIPTS, 'up', ['--no-build'], { docker, env: { BOARD_ENV_FILE: envFile } });
    const calls = docker.calls().map(line);
    // One look: whether a provisioner of before is to be stopped.
    expect(calls.filter((c) => c === 'container inspect board-provisioner')).toHaveLength(1);
    expect(calls.some((c) => c.startsWith('run'))).toBe(false);
  });

  it('with PROVISIONER_SOCKET starts the provisioner after the hub, and without it again stops it', () => {
    const { docker, envFile } = setUp('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
    const r = runScript(SCRIPTS, 'up', ['--no-build'], { docker, env: { BOARD_ENV_FILE: envFile } });
    expect(r.code, r.stderr).toBe(0);
    const calls = docker.calls().map(line);
    expect(calls.findIndex((c) => c.startsWith('compose up'))).toBeLessThan(calls.findIndex((c) => c.startsWith('run --detach')));
    expect(calls.some((c) => c.startsWith('build'))).toBe(false);
    expect(docker.read().containers['board-provisioner']!.running).toBe(true);
    fs.writeFileSync(envFile, '#PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
    const off = runScript(SCRIPTS, 'up', ['--no-build'], { docker, env: { BOARD_ENV_FILE: envFile } });
    expect(off.code, off.stderr).toBe(0);
    expect(docker.read().containers['board-provisioner']).toBeUndefined();
  });
});

/** Whether the real Compose is here; `docker compose config` only reads the files and starts nothing. */
const compose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

describe.skipIf(!compose)('the real Compose', () => {
  const run = (envFile: string) => {
    const env = { ...process.env };
    delete env.PROVISIONER_SOCKET;
    const r = spawnSync('docker', ['compose', '-f', path.join(ROOT, 'compose.yaml'), '--env-file', envFile, 'config', '--format', 'json'], { encoding: 'utf8', env, timeout: 60_000 });
    if (r.status !== 0) throw new Error(`docker compose config failed: ${r.stderr}`);
    return JSON.parse(r.stdout) as { services: { hub: { environment: Record<string, string>; volumes: Array<{ type: string; source: string; target: string }> } }; volumes: Record<string, { name: string }> };
  };
  const ours = (envFile: string) =>
    execFileSync('/bin/bash', ['-c', `here=${JSON.stringify(SCRIPTS)}; source "$here/lib.sh"; printf '%s' "$(env_setting PROVISIONER_SOCKET)"`], {
      encoding: 'utf8',
      env: { PATH: new FakeDocker().searchPath, BOARD_ENV_FILE: envFile },
    });

  it('gives the hub the setting and the volume board-provision at /run/board-provision', () => {
    const file = path.join(tmpDir('bp-compose-'), '.env');
    fs.writeFileSync(file, 'PROVISIONER_SOCKET=/run/board-provision/hub.sock\n');
    const c = run(file);
    expect(c.services.hub.environment.PROVISIONER_SOCKET).toBe('/run/board-provision/hub.sock');
    expect(c.services.hub.volumes).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'volume', source: 'provision', target: '/run/board-provision' })]));
    expect(c.volumes.provision!.name).toBe('board-provision');
  });

  it('reads PROVISIONER_SOCKET from .env exactly as scripts/up does', () => {
    const lines = [
      'PROVISIONER_SOCKET=/run/board-provision/hub.sock',
      'PROVISIONER_SOCKET="/run/board-provision/hub.sock" # c',
      "PROVISIONER_SOCKET='/run/board-provision/hub.sock'",
      'PROVISIONER_SOCKET=/run/board-provision/hub.sock # comment',
      'export PROVISIONER_SOCKET=/run/board-provision/hub.sock',
      'PROVISIONER_SOCKET = /run/board-provision/hub.sock',
      '  PROVISIONER_SOCKET=/run/board-provision/hub.sock',
      'PROVISIONER_SOCKET=/run/board-provision/hub.sock\r',
      'PROVISIONER_SOCKET=',
      '#PROVISIONER_SOCKET=/run/board-provision/hub.sock',
      'PROVISIONER_SOCKET=/a\nPROVISIONER_SOCKET=/run/board-provision/hub.sock',
      'PROVISIONER_SOCKET=/run/board-provision/hub.sock#x',
      'APP_NAME=Tilee',
    ];
    for (const text of lines) {
      const file = path.join(tmpDir('bp-compose-'), '.env');
      fs.writeFileSync(file, `${text}\n`);
      expect(ours(file), JSON.stringify(text)).toBe(run(file).services.hub.environment.PROVISIONER_SOCKET ?? '');
    }
  });
});

describe('a setting from .env (scripts/lib.sh env_setting)', () => {
  let fake: FakeDocker;
  const read = (text: string, name: string, env: Record<string, string> = {}) => {
    const dir = tmpDir('bp-envs-');
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, text);
    return execFileSync('/bin/bash', ['-c', `here=${JSON.stringify(SCRIPTS)}; source "$here/lib.sh"; env_setting "$1"`, 'x', name], {
      encoding: 'utf8',
      // lib.sh wants a docker on the search path; the stand-in is never called here.
      env: { PATH: fake.searchPath, BOARD_ENV_FILE: file, ...env },
    });
  };

  it('reads it as Compose does, never running the file', () => {
    fake = new FakeDocker();
    expect(read('A=1\nA=2\n', 'A')).toBe('2\n');
    expect(read('A="x y" # c\n', 'A')).toBe('x y\n');
    expect(read("A='x y'\n", 'A')).toBe('x y\n');
    expect(read('A=x # comment\n', 'A')).toBe('x\n');
    expect(read('export A=x\r\n', 'A')).toBe('x\n');
    expect(read('#A=x\n', 'A')).toBe('');
    expect(read('AB=x\n', 'A')).toBe('');
    expect(read('A=$(touch /tmp/never-run-by-env-setting)\n', 'A')).toBe('$(touch /tmp/never-run-by-env-setting)\n');
    expect(fs.existsSync('/tmp/never-run-by-env-setting')).toBe(false);
    expect(read('A=from-file\n', 'A', { A: 'from-env' })).toBe('from-env\n');
    expect(read('A=x', 'A')).toBe('x\n');
  });
});

describe('board-provisioner store-token', () => {
  it('writes the token, mode 0400, under a name of its own, also where a run killed half-way left its temporary file', () => {
    const dir = tmpDir('bp-tok-');
    const file = path.join(dir, 'provisioner-token');
    // As a run killed between its write and its rename leaves it; in a short-lived container its pid is 1.
    fs.writeFileSync(path.join(dir, '.provisioner-token.1'), 'half', { mode: 0o400 });
    const token = `bp_${'k'.repeat(43)}`;
    const store = () => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'provisioner', 'src', 'main.ts'), 'store-token'], { encoding: 'utf8', input: `${token}\n`, env: { PATH: process.env.PATH, PROVISION_TOKEN_FILE: file } });
    const r = store();
    expect(r.status, r.stderr).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toBe(`${token}\n`);
    expect(fs.statSync(file).mode & 0o777).toBe(0o400);
    expect(fs.readdirSync(dir)).toEqual(['provisioner-token']);
    expect(r.stdout + r.stderr).not.toContain(token.slice(3));
    // Again over the token that is there: replaced.
    expect(store().status).toBe(0);
    expect(fs.readdirSync(dir)).toEqual(['provisioner-token']);
  });
});
