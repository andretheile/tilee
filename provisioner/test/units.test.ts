// The pure parts of the provisioner: what it accepts from a job, its settings, the bounded parser
// of the hub's stream, its state file and the day's window.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkJob, redact, RESERVED_HANDLES } from '../src/checks.ts';
import { parseCommand, readRequest } from '../src/commands.ts';
import { DEFAULT_RUNTIME, DEFAULTS, loadSettings, namedRuntime, parseSize, RUNTIMES } from '../src/config.ts';
import { backoffDelay } from '../src/hub.ts';
import { formatLine, LimitedLog } from '../src/log.ts';
import { createArgs, removeArgs, scriptEnvironment } from '../src/scripts.ts';
import { SseParser } from '../src/sse.ts';
import { DAY_MS, emptyState, parseState, prune, StateError, StateStore, TAKEN_KEPT, windowHasRoom, windowOpensAt, writeFileAtomically, type WindowEntry } from '../src/state.ts';
import { cleanupTmp, LogLines, SCRIPTS, tmpDir } from './helpers.ts';

afterEach(() => cleanupTmp());

const ID = `pj_${'a'.repeat(11)}${'B'.repeat(9)}-_`;
const TOKEN = `bw_${'x'.repeat(40)}-_9`;
const create = (over: Record<string, unknown> = {}) => ({ id: ID, type: 'create', handle: 'ann', token: TOKEN, ...over });
const remove = (over: Record<string, unknown> = {}) => ({ id: ID, type: 'remove', handle: 'ann', ...over });

describe('what it accepts', () => {
  it('takes a create and a remove of exactly the job\'s form', () => {
    expect(checkJob(create())).toEqual({ ok: true, job: { id: ID, type: 'create', handle: 'ann', token: TOKEN } });
    expect(checkJob(remove())).toEqual({ ok: true, job: { id: ID, type: 'remove', handle: 'ann' } });
    for (const handle of ['ann', 'a-b_c', '0ab', 'x'.repeat(40), 'ab-', 'a__']) expect(checkJob(create({ handle })).ok, handle).toBe(true);
  });

  it('takes a create for a name the hub reserves for new accounts (accounts made before keep theirs), and refuses the reserved ones', () => {
    for (const handle of ['support', 'tilee', 'root', 'postmaster']) {
      expect(checkJob(create({ handle })).ok, handle).toBe(true);
      expect(checkJob(remove({ handle })).ok, handle).toBe(true);
    }
    expect(checkJob(create({ handle: 'signup' })).ok).toBe(false);
    expect(checkJob(remove({ handle: 'signup' })).ok).toBe(false);
  });

  it('refuses any other field, and a missing one', () => {
    const refused = [
      create({ extra: 1 }),
      create({ image: 'evil:latest' }),
      create({ memory: '100g' }),
      create({ args: ['--privileged'] }),
      remove({ token: TOKEN }),
      { id: ID, type: 'create', handle: 'ann' },
      { id: ID, type: 'remove' },
      { id: ID, handle: 'ann', token: TOKEN },
      JSON.parse(`{"id":"${ID}","type":"remove","handle":"ann","__proto__":{"x":1}}`),
      JSON.parse(`{"id":"${ID}","type":"remove","handle":"ann","constructor":"x"}`),
    ];
    for (const job of refused) {
      const r = checkJob(job);
      expect(r.ok, JSON.stringify(job)).toBe(false);
      expect(r).toMatchObject({ id: ID });
    }
  });

  it('refuses a handle that does not match the handle pattern, of any type', () => {
    const bad: unknown[] = ['-ann', '--privileged', 'a/b', '../x', 'a.b', '.x', 'a b', ' ann', 'ann ', 'a\nb', 'ann\n', '\nann', 'Ann', 'ANN', 'äbc', 'a\u0000b', '_ann', 'x'.repeat(41), '', 'a\tb', 'a;b', 'a$(x)', 12345, null, true, ['ann'], { h: 'ann' }];
    for (const handle of bad) {
      const r = checkJob(create({ handle }));
      expect(r.ok, JSON.stringify(handle)).toBe(false);
    }
  });

  it('refuses the reserved handles, local included, and every handle shorter than 3', () => {
    for (const handle of [...RESERVED_HANDLES.filter((h) => /^[a-z0-9][a-z0-9_-]*$/.test(h)), 'ab', 'a', '00']) {
      const r = checkJob(remove({ handle }));
      expect(r.ok, handle).toBe(false);
    }
    expect(RESERVED_HANDLES).toEqual(expect.arrayContaining(['local', 'welcome', 'forgot', 'api', 'admin', 'invite']));
  });

  it('refuses a token that is not bw_ and 43 url-safe characters', () => {
    const bad: unknown[] = [`bp_${TOKEN.slice(3)}`, `br_${TOKEN.slice(3)}`, TOKEN.slice(0, -1), `${TOKEN}x`, `${TOKEN}\n`, ` ${TOKEN}`, `bw_${'x'.repeat(42)}+`, `bw_${'x'.repeat(42)}=`, `bw_${'x'.repeat(42)}/`, 'BW_' + 'x'.repeat(43), '', null, 42, [TOKEN], { t: TOKEN }];
    for (const token of bad) expect(checkJob(create({ token })).ok, JSON.stringify(token)).toBe(false);
  });

  it('refuses an id that is not pj_ and 22, and then cannot name it', () => {
    for (const id of ['pj_short', `pj_${'a'.repeat(23)}`, `px_${'a'.repeat(22)}`, `pj_${'a'.repeat(21)}/`, `pj_${'a'.repeat(21)}.`, `pj_${'a'.repeat(22)}\n`, '../../admin', 7, null, undefined]) {
      expect(checkJob(create({ id }))).toMatchObject({ ok: false, id: null });
    }
  });

  it('refuses every other type, start and stop included, and what is not an object', () => {
    for (const type of ['start', 'stop', 'Create', 'delete', 'recreate', '', null, 1]) expect(checkJob(remove({ type })).ok, String(type)).toBe(false);
    for (const value of [null, 1, 'x', [], [create()], true]) expect(checkJob(value)).toEqual({ ok: false, id: null, reason: 'the job is not an object' });
  });

  it('never repeats a value of the job in the reason', () => {
    const evil = `${TOKEN}-and-more`;
    for (const job of [create({ token: evil }), create({ handle: evil }), create({ type: evil }), create({ [evil]: 1 })]) {
      const r = checkJob(job);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).not.toContain('x'.repeat(10));
    }
  });
});

