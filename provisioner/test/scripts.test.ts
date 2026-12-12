// The scripts' flags for the provisioner, run for real with bash against the stand-in docker
// program: what they ask Docker, with which arguments, and where the token goes.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, FakeDocker, HUB, IMAGE, runScript, SCRIPTS, type FakeCall, type FakeState } from './helpers.ts';

const TOKEN = `bw_${'t'.repeat(20)}${'T'.repeat(20)}-_9`;
const FLAGS = ['--token-stdin', '--managed', 'main', '--no-mark', '--no-wait', '--progress'];

afterEach(() => cleanupTmp());

const MUTATING = (c: FakeCall) => ['run', 'rm', 'stop', 'exec'].includes(c.args[0]!) || ['create', 'connect', 'disconnect', 'rm'].includes(c.args[1]!);

describe('the hub host for plain http', () => {
  // The runner refuses an http:// hub address for any host but this computer and the one the
  // script names, so a server's workspace, which reaches its hub as http://hub:4400 on its own
  // network, is told `hub`; an https address names nothing, and the preparing container nothing.
  const runs = (hubUrl?: string) => {
    const d = new FakeDocker();
    d.addHub();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n`, env: hubUrl ? { BOARD_HUB_URL: hubUrl } : {} });
    expect(r.code, r.stderr).toBe(0);
    const named = (name: string) => d.calls().filter((c) => c.args[0] === 'run').map((c) => c.args).find((a) => a[a.indexOf('--name') + 1] === name)!;
    return { workspace: named('board-ws-ann'), prep: named('board-prep-ann') };
  };
  const plainHosts = (args: string[]) => args.filter((a) => a.startsWith('BOARD_HUB_PLAIN_HTTP_HOST'));

  it('the default address http://hub:4400 names hub, right after the address', () => {
    const { workspace, prep } = runs();
    const at = workspace.indexOf('BOARD_HUB_URL=http://hub:4400');
    expect(workspace.slice(at - 1, at + 3)).toEqual(['--env', 'BOARD_HUB_URL=http://hub:4400', '--env', 'BOARD_HUB_PLAIN_HTTP_HOST=hub']);
    expect(plainHosts(workspace)).toEqual(['BOARD_HUB_PLAIN_HTTP_HOST=hub']);
    expect(plainHosts(prep)).toEqual([]);
  });

  it('another http:// address names its host without port or path; an https:// one names none', () => {
    expect(plainHosts(runs('http://Board-Hub.internal:4400/base').workspace)).toEqual(['BOARD_HUB_PLAIN_HTTP_HOST=Board-Hub.internal']);
    const secure = runs('https://hub.example.org');
    expect(secure.workspace).toContain('BOARD_HUB_URL=https://hub.example.org');
    expect(plainHosts(secure.workspace)).toEqual([]);
  });
});

describe('scripts/add-workspace for the provisioner', () => {
  function fresh(): FakeDocker {
    const d = new FakeDocker();
    d.addHub();
    return d;
  }

  it('--token-stdin takes the token from standard input, asks no admin CLI, and hands it only to the preparing container\'s standard input', () => {
    const d = fresh();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
    expect(r.code, r.stderr).toBe(0);
    const calls = d.calls();
    expect(calls.some((c) => c.args[0] === 'exec')).toBe(false);
    const withToken = calls.filter((c) => JSON.stringify(c).includes(TOKEN));
    expect(withToken).toHaveLength(1);
    expect(withToken[0]!.args).toContain('--token-stdin');
    expect(withToken[0]!.args.join(' ')).not.toContain(TOKEN);
    expect(Object.values(withToken[0]!.env).join('\n')).not.toContain(TOKEN);
    expect(withToken[0]!.stdin).toBe(`${TOKEN}\n`);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it('--token-stdin refuses standard input without a workspace token before it asks Docker anything', () => {
    for (const input of ['', '\n', 'bw_short\n', `${TOKEN}x\n`, `x${TOKEN}\n`, `bp_${TOKEN.slice(3)}\n`, ` ${TOKEN}\n`, `${TOKEN.slice(0, 20)}\n${TOKEN.slice(20)}\n`]) {
      const d = fresh();
      d.clearCalls();
      const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input });
      expect(r.code, input).toBe(1);
      expect(r.stderr).toContain('standard input holds no workspace token');
      expect(d.calls()).toEqual([]);
    }
  });

  it('--managed labels the network, the volumes and the container, and no docker run may pull', () => {
    const d = fresh();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
    expect(r.code, r.stderr).toBe(0);
    const s = d.read();
    const want = { 'board.workspace': 'ann', 'board.provisioned': 'main' };
    expect(s.containers['board-ws-ann']!.labels).toEqual(want);
    expect(s.networks['board-ws-ann']!.labels).toEqual(want);
    for (const v of ['repo', 'home', 'db', 'files']) expect(s.volumes[`board-ws-ann-${v}`]!.labels).toEqual(want);
    const runs = d.calls().filter((c) => c.args[0] === 'run');
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run.args.slice(0, run.args.indexOf(IMAGE)).join(' ')).toContain('--pull never');
    // The rights and limits every workspace gets from the script, unchanged.
    const c = s.containers['board-ws-ann']!;
    expect(c.capDrop).toEqual(['ALL']);
    expect(c.capAdd).toEqual(['SETUID', 'SETGID', 'NET_ADMIN']);
    expect(c.securityOpt).toEqual(['no-new-privileges:true']);
    expect(s.pulled).toBeUndefined();
  });

  it('the limits come from the environment, as BOARD_WS_*', () => {
    const d = fresh();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n`, env: { BOARD_WS_MEMORY: '1536m', BOARD_WS_CPUS: '2', BOARD_WS_PIDS: '1024', BOARD_WS_ALLOWANCE: '8g' } });
    expect(r.code, r.stderr).toBe(0);
    const c = d.read().containers['board-ws-ann']!;
    expect(c.memory).toBe(1536 * 1024 ** 2);
    expect(c.nanoCpus).toBe(2e9);
    expect(c.pids).toBe(1024);
    expect(c.env).toContain(`BOARD_ALLOWANCE=${8 * 1024 ** 3}`);
  });

  it('passes --runtime when BOARD_WS_RUNTIME is configured in Docker, and refuses unknown or invalid runtimes', () => {
    const d = fresh();
    const state = d.read();
    state.runtimes = ['runc', 'runsc'];
    d.write(state);
    const ok = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], {
      docker: d,
      input: `${TOKEN}\n`,
      env: { BOARD_WS_RUNTIME: 'runsc' },
    });
    expect(ok.code, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('runtime runsc');
    expect(d.read().containers['board-ws-ann']?.runtime).toBe('runsc');

    // Unregistered runtime fails before creating networks or volumes.
    const d2 = fresh();
    const missing = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], {
      docker: d2,
      input: `${TOKEN}\n`,
      env: { BOARD_WS_RUNTIME: 'runsc' },
    });
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toMatch(/not configured in Docker/);
    expect(d2.read().containers['board-ws-ann']).toBeUndefined();
    expect(d2.read().networks['board-ws-ann']).toBeUndefined();

    // Invalid runtime name (could be parsed as a flag) is refused immediately.
    const bad = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], {
      docker: d2,
      input: `${TOKEN}\n`,
      env: { BOARD_WS_RUNTIME: '--privileged' },
    });
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toMatch(/not a valid Docker runtime name/);
  });

  it('--progress prints the four steps in order as each begins; without it there are none', () => {
    const d = fresh();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
    expect(r.stdout.split('\n').filter((l) => l.startsWith('progress'))).toEqual(['progress network', 'progress volumes', 'progress prepare', 'progress start']);
    const d2 = fresh();
    const r2 = runScript(SCRIPTS, 'add-workspace', ['ann', '--token-stdin', '--managed', 'main', '--no-mark', '--no-wait'], { docker: d2, input: `${TOKEN}\n` });
    expect(r2.code, r2.stderr).toBe(0);
    expect(r2.stdout).not.toMatch(/^progress/m);
  });

  it('--no-mark asks the hub for nothing, and --no-wait ends without reading the workspace\'s log', () => {
    const d = fresh();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
    expect(r.code).toBe(0);
    expect(d.calls().filter((c) => c.args[0] === 'exec' || c.args[0] === 'logs')).toEqual([]);
    // Each alone: --no-wait with the mark still marks; --no-mark without --no-wait still waits.
    const d2 = fresh();
    runScript(SCRIPTS, 'add-workspace', ['ann', '--token-stdin', '--no-wait'], { docker: d2, input: `${TOKEN}\n` });
    expect(d2.calls().filter((c) => c.args[0] === 'exec').map((c) => c.args.slice(-3))).toEqual([['separate-users', 'ann', 'on']]);
    expect(d2.calls().some((c) => c.args[0] === 'logs')).toBe(false);
    const d3 = fresh();
    const r3 = runScript(SCRIPTS, 'add-workspace', ['ann', '--token-stdin', '--no-mark'], { docker: d3, input: `${TOKEN}\n` });
    expect(r3.stdout).toContain('The runner is connected to the hub.');
    expect(d3.calls().some((c) => c.args[0] === 'exec')).toBe(false);
  });

  const unmanaged: Array<[string, (d: FakeDocker) => void]> = [
    ['a container made by hand', (d) => d.addContainer('board-ws-ann', { labels: { 'board.workspace': 'ann' } })],
    ['a container of another provisioner', (d) => d.addContainer('board-ws-ann', { labels: { 'board.workspace': 'ann', 'board.provisioned': 'other' } })],
    ['a network made by hand', (d) => d.addNetwork('board-ws-ann', { 'board.workspace': 'ann' })],
    ['a volume made by hand', (d) => d.addVolume('board-ws-ann-db', { 'board.workspace': 'ann' })],
    ['a volume without any label', (d) => d.addVolume('board-ws-ann-files')],
    ['a container of the preparing container\'s name that is not this workspace\'s', (d) => d.addContainer('board-prep-ann', { labels: { 'board.workspace': 'someone-else' } })],
  ];
  for (const [what, setup] of unmanaged) {
    it(`--managed stops with exit code 3 and changes nothing for ${what}`, () => {
      const d = fresh();
      setup(d);
      const before: FakeState = d.read();
      d.clearCalls();
      const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain('exist without the label board.provisioned=main, so nothing was changed');
      expect(d.calls().filter(MUTATING)).toEqual([]);
      expect(d.read()).toEqual(before);
    });
  }

  it('--managed uses its own objects again: a container with its label is replaced, the network and the volumes stay', () => {
    const d = fresh();
    expect(runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` }).code).toBe(0);
    const first = d.read();
    const other = `bw_${'o'.repeat(43)}`;
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${other}\n` });
    expect(r.code, r.stderr).toBe(0);
    const second = d.read();
    expect(second.containers['board-ws-ann']!.id).not.toBe(first.containers['board-ws-ann']!.id);
    expect(second.volumes).toEqual(first.volumes);
    expect(second.networks['board-ws-ann']!.labels).toEqual(first.networks['board-ws-ann']!.labels);
    expect(d.calls().filter((c) => c.stdin !== undefined).map((c) => c.stdin)).toEqual([`${TOKEN}\n`, `${other}\n`]);
  });

  it('--managed with a missing image stops before anything changes, and nothing is pulled', () => {
    const d = fresh();
    d.update((s) => delete s.images[IMAGE]);
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('not found');
    expect(d.calls().filter(MUTATING)).toEqual([]);
    expect(d.read().pulled).toBeUndefined();
  });

  it('--managed needs a machine name of the handle\'s form', () => {
    for (const args of [['--managed'], ['--managed', 'Main'], ['--managed', '-x'], ['--managed', 'a b'], ['--managed', 'x'.repeat(41)], ['--managed', 'a/b']]) {
      const d = fresh();
      d.clearCalls();
      const r = runScript(SCRIPTS, 'add-workspace', ['ann', '--token-stdin', ...args], { docker: d, input: `${TOKEN}\n` });
      expect(r.code, args.join(' ')).toBe(1);
      expect(d.calls()).toEqual([]);
    }
  });

  it('a handle that is not one is refused before Docker is asked, also with the provisioner\'s flags', () => {
    for (const handle of ['-ann', 'a/b', 'Ann', 'a b', 'a.b', '../x', 'a\nb', 'local', 'x'.repeat(41), '']) {
      const d = fresh();
      d.clearCalls();
      const r = runScript(SCRIPTS, 'add-workspace', [handle, ...FLAGS], { docker: d, input: `${TOKEN}\n` });
      expect(r.code === 1 || r.code === 2, JSON.stringify(handle)).toBe(true);
      expect(d.calls().filter(MUTATING)).toEqual([]);
    }
  });
});

