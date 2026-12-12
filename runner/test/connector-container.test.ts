// A connector at home in real containers: the workspace image without agent programs, started as
// compose.connector.yaml starts it (board-prep forward --connector, then board-start --connector),
// against a stand-in of the hub's connector routes (fixtures/connector-hub.mjs) and two stand-in
// devices on the same network (its addresses are in 172.16/12, a home range). Opt-in, because it
// builds the image (or takes the one BOARD_CONNECTOR_IMAGE names) and starts containers:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/connector-container.test.ts
//
// What it shows: the first start without rules ends with 75 and the container starts again with
// them; each tile's user reaches its own device and nothing else (not the other device, not the
// hub, no name lookup, not the internet); `work` reaches none of the home ranges; one tile's user
// cannot read the other's files; a secret set from the page reaches the script that declares it;
// a new address starts the container again; a rules file that is not right is moved aside; no token
// in the container's environment. Every Docker object it makes is named board-con-<pid>-..., and
// all of them are removed at the end. No real token: a made-up one of the right form.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tileRunDigest, type TileRunFile } from '../src/tile-runs.ts';
import { pageEncryptSecret, type Jwk } from './agents-helpers.ts';
import { RUNNER_DIR } from './helpers.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const ROOT = path.resolve(RUNNER_DIR, '..');
const P = `board-con-${process.pid}`;
const GIVEN_IMAGE = process.env.BOARD_CONNECTOR_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const NET = `${P}-net`;
const HUB = `${P}-hub`;
const DEV1 = `${P}-dev1`;
const DEV2 = `${P}-dev2`;
const C = `${P}-connector`;
const HOME_VOLUME = `${P}-home`;
const TOKEN = `bc_${'Q'.repeat(20)}-made-up_${'z'.repeat(14)}`;
const RIGHTS = ['--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'NET_ADMIN', '--security-opt', 'no-new-privileges:true'];
const PREP_RIGHTS = ['--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE', '--cap-add', 'FOWNER', '--cap-add', 'FSETID', '--security-opt', 'no-new-privileges:true', '--user', '0', '--network', 'none'];
const made = { containers: new Set<string>(), volumes: new Set<string>(), networks: new Set<string>(), images: new Set<string>() };
let tokenDir = '';

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function docker(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Run {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000, killSignal: 'SIGKILL' });
  return { code: r.status, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}

function must(args: string[], opts: { input?: string; timeoutMs?: number } = {}): string {
  const r = docker(args, opts);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 6).join(' ')} failed (${r.code}): ${(r.stderr || r.stdout).slice(-3000)}${made.containers.has(C) ? `\n${explain()}` : ''}`);
  return r.stdout;
}

/**
 * The connector's state and its last log lines (the start program's refusal is in them): a
 * container that restarts again and again otherwise says only "is restarting".
 */
function explain(): string {
  const state = docker(['inspect', '-f', 'status={{.State.Status}} restarts={{.RestartCount}} exit={{.State.ExitCode}} error={{.State.Error}}', C]);
  const log = docker(['logs', '--tail', '60', C]);
  return `--- the connector: ${(state.stdout || state.stderr).trim()}\n--- its last log lines\n${`${log.stdout}${log.stderr}`.trim()}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, check: () => T | undefined | null | false, timeoutMs = 90_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}\n${explain()}`);
    await sleep(500);
  }
}

const ip = (name: string) => must(['inspect', '-f', `{{(index .NetworkSettings.Networks "${NET}").IPAddress}}`, name]).trim();

/** The stand-in hub's routes, asked from inside its own container (no port published). */
function hubCall(method: 'GET' | 'POST', route: string, body?: unknown): any {
  const program = `const r = await fetch('http://127.0.0.1:4400${route}', { method: '${method}', headers: { 'content-type': 'application/json' }, body: process.argv[1] || undefined }); process.stdout.write(await r.text());`;
  return JSON.parse(must(['exec', HUB, 'node', '--input-type=module', '-e', program, body === undefined ? '' : JSON.stringify(body)]));
}

interface HubState {
  data: Record<string, any>;
  results: Array<{ id: string; ok: boolean; message: string }>;
  secrets: Array<{ secrets: Array<{ name: string }>; publicKey: Jwk }>;
  fileAsks: string[];
  connects: number;
  online: number;
}
const state = (): HubState => hubCall('GET', '/mock/state') as HubState;

const restarts = () => Number(must(['inspect', '-f', '{{.RestartCount}}', C]).trim());
const logs = () => {
  const r = docker(['logs', C]);
  return `${r.stdout}${r.stderr}`;
};

// A tile's script: what it reaches of each address, whether a name is looked up, and its secret.
const SCRIPT = `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
const board = new URL('../../bin/board', import.meta.url).pathname;
const targets = JSON.parse(fs.readFileSync(new URL('./targets.json', import.meta.url), 'utf8'));
const reach = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: 3000 });
  s.on('connect', () => { s.destroy(); resolve('open'); });
  s.on('error', (e) => resolve(e.code ?? 'error'));
  s.on('timeout', () => { s.destroy(); resolve('timeout'); });
});
const lookup = async (name) => { try { await dns.lookup(name); return 'resolved'; } catch (e) { return e.code ?? 'error'; } };
const out = { mine: process.env[targets.env] ?? null, password: Boolean(process.env.PLUG_PASSWORD), at: Date.now(), reached: {} };
out.reached.mine = await reach(out.mine, 8080);
for (const [name, address] of Object.entries(targets.others)) out.reached[name] = await reach(address, 8080);
out.reached.hub = await reach(targets.hub, 4400);
out.reached.internet = await reach('1.1.1.1', 443);
out.lookup = await lookup(targets.name);
execFileSync(process.execPath, [board, 'data', 'set', targets.widget, '-'], { input: JSON.stringify(out), stdio: ['pipe', 'inherit', 'inherit'] });
`;

function tile(widget: string, place: string, others: Record<string, string>, hubAddress: string, secrets: string[] = []) {
  const files: TileRunFile[] = [
    { path: 'widget.json', exec: false, bytes: Buffer.from(JSON.stringify({ version: 1, title: widget, runsAt: 'home', reaches: [{ name: place, label: 'Its address' }], refresh: { command: './refresh.mjs', every: '1h', ...(secrets.length ? { secrets } : {}) } })) },
    { path: 'refresh.mjs', exec: true, bytes: Buffer.from(SCRIPT) },
    { path: 'targets.json', exec: false, bytes: Buffer.from(JSON.stringify({ widget, env: `BOARD_REACH_${place.toUpperCase()}`, others, hub: hubAddress, name: HUB })) },
  ];
  return { digest: tileRunDigest(files), files: files.map((f) => ({ path: f.path, exec: f.exec, content: f.bytes.toString('base64') })) };
}

function cleanup(): void {
  for (const c of made.containers) docker(['rm', '-f', c]);
  for (const v of made.volumes) docker(['volume', 'rm', '-f', v]);
  for (const n of made.networks) docker(['network', 'rm', n]);
  for (const i of made.images) docker(['image', 'rm', '-f', i]);
  if (tokenDir) fs.rmSync(tokenDir, { recursive: true, force: true });
}

describe.skipIf(!ON)('a connector at home, in containers', () => {
  let dev1 = '';
  let dev2 = '';
  let hubAddress = '';

  beforeAll(async () => {
    if (!GIVEN_IMAGE) {
      const args = ['WITH_CLAUDE', 'WITH_CODEX', 'WITH_GROK', 'WITH_ANTIGRAVITY', 'WITH_COPILOT', 'WITH_OPENCODE'].flatMap((a) => ['--build-arg', `${a}=0`]);
      made.images.add(IMAGE);
      must(['build', '-q', ...args, '-f', path.join(ROOT, 'docker', 'workspace.Dockerfile'), '-t', IMAGE, ROOT], { timeoutMs: 1_800_000 });
    }
    made.networks.add(NET);
    must(['network', 'create', NET]);
    made.containers.add(HUB);
    must(['run', '-d', '--name', HUB, '--network', NET, '-e', `TOKEN=${TOKEN}`, '-v', `${path.join(RUNNER_DIR, 'test', 'fixtures')}:/fixtures:ro`, '--entrypoint', 'node', IMAGE, '/fixtures/connector-hub.mjs', '4400']);
    for (const [name, says] of [[DEV1, 'device one'], [DEV2, 'device two']] as const) {
      made.containers.add(name);
      must(['run', '-d', '--name', name, '--network', NET, '--entrypoint', 'node', IMAGE, '-e', `require('http').createServer((q, s) => s.end(${JSON.stringify(says)})).listen(8080, '0.0.0.0')`]);
    }
    dev1 = ip(DEV1);
    dev2 = ip(DEV2);
    hubAddress = ip(HUB);
    await until('the stand-in hub', () => docker(['exec', HUB, 'node', '-e', "fetch('http://127.0.0.1:4400/mock/state').then(() => process.exit(0), () => process.exit(1))"]).code === 0, 30_000);
    // Two tiles, each with its own device; the plug declares a secret.
    const plug = tile('plug', 'plug', { other: dev2 }, hubAddress, ['PLUG_PASSWORD']);
    const meter = tile('meter', 'meter', { other: dev1 }, hubAddress);
    hubCall('POST', '/mock/tiles', {
      tiles: [
        { widget: 'meter', digest: meter.digest, reaches: { meter: dev2 } },
        { widget: 'plug', digest: plug.digest, reaches: { plug: dev1 } },
      ],
      files: { plug: plug.files, meter: meter.files },
    });
    // The token in its file, as compose.connector.yaml's secret, and the preparing container.
    tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), `${P}-`));
    const tokenFile = path.join(tokenDir, 'connector-token');
    fs.writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
    made.volumes.add(HOME_VOLUME);
    must(['volume', 'create', HOME_VOLUME]);
    must(['run', '--rm', '--name', `${P}-prep`, ...PREP_RIGHTS, '-v', `${HOME_VOLUME}:/home`, '-v', `${tokenFile}:/run/secrets/connector_token:ro`, '--entrypoint', '/usr/bin/python3', IMAGE, '-I', '/opt/board/runner/exec/board-prep', 'forward', '--connector', '--token-file', '/run/secrets/connector_token']);
    made.containers.add(C);
    must(['run', '-d', '--name', C, '--network', NET, ...RIGHTS, '--restart', 'unless-stopped', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '256', '-e', `BOARD_HUB_URL=http://${HUB}:4400`, '-e', `BOARD_HUB_PLAIN_HTTP_HOST=${HUB}`, '-v', `${HOME_VOLUME}:/home`, IMAGE, '--connector']);
  }, 1_900_000);

  afterAll(() => {
    if (ON) cleanup();
  });

  it('starts once without rules, ends with 75, and starts again with each tile\'s user reaching its own device only', async () => {
    await until('both tiles\' data', () => {
      const s = state();
      return s.data.plug && s.data.meter ? s : null;
    });
    expect(restarts()).toBeGreaterThanOrEqual(1);
    const log = logs();
    expect(log).toMatch(/connector\.restart/);
    expect(log).toMatch(/"code":75|code=75/);
    expect(log).toMatch(/packet-filter/);
    expect(log).toMatch(/connector\.connected/);
    const { plug, meter } = state().data;
    expect(plug.mine).toBe(dev1);
    expect(plug.reached).toEqual({ mine: 'open', other: expect.not.stringMatching(/^open$/), hub: expect.not.stringMatching(/^open$/), internet: expect.not.stringMatching(/^open$/) });
    expect(plug.lookup).not.toBe('resolved');
    expect(meter.mine).toBe(dev2);
    expect(meter.reached.mine).toBe('open');
    expect(meter.reached.other).not.toBe('open');
  });

  it('shows its filter from outside the container, and the rules file is the runner\'s alone', () => {
    const table = must(['run', '--rm', '--network', `container:${C}`, '--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN', '--user', '0', '--entrypoint', '/usr/sbin/nft', IMAGE, 'list', 'table', 'inet', 'board-home']);
    expect(table).toContain(dev1);
    expect(table).toContain(dev2);
    expect(table).toMatch(/reject/);
    const rules = must(['exec', '--user', 'runner', C, 'stat', '-c', '%U %a', '/home/runner/.board/home-rules.json']).trim();
    expect(rules).toBe('runner 600');
  });

  it('keeps `work` out of the home ranges, and one tile\'s user out of the other\'s files', () => {
    const tryWork = docker(['exec', '--user', 'work', C, 'python3', '-I', '-c', `import socket; s = socket.create_connection(('${dev1}', 8080), timeout=3); print('open')`]);
    expect(tryWork.stdout).not.toContain('open');
    expect(tryWork.code).not.toBe(0);
    const users = must(['exec', '--user', '0', C, 'stat', '-c', '%G', '/workspace/widgets/plug']).trim();
    const other = users === 'home1' ? 'home2' : 'home1';
    const read = docker(['exec', '--user', other, C, 'cat', '/workspace/widgets/plug/refresh.mjs']);
    expect(read.code).not.toBe(0);
    expect(read.stderr).toMatch(/Permission denied/);
  });

  it('has no token in its environment, and the token only in the runner\'s file', () => {
    const env = must(['inspect', '-f', '{{json .Config.Env}}', C]);
    expect(env).not.toContain(TOKEN);
    expect(must(['exec', '--user', 'runner', C, 'stat', '-c', '%U %a', '/home/runner/.board/connector-token']).trim()).toBe('runner 600');
    // As runner: root in this container has no right to look into the runner's folder or at its
    // processes (no DAC_OVERRIDE, no SYS_PTRACE). The runner's own processes are the ones that could hold it.
    const environ = must(['exec', '--user', 'runner', C, 'sh', '-c', 'cat /proc/[0-9]*/environ 2>/dev/null | tr "\\0" "\\n"']);
    expect(environ).toContain('BOARD_ROLE=connector');
    expect(environ).not.toMatch(/^BOARD_TOKEN=/m);
    expect(environ).not.toContain(TOKEN);
  });

  it('gives a secret set from the page to the script that declares it', async () => {
    const report = await until('the secrets report', () => state().secrets.at(-1));
    const sealed = await pageEncryptSecret(report.publicKey, 'PLUG_PASSWORD', 'made-up-password-123');
    hubCall('POST', '/mock/trigger', { id: 'tr-secret', type: 'secret-set', name: 'PLUG_PASSWORD', ...sealed });
    expect((await until('the answer', () => state().results.find((r) => r.id === 'tr-secret'))).ok).toBe(true);
    hubCall('POST', '/mock/trigger', { id: 'tr-refresh', type: 'refresh', widget: 'plug' });
    expect((await until('the refresh', () => state().results.find((r) => r.id === 'tr-refresh'))).ok).toBe(true);
    expect(state().data.plug.password).toBe(true);
    expect(logs()).not.toContain('made-up-password-123');
  });

  it('starts again with the new filter when an address changes', async () => {
    const before = restarts();
    const s = hubCall('GET', '/mock/state');
    hubCall('POST', '/mock/tiles', {
      tiles: s.tiles.map((t: { widget: string; reaches: Record<string, string> }) => (t.widget === 'plug' ? { ...t, reaches: { plug: dev2 } } : t)),
      files: s.files,
    });
    const at = state().data.plug.at as number;
    hubCall('POST', '/mock/trigger', { id: 'tr-tiles', type: 'tiles' });
    await until('a restart', () => restarts() > before);
    const plug = await until('the plug\'s run with its new address', () => {
      const p = state().data.plug;
      return p.at > at && p.mine === dev2 ? p : null;
    });
    expect(plug.reached.mine).toBe('open');
  });

  it('moves a rules file that is not right aside, starts with no tile reaching anything, and writes it again', async () => {
    const bad = '{"version":1,"tiles":[{"widget":"plug","user":"home1","reaches":{"plug":"1.1.1.1"}}]}';
    must(['exec', '-i', '--user', 'runner', C, 'python3', '-I', '-c', 'import os, sys; f = "/home/runner/.board/home-rules.json"; t = f + ".t"; fd = os.open(t, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600); os.write(fd, sys.stdin.read().encode()); os.close(fd); os.replace(t, f)'], { input: bad });
    must(['restart', C]);
    await until('the refusal in the log', () => /rules-refused/.test(logs()));
    expect(must(['exec', '--user', 'runner', C, 'ls', '/home/runner/.board']).split('\n')).toContain('home-rules.json.refused');
    // The runner wrote the hub's rules again and the container started once more with them. (Docker
    // counts restarts from zero again after a restart by hand, so the filter itself is the witness.)
    // Asked without `must`: between the runner's end and Docker's restart nobody can join the container's network.
    await until('the filter with the device again', () => docker(['run', '--rm', '--network', `container:${C}`, '--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN', '--user', '0', '--entrypoint', '/usr/sbin/nft', IMAGE, 'list', 'table', 'inet', 'board-home']).stdout.includes(dev2));
  });
});
