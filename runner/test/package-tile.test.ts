// The scaffold for a tile around a package from PyPI (workspace-template/examples/package-tile/): its
// widget.json passes the hub's check and bin/board check, its scripts are Python that compiles, and,
// run against a stand-in for the package's commands and for bin/board, they sign in in steps, import,
// refresh, and mark their set-up steps, while no secret reaches their output, the tile's data or a
// file outside the run's private folder. The stand-in program prints the secrets it gets among its
// noise, so that the scripts are seen not to pass that on.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Problem } from '../../hub/src/shared/types.ts';
import { validateManifest } from '../../hub/src/validate.ts';
import { cleanupTmp, runBoard, TEMPLATE_DIR, tmpDir, write, writeWorkspace } from './helpers.ts';

afterAll(cleanupTmp);

const SCAFFOLD = path.join(TEMPLATE_DIR, 'examples', 'package-tile');
const SCRIPTS = ['refresh.py', 'connect.py', 'job.py'];
const python = spawnSync('python3', ['--version']).status === 0;

const EMAIL = 'someone@example.org';
const PASSWORD = 'made-up-password-4711';
const CODE = '246810';
const TOKEN = 'made-up-session-token-0815';
const NEW_TOKEN = 'made-up-session-token-0816';

describe('the scaffold\'s widget.json', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(SCAFFOLD, 'widget.json'), 'utf8'));

  it('passes the hub\'s check without a problem, steps and all', () => {
    const problems: Problem[] = [];
    const checked = validateManifest(manifest, 'widgets/example-sync/widget.json', problems);
    expect(problems).toEqual([]);
    expect(checked?.setup?.map((s) => s.does)).toEqual(['settings', 'secret:EXAMPLE_EMAIL', 'secret:EXAMPLE_PASSWORD', 'connect', 'job:import']);
    // The import asks how far back, in days; neither its title nor its step's names a span.
    expect(checked?.jobs?.import).toMatchObject({ title: 'Import your history', ask: { type: 'choice', label: 'How far back', default: '730' } });
    expect(checked?.jobs?.import?.ask?.type === 'choice' && checked.jobs.import.ask.choices.map((c) => [c.value, c.label])).toEqual([
      ['365', 'The last year'],
      ['730', 'The last two years'],
      ['1825', 'The last five years'],
    ]);
    expect(checked?.setup?.at(-1)?.title).toBe('Import your history');
    expect(checked?.project).toBe('example_sync');
    expect(manifest).not.toHaveProperty('queries');
  });

  it('passes bin/board check, with nothing but the project that this workspace does not have', async () => {
    const dir = tmpDir('ws-');
    writeWorkspace(dir);
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(dir, 'bin', 'board'));
    write(dir, 'board.json', JSON.stringify({ version: 1, title: 'T', pinned: [{ widget: 'example-sync', x: 0, y: 0, w: 4, h: 3 }, { widget: 'notes', x: 4, y: 0, w: 4, h: 3 }] }));
    fs.cpSync(SCAFFOLD, path.join(dir, 'widgets', 'example-sync'), { recursive: true });
    const r = await runBoard(dir, ['check'], { PGHOST: '', BOARD_SOCKET: '', BOARD_HUB_URL: 'http://127.0.0.1:9' });
    const problems = (r.stdout + r.stderr).split('\n').filter((line) => /^(error|warning)/.test(line));
    expect(problems.filter((line) => !/example_sync/.test(line)), r.stdout + r.stderr).toEqual([]);
  });

  it('bin/board check warns, inside a run, about a script that gives a setting of the project a fixed value of its own, and is silent otherwise', async () => {
    const dir = tmpDir('ws-');
    writeWorkspace(dir);
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(dir, 'bin', 'board'));
    write(dir, 'board.json', JSON.stringify({ version: 1, title: 'T', pinned: [{ widget: 'example-sync', x: 0, y: 0, w: 4, h: 3 }, { widget: 'notes', x: 4, y: 0, w: 4, h: 3 }] }));
    fs.cpSync(SCAFFOLD, path.join(dir, 'widgets', 'example-sync'), { recursive: true });
    // A stand-in of the runner's socket: the declared names of example_sync, or (names: null) an answer without them; the hub away.
    const sock = path.join(tmpDir('sock-'), 'board.sock');
    let names: string[] | null = ['EXAMPLE_TZ', 'EXAMPLE_KINDS'];
    const asked: string[] = [];
    const server = http.createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      req.resume();
      if (req.url === '/runner/projects/example_sync/settings') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ text: 'example_sync declares 2 settings.', ...(names ? { names } : {}) }));
      }
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'hub_unreachable', message: 'away' } }));
    });
    await new Promise<void>((resolve) => server.listen(sock, resolve));
    try {
      const notes = async (env: NodeJS.ProcessEnv) => {
        const r = await runBoard(dir, ['check'], { PGHOST: '', BOARD_SOCKET: sock, ...env });
        return (r.stdout + r.stderr).split('\n').filter((line) => line.includes('a setting of the project'));
      };
      const builder = { BOARD_RUN_MODE: 'builder' };
      // The scaffold as it is sets none of them.
      expect(await notes(builder)).toEqual([]);
      expect(asked).toContain('GET /runner/projects/example_sync/settings');
      write(dir, 'widgets/example-sync/old.py', [
        "EXTRA_ENV = {'EXAMPLE_NO_DOTENV': '1', 'EXAMPLE_TZ': 'Europe/Berlin'}",
        "zone = os.environ.get('EXAMPLE_TZ', 'UTC')",
        "if os.environ.get('EXAMPLE_KINDS') == 'a':",
        '    pass',
        '# EXAMPLE_KINDS = "b"',
        'env["EXAMPLE_KINDS"] = "a,b"',
        "env['EXAMPLE_KINDS'] = os.environ['BOARD_LANGUAGE']",
        '',
      ].join('\n'));
      const found = await notes(builder);
      expect(found).toHaveLength(2);
      expect(found[0]).toContain('widgets/example-sync/old.py:1  gives EXAMPLE_TZ, a setting of the project example_sync, a fixed value of its own: a value of the person\'s belongs in the project\'s settings');
      expect(found[0]).toMatch(/^warning /);
      expect(found[1]).toContain('widgets/example-sync/old.py:6  gives EXAMPLE_KINDS');
      // Outside a run, without the names, and without a runner: silent.
      expect(await notes({ BOARD_RUN_MODE: '' })).toEqual([]);
      names = null;
      expect(await notes(builder)).toEqual([]);
      const away = await runBoard(dir, ['check'], { PGHOST: '', BOARD_SOCKET: '', BOARD_HUB_URL: 'http://127.0.0.1:9', ...builder });
      expect(away.stdout + away.stderr).not.toContain('a setting of the project');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);

  it('its scripts are executable and its page keeps to the board\'s colours', () => {
    for (const script of SCRIPTS) expect(fs.statSync(path.join(SCAFFOLD, script)).mode & 0o111, script).not.toBe(0);
    const page = fs.readFileSync(path.join(SCAFFOLD, 'index.html'), 'utf8');
    expect(page).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(|innerHTML|fetch\(/i);
    expect(page).toContain('board.onData');
  });
});