describe('scripts/add-workspace where Docker cannot limit memory', () => {
  function machine(): FakeDocker {
    const d = new FakeDocker();
    d.addHub();
    d.update((s) => (s.memoryLimit = false));
    d.clearCalls();
    return d;
  }

  it('by hand: refused before anything changes, naming the limit and the way to start it knowingly without one', () => {
    const d = machine();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', '--no-wait'], { docker: d, env: { BOARD_WS_MEMORY: '1g' } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Docker on this machine cannot limit a container\'s memory (docker info: "No memory limit support"; the kernel\'s memory controller is off): board-ws-ann would run without its limit of BOARD_WS_MEMORY=1g.');
    expect(r.stderr).toContain('start it knowingly without a limit with BOARD_WS_MEMORY=0; nothing was changed');
    expect(d.calls().filter(MUTATING)).toEqual([]);
    expect(d.read().containers['board-ws-ann']).toBeUndefined();
  });

  it('by hand with BOARD_WS_MEMORY=0: started without a limit, and Docker is not asked', () => {
    const d = machine();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', '--no-wait'], { docker: d, env: { BOARD_WS_MEMORY: '0' } });
    expect(r.code, r.stderr).toBe(0);
    expect(d.read().containers['board-ws-ann']!.memory).toBe(0);
    expect(d.calls().some((c) => c.args[0] === 'info')).toBe(false);
  });

  it('for the provisioner: refused, with no way around it named', () => {
    const d = machine();
    const r = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n`, env: { BOARD_WS_MEMORY: '1536m' } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('board-ws-ann would run without its limit of 1536m (PROVISION_MEMORY); nothing was changed');
    expect(r.stderr).not.toContain('BOARD_WS_MEMORY=0');
    expect(d.calls().filter(MUTATING)).toEqual([]);
  });
});

describe('scripts/add-workspace and the runtime', () => {
  function machine(runtimes: string[]): FakeDocker {
    const d = new FakeDocker();
    d.addHub();
    d.update((s) => (s.runtimes = runtimes));
    return d;
  }
  const runOf = (d: FakeDocker) => d.calls().filter((c) => c.args[0] === 'run' && c.args.includes('--detach')).at(-1)!.args;
  const started = (out: string) => out.split('\n').find((l) => l.startsWith('Started board-ws-ann'));
  /** What changes Docker's objects (the hub's admin CLI, asked by docker exec, is not among them). */
  const changing = (c: FakeCall) => ['run', 'rm', 'stop', 'start', 'kill'].includes(c.args[0]!) || ['create', 'connect', 'disconnect', 'rm'].includes(c.args[1]!);

  it('--recreate by hand without BOARD_WS_RUNTIME keeps the runtime of the container it replaces and says so', () => {
    const d = machine(['runc', 'runsc']);
    const made = runScript(SCRIPTS, 'add-workspace', ['ann', '--no-wait'], { docker: d, env: { BOARD_WS_RUNTIME: 'runsc' } });
    expect(made.code, made.stderr).toBe(0);
    expect(started(made.stdout)).toMatch(/, runtime runsc\)$/);
    const again = runScript(SCRIPTS, 'add-workspace', ['ann', '--recreate', '--no-wait'], { docker: d });
    expect(again.code, again.stderr).toBe(0);
    expect(d.read().containers['board-ws-ann']!.runtime).toBe('runsc');
    expect(runOf(d).slice(runOf(d).indexOf('--runtime'), runOf(d).indexOf('--runtime') + 2)).toEqual(['--runtime', 'runsc']);
    expect(started(again.stdout)).toMatch(/, runtime runsc, kept from the container it replaced\)$/);
    // The provisioner's create of a workspace it made already (a job given twice) keeps it the same way.
    d.update((s) => (s.containers['board-ws-ann']!.labels['board.provisioned'] = 'main'));
    for (const v of ['repo', 'home', 'db', 'files']) d.update((s) => (s.volumes[`board-ws-ann-${v}`]!.labels['board.provisioned'] = 'main'));
    d.update((s) => (s.networks['board-ws-ann']!.labels['board.provisioned'] = 'main'));
    const managed = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
    expect(managed.code, managed.stderr).toBe(0);
    expect(d.read().containers['board-ws-ann']!.runtime).toBe('runsc');
  });

  it('BOARD_WS_RUNTIME names another for the new container, runc too; a container on Docker\'s default stays there without a word', () => {
    const d = machine(['runc', 'runsc']);
    expect(runScript(SCRIPTS, 'add-workspace', ['ann', '--no-wait'], { docker: d, env: { BOARD_WS_RUNTIME: 'runsc' } }).code).toBe(0);
    const back = runScript(SCRIPTS, 'add-workspace', ['ann', '--recreate', '--no-wait'], { docker: d, env: { BOARD_WS_RUNTIME: 'runc' } });
    expect(back.code, back.stderr).toBe(0);
    expect(d.read().containers['board-ws-ann']!.runtime).toBe('runc');
    expect(started(back.stdout)).toMatch(/, runtime runc\)$/);
    d.clearCalls();
    // On runc (Docker's name for its default): no option, no line, no question to docker info for the runtimes.
    const plain = machine(['runc']);
    expect(runScript(SCRIPTS, 'add-workspace', ['ann', '--no-wait'], { docker: plain }).code).toBe(0);
    plain.clearCalls();
    const again = runScript(SCRIPTS, 'add-workspace', ['ann', '--recreate', '--no-wait'], { docker: plain });
    expect(again.code, again.stderr).toBe(0);
    expect(runOf(plain)).not.toContain('--runtime');
    expect(plain.calls().some((c) => c.args[0] === 'info' && c.args.join(' ').includes('.Runtimes'))).toBe(false);
    expect(again.stdout + again.stderr).not.toMatch(/runtime/);
  });

  it('a kept runtime that Docker no longer has, or a name it would not take, stops --recreate before the old container is touched', () => {
    const d = machine(['runc', 'runsc']);
    expect(runScript(SCRIPTS, 'add-workspace', ['ann', '--no-wait'], { docker: d, env: { BOARD_WS_RUNTIME: 'runsc' } }).code).toBe(0);
    const id = d.read().containers['board-ws-ann']!.id;
    d.update((s) => (s.runtimes = ['runc']));
    d.clearCalls();
    const gone = runScript(SCRIPTS, 'add-workspace', ['ann', '--recreate', '--no-wait'], { docker: d });
    expect(gone.code).toBe(1);
    expect(gone.stderr).toContain('runtime "runsc" (the container it replaces) is not configured in Docker');
    expect(d.calls().filter(changing)).toEqual([]);
    expect(d.read().containers['board-ws-ann']).toMatchObject({ id, running: true, runtime: 'runsc' });
    // Only Docker writes HostConfig.Runtime; whatever it holds never becomes an option.
    d.update((s) => (s.containers['board-ws-ann']!.runtime = '--privileged'));
    d.clearCalls();
    const odd = runScript(SCRIPTS, 'add-workspace', ['ann', '--recreate', '--no-wait'], { docker: d });
    expect(odd.code).toBe(1);
    expect(odd.stderr).toContain('runs under a runtime whose name this script does not take; name one with BOARD_WS_RUNTIME; nothing was changed');
    expect(d.calls().filter(changing)).toEqual([]);
  });
});

describe('a runtime that cannot be read is no default', () => {
  const changing = (c: FakeCall) => ['run', 'rm', 'stop', 'start', 'kill'].includes(c.args[0]!) || ['create', 'connect', 'disconnect', 'rm'].includes(c.args[1]!);
  function onRunsc(args: string[], input?: string): FakeDocker {
    const d = new FakeDocker();
    d.addHub();
    d.update((s) => (s.runtimes = ['runc', 'runsc']));
    const made = runScript(SCRIPTS, 'add-workspace', args, { docker: d, input, env: { BOARD_WS_RUNTIME: 'runsc' } });
    expect(made.code, made.stderr).toBe(0);
    return d;
  }

  it('add-workspace --recreate by hand: one failed read stops it before anything changes; the workspace stays on runsc', () => {
    const d = onRunsc(['ann', '--no-wait']);
    const id = d.read().containers['board-ws-ann']!.id;
    d.update((s) => (s.faults.runtimeReadFails = 1));
    d.clearCalls();
    const again = runScript(SCRIPTS, 'add-workspace', ['ann', '--recreate', '--no-wait'], { docker: d });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('the runtime of board-ws-ann could not be read; nothing was changed');
    expect(d.calls().filter(changing)).toEqual([]);
    expect(d.read().containers['board-ws-ann']).toMatchObject({ id, running: true, runtime: 'runsc' });
  });

  it('the provisioner\'s create over a workspace it made already (a job given twice) the same', () => {
    const d = onRunsc(['ann', ...FLAGS], `${TOKEN}\n`);
    const id = d.read().containers['board-ws-ann']!.id;
    d.update((s) => (s.faults.runtimeReadFails = 1));
    d.clearCalls();
    const again = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('the runtime of board-ws-ann could not be read; nothing was changed');
    expect(d.calls().filter(changing)).toEqual([]);
    expect(d.read().containers['board-ws-ann']).toMatchObject({ id, running: true, runtime: 'runsc' });
  });
});

describe('the preparing container', () => {
  it('is board-prep-<handle>, with and without the provisioner\'s flags, and a workspace of the handle <handle>-prep stays untouched', () => {
    for (const args of [['ann'], ['ann', '--recreate'], ['ann', ...FLAGS]]) {
      const d = new FakeDocker();
      d.addHub();
      d.addHandMade('ann-prep');
      const before = d.read().containers['board-ws-ann-prep'];
      const r = runScript(SCRIPTS, 'add-workspace', args, { docker: d, input: `${TOKEN}\n` });
      expect(r.code, r.stderr).toBe(0);
      expect(d.read().containers['board-ws-ann-prep']).toEqual(before);
      const prep = d.calls().filter((c) => c.args[0] === 'run' && c.args.includes('--rm'));
      expect(prep.map((c) => c.args[c.args.indexOf('--name') + 1])).toEqual(['board-prep-ann']);
      expect(d.calls().filter((c) => c.args[0] === 'rm').map((c) => c.args.slice(1))).toEqual([['--force', 'board-prep-ann']]);
    }
  });
});

describe('the hostname', () => {
  it('every workspace is called workspace inside, with and without the provisioner\'s flags, whatever its handle', () => {
    for (const [handle, args] of [['ann', []], ['hub_x', []], ['embed-it', FLAGS], ['ann', ['--recreate']]] as const) {
      const d = new FakeDocker();
      d.addHub();
      const r = runScript(SCRIPTS, 'add-workspace', [handle, ...args], { docker: d, input: `${TOKEN}\n` });
      expect(r.code, r.stderr).toBe(0);
      expect(d.read().containers[`board-ws-${handle}`]!.hostname).toBe('workspace');
    }
  });
});

describe('scripts/remove-workspace --managed', () => {
  function made(): FakeDocker {
    const d = new FakeDocker();
    d.addHub();
    expect(runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` }).code).toBe(0);
    return d;
  }

  it('removes what carries the label, as without the flag', () => {
    const d = made();
    const r = runScript(SCRIPTS, 'remove-workspace', ['ann', '--no-revoke', '--managed', 'main'], { docker: d });
    expect(r.code, r.stderr).toBe(0);
    expect(d.read().containers['board-ws-ann']).toBeUndefined();
    expect(d.read().networks['board-ws-ann']).toBeUndefined();
  });

  const foreign: Array<[string, (d: FakeDocker) => void]> = [
    ['a container of that name made by hand', (d) => d.update((s) => delete s.containers['board-ws-ann']!.labels['board.provisioned'])],
    ['a network of that name made by hand', (d) => d.update((s) => delete s.networks['board-ws-ann']!.labels['board.provisioned'])],
    ['another provisioner\'s container', (d) => d.update((s) => (s.containers['board-ws-ann']!.labels['board.provisioned'] = 'other'))],
  ];
  for (const [what, change] of foreign) {
    it(`stops with exit code 3 and changes nothing for ${what}`, () => {
      const d = made();
      change(d);
      const before = d.read();
      d.clearCalls();
      const r = runScript(SCRIPTS, 'remove-workspace', ['ann', '--no-revoke', '--managed', 'main'], { docker: d });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain('exist without the label board.provisioned=main, so nothing was changed');
      expect(d.calls().filter(MUTATING)).toEqual([]);
      expect(d.read()).toEqual(before);
    });
  }

  it('with --delete-volumes, the volumes too must carry the label', () => {
    const d = made();
    d.update((s) => delete s.volumes['board-ws-ann-db']!.labels['board.provisioned']);
    const before = d.read();
    const r = runScript(SCRIPTS, 'remove-workspace', ['ann', '--no-revoke', '--managed', 'main', '--delete-volumes', '--yes', '--no-dump'], { docker: d });
    expect(r.code).toBe(3);
    expect(d.read()).toEqual(before);
  });
});