describe('the token never leaves in text', () => {
  it('redact() takes out what looks like a token of the system', () => {
    expect(redact(`a ${TOKEN} b bp_${'y'.repeat(43)} br_${'z'.repeat(30)}`)).toBe('a [token] b [token] [token]');
    expect(redact('board.provisioned=main board-ws-ann-db')).toBe('board.provisioned=main board-ws-ann-db');
  });

  it('a log line never holds one, whatever field it is in', () => {
    expect(formatLine('info', 'x', { message: `token ${TOKEN}`, other: TOKEN })).not.toContain(TOKEN.slice(3));
  });
});

describe('the scripts\' command lines and environment', () => {
  it('a create is exactly add-workspace\'s command line for the provisioner, and the handle is the only part from the job', () => {
    expect(createArgs('/opt/board/scripts', 'ann', 'main')).toEqual(['/opt/board/scripts/add-workspace', 'ann', '--token-stdin', '--managed', 'main', '--no-mark', '--no-wait', '--progress']);
    expect(removeArgs('/opt/board/scripts', 'ann')).toEqual(['/opt/board/scripts/remove-workspace', 'ann', '--no-revoke']);
    for (const handle of ['-x', '--recreate', 'a b', 'a/b', 'A']) {
      expect(() => createArgs('/s', handle, 'main')).toThrow();
      expect(() => removeArgs('/s', handle)).toThrow();
    }
  });

  it('the word of scripts/start-provisioner goes to the script as BOARD_WS_ROUTES_CHECKED, and only when there is one', () => {
    const base = { PATH: '/usr/local/bin:/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock', DOCKER_CONFIG: '/opt/board-provisioner/docker-config' };
    expect(scriptEnvironment({ settings: loadSettings({ PROVISION_ROUTES_CHECKED: '10.84.0.0/16' }), base, bash: '/bin/bash' })).toMatchObject({ BOARD_WS_SUBNETS: '10.84.0.0/16', BOARD_WS_ROUTES_CHECKED: '10.84.0.0/16' });
    expect(scriptEnvironment({ settings: loadSettings({ PROVISION_ROUTES_CHECKED: 'left-out' }), base, bash: '/bin/bash' })).toMatchObject({ BOARD_WS_ROUTES_CHECKED: 'left-out' });
    expect(scriptEnvironment({ settings: loadSettings({}), base, bash: '/bin/bash' })).not.toHaveProperty('BOARD_WS_ROUTES_CHECKED');
  });

  it('the environment is built from scratch: nothing of the provisioner\'s own, the limits of its settings', () => {
    process.env.SOMETHING_SECRET = 'x';
    try {
      const settings = loadSettings({ PROVISION_MEMORY: '1g' });
      const env = scriptEnvironment({ settings, base: { PATH: '/usr/local/bin:/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock', DOCKER_CONFIG: '/opt/board-provisioner/docker-config' }, bash: '/bin/bash' });
      expect(env).toEqual({
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: '/tmp',
        TMPDIR: '/tmp',
        LANG: 'C.UTF-8',
        DOCKER_HOST: 'unix:///var/run/docker.sock',
        DOCKER_CONFIG: '/opt/board-provisioner/docker-config',
        BOARD_HUB_CONTAINER: 'board-hub',
        BOARD_WORKSPACE_IMAGE: 'board-workspace:latest',
        BOARD_WS_MEMORY: '1g',
        BOARD_WS_CPUS: '2',
        BOARD_WS_PIDS: '1024',
        BOARD_WS_ALLOWANCE: '8g',
        BOARD_WS_SUBNETS: '10.84.0.0/16',
        BOARD_WS_SUBNET_SIZE: '28',
      });
    } finally {
      delete process.env.SOMETHING_SECRET;
    }
  });
});