/**
 * A stand-in for example-sync's commands (the contract's), which prints what it gets among its noise.
 * STAND_IN_EXIT ({"login"|"code"|"sync"|"backfill": code, or "sleep"}) forces an answer, after the
 * session was renewed where the command renews it; STAND_IN_BUSY answers busy that many times first;
 * STAND_IN_FINISHED=0 ends the backfill's last line with "finished": false.
 */
const PROGRAM = `#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
args = sys.argv[1:]
forced = json.loads(os.environ.get('STAND_IN_EXIT') or '{}')
noise = 'example-sync 0.0 ' + ' '.join(os.environ.get(k, '') for k in ('EXAMPLE_EMAIL', 'EXAMPLE_PASSWORD'))
tokens = Path(os.environ.get('EXAMPLE_TOKEN_DIR', '/nonexistent'))
session, pending = tokens / 'session.json', tokens / 'pending.json'
state = Path(os.environ['STAND_IN_DIR'])
print(noise + (session.read_text() if session.exists() else ''))
print(noise, file=sys.stderr)
record = {'args': args, 'db': os.environ.get('EXAMPLE_DATABASE_URL'), 'dir': os.environ.get('EXAMPLE_DATA_DIR'), 'extra': os.environ.get('EXAMPLE_NO_DOTENV'), 'zone': os.environ.get('EXAMPLE_TZ')}
line = sys.stdin.readline() if args[:3] == ['login', '--code', '-'] else None
if line is not None:
    record['line'] = line == '${CODE}\\n'
with (state / 'program.jsonl').open('a') as f:
    f.write(json.dumps(record) + '\\n')
def answer(kind, renew=False):
    if kind not in forced:
        return
    if renew:
        session.write_text(json.dumps({'token': '${NEW_TOKEN}'}))
    if forced[kind] == 'sleep':
        time.sleep(20)
    sys.exit(forced[kind])
if args == ['db', 'migrate', '--json']:
    sys.exit(0)
if args == ['login', '--json']:
    answer('login')
    if not os.environ.get('EXAMPLE_EMAIL') or not os.environ.get('EXAMPLE_PASSWORD'):
        sys.exit(1)
    pending.write_text('pending ' + os.environ['EXAMPLE_PASSWORD'])
    sys.exit(3)
if args[:2] == ['login', '--code'] and args[3:] == ['--json']:
    code = line if line is not None else args[2] + '\\n'
    if not pending.exists():
        sys.exit(1)
    answer('code')
    if code != '${CODE}\\n':
        sys.exit(3)
    session.write_text(json.dumps({'token': '${TOKEN}'}))
    sys.exit(0)
known = session.exists() and json.loads(session.read_text()).get('token') in ('${TOKEN}', '${NEW_TOKEN}')
busy = state / 'busy'
if args[:2] == ['sync', 'backfill'] and int(os.environ.get('STAND_IN_BUSY') or 0) > (int(busy.read_text()) if busy.exists() else 0):
    busy.write_text(str((int(busy.read_text()) if busy.exists() else 0) + 1))
    sys.exit(5)
if args[:2] in (['sync', 'once'], ['sync', 'backfill']) and not known:
    sys.exit(4)
if args == ['sync', 'once', '--budget-s', '25', '--json']:
    answer('sync', renew=True)
    session.write_text(json.dumps({'token': '${NEW_TOKEN}'}))
    sys.exit(0)
if args[:3] == ['sync', 'backfill', '--since'] and args[4:] == ['--json']:
    for i in range(3):
        print(json.dumps({'progress': i / 3, 'note': f'part {i}'}), flush=True)
        print(json.dumps({'progress': 0.5, 'note': os.environ.get('EXAMPLE_PASSWORD', '') + ' <b>'}), flush=True)
        print('noise ' + session.read_text(), flush=True)
    answer('backfill', renew=True)
    print(json.dumps({'finished': os.environ.get('STAND_IN_FINISHED') != '0', 'items': 3}), flush=True)
    sys.exit(0)
sys.exit(2)
`;