describe('scripts/remove-workspace --container-id', () => {
  function handMade(...handles: string[]): FakeDocker {
    const d = new FakeDocker();
    d.addHub();
    for (const h of handles) d.addHandMade(h);
    return d;
  }
  const workspaces = (d: FakeDocker) => Object.keys(d.read().containers).filter((n) => n.startsWith('board-ws-')).sort();

  it('removes the container of that id when it is named board-ws-<handle>, by its id', () => {
    const d = handMade('thea');
    const id = d.read().containers['board-ws-thea']!.id;
    const r = runScript(SCRIPTS, 'remove-workspace', ['thea', '--no-revoke', '--container-id', id], { docker: d });
    expect(r.code, r.stderr).toBe(0);
    expect(workspaces(d)).toEqual([]);
    expect(d.calls().map((c) => c.args.join(' '))).toEqual(expect.arrayContaining([`stop ${id}`, `rm --force ${id}`]));
  });

  it('changes nothing, exit code 3, when no container has the handle\'s name: the id\'s container of another name stays', () => {
    const d = handMade('thea');
    const id = d.read().containers['board-ws-thea']!.id;
    const r = runScript(SCRIPTS, 'remove-workspace', ['maxi', '--no-revoke', '--container-id', id], { docker: d });
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('board-ws-maxi');
    expect(workspaces(d)).toEqual(['board-ws-thea']);
    expect(d.calls().filter(MUTATING)).toEqual([]);
  });

  it('changes nothing, exit code 3, when the container of the handle\'s name has another id, or no container has the id', () => {
    const d = handMade('thea', 'maxi');
    const thea = d.read().containers['board-ws-thea']!.id;
    expect(runScript(SCRIPTS, 'remove-workspace', ['maxi', '--no-revoke', '--container-id', thea], { docker: d }).code).toBe(3);
    expect(runScript(SCRIPTS, 'remove-workspace', ['maxi', '--no-revoke', '--container-id', 'f'.repeat(64)], { docker: d }).code).toBe(3);
    expect(workspaces(d)).toEqual(['board-ws-maxi', 'board-ws-thea']);
    expect(d.calls().filter(MUTATING)).toEqual([]);
  });
});

describe('scripts/remove-workspace --no-revoke', () => {
  it('removes the container and the network, keeps the volumes, and leaves the token alone, also with the hub stopped', () => {
    for (const hubRunning of [true, false]) {
      const d = new FakeDocker();
      d.addHub();
      const add = runScript(SCRIPTS, 'add-workspace', ['ann', ...FLAGS], { docker: d, input: `${TOKEN}\n` });
      expect(add.code, add.stderr).toBe(0);
      if (!hubRunning) d.update((s) => (s.containers[HUB]!.running = false));
      d.clearCalls();
      const r = runScript(SCRIPTS, 'remove-workspace', ['ann', '--no-revoke'], { docker: d });
      expect(r.code, r.stderr).toBe(0);
      expect(r.stdout).toContain('Left the workspace token alone (--no-revoke)');
      expect(d.calls().some((c) => c.args[0] === 'exec')).toBe(false);
      const s = d.read();
      expect(s.containers['board-ws-ann']).toBeUndefined();
      expect(s.networks['board-ws-ann']).toBeUndefined();
      expect(Object.keys(s.volumes).sort()).toEqual(['board-ws-ann-db', 'board-ws-ann-files', 'board-ws-ann-home', 'board-ws-ann-repo']);
    }
  });
});