describe('the settings', () => {
  it('have their defaults', () => {
    const s = loadSettings({});
    expect(s).toMatchObject({
      socket: '/run/board-provision/hub.sock',
      tokenFile: '/run/secrets/provisioner-token',
      machine: 'main',
      image: 'board-workspace:latest',
      memory: '1536m',
      memoryBytes: 1536 * 1024 ** 2,
      cpus: '2',
      pids: '1024',
      allowance: '8g',
      maxWorkspaces: 8,
      memoryBudget: '12g',
      memoryBudgetBytes: 12 * 1024 ** 3,
      createsPerDay: 10,
      removesPerDay: 2,
      graceDays: 7,
      hubContainer: 'board-hub',
      subnets: '10.84.0.0/16',
      subnetSize: '28',
      stateDir: '/var/lib/board-provisioner',
    });
    expect(Object.keys(DEFAULTS)).toContain('PROVISION_GRACE_DAYS');
  });

  it('refuse what could become an option or is not a value of its kind', () => {
    const bad: Record<string, string>[] = [
      { PROVISION_IMAGE: '--privileged' },
      { PROVISION_IMAGE: 'x y' },
      { PROVISION_RUNTIME: '--privileged' },
      { PROVISION_RUNTIME: 'runsc;id' },
      { PROVISION_RUNTIME: 'run sc' },
      { PROVISION_MEMORY: '1.5g' },
      { PROVISION_MEMORY: '1g --privileged' },
      { PROVISION_MEMORY: '1m' },
      { PROVISION_CPUS: '-1' },
      { PROVISION_CPUS: '0' },
      { PROVISION_PIDS: '10' },
      { PROVISION_ALLOWANCE: 'lots' },
      { PROVISION_MAX_WORKSPACES: '-1' },
      { PROVISION_MAX_WORKSPACES: '1e3' },
      { PROVISION_MEMORY_BUDGET: '' + 'x' },
      { PROVISION_CREATES_PER_DAY: '1.5' },
      { PROVISION_GRACE_DAYS: '-1' },
      { PROVISION_GRACE_DAYS: '9999' },
      { PROVISION_MACHINE: 'Main' },
      { PROVISION_MACHINE: '-x' },
      { PROVISION_SOCKET: 'relative/hub.sock' },
      { PROVISION_HUB_CONTAINER: '--net=host' },
      // As scripts/subnets.sh takes them.
      { PROVISION_SUBNETS: '10.84.1.0/16' },
      { PROVISION_SUBNETS: '10.84.0.0' },
      { PROVISION_SUBNETS: '010.84.0.0/16' },
      { PROVISION_SUBNETS: '10.84.0.0/16 --x' },
      { PROVISION_SUBNET_SIZE: '30' },
      { PROVISION_SUBNET_SIZE: '15' },
      { PROVISION_SUBNET_SIZE: '/28' },
      { PROVISION_SUBNETS: '10.84.0.0/24', PROVISION_SUBNET_SIZE: '20' },
      // Only scripts/start-provisioner's word, for this start's range.
      { PROVISION_ROUTES_CHECKED: 'yes' },
      { PROVISION_ROUTES_CHECKED: '10.90.0.0/16' },
      { PROVISION_ROUTES_CHECKED: '10.84.0.0/16 --x' },
    ];
    for (const env of bad) expect(() => loadSettings(env), JSON.stringify(env)).toThrow();
    expect(loadSettings({ PROVISION_GRACE_DAYS: '0.0001', PROVISION_CPUS: '1.5', PROVISION_CREATES_PER_DAY: '0' })).toMatchObject({ graceDays: 0.0001, cpus: '1.5', createsPerDay: 0 });
    expect(loadSettings({ PROVISION_SUBNETS: '192.168.240.0/20', PROVISION_SUBNET_SIZE: '29' })).toMatchObject({ subnets: '192.168.240.0/20', subnetSize: '29' });
    expect(loadSettings({})).toMatchObject({ routesChecked: '' });
    expect(loadSettings({ PROVISION_ROUTES_CHECKED: '10.84.0.0/16' })).toMatchObject({ routesChecked: '10.84.0.0/16' });
    expect(loadSettings({ PROVISION_SUBNETS: '10.90.0.0/16', PROVISION_ROUTES_CHECKED: '10.90.0.0/16' })).toMatchObject({ routesChecked: '10.90.0.0/16' });
    expect(loadSettings({ PROVISION_ROUTES_CHECKED: 'left-out' })).toMatchObject({ routesChecked: 'left-out' });
  });

  it('PROVISION_RUNTIME takes only the provisioner\'s list of runtimes, the same as scripts/start-provisioner\'s; runc, Docker\'s default, is the same as nothing set', () => {
    expect(RUNTIMES).toEqual(['runc']);
    const script = fs.readFileSync(path.join(SCRIPTS, 'start-provisioner'), 'utf8');
    expect(script).toContain(`PROVISION_RUNTIMES=(${RUNTIMES.join(' ')})\n`);
    // Not any name Docker knows: gVisor's runsc is not on the list, since under it no workspace
    // starts.
    for (const value of ['runsc', 'runsc-kvm', 'kata-runtime', 'io.containerd.runc.v2', 'nvidia', 'sysbox-runc', 'my-wrapper', 'RUNC', ' runc', 'runc ', '--privileged', 'runc --privileged', 'runc\n--privileged', '$(id)']) {
      expect(() => loadSettings({ PROVISION_RUNTIME: value }), JSON.stringify(value)).toThrow(/PROVISION_RUNTIME must be one of the runtimes the provisioner takes \(runc\)/);
    }
    const env = (settings: ReturnType<typeof loadSettings>) => scriptEnvironment({ settings, base: { PATH: '/usr/local/bin:/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock', DOCKER_CONFIG: '/opt/board-provisioner/docker-config' }, bash: '/bin/bash' });
    // The provisioner names no runtime for
    // Docker's default, so that runc and nothing set are the same, and a workspace an administrator
    // moved to another runtime by hand keeps it on the provisioner's create (add-workspace's own keeping).
    expect(loadSettings({ PROVISION_RUNTIME: 'runc' })).toMatchObject({ runtime: 'runc' });
    expect(loadSettings({})).toMatchObject({ runtime: '' });
    for (const settings of [loadSettings({ PROVISION_RUNTIME: 'runc' }), loadSettings({})]) {
      expect(namedRuntime(settings)).toBe('');
      expect(env(settings)).not.toHaveProperty('BOARD_WS_RUNTIME');
    }
    expect(DEFAULT_RUNTIME).toBe('runc');
    // A runtime of the list other than Docker's default (none today) would be named.
    expect(namedRuntime({ runtime: 'other' })).toBe('other');
    // .env.example and the README name it.
    expect(fs.readFileSync(path.join(SCRIPTS, '..', '.env.example'), 'utf8')).toMatch(/^#PROVISION_RUNTIME=runc$/m);
    expect(fs.readFileSync(path.join(SCRIPTS, '..', 'docker', 'README.md'), 'utf8')).toContain('| `PROVISION_RUNTIME` |');
  });

  it('read sizes as Docker and scripts/lib.sh do', () => {
    expect(parseSize('1536m')).toBe(1536 * 1024 ** 2);
    expect(parseSize('12g')).toBe(12 * 1024 ** 3);
    expect(parseSize('12G')).toBe(12 * 1024 ** 3);
    expect(parseSize('100')).toBe(100);
    expect(parseSize('1t')).toBeNull();
    expect(parseSize('1t', true)).toBe(1024 ** 4);
    expect(parseSize('1.5g')).toBeNull();
    expect(parseSize('')).toBeNull();
  });
});

describe('the stream is data from another program', () => {
  const events = (p: SseParser, text: string) => p.push(text);

  it('reads job events, in pieces and with any line end', () => {
    const p = new SseParser();
    expect(events(p, 'event: job\r\ndata: {"a"')).toEqual([]);
    expect(events(p, ':1}\r\n\r\n: keep-alive\n\nevent: job\rdata: 2\r\r')).toEqual([
      { kind: 'event', event: { event: 'job', data: '{"a":1}' } },
      { kind: 'comment' },
    ]);
    // A lone \r at the end may be half of \r\n: the event ends with what follows.
    expect(events(p, '\n')).toEqual([{ kind: 'event', event: { event: 'job', data: '2' } }]);
  });

  it('throws an over-long line away up to its end and drops its event, and goes on after it', () => {
    const p = new SseParser({ maxLine: 100, maxData: 50 });
    const out = [...events(p, `event: job\ndata: ${'x'.repeat(500)}`), ...events(p, `${'y'.repeat(5000)}\n\n`), ...events(p, 'event: job\ndata: ok\n\n')];
    expect(out).toEqual([{ kind: 'dropped', reason: 'a line longer than the bound' }, { kind: 'event', event: { event: 'job', data: 'ok' } }]);
  });

  it('drops an event with more data than the bound, spread over many lines', () => {
    const p = new SseParser({ maxLine: 100, maxData: 50 });
    const out = events(p, `event: job\n${'data: 0123456789\n'.repeat(10)}\nevent: job\ndata: ok\n\n`);
    expect(out).toEqual([{ kind: 'dropped', reason: 'an event with more data than the bound' }, { kind: 'event', event: { event: 'job', data: 'ok' } }]);
  });

  it('keeps its buffer bounded whatever comes without a line end', () => {
    const p = new SseParser({ maxLine: 1000, maxData: 500 });
    for (let i = 0; i < 200; i++) events(p, 'z'.repeat(10_000));
    expect((p as unknown as { buffer: string }).buffer.length).toBeLessThanOrEqual(10_000);
    expect(events(p, '\n\nevent: job\ndata: fine\n\n')).toEqual([{ kind: 'dropped', reason: 'a line longer than the bound' }, { kind: 'event', event: { event: 'job', data: 'fine' } }]);
  });

  it('reconnects with backoff from 1 to 30 seconds', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 40].map((a) => backoffDelay(a, 1000, 30_000))).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });
});

