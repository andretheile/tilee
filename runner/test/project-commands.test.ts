// A project's commands for an assistant run, the runner's side, on one machine: the script on the
// run's search path asks the runner through its socket, and the runner runs the command through
// the command helper (runner/exec/board-command, as the slot's fenced user projcmd<n> in a
// container; here a stand-in that speaks its protocol, test/fixtures/stand-in-command.py). The
// project's own helper is a stand-in too (the real one runs as nothing but a project's user); the
// container test shows the users and the real helpers.

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BoardSocket, type Placement, type RunPlace } from '../src/board-socket.ts';
import { plainSpawn } from '../src/exec.ts';
import type { HubClient } from '../src/hub.ts';
import { ProjectManager, RunnerProjects, type ProjectRecord } from '../src/projects.ts';
import { RUNNER_DIR, cleanupTmp, memoryLogger, tmpDir } from './helpers.ts';

const STAND_IN_COMMAND = path.join(RUNNER_DIR, 'test', 'fixtures', 'stand-in-command.py');
const COMMIT = 'a'.repeat(40);
const PYTHON = execFileSync('python3', ['-I', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();

/** The project's own helper, standing in: the slot holds the record's commit and a Python environment. */
const STAND_IN_PROJECT = [
  'import json, sys',
  'op = sys.argv[-1]',
  'sys.stdin.read()',
  `print(json.dumps({"ok": True, "commit": "${COMMIT}", "lock": None, "env": "python"} if op == "state" else {"ok": True, "left": 0}))`,
].join('\n');

/** The project's programs in its environment's bin. */
const PROGRAMS: Record<string, string> = {
  // With arguments it says what it was started with, on both outputs, and ends with 7.
  'coach-stats': [
    'import json, os, sys',
    'names = ["PROJECT_NAME", "PROJECT_SCHEMA", "PROJECT_ENV", "PGOPTIONS", "PGHOST", "BOARD_TIME_ZONE", "BOARD_SOCKET", "BOARD_TOKEN", "HTTPS_PROXY", "PATH"]',
    'print(json.dumps({"args": sys.argv[1:], "env": {n: os.environ.get(n) for n in names}}))',
    'print("to stderr", file=sys.stderr)',
    'sys.exit(7 if sys.argv[1:] else 0)',
  ].join('\n'),
  // Writes when it starts and ends into the file it is given: calls of one slot never overlap.
  'coach-slow': 'import sys, time\nopen(sys.argv[1], "a").write("start\\n")\ntime.sleep(0.4)\nopen(sys.argv[1], "a").write("end\\n")',
  'coach-loud': 'import sys\nsys.stdout.write("x" * (300 * 1024))',
};

interface World {
  manager: ProjectManager;
  projects: RunnerProjects;
  slots: string;
  commands: string;
  /** What the stand-in of the command helper was asked, in order. */
  requests: () => Array<Record<string, unknown>>;
  /** The programs the runner had the command user's service start. */
  started: string[];
}

const managers: ProjectManager[] = [];
const sockets: BoardSocket[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) await s.stop();
  for (const s of servers.splice(0)) await new Promise<void>((resolve) => s.close(() => resolve()));
  for (const m of managers.splice(0)) await m.stop();
  cleanupTmp();
});

