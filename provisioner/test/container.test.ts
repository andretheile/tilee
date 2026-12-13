// The provisioner on a real Docker: its image and a workspace image built from this tree, the
// stand-in hub in a container whose socket lies in a volume, the provisioner started by
// scripts/start-provisioner as scripts/up starts it, and a workspace made for real. No real agent
// runs: the workspace's runner talks to the runner's mock hub. Opt-in, because it builds images and
// starts containers:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/provisioner exec vitest run test/container.test.ts
//
// Every Docker object it makes is named board-prov-<pid>-..., or, for the workspaces the scripts
// make, board-ws-prov-<pid>-..., and all of them are removed at the end; it touches nothing else.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, sleep, tmpDir, until } from './helpers.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const P = `board-prov-${process.pid}`;
const PROVISIONER_IMAGE = `${P}-provisioner`;
const WORKSPACE_IMAGE = `${P}-workspace`;
const HUB = `${P}-hub`;
/** The provisioner's image built for tests, beside the ordinary one. */
const TEST_IMAGE = `${P}-provisioner-tests`;
const HUB_NET = `${P}-hub-net`;
const PROVISIONER = `${P}-provisioner`;
const VOLUMES = { provision: `${P}-provision`, state: `${P}-state`, token: `${P}-token` };
const A = `prov-${process.pid}-a`;
const HAND = `prov-${process.pid}-hand`;
const made = { containers: new Set<string>(), volumes: new Set<string>(), networks: new Set<string>(), images: new Set<string>() };

function docker(args: string[], opts: { input?: string; timeoutMs?: number } = {}) {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000, killSignal: 'SIGKILL' });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
function must(args: string[], opts: { input?: string; timeoutMs?: number } = {}): string {
  const r = docker(args, opts);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 5).join(' ')} failed (${r.code}): ${(r.stderr || r.stdout).slice(-2000)}`);
  return r.stdout;
}
const inspect = (what: string, name: string) => JSON.parse(must([what, 'inspect', name]))[0];
const exists = (what: string, name: string) => docker([what, 'inspect', name]).code === 0;

function workspaceObjects(handle: string) {
  made.containers.add(`board-ws-${handle}`);
  made.containers.add(`board-prep-${handle}`);
  made.networks.add(`board-ws-${handle}`);
  for (const v of ['repo', 'home', 'db', 'files']) made.volumes.add(`board-ws-${handle}-${v}`);
}

let control = '';
async function ask(method: string, route: string, body?: unknown): Promise<any> {
  const res = await fetch(control + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status}`);
  return res.json();
}
const job = (id: string) => ask('GET', `/control/jobs/${id}`) as Promise<{ state: string; events: Array<Record<string, unknown>>; tokens: number }>;
async function ended(id: string, count = 1, timeoutMs = 240_000): Promise<Array<Record<string, unknown>>> {
  return until(`${count} end(s) of ${id}`, async () => {
    const j = await job(id);
    const done = j.events.filter((e) => e.done === true && !e.refused);
    return done.length >= count ? done : null;
  }, timeoutMs);
}