describe('the state file', () => {
  it('is written atomically and read back as it was', () => {
    const dir = tmpDir();
    const store = new StateStore(dir);
    expect(store.load()).toEqual(emptyState());
    const state = emptyState();
    state.paused = true;
    state.window.push({ id: ID, type: 'create', handle: 'ann', at: 5, runs: 1 });
    state.ran.push({ id: ID, type: 'create', handle: 'ann', at: 5 });
    state.held.push({ id: ID, type: 'create', handle: 'ann', since: 1, reason: 'window' });
    state.deletions.push({ handle: 'ann', volumes: [{ name: 'board-ws-ann-repo', createdAt: 't', label: 'board.provisioned', value: 'main' }], removedAt: 1, deleteAt: 2, job: ID });
    state.adopted.push({ handle: 'thea', container: 'a'.repeat(64) });
    state.taken.push({ at: 3, kind: 'removal', handle: 'ann', job: ID, names: ['container board-ws-ann', 'network board-ws-ann'] });
    store.save(state);
    expect(store.load()).toEqual(state);
    expect(fs.readdirSync(dir)).toEqual(['state.json']);
    expect(fs.statSync(path.join(dir, 'state.json')).mode & 0o777).toBe(0o600);
  });

  it('never holds a token, and refuses a file it did not write rather than forgetting the day\'s counts', () => {
    expect(() => parseState('{')).toThrow(StateError);
    // A state of another version, or of none, is refused, saying which.
    expect(() => parseState('{"version":4}')).toThrow('it is a state of version 4, and this provisioner reads version 5 alone');
    expect(() => parseState('{"version":1}')).toThrow('it is a state of version 1');
    expect(() => parseState('{"paused":false}')).toThrow('it names no version');
    expect(() => parseState('[5]')).toThrow('it is not a state of this program');
    const s = emptyState() as unknown as Record<string, unknown>;
    expect(() => parseState(JSON.stringify({ ...s, held: [{ id: ID, type: 'create', handle: 'ann', since: 1, reason: 'window', token: TOKEN }] }))).not.toThrow();
    // A held entry is read without anything beyond its fields: a token in the file would not come back.
    expect(JSON.stringify(parseState(JSON.stringify({ ...s, held: [{ id: ID, type: 'create', handle: 'ann', since: 1, reason: 'window', token: TOKEN }] })))).not.toContain(TOKEN);
    expect(() => parseState(JSON.stringify({ ...s, adopted: ['../x'] }))).toThrow(StateError);
    // An adoption names its container by a whole id.
    expect(() => parseState(JSON.stringify({ ...s, adopted: [{ handle: 'thea', container: 'abc' }] }))).toThrow(StateError);
    expect(() => parseState(JSON.stringify({ ...s, adopted: ['thea'] }))).toThrow(StateError);
    expect(() => parseState(JSON.stringify({ ...s, held: [{ id: 'x', type: 'create', handle: 'ann', since: 1, reason: 'window' }] }))).toThrow(StateError);
    // A start's or a stop's outcome has the time it ended; a create's has none.
    const ended = (type: string, at?: number) => ({ ...s, accepted: [{ id: ID, type, handle: 'ann', since: 1, outcome: { ok: true, code: null, message: 'done', image: 'img', ...(at === undefined ? {} : { at }) } }] });
    expect(parseState(JSON.stringify(ended('start', 2))).accepted[0]!.outcome!.at).toBe(2);
    expect(() => parseState(JSON.stringify(ended('create')))).not.toThrow();
    for (const type of ['start', 'stop']) expect(() => parseState(JSON.stringify(ended(type))), type).toThrow('an entry of accepted is not as this program writes it');
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'state.json'), 'garbage');
    expect(() => new StateStore(dir).load()).toThrow(/Move it away/);
  });
});