async function world(opts: { commandUser?: boolean } = {}): Promise<World> {
  const root = tmpDir('commands-');
  const slots = path.join(root, 'slots');
  for (let n = 1; n <= 4; n++) fs.mkdirSync(path.join(slots, `project${n}`), { recursive: true });
  const bin = path.join(slots, 'project1', 'env', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(slots, 'project1', 'repo', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(slots, 'project1', 'env', 'pyvenv.cfg'), 'home = /usr/bin\n');
  fs.symlinkSync(PYTHON, path.join(bin, 'python'));
  for (const [name, text] of Object.entries(PROGRAMS)) fs.writeFileSync(path.join(bin, name), `${text}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(slots, 'project1', 'repo', 'bin', 'coach-node.js'), 'console.log("node")\n', { mode: 0o755 });
  const helper = path.join(root, 'stand-in-project.py');
  fs.writeFileSync(helper, `${STAND_IN_PROJECT}\n`);
  // The slot as the runner left it: a Python environment with its commands, and a Node command of
  // an older runner's, which the command helper cannot run.
  const stateFile = path.join(root, 'state', 'projects-slots.json');
  fs.mkdirSync(path.dirname(stateFile));
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    slots: {
      coach: {
        slot: 1,
        env: 'python',
        commands: [...Object.keys(PROGRAMS).map((name) => ({ name, path: `env/bin/${name}` })), { name: 'coach-node', path: 'repo/bin/coach-node.js' }],
      },
    },
  }));
  const commands = path.join(root, 'commands');
  const requestFile = path.join(root, 'requests.jsonl');
  const started: string[] = [];
  const record: ProjectRecord[] = [{ source: 'repository', name: 'coach', url: 'https://githost.test/alice/coach', commit: COMMIT, hosts: [], fetchSecret: null, purpose: 'coach' }];
  const log = memoryLogger();
  const manager = new ProjectManager({
    log,
    slotDir: (slot) => path.join(slots, `project${slot}`),
    commandsDir: (slot) => path.join(commands, `project${slot}`),
    commandSpawner: (slot) =>
      opts.commandUser === false
        ? null
        : (command, _args, spawnOpts) => {
            started.push(command);
            return plainSpawn('python3', ['-I', STAND_IN_COMMAND, path.join(slots, `project${slot}`), requestFile], spawnOpts);
          },
    spawner: () => plainSpawn,
    endAll: async () => 0,
    execUser: () => null,
    helper,
    python: 'python3',
    baseEnv: { PATH: process.env.PATH, PGHOST: '/run/board/db', PGDATABASE: 'board', BOARD_TOKEN: 'never', HTTPS_PROXY: 'http://never' },
    stateFile,
    hub: { record: async () => ({ projects: record }), request: async () => ({}), done: async () => ({}) },
    getSecret: () => null,
    hasSecret: () => false,
    declaredSecrets: async () => new Set(),
    createSchema: async () => {},
    writeRecordFile: async () => {},
    overAllowance: () => null,
    account: () => ({ timeZone: 'Europe/Berlin', language: 'de' }),
    ports: [0, 0, 0, 0],
    imageHas: () => false,
  });
  await manager.start();
  managers.push(manager);
  await manager.sync();
  const projects = new RunnerProjects({ projects: manager, refused: null, outDir: () => null, spawner: () => plainSpawn, scriptEnv: {}, log, builderPrompt: () => '' });
  const requests = () => (fs.existsSync(requestFile) ? fs.readFileSync(requestFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : []);
  return { manager, projects, slots, commands, requests, started };
}

const run = (mode: RunPlace['mode']): RunPlace => ({ run: `r-${mode}`, mode, agent: 'claude', pids: [process.pid], token: 'tok' });

/** The runner's socket, placing every caller as `placed()` says, with the runner's answers for projects. */
async function socketOf(w: World, placed: () => Placement): Promise<BoardSocket> {
  const socket = new BoardSocket({
    listen: null,
    inner: null,
    decide: placed,
    hub: {} as HubClient,
    workspaceToken: 'wtok',
    projectAction: (r, method, pathname, body) => w.projects.action(r, method, pathname, body),
    log: memoryLogger(),
  });
  await socket.start();
  sockets.push(socket);
  return socket;
}

/** A script on the search path, run as the run's commands run it (never in this process's loop). */
function runScript(file: string, args: string[], socket: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env: { PATH: process.env.PATH, BOARD_SOCKET: socket }, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, stderr });
    });
  });
}

function post(socket: string, route: string, body: unknown): Promise<{ status: number; body: Record<string, any> }> {
  return new Promise((resolve, reject) => {
    const text = JSON.stringify(body);
    const req = http.request({ socketPath: socket, path: route, method: 'POST', agent: false, headers: { 'content-type': 'application/json' } }, (res) => {
      let data = '';
      res.setEncoding('utf8').on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data || '{}') as Record<string, any> }));
    });
    req.on('error', reject);
    req.end(text);
  });
}

describe('a project\'s command for an assistant run', () => {
  it('runs as the slot\'s command user through the command helper: the arguments as a list, exactly the runner\'s environment, at most 60 seconds; the script on the path prints what it printed and exits as it did', async () => {
    const w = await world();
    // On the path: the runner's folder of the project's commands, a script per program of its
    // Python environment, none for the Node command an older runner had kept.
    expect(w.manager.assistantPathDirs()).toEqual([path.join(w.commands, 'project1')]);
    expect(fs.readdirSync(path.join(w.commands, 'project1')).sort()).toEqual(['coach-loud', 'coach-slow', 'coach-stats']);
    const script = path.join(w.commands, 'project1', 'coach-stats');
    expect(fs.statSync(script).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(script, 'utf8')).not.toContain(w.slots);
    const socket = await socketOf(w, () => ({ kind: 'run', run: run('assistant') }));
    const args = ['a b', "it's", 'say "hi"', 'one\ntwo', '$HOME', '*', '', '--json'];
    const ran = await runScript(script, args, socket.path);
    expect(ran.code, ran.stderr).toBe(7);
    expect(ran.stderr).toBe('to stderr\n');
    const seen = JSON.parse(ran.stdout) as { args: string[]; env: Record<string, string | null> };
    expect(seen.args).toEqual(args);
    const slot = path.join(w.slots, 'project1');
    // Nothing of the run's environment (its socket) or the runner's (a token, the proxy) reaches it.
    expect(seen.env).toEqual({
      PROJECT_NAME: 'coach',
      PROJECT_SCHEMA: 'coach',
      PROJECT_ENV: path.join(slot, 'env'),
      PGOPTIONS: '-c search_path=coach -c default_transaction_read_only=on',
      PGHOST: '/run/board/db',
      BOARD_TIME_ZONE: 'Europe/Berlin',
      BOARD_SOCKET: null,
      BOARD_TOKEN: null,
      HTTPS_PROXY: null,
      PATH: [path.join(slot, 'env', 'bin'), path.join(slot, 'repo', 'node_modules', '.bin'), path.join(slot, 'repo', 'bin'), '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
    });
    // The helper by its full path, asked for the program by its name, the arguments as given, its longest time.
    expect(w.started).toEqual(['/opt/board/runner/exec/board-command']);
    const [request] = w.requests();
    expect(Object.keys(request!).sort()).toEqual(['args', 'env', 'program', 'timeout_s']);
    expect(request).toMatchObject({ program: 'coach-stats', args, timeout_s: 60 });
    expect(Object.keys(request!.env as object).sort()).toEqual(['BOARD_TIME_ZONE', 'LANG', 'PATH', 'PGDATABASE', 'PGHOST', 'PGOPTIONS', 'PROJECT_DIR', 'PROJECT_ENV', 'PROJECT_NAME', 'PROJECT_SCHEMA', 'PYTHONPATH']);
    // Without arguments: exit 0.
    expect(await runScript(script, [], socket.path)).toMatchObject({ code: 0, stderr: 'to stderr\n' });
    expect(w.requests()[1]).toMatchObject({ args: [] });
  });

  it('only an assistant\'s or routine\'s run may ask; a builder run, a script and a caller the runner cannot place are refused, and nothing runs', async () => {
    const w = await world();
    let placed: Placement = { kind: 'run', run: run('builder') };
    const socket = await socketOf(w, () => placed);
    const route = '/runner/projects/coach/run/coach-stats';
    const builder = await post(socket.path, route, { args: [] });
    expect(builder).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed' } } });
    placed = { kind: 'script', script: { widget: 'coach', kind: 'refresh', pid: process.pid } };
    expect(await post(socket.path, route, { args: [] })).toMatchObject({ status: 403, body: { error: { code: 'not_for_scripts' } } });
    placed = { kind: 'refused', reason: 'this user does not run agents or scripts' };
    expect(await post(socket.path, route, { args: [] })).toMatchObject({ status: 403, body: { error: { code: 'not_placed' } } });
    // The script on the path, from a builder run: the runner's sentence, exit 126.
    placed = { kind: 'run', run: run('builder') };
    const refused = await runScript(path.join(w.commands, 'project1', 'coach-stats'), ['x'], socket.path);
    expect(refused).toMatchObject({ code: 126, stdout: '' });
    expect(refused.stderr).toContain('Only an assistant\'s or routine\'s run runs a project\'s command.');
    // The runner's own answer holds the same, whoever passed it on.
    expect(await w.projects.action(run('builder'), 'POST', route, { args: [] })).toMatchObject({ status: 403 });
    expect(w.requests()).toEqual([]);
    expect(w.started).toEqual([]);
    // A routine's run is an assistant run: it may.
    placed = { kind: 'run', run: run('assistant') };
    expect(await post(socket.path, route, { args: [] })).toMatchObject({ status: 200, body: { exit: 0 } });
  });

  it('refuses a command the project does not declare, a Node command, another program of its environment, a project that is not there and arguments board-command would not take; without a command user nothing runs', async () => {
    const w = await world();
    for (const command of ['python', 'coach-node', 'nope']) {
      expect(await w.manager.runCommand('coach', command, []), command).toEqual({ ok: false, code: 'no_command', error: `${command} is not a command of the project coach` });
    }
    expect(await w.manager.runCommand('other', 'coach-stats', [])).toMatchObject({ ok: false, code: 'not_ready' });
    for (const args of ['a b', { 0: 'x' }, [1], ['a\0b'], ['x'.repeat(1025)], Array.from({ length: 41 }, () => 'x'), Array.from({ length: 17 }, () => 'x'.repeat(1000))]) {
      expect(await w.manager.runCommand('coach', 'coach-stats', args), JSON.stringify(args).slice(0, 60)).toMatchObject({ ok: false, code: 'bad_arguments' });
    }
    // Sixteen arguments of a kilobyte each, 16 KB together, are within its bounds.
    expect(await w.manager.runCommand('coach', 'coach-stats', Array.from({ length: 16 }, () => 'y'.repeat(1024)))).toMatchObject({ ok: true, exit: 7 });
    expect(w.requests()).toHaveLength(1);
    // Through the socket: a command the project does not have is a 404, its script exits 127.
    const socket = await socketOf(w, () => ({ kind: 'run', run: run('assistant') }));
    expect(await post(socket.path, '/runner/projects/coach/run/python', { args: [] })).toMatchObject({ status: 404, body: { error: { code: 'no_command' } } });
    expect(await post(socket.path, '/runner/projects/coach/run/coach-stats', { args: 'x' })).toMatchObject({ status: 409, body: { error: { code: 'bad_arguments' } } });
    const nope = path.join(w.commands, 'nope');
    fs.writeFileSync(nope, fs.readFileSync(path.join(w.commands, 'project1', 'coach-stats'), 'utf8').replace('const COMMAND = "coach-stats";', 'const COMMAND = "nope";'), { mode: 0o755 });
    expect(await runScript(nope, [], socket.path)).toMatchObject({ code: 127, stderr: 'nope: nope is not a command of the project coach\n' });
    expect(w.requests()).toHaveLength(1);
    // Without the slot's command user (a runner without users) no command runs, fenced or not.
    const bare = await world({ commandUser: false });
    expect(await bare.manager.runCommand('coach', 'coach-stats', [])).toMatchObject({ ok: false, code: 'no_fence' });
    expect(bare.requests()).toEqual([]);
  });

  it('runs one call of a slot at a time, and says when the output was cut', async () => {
    const w = await world();
    const marks = path.join(tmpDir('marks-'), 'marks');
    const calls = await Promise.all([1, 2, 3].map(() => w.manager.runCommand('coach', 'coach-slow', [marks])));
    for (const c of calls) expect(c).toMatchObject({ ok: true, exit: 0 });
    expect(fs.readFileSync(marks, 'utf8')).toBe('start\nend\n'.repeat(3));
    const socket = await socketOf(w, () => ({ kind: 'run', run: run('assistant') }));
    const loud = await runScript(path.join(w.commands, 'project1', 'coach-loud'), [], socket.path);
    expect(loud.code).toBe(0);
    expect(loud.stdout).toHaveLength(256 * 1024);
    expect(loud.stderr).toBe('coach-loud: its output was longer than 256 KB and is cut there\n');
  });

  it('the script says when the command ran out of its time or was ended by a signal, and when the runner cannot be reached', async () => {
    const w = await world();
    const script = path.join(w.commands, 'project1', 'coach-stats');
    // A stand-in of the runner's socket that answers as the runner does after such a call.
    let answer: Record<string, unknown> = {};
    const dir = tmpDir('sock-');
    const where = path.join(dir, 'board.sock');
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(answer));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(where, resolve));
    answer = { exit: null, signal: 'SIGKILL', timedOut: true, stdout: 'partly\n', cut: false, stderr: '', limit: 60 };
    expect(await runScript(script, [], where)).toEqual({ code: 124, stdout: 'partly\n', stderr: 'coach-stats: stopped after 60 seconds, the longest a project\'s command may run\n' });
    answer = { exit: null, signal: 'SIGTERM', timedOut: false, stdout: '', cut: false, stderr: 'bye\n', limit: 60 };
    expect(await runScript(script, [], where)).toEqual({ code: 143, stdout: '', stderr: 'bye\ncoach-stats: ended by SIGTERM\n' });
    const gone = await runScript(script, [], path.join(dir, 'none.sock'));
    expect(gone.code).toBe(126);
    expect(gone.stderr).toContain('coach-stats: cannot reach the runner at');
  });
});