/** A stand-in for psycopg: the rows of the package's views, each query in the log. */
const PSYCOPG = `import json, os
class _Result:
    def __init__(self, rows): self.rows = rows
    def fetchone(self): return self.rows[0] if self.rows else None
    def fetchall(self): return self.rows
class _Db:
    def __enter__(self): return self
    def __exit__(self, *_): return False
    def execute(self, query):
        with open(os.environ['STAND_IN_DIR'] + '/program.jsonl', 'a') as f: f.write(json.dumps({'args': ['sql', ' '.join(query.split())]}) + '\\n')
        return _Result([('12 items in four weeks',)] if 'sum(' in query else [('2026-01-02', 3), ('2026-01-01', 9)])
def connect(**_): return _Db()
`;

/** A stand-in for bin/board: the tile's data in a file, each secret update in a log. */
const BOARD = `#!/usr/bin/env node
const fs = require('node:fs');
const [, , command, sub, , ...rest] = process.argv;
const dir = process.env.STAND_IN_DIR;
const input = () => fs.readFileSync(0, 'utf8');
if (command === 'data' && sub === 'get') process.stdout.write(fs.existsSync(dir + '/data.json') ? fs.readFileSync(dir + '/data.json', 'utf8') : 'null');
else if (command === 'data' && sub === 'set') fs.writeFileSync(dir + '/data.json', input());
else if (command === 'secret' && sub === 'update') fs.appendFileSync(dir + '/secrets.jsonl', JSON.stringify({ name: process.argv[4], value: input() }) + '\\n');
else process.exit(2);
`;

interface Logged { args: string[]; db: string; dir: string | null; extra: string | null; zone: string | null; line?: boolean }

interface Workspace {
  dir: string;
  widget: string;
  run: (script: string, args: string[], env: Record<string, string>, stdin?: string, timeout?: number) => { status: number | null; stdout: string; stderr: string };
  /** Replaces a line of one of the copied scripts, which must be there. */
  change: (script: string, line: string, by: string) => void;
  data: () => Record<string, unknown> | null;
  setData: (data: unknown) => void;
  secrets: () => Array<{ name: string; value: string }>;
  log: () => Logged[];
}