describe('the state file and the token file are written so that a crash leaves one whole', () => {
  afterEach(() => vi.restoreAllMocks());

  it('syncs the file before the rename and the folder after it', () => {
    const dir = tmpDir();
    const opened: Array<{ what: string; fd: number }> = [];
    const order: string[] = [];
    const open = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      const fd = (open as (...a: unknown[]) => number)(p, ...rest);
      opened.push({ what: String(p) === dir ? 'folder' : 'file', fd });
      return fd;
    }) as typeof fs.openSync);
    const sync = fs.fsyncSync;
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd: number) => {
      // The newest open of that number: numbers are used again once closed.
      order.push(`sync ${[...opened].reverse().find((o) => o.fd === fd)?.what}`);
      sync(fd);
    });
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((a: fs.PathLike, b: fs.PathLike) => {
      order.push('rename');
      rename(a, b);
    });
    new StateStore(dir).save(emptyState());
    expect(order).toEqual(['sync file', 'rename', 'sync folder']);
    order.length = 0;
    writeFileAtomically(path.join(dir, 'provisioner-token'), 'x\n', { mode: 0o400, tmpName: '.provisioner-token.abc', exclusive: true });
    expect(order).toEqual(['sync file', 'rename', 'sync folder']);
    expect(fs.statSync(path.join(dir, 'provisioner-token')).mode & 0o777).toBe(0o400);
    expect(fs.readdirSync(dir).sort()).toEqual(['provisioner-token', 'state.json']);
  });

  it('keeps the last 200 of the record of what was taken away', () => {
    const state = emptyState();
    for (let i = 0; i < 250; i++) state.taken.push({ at: i, kind: 'deletion', handle: 'ann', job: ID, names: ['board-ws-ann-repo'] });
    prune(state, 1000);
    expect(state.taken).toHaveLength(TAKEN_KEPT);
    expect(state.taken[0]!.at).toBe(50);
  });
});