describe.skipIf(!ON)('the provisioner on a real Docker', () => {
  beforeAll(async () => {
    made.images.add(PROVISIONER_IMAGE);
    made.images.add(WORKSPACE_IMAGE);
    // One build after the other, on a machine that others use too.
    must(['build', '-q', '-f', path.join(ROOT, 'docker/provisioner.Dockerfile'), '-t', PROVISIONER_IMAGE, ROOT], { timeoutMs: 20 * 60_000 });
    must(['build', '-q', '-f', path.join(ROOT, 'docker/workspace.Dockerfile'), '-t', WORKSPACE_IMAGE, ROOT], { timeoutMs: 60 * 60_000 });

    // The volume board-provision as the hub's side makes it: the hub's user's, the group 4410, mode 2750.
    for (const v of Object.values(VOLUMES)) made.volumes.add(v);
    must(['volume', 'create', VOLUMES.provision]);
    must(['run', '--rm', '--name', `${P}-prepare`, '--network', 'none', '--user', '0', '--entrypoint', 'sh', '-v', `${VOLUMES.provision}:/v`, PROVISIONER_IMAGE, '-c', 'chown 1000:4410 /v && chmod 2750 /v']);

    // The stand-in hub: the provisioner's paths on the socket, the runner's mock hub on 4400, an admin
    // CLI that prints a provisioner token, where scripts/start-provisioner asks for it.
    const stub = tmpDir('bp-stub-');
    fs.mkdirSync(path.join(stub, 'hub', 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(stub, 'hub', 'dist', 'admin.js'),
      "if (process.argv[2] !== 'provisioner-token') { console.error('unknown command'); process.exit(2); }\n" +
        "fetch('http://127.0.0.1:4499/control/provisioner-token', { method: 'POST' }).then((r) => r.json()).then((j) => { console.log(j.token); console.error('New provisioner token, shown only this once.'); });\n",
    );
    // On a network of its own, as compose.yaml puts the hub on board-hub-net. On the default network
    // bridge, which sorts after board-ws-..., the test machine's Docker (29.1.3) published the port
    // below anew on another host port when the hub joined its first workspace network, and the
    // address the test had read refused connections. A network that sorts first keeps it.
    made.networks.add(HUB_NET);
    must(['network', 'create', HUB_NET]);
    made.containers.add(HUB);
    must([
      'run', '-d', '--name', HUB, '--network', HUB_NET, '--user', '1000:1000', '-p', '127.0.0.1::4499',
      '-v', `${path.join(ROOT, 'provisioner')}:/work/provisioner:ro`, '-v', `${path.join(ROOT, 'runner')}:/work/runner:ro`, '-v', `${path.join(ROOT, 'rules')}:/work/rules:ro`, '-v', `${stub}:/stub:ro`, '-w', '/stub',
      // As the provisioner mounts it: the image's own empty folder must not give the volume its owner.
      '--mount', `type=volume,source=${VOLUMES.provision},target=/run/board-provision,volume-nocopy`,
      '--entrypoint', 'node', PROVISIONER_IMAGE, '--disable-warning=ExperimentalWarning', '/work/provisioner/test/stand-in-hub-cli.ts',
    ]);
    const port = must(['port', HUB, '4499']).trim().split('\n')[0]!.split(':').pop();
    control = `http://127.0.0.1:${port}`;
    await until('the stand-in hub', async () => (await fetch(`${control}/control/inventories`).catch(() => null))?.ok, 60_000);
    expect(must(['exec', HUB, 'stat', '-c', '%a %U %g', '/run/board-provision', '/run/board-provision/hub.sock'])).toBe('2750 node 4410\n660 node 4410\n');

    // The provisioner, as scripts/up starts it.
    made.containers.add(PROVISIONER);
    made.containers.add(`${PROVISIONER}-setup`);
    const r = spawnSync(path.join(ROOT, 'scripts', 'start-provisioner'), ['--no-build'], {
      encoding: 'utf8',
      timeout: 300_000,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        BOARD_ENV_FILE: '/nonexistent/.env',
        BOARD_PROVISIONER_CONTAINER: PROVISIONER,
        BOARD_PROVISIONER_IMAGE: PROVISIONER_IMAGE,
        BOARD_PROVISION_VOLUME: VOLUMES.provision,
        BOARD_PROVISIONER_STATE_VOLUME: VOLUMES.state,
        BOARD_PROVISIONER_TOKEN_VOLUME: VOLUMES.token,
        BOARD_HUB_CONTAINER: HUB,
        PROVISIONER_SOCKET: '/run/board-provision/hub.sock',
        PROVISION_IMAGE: WORKSPACE_IMAGE,
        // Other projects' workspaces on this machine count too: room enough for them.
        PROVISION_MAX_WORKSPACES: '200',
        PROVISION_MEMORY_BUDGET: '2000g',
        // About 17 seconds.
        PROVISION_GRACE_DAYS: '0.0002',
        // This test removes a workspace; removals are off by default.
        PROVISION_REMOVE: 'on',
        // It stops and starts a workspace. The image is the ordinary one: the setting below
        // is not honoured by it, and no stop comes within two minutes of a start (tried below).
        PROVISION_SLEEP: 'on',
        PROVISION_TEST_SLEEP_YOUNG_SECONDS: '0',
      },
    });
    if (r.status !== 0) throw new Error(`scripts/start-provisioner failed (${r.status}): ${r.stdout}\n${r.stderr}`);
    expect(r.stdout).toContain('The provisioner is connected to the hub.');
    // It read this machine's routes itself, and told the provisioner so.
    expect(r.stdout).toContain('Checked the range 10.84.0.0/16 against this machine\'s routes');
  }, 90 * 60_000);

  afterAll(() => {
    // For a failure: what the stand-in hub and the provisioner said, and how they ended, before they go.
    for (const c of [HUB, PROVISIONER]) {
      const state = docker(['inspect', '-f', '{{json .State}}', c]);
      const log = docker(['logs', '--tail', '60', c]);
      console.log(`--- ${c}: ${state.stdout.trim() || state.stderr.trim()}\n${(log.stdout + log.stderr).slice(-6000)}`);
    }
    console.log(`--- ${HUB}'s port 4499: ${docker(['port', HUB, '4499']).stdout.trim()} (the test used ${control})`);
    for (const c of made.containers) docker(['rm', '-f', c]);
    for (const n of made.networks) docker(['network', 'rm', n]);
    for (const v of made.volumes) docker(['volume', 'rm', '-f', v]);
    for (const i of made.images) docker(['image', 'rm', '-f', i]);
  }, 10 * 60_000);

  it('its container has no network, a read-only root, no capability, is not root, and holds its token read-only', () => {
    const c = inspect('container', PROVISIONER);
    expect(c.HostConfig.NetworkMode).toBe('none');
    expect(c.HostConfig.ReadonlyRootfs).toBe(true);
    expect(c.HostConfig.CapDrop).toEqual(['ALL']);
    expect(c.HostConfig.CapAdd ?? []).toEqual([]);
    expect(c.HostConfig.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(c.HostConfig.Privileged).toBe(false);
    expect(c.Config.User).toBe('4411:4411');
    expect(c.HostConfig.GroupAdd).toEqual(expect.arrayContaining(['4410']));
    expect(c.HostConfig.RestartPolicy.Name).toBe('unless-stopped');
    // Its log at most 3 files of 10 MB.
    expect(c.HostConfig.LogConfig).toEqual({ Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } });
    expect(must(['exec', PROVISIONER, 'id', '-u'])).toBe('4411\n');
    // Every process in it: not root, and no capability.
    const status = must(['exec', PROVISIONER, 'sh', '-c', 'for f in /proc/[0-9]*/status; do grep -E "^(Uid|CapEff|CapPrm|NoNewPrivs):" "$f" | tr "\\n" " "; echo; done']);
    for (const l of status.trim().split('\n')) {
      expect(l).toMatch(/Uid:\s+4411\s/);
      expect(l).toMatch(/CapEff:\s+0000000000000000/);
      expect(l).toMatch(/CapPrm:\s+0000000000000000/);
      expect(l).toMatch(/NoNewPrivs:\s+1/);
    }
    expect(docker(['exec', PROVISIONER, 'touch', '/opt/x']).code).not.toBe(0);
    expect(must(['exec', PROVISIONER, 'stat', '-c', '%u %a', '/run/secrets/provisioner-token', '/var/lib/board-provisioner'])).toBe('4411 400\n4411 700\n');
    expect(docker(['exec', PROVISIONER, 'sh', '-c', 'echo x > /run/secrets/provisioner-token']).code).not.toBe(0);
    // It reaches the Docker socket with the socket's group alone.
    expect(must(['exec', PROVISIONER, 'docker', 'version', '--format', '{{.Server.Version}}']).trim()).not.toBe('');
    // It listens on nothing.
    expect(must(['exec', PROVISIONER, 'sh', '-c', 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk \'$4 == "0A"\' | wc -l']).trim()).toBe('0');
  });

  it('scripts/start-provisioner refuses a range that overlaps a route of this machine, and changes nothing', () => {
    // The test machine's own network is a route that is not Docker's (10.0.2.0/24 under QEMU).
    const own = spawnSync('ip', ['-4', 'route', 'show'], { encoding: 'utf8' }).stdout.split('\n').map((l) => l.split(' ')[0]!).find((d) => /^10\.\d+\.\d+\.\d+\/\d+$/.test(d));
    expect(own, 'a route in 10.0.0.0/8 on this machine').toBeTruthy();
    const range = `${own!.split('.')[0]}.${own!.split('.')[1]}.0.0/16`;
    const before = inspect('container', PROVISIONER).Id;
    const r = spawnSync(path.join(ROOT, 'scripts', 'start-provisioner'), ['--no-build'], {
      encoding: 'utf8',
      timeout: 120_000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, BOARD_ENV_FILE: '/nonexistent/.env', BOARD_PROVISIONER_CONTAINER: PROVISIONER, BOARD_PROVISIONER_IMAGE: PROVISIONER_IMAGE, BOARD_PROVISION_VOLUME: VOLUMES.provision, BOARD_PROVISIONER_STATE_VOLUME: VOLUMES.state, BOARD_PROVISIONER_TOKEN_VOLUME: VOLUMES.token, BOARD_HUB_CONTAINER: HUB, PROVISIONER_SOCKET: '/run/board-provision/hub.sock', PROVISION_SUBNETS: range },
    });
    expect(r.status, r.stdout + r.stderr).toBe(2);
    expect(r.stderr).toContain(`the range ${range} (PROVISION_SUBNETS) overlaps these routes of this machine`);
    expect(r.stderr).toContain(own!);
    expect(inspect('container', PROVISIONER).Id).toBe(before);
    expect(inspect('container', PROVISIONER).Config.Env).toContain('PROVISION_ROUTES_CHECKED=10.84.0.0/16');
  });

  let first = '';
  it('makes a workspace for real, with the label, the limits and the capabilities the script gives every workspace', async () => {
    workspaceObjects(A);
    const since = Math.floor(Date.now() / 1000) - 1;
    const { id } = await ask('POST', '/control/jobs', { type: 'create', handle: A });
    first = id;
    const [end] = await ended(id);
    expect(end).toMatchObject({ ok: true, code: null });
    // The create read no route and started nothing for it: of the workspace
    // image, only the preparing container and the workspace's own started meanwhile.
    const started = must(['events', '--since', String(since), '--until', String(Math.floor(Date.now() / 1000) + 1), '--filter', 'type=container', '--filter', 'event=start', '--filter', `image=${WORKSPACE_IMAGE}`, '--format', '{{.Actor.Attributes.name}}']);
    expect(started.trim().split('\n').sort()).toEqual([`board-prep-${A}`, `board-ws-${A}`]);
    const subnet = inspect('network', `board-ws-${A}`).IPAM.Config.map((c: { Subnet: string }) => c.Subnet).find((x: string) => x.includes('.'));
    expect(subnet).toMatch(/^10\.84\.\d+\.\d+\/28$/);
    const j = await job(id);
    expect(j.events.filter((e) => !e.done).map((e) => e.step)).toEqual(['accepted', 'network', 'volumes', 'prepare', 'start']);
    const c = inspect('container', `board-ws-${A}`);
    expect(c.Config.Labels).toMatchObject({ 'board.workspace': A, 'board.provisioned': 'main' });
    expect(c.HostConfig.Memory).toBe(1536 * 1024 ** 2);
    expect(c.HostConfig.NanoCpus).toBe(2e9);
    expect(c.HostConfig.PidsLimit).toBe(1024);
    expect([...c.HostConfig.CapAdd].map((x: string) => x.replace(/^CAP_/, '')).sort()).toEqual(['NET_ADMIN', 'SETGID', 'SETUID']);
    expect(c.HostConfig.CapDrop).toEqual(['ALL']);
    expect(c.HostConfig.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(c.Config.Image).toBe(WORKSPACE_IMAGE);
    // Whatever its handle, its hostname is workspace: Docker answers it to the hub.
    expect(c.Config.Hostname).toBe('workspace');
    expect(must(['exec', `board-ws-${A}`, 'hostname']).trim()).toBe('workspace');
    expect(inspect('network', `board-ws-${A}`).Labels).toMatchObject({ 'board.workspace': A, 'board.provisioned': 'main' });
    for (const v of ['repo', 'home', 'db', 'files']) expect(inspect('volume', `board-ws-${A}-${v}`).Labels).toMatchObject({ 'board.workspace': A, 'board.provisioned': 'main' });
    // Its runner reaches the hub with the token the job carried.
    await until('the runner to connect', async () => (await ask('GET', `/control/online/${A}`)).online, 120_000);
  }, 10 * 60_000);

  it('a job given twice: queued again, it replaces the container with a new token and keeps the volumes', async () => {
    const before = inspect('container', `board-ws-${A}`).Id;
    const volumes = ['repo', 'home', 'db', 'files'].map((v) => inspect('volume', `board-ws-${A}-${v}`).CreatedAt);
    await ask('POST', `/control/requeue/${first}`);
    const ends = await ended(first, 2);
    expect(ends[1]).toMatchObject({ ok: true });
    expect(inspect('container', `board-ws-${A}`).Id).not.toBe(before);
    expect(['repo', 'home', 'db', 'files'].map((v) => inspect('volume', `board-ws-${A}-${v}`).CreatedAt)).toEqual(volumes);
    await until('the runner to connect again', async () => (await ask('GET', `/control/online/${A}`)).online, 120_000);
  }, 10 * 60_000);

  it('a stop is a clean docker stop that keeps the container, its network and volumes; a start brings its runner back; no stop within two minutes of a start', async () => {
    // The ordinary image did not honour PROVISION_TEST_SLEEP_YOUNG_SECONDS=0, and said so at its start.
    const startLog = docker(['logs', PROVISIONER]);
    expect((startLog.stdout + startLog.stderr).split('\n').filter((l) => l.split(/\s+/)[2] === 'provisioner.test-settings-ignored')).toEqual([expect.stringContaining('PROVISION_TEST_SLEEP_YOUNG_SECONDS')]);
    expect(startLog.stdout + startLog.stderr).not.toContain('provisioner.test-build');
    // The container was made again a moment ago (the test before): not stopped yet.
    const young = (await ask('POST', '/control/jobs', { type: 'stop', handle: A })).id;
    expect((await ended(young))[0]).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('started less than 2 minutes ago') });
    expect(inspect('container', `board-ws-${A}`).State.Running).toBe(true);
    const startedAt = Date.parse(inspect('container', `board-ws-${A}`).State.StartedAt);
    await sleep(Math.max(0, startedAt + 2 * 60_000 + 3000 - Date.now()));
    const before = inspect('container', `board-ws-${A}`);
    const network = inspect('network', `board-ws-${A}`).Id;
    const volumes = ['repo', 'home', 'db', 'files'].map((v) => inspect('volume', `board-ws-${A}-${v}`).CreatedAt);
    const stop = (await ask('POST', '/control/jobs', { type: 'stop', handle: A })).id;
    const [stopped] = await ended(stop);
    expect(stopped).toMatchObject({ ok: true, code: null, message: expect.stringContaining('shut down cleanly') });
    const after = inspect('container', `board-ws-${A}`);
    expect(after.State.Running).toBe(false);
    expect(after.State.ExitCode).not.toBe(137);
    expect(after.Id).toBe(before.Id);
    expect(inspect('network', `board-ws-${A}`).Id).toBe(network);
    expect(['repo', 'home', 'db', 'files'].map((v) => inspect('volume', `board-ws-${A}-${v}`).CreatedAt)).toEqual(volumes);
    // The runner stopped as on SIGTERM: its database first.
    const log = docker(['logs', `board-ws-${A}`]);
    expect(log.stdout + log.stderr).toContain('runner.stopped');
    const start = (await ask('POST', '/control/jobs', { type: 'start', handle: A })).id;
    const [started] = await ended(start);
    expect(started).toMatchObject({ ok: true, code: null });
    expect(inspect('container', `board-ws-${A}`).State.Running).toBe(true);
    expect(inspect('container', `board-ws-${A}`).Id).toBe(before.Id);
    await until('the runner to connect after the start', async () => (await ask('GET', `/control/online/${A}`)).online, 120_000);
    const status = must(['exec', PROVISIONER, 'board-provisioner', 'status']);
    expect(status).toContain('Sleeping is on (PROVISION_SLEEP)');
    expect(status).toMatch(new RegExp(`stop ${A}: ok[\\s\\S]*start ${A}: ok`));
  }, 10 * 60_000);

  it('only an image built for tests (BOARD_TEST_BUILD) has the mark and honours PROVISION_TEST_SLEEP_*, and says so loudly; the ordinary one ignores them and says that', async () => {
    made.images.add(TEST_IMAGE);
    must(['build', '-q', '-f', path.join(ROOT, 'docker/provisioner.Dockerfile'), '--build-arg', 'BOARD_TEST_BUILD=1', '-t', TEST_IMAGE, ROOT], { timeoutMs: 20 * 60_000 });
    const mark = (image: string) => docker(['run', '--rm', '--network', 'none', '--entrypoint', 'cat', image, '/opt/board-provisioner/TEST-BUILD']);
    expect(mark(PROVISIONER_IMAGE).code).not.toBe(0);
    expect(mark(TEST_IMAGE)).toMatchObject({ code: 0, stdout: expect.stringContaining('built for tests') });
    // Each started as the provisioner starts, with the two settings and nowhere to connect: what its start says.
    const started = (image: string) => {
      const r = docker([
        'run', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp', '--user', '4411:4411', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
        '-e', 'PROVISION_STATE_DIR=/tmp/state', '-e', 'PROVISION_SLEEP=on', '-e', 'PROVISION_TEST_SLEEP_YOUNG_SECONDS=0', '-e', 'PROVISION_TEST_SLEEP_STOPS_PER_HOUR=100',
        '--entrypoint', 'timeout', image, '-s', 'TERM', '6', 'node', '/opt/board-provisioner/dist/main.js', 'run',
      ], { timeoutMs: 60_000 });
      return (r.stdout + r.stderr).split('\n');
    };
    const event = (lines: string[], name: string) => lines.filter((l) => l.split(/\s+/)[2] === name);
    const ordinary = started(PROVISIONER_IMAGE);
    expect(event(ordinary, 'provisioner.started'), ordinary.join('\n')).toHaveLength(1);
    expect(event(ordinary, 'provisioner.test-settings-ignored')).toEqual([expect.stringContaining('PROVISION_TEST_SLEEP_YOUNG_SECONDS,PROVISION_TEST_SLEEP_STOPS_PER_HOUR')]);
    expect(event(ordinary, 'provisioner.test-build')).toEqual([]);
    const tests = started(TEST_IMAGE);
    expect(event(tests, 'provisioner.test-build'), tests.join('\n')).toEqual([expect.stringMatching(/THIS PROVISIONER WAS BUILT FOR TESTS.*youngSeconds=0.*stopsPerHour=100/)]);
    expect(event(tests, 'provisioner.test-settings-ignored')).toEqual([]);
    // The running provisioner is the ordinary image: its status says nothing of a test build.
    expect(must(['exec', PROVISIONER, 'board-provisioner', 'status'])).not.toContain('BUILT FOR TESTS');
  }, 30 * 60_000);

  it('exists_unmanaged and not_managed for a workspace made by hand, which stays untouched', async () => {
    made.containers.add(`board-ws-${HAND}`);
    must(['run', '-d', '--name', `board-ws-${HAND}`, '--label', `board.workspace=${HAND}`, '--network', 'none', '--entrypoint', 'sleep', PROVISIONER_IMAGE, 'infinity']);
    const before = inspect('container', `board-ws-${HAND}`);
    const c = await ask('POST', '/control/jobs', { type: 'create', handle: HAND });
    expect((await ended(c.id))[0]).toMatchObject({ ok: false, code: 'exists_unmanaged' });
    const r = await ask('POST', '/control/jobs', { type: 'remove', handle: HAND });
    expect((await ended(r.id))[0]).toMatchObject({ ok: false, code: 'not_managed' });
    // On this Docker: the id of this container under a handle that has none is refused, exit 3.
    const script = spawnSync(path.join(ROOT, 'scripts', 'remove-workspace'), [`prov-${process.pid}-none`, '--no-revoke', '--container-id', before.Id], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, BOARD_ENV_FILE: '/nonexistent/.env' },
    });
    expect(script.status, script.stderr).toBe(3);
    expect(script.stderr).toContain(`named board-ws-${HAND}`);
    const after = inspect('container', `board-ws-${HAND}`);
    expect(after.Id).toBe(before.Id);
    expect(after.State.Running).toBe(true);
    expect(after.State.StartedAt).toBe(before.State.StartedAt);
  }, 5 * 60_000);

  it('remove keeps the volumes, and after the grace period exactly they are deleted', async () => {
    const decoy = `board-ws-${A}-extra`;
    made.volumes.add(decoy);
    must(['volume', 'create', '--label', `board.workspace=${A}`, '--label', 'board.provisioned=main', decoy]);
    const { id } = await ask('POST', '/control/jobs', { type: 'remove', handle: A });
    expect((await ended(id))[0]).toMatchObject({ ok: true });
    expect(exists('container', `board-ws-${A}`)).toBe(false);
    expect(exists('network', `board-ws-${A}`)).toBe(false);
    for (const v of ['repo', 'home', 'db', 'files']) expect(exists('volume', `board-ws-${A}-${v}`)).toBe(true);
    // 17 seconds of grace, and the provisioner looks every 15.
    await until('the deletion', () => ['repo', 'home', 'db', 'files'].every((v) => !exists('volume', `board-ws-${A}-${v}`)), 120_000);
    expect(exists('volume', decoy)).toBe(true);
    expect(exists('container', `board-ws-${HAND}`)).toBe(true);
    expect(must(['logs', PROVISIONER]).split('\n').filter((l) => l.includes('volumes.deleted'))).toHaveLength(4);
  }, 5 * 60_000);

  it('no token in its log', async () => {
    await sleep(1000);
    const r = docker(['logs', PROVISIONER]);
    const text = r.stdout + r.stderr;
    expect(text).toContain('job.done');
    expect(text).not.toMatch(/bw_[A-Za-z0-9_-]{20}/);
    expect(text).not.toMatch(/bp_[A-Za-z0-9_-]{20}/);
    for (const t of (await ask('GET', '/control/tokens')).tokens as string[]) expect(text).not.toContain(t.slice(3, 23));
    const provisionerToken = must(['exec', PROVISIONER, 'cat', '/run/secrets/provisioner-token']).trim();
    expect(text).not.toContain(provisionerToken.slice(3));
    expect(must(['inspect', '-f', '{{json .Config.Env}}', PROVISIONER])).not.toContain(provisionerToken.slice(3));
  });
});