function workspace(): Workspace {
  const dir = tmpDir('pkg-');
  const widget = path.join(dir, 'widgets', 'example-sync');
  fs.cpSync(SCAFFOLD, widget, { recursive: true });
  write(dir, 'bin/board', BOARD, 0o755);
  write(dir, 'env/bin/example', PROGRAM, 0o755);
  write(dir, 'env/lib/psycopg.py', PSYCOPG);
  for (const sub of ['state', 'files', 'tmp']) fs.mkdirSync(path.join(dir, sub));
  const state = path.join(dir, 'state');
  const run: Workspace['run'] = (script, args, env, stdin = '', timeout = 30_000) => {
    const r = spawnSync(path.join(widget, script), args, {
      cwd: dir,
      input: stdin,
      encoding: 'utf8',
      timeout,
      killSignal: 'SIGTERM',
      env: {
        PATH: `${path.join(dir, 'env', 'bin')}:${process.env.PATH}`,
        HOME: dir,
        TMPDIR: path.join(dir, 'tmp'),
        BOARD_FILES: path.join(dir, 'files'),
        PYTHONPATH: path.join(dir, 'env', 'lib'),
        PROJECT_SCHEMA: 'example_sync',
        BOARD_TIME_ZONE: 'Europe/Berlin',
        // The project's settings, as the runner gives them (Projects.settingsEnv): the account's zone, the .env switch at 1.
        EXAMPLE_TZ: 'Europe/Berlin',
        EXAMPLE_NO_DOTENV: '1',
        PGHOST: '/run/board/db',
        PGDATABASE: 'board',
        STAND_IN_DIR: state,
        ...env,
      },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const change: Workspace['change'] = (script, line, by) => {
    const file = path.join(widget, script);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain(line);
    fs.writeFileSync(file, text.replace(line, by));
  };
  const read = (name: string) => (fs.existsSync(path.join(state, name)) ? fs.readFileSync(path.join(state, name), 'utf8') : '');
  const lines = (name: string) => read(name).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return {
    dir,
    widget,
    run,
    change,
    data: () => JSON.parse(read('data.json') || 'null'),
    setData: (data) => fs.writeFileSync(path.join(state, 'data.json'), JSON.stringify(data)),
    secrets: () => lines('secrets.jsonl'),
    log: () => lines('program.jsonl'),
  };
}

/** Every file the scripts could have written (all but the stand-ins and their state), as text. */
function filesUnder(dir: string): string {
  let all = '';
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath, entry.name);
    const top = path.relative(dir, full).split(path.sep)[0];
    if (entry.isFile() && !['state', 'env', 'bin'].includes(top!)) all += fs.readFileSync(full, 'utf8');
  }
  return all;
}

/** A session as the scripts pack it (keys sorted, as Python's json.dumps writes them). */
const pack = (token: string) => JSON.stringify({ files: { 'session.json': Buffer.from(JSON.stringify({ token })).toString('base64') }, v: 1 });
const unpackToken = (value: string) => JSON.parse(Buffer.from(JSON.parse(value).files['session.json'], 'base64').toString('utf8')).token;
const lastLine = (out: string) => JSON.parse(out.trim().split('\n').at(-1)!);
const SIGNIN = { EXAMPLE_EMAIL: EMAIL, EXAMPLE_PASSWORD: PASSWORD };
const SIGNED_IN = { EXAMPLE_SESSION: pack(TOKEN) };

describe.skipIf(!python)('the scaffold\'s scripts, against stand-ins', () => {
  it('compile', () => {
    const out = tmpDir('pyc-');
    for (const script of SCRIPTS) execFileSync('python3', ['-c', 'import py_compile, sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2], doraise=True)', path.join(SCAFFOLD, script), path.join(out, `${script}c`)]);
  });

  it('sign in in steps, import and refresh, and keep the sign-in only as a secret', () => {
    const ws = workspace();

    // Before the sign-in the refresh does nothing.
    const before = ws.run('refresh.py', [], {});
    expect(before.status).toBe(0);
    expect(ws.data()).toBeNull();

    // Without the e-mail address and the password the sign-in says what is missing.
    const missing = ws.run('connect.py', [], {});
    expect(missing.status).toBe(1);
    expect(JSON.parse(missing.stdout.trim())).toMatchObject({ step: 'done', ok: false });

    // A wrong code, then the right one, each one line on the second command's stdin; the program's
    // own state between its two commands is not kept.
    const connect = ws.run('connect.py', [], SIGNIN, `000000\n${CODE}\n`);
    expect(connect.status, connect.stderr).toBe(0);
    const steps = connect.stdout.trim().split('\n').map((line) => JSON.parse(line));
    expect(steps).toEqual([
      { step: 'need-code', label: 'The code Example sent you' },
      { step: 'need-code', label: 'The code Example sent you' },
      { step: 'done', ok: true, message: 'Signed in to Example. The tile fills at its next refresh.' },
    ]);
    expect(ws.log().filter((l) => 'line' in l).map((l) => [l.args, l.line])).toEqual([[['login', '--code', '-', '--json'], false], [['login', '--code', '-', '--json'], true]]);
    expect(JSON.stringify(ws.log())).not.toContain(CODE);
    expect(ws.secrets().map((s) => s.name)).toEqual(['EXAMPLE_SESSION']);
    const session = ws.secrets()[0]!.value;
    expect(Object.keys(JSON.parse(session).files)).toEqual(['session.json']);
    expect(unpackToken(session)).toBe(TOKEN);
    expect(ws.data()).toEqual({ setup: { signin: true } });

    // The import passes on progress, and only progress with a short note; its last line says it finished.
    const job = ws.run('job.py', ['import'], { EXAMPLE_SESSION: session, BOARD_JOB_INPUT: '365' });
    expect(job.status, job.stderr).toBe(0);
    const reported = job.stdout.trim().split('\n').map((line) => JSON.parse(line));
    expect(reported).toEqual([
      { progress: 0, note: 'Starting' },
      { progress: 0, note: 'part 0' },
      { progress: 0.5 },
      { progress: 1 / 3, note: 'part 1' },
      { progress: 0.5 },
      { progress: 2 / 3, note: 'part 2' },
      { progress: 0.5 },
      { done: true, message: 'The import is done. The tile shows it at its next refresh.' },
    ]);
    expect(ws.data()).toEqual({ setup: { signin: true, import: true } });
    // How far back is the person's answer, in days: today 365 days ago.
    const since = ws.log().find((l) => l.args[1] === 'backfill')!.args[3]!;
    const yearAgo = new Date();
    yearAgo.setDate(yearAgo.getDate() - 365);
    const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(since).toBe(local(yearAgo));

    // A refresh: rows of the views, the steps kept, the renewed sign-in stored back as the secret.
    const refresh = ws.run('refresh.py', [], { EXAMPLE_SESSION: session });
    expect(refresh.status, refresh.stderr).toBe(0);
    expect(ws.data()).toMatchObject({
      headline: '12 items in four weeks',
      rows: [{ label: '2026-01-02', value: 3 }, { label: '2026-01-01', value: 9 }],
      setup: { signin: true, import: true },
    });
    expect(unpackToken(ws.secrets().at(-1)!.value)).toBe(NEW_TOKEN);
    // The migrations ran before anything else of every script.
    const order = ws.log().map((l) => (l.args[0] === 'sql' ? 'sql' : l.args.slice(0, 2).join(' ')));
    expect(order).toEqual(['db migrate', 'login --json', 'login --code', 'login --code', 'db migrate', 'sync backfill', 'db migrate', 'sync once', 'sql', 'sql']);
    // The database's address, the fixed settings, the user's time zone from the workspace, and the
    // tile's folder of the file space for the refresh and the job, not the sign-in.
    const files = path.join(ws.dir, 'files', 'example-sync');
    expect(ws.log().find((l) => l.args[1] === 'once')).toMatchObject({ db: 'postgresql:///board?host=%2Frun%2Fboard%2Fdb&options=-csearch_path%3Dexample_sync%2Cpublic', dir: files, extra: '1', zone: 'Europe/Berlin' });
    expect(ws.log().filter((l) => l.args[0] !== 'sql').map((l) => [l.args[0], l.dir, l.extra, l.zone])).toEqual([
      ['db', null, '1', 'Europe/Berlin'], ['login', null, '1', 'Europe/Berlin'], ['login', null, '1', 'Europe/Berlin'], ['login', null, '1', 'Europe/Berlin'],
      ['db', files, '1', 'Europe/Berlin'], ['sync', files, '1', 'Europe/Berlin'], ['db', files, '1', 'Europe/Berlin'], ['sync', files, '1', 'Europe/Berlin'],
    ]);

    // No secret anywhere but in the secret updates: not in output, data, the file space or a folder left behind.
    const seen = [connect.stdout, connect.stderr, job.stdout, job.stderr, refresh.stdout, refresh.stderr, JSON.stringify(ws.data()), filesUnder(ws.dir)].join('\n');
    for (const secret of [EMAIL, PASSWORD, CODE, TOKEN, NEW_TOKEN]) expect(seen).not.toContain(secret);
    expect(fs.readdirSync(path.join(ws.dir, 'tmp'))).toEqual([]);
    expect(fs.readdirSync(ws.widget).sort()).toEqual(['connect.py', 'index.html', 'job.py', 'refresh.py', 'widget.json']);
  });

  it('the manual\'s contract is TOML, and the scaffold\'s settings are what it says', () => {
    const manual = fs.readFileSync(path.join(TEMPLATE_DIR, 'manual', 'package-tiles.md'), 'utf8');
    const toml = /```toml\n([\s\S]*?)```/.exec(manual)![1]!;
    const check = `
import sys, json, tomllib
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
import refresh as r
c = tomllib.loads(sys.stdin.read())
outputs = [o['path'].split('/')[-1] for o in c['secrets']['outputs'] if o['persistent']]
codes = c['commands']['exit_codes']
limit = json.load(open(sys.argv[1] + '/widget.json'))['jobs']['import']['limit']
shown = r.QUERY + r.HEADLINE
print(json.dumps([
    c['schema_version'] == 1,
    r.SIGNIN_ENV == c['secrets']['env'],
    r.PERSISTENT == outputs,
    all(o['path'].startswith('$' + r.TOKEN_DIR_ENV + '/') for o in c['secrets']['outputs']),
    r.TOKEN_DIR_ENV == c['disk']['token_dir_env'],
    r.DATA_DIR_ENV == c['disk']['data_dir_env'],
    [r.DATABASE_ENV] == c['database']['env'],
    r.MIGRATE == c['database']['migrate'],
    r.LOGIN_START == c['commands']['login_start'],
    r.LOGIN_CODE == c['commands']['login_code'] and '{code}' not in ''.join(r.LOGIN_CODE),
    r.CODE_PATTERN == c['commands']['login_code_pattern'],
    r.SYNC_ONCE == c['commands']['sync_once'],
    r.SYNC_BUDGET_S == c['commands']['sync_once_budget_s'],
    r.JOBS['import'] == c['commands']['backfill'],
    limit == f"{c['commands']['backfill_timeout_s'] // 3600}h",
    [r.OK, r.CODE_NEEDED, r.NOT_FINISHED, r.SIGNIN_NEEDED, r.BUSY, r.RATE_LIMITED] == [codes['ok'], codes['mfa_required'], codes['mfa_required'], codes['auth_required'], codes['busy'], codes['rate_limited']],
    not any(n in open(sys.argv[1] + '/' + f).read() for n in [o['env'] for o in c['settings']['optional']] + [c['settings']['no_dotenv_env']] for f in ['refresh.py', 'connect.py', 'job.py']),
    [s['does'] for s in json.load(open(sys.argv[1] + '/widget.json'))['setup']].index('settings') < [s['does'] for s in json.load(open(sys.argv[1] + '/widget.json'))['setup']].index('connect'),
    all(v in shown for v in c['database']['views']),
    'note' in c['database']['view_columns']['daily'] and 'note' not in shown and '*' not in shown,
    all(h.endswith('example.org') for h in c['network']['hosts']),
]))
`;
    const out = execFileSync('python3', ['-c', check, SCAFFOLD], { input: toml, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual(Array(21).fill(true));
  });

  it('a login_code with a place {code} gets the code there, checked first', () => {
    const ws = workspace();
    ws.change('refresh.py', "LOGIN_CODE = ['example', 'login', '--code', '-', '--json']", "LOGIN_CODE = ['example', 'login', '--code', '{code}', '--json']");
    const connect = ws.run('connect.py', [], SIGNIN, `000000\n${CODE}\n`);
    expect(connect.status, connect.stderr).toBe(0);
    expect(lastLine(connect.stdout)).toEqual({ step: 'done', ok: true, message: 'Signed in to Example. The tile fills at its next refresh.' });
    expect(ws.log().filter((l) => l.args[1] === '--code').map((l) => l.args)).toEqual([['login', '--code', '000000', '--json'], ['login', '--code', CODE, '--json']]);
    expect(unpackToken(ws.secrets()[0]!.value)).toBe(TOKEN);
    // A line that is no code, or a code the contract's pattern does not allow, never reaches the program.
    for (const odd of ['--help; rm -rf /', 'ABCDEF']) {
      const r = ws.run('connect.py', [], SIGNIN, `${odd}\n`);
      expect(lastLine(r.stdout)).toEqual({ step: 'done', ok: false, message: 'That is not a code from Example. Start the sign-in again.' });
    }
    expect(JSON.stringify(ws.log())).not.toMatch(/--help|ABCDEF/);
  });

  it('the sign-in says what each exit code means', () => {
    const ws = workspace();
    const connect = (exit: Record<string, number>, stdin = `${CODE}\n`) => {
      const r = ws.run('connect.py', [], { ...SIGNIN, STAND_IN_EXIT: JSON.stringify(exit) }, stdin);
      expect(r.status).toBe(1);
      return lastLine(r.stdout).message;
    };
    expect(connect({ login: 75 })).toBe('Example limits sign-ins right now. Try again later.');
    expect(connect({ code: 75 })).toBe('Example limits sign-ins right now. Try again later.');
    expect(connect({ login: 1 })).toBe('Example did not accept the sign-in. Check the e-mail address and the password, then try again.');
    expect(connect({ code: 1 })).toBe('The waiting sign-in has run out. Start the sign-in again.');
    expect(connect({}, '000000\n111111\n222222\n')).toBe('That was not the right code. Start the sign-in again.');
    expect(ws.secrets()).toEqual([]);
    expect(ws.data()).toBeNull();
    expect(fs.readdirSync(path.join(ws.dir, 'tmp'))).toEqual([]);
  });

  it('the refresh: a sign-in gone takes the step back, busy and rate limited keep the data quietly, and the sign-in is kept after any other outcome', () => {
    const ws = workspace();
    const old = { headline: 'old', setup: { signin: true, import: true } };

    // A session the program does not know: sign-in needed.
    ws.setData(old);
    const gone = ws.run('refresh.py', [], { EXAMPLE_SESSION: 'not a packed folder' });
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain('sign in again');
    expect(ws.data()).toEqual({ headline: 'old', setup: { import: true } });
    expect(ws.secrets()).toEqual([]);

    // Busy and rate limited: no failure, the data as it was, the renewed sign-in kept.
    for (const code of [5, 75]) {
      ws.setData(old);
      const r = ws.run('refresh.py', [], { ...SIGNED_IN, STAND_IN_EXIT: JSON.stringify({ sync: code }) });
      expect(r.status, r.stderr).toBe(0);
      expect(ws.data()).toEqual(old);
      expect(unpackToken(ws.secrets().at(-1)!.value)).toBe(NEW_TOKEN);
    }
    expect(ws.log().filter((l) => l.args[0] === 'sql')).toEqual([]);

    // A failed pass fails, and still hands the renewed sign-in to the workspace.
    const failed = ws.run('refresh.py', [], { ...SIGNED_IN, STAND_IN_EXIT: JSON.stringify({ sync: 1 }) });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('one pass of example-sync failed');
    expect(ws.secrets()).toHaveLength(3);
    expect(ws.data()).toEqual(old);

    // Stopped at its time: the program's renewal is still handed over, and the private folder goes.
    const stopped = ws.run('refresh.py', [], { ...SIGNED_IN, STAND_IN_EXIT: JSON.stringify({ sync: 'sleep' }) }, '', 2000);
    expect(stopped.status).not.toBe(0);
    expect(ws.secrets()).toHaveLength(4);
    expect(fs.readdirSync(path.join(ws.dir, 'tmp'))).toEqual([]);
    for (const r of [gone, failed, stopped]) expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it('the refresh refuses a sync that does not fit into its time', () => {
    const ws = workspace();
    ws.change('refresh.py', 'SYNC_BUDGET_S, SYNC_OVERRUN_S = 25, 10', 'SYNC_BUDGET_S, SYNC_OVERRUN_S = 26, 10');
    const r = ws.run('refresh.py', [], {});
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('does not fit into a refresh');
    expect(ws.log()).toEqual([]);
  });

  it('the job: waits while busy, marks its step only when finished, and says what each other code means', () => {
    const ws = workspace();
    ws.change('job.py', 'BUSY_TRIES, BUSY_WAIT_S = 4, 30', 'BUSY_TRIES, BUSY_WAIT_S = 4, 0');
    const job = (env: Record<string, string>, setup: Record<string, true> = { signin: true }) => {
      ws.setData({ setup });
      fs.rmSync(path.join(ws.dir, 'state', 'busy'), { force: true });
      return ws.run('job.py', ['import'], { ...SIGNED_IN, BOARD_JOB_INPUT: '730', ...env });
    };

    // Busy twice, then done.
    const waited = job({ STAND_IN_BUSY: '2' });
    expect(waited.status, waited.stderr).toBe(0);
    expect(waited.stdout.match(/Waiting for a refresh/g)).toHaveLength(2);
    expect(lastLine(waited.stdout)).toEqual({ done: true, message: 'The import is done. The tile shows it at its next refresh.' });
    expect(ws.data()).toEqual({ setup: { signin: true, import: true } });

    // Busy every time: it gives up.
    const busy = job({ STAND_IN_BUSY: '9' });
    expect(busy.status).toBe(1);
    expect(busy.stderr).toContain('still busy');
    expect(ws.data()).toEqual({ setup: { signin: true } });

    // Rate limited, stopped before its end, or ended with OK but not finished: progress saved, the step
    // not marked, a renewed sign-in kept (one the program did not change is not stored again).
    const cases: Array<[Record<string, string>, number]> = [[{ STAND_IN_EXIT: '{"backfill": 75}' }, 1], [{ STAND_IN_EXIT: '{"backfill": 3}' }, 1], [{ STAND_IN_FINISHED: '0' }, 0]];
    for (const [env, stored] of cases) {
      const before = ws.secrets().length;
      const r = job(env);
      expect(r.status, r.stderr).toBe(0);
      expect(lastLine(r.stdout).message).toContain('The progress is saved');
      expect(ws.data()).toEqual({ setup: { signin: true } });
      expect(ws.secrets().length).toBe(before + stored);
      if (stored) expect(unpackToken(ws.secrets().at(-1)!.value)).toBe(NEW_TOKEN);
    }
    expect(lastLine(job({ STAND_IN_EXIT: '{"backfill": 75}' }).stdout).message).toContain('limits requests');

    // An error fails, and hands the renewed sign-in over all the same.
    const before = ws.secrets().length;
    const failed = job({ STAND_IN_EXIT: '{"backfill": 1}' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('the import of example-sync failed');
    expect(ws.secrets().length).toBe(before + 1);

    // The sign-in gone: the step back, nothing kept.
    const gone = ws.run('job.py', ['import'], { EXAMPLE_SESSION: 'not a packed folder', BOARD_JOB_INPUT: '730' });
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain('sign in again');
    expect(ws.data()).toEqual({ setup: {} });
    expect(ws.secrets().length).toBe(before + 1);
    expect(fs.readdirSync(path.join(ws.dir, 'tmp'))).toEqual([]);
  });

  it('the job without an answer to how far back, or with one that is not a number of days, fails with a clear line and runs nothing', () => {
    const ws = workspace();
    ws.setData({ setup: { signin: true } });
    const missing = ws.run('job.py', ['import'], SIGNED_IN);
    expect(missing.status).toBe(1);
    expect(missing.stderr.trim()).toBe('job failed: the job got no answer to its question (BOARD_JOB_INPUT): start it on the tile');
    for (const wrong of ['', 'two years', '-365', '0', '99999', '365; rm -rf ~']) {
      const r = ws.run('job.py', ['import'], { ...SIGNED_IN, BOARD_JOB_INPUT: wrong });
      expect(r.status, wrong).toBe(1);
      expect(r.stderr, wrong).toContain('not a number of days (BOARD_JOB_INPUT)');
    }
    expect(ws.log()).toEqual([]);
    expect(ws.data()).toEqual({ setup: { signin: true } });
  });

  it('a sign-in that cannot be kept fails plainly, and bad set-up data is nothing done', () => {
    const ws = workspace();
    ws.setData({ setup: { signin: 'yes' } });
    fs.writeFileSync(path.join(ws.dir, 'bin', 'board'), BOARD.replace("else if (command === 'secret'", "else if (command === 'secret' && false"), { mode: 0o755 });
    const refresh = ws.run('refresh.py', [], SIGNED_IN);
    expect(refresh.status).toBe(1);
    expect(refresh.stderr).toContain('bin/board secret update did not work');
    expect(ws.data()).toMatchObject({ setup: {} });
    expect(refresh.stdout + refresh.stderr).not.toContain(TOKEN);
  });
});