describe('the lines a hub can cause', () => {
  it('are at most 60 a minute in all; then, once the minute is over, one line says how many more there were', () => {
    const log = new LogLines();
    const clock = { now: 0 };
    const limited = new LimitedLog(log, () => clock.now);
    for (let i = 0; i < 100; i++) limited.warn('job.invalid', { reason: `r${i}` });
    expect(log.lines).toHaveLength(60);
    clock.now = 59_999;
    limited.roll();
    expect(log.has('log.limited')).toEqual([]);
    clock.now = 60_000;
    limited.info('job.received', { id: ID });
    expect(log.has('log.limited')).toEqual([expect.stringContaining('dropped=40')]);
    expect(log.lines.at(-1)).toContain('job.received');
    clock.now = 200_000;
    limited.roll();
    expect(log.has('log.limited')).toHaveLength(1);
  });
});

describe('the window of 24 hours', () => {
  const now = 10 * DAY_MS;
  const entries = (times: number[], type: 'create' | 'remove' = 'create'): WindowEntry[] => times.map((at, i) => ({ id: `pj_${String(i).padStart(22, '0')}`, type, handle: 'ann', at, runs: 1 }));

  it('has room below the limit, counting only the last 24 hours and the type', () => {
    expect(windowHasRoom(entries([now - 1, now - 2]), 'create', 3, now)).toBe(true);
    expect(windowHasRoom(entries([now - 1, now - 2, now - 3]), 'create', 3, now)).toBe(false);
    expect(windowHasRoom(entries([now - DAY_MS - 1, now - 2, now - 3]), 'create', 3, now)).toBe(true);
    expect(windowHasRoom(entries([now - 1, now - 2, now - 3], 'remove'), 'create', 3, now)).toBe(true);
    expect(windowHasRoom([], 'create', 0, now)).toBe(false);
  });

  it('opens when the oldest that matters is a day old', () => {
    expect(windowOpensAt(entries([now - 5000, now - 1000]), 'remove', 2, now)).toBe(now);
    expect(windowOpensAt(entries([now - 5000, now - 1000], 'remove'), 'remove', 2, now)).toBe(now - 5000 + DAY_MS);
    expect(windowOpensAt(entries([now - 5000, now - 3000, now - 1000], 'remove'), 'remove', 2, now)).toBe(now - 3000 + DAY_MS);
    expect(windowOpensAt([], 'remove', 0, now)).toBeNull();
  });
});

describe('the commands\' words', () => {
  it('take exactly the arguments each needs, checked as strictly as a job', () => {
    expect(parseCommand(['status'])).toEqual({ command: 'status', arg: null });
    expect(parseCommand(['adopt', 'thea'])).toEqual({ command: 'adopt', arg: 'thea' });
    expect(parseCommand(['release', ID])).toEqual({ command: 'release', arg: ID });
    for (const words of [[], ['status', 'x'], ['adopt'], ['adopt', '../x'], ['adopt', 'a', 'b'], ['release', 'ann'], ['cancel', '--all'], ['rm', 'x'], ['keep', '-x']]) {
      expect(typeof parseCommand(words), words.join(' ')).toBe('string');
    }
    expect(readRequest(JSON.stringify({ command: 'adopt', arg: 'thea' }))).toEqual({ command: 'adopt', arg: 'thea' });
    expect(readRequest(JSON.stringify({ command: 'adopt', arg: 'thea', more: 1 }))).toBeNull();
    expect(readRequest(JSON.stringify({ command: 'adopt', arg: ['thea'] }))).toBeNull();
    expect(readRequest('nonsense')).toBeNull();
  });
});
