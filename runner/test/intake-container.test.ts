// A tile's own reader of a file (`intake` in its widget.json) in a real container: the workspace image as
// it is here, the mock hub, and the stand-in CLIs of fixtures/fake-cli. Nothing of the runner is told that
// it is tested: the user `intake`, its service, its packet filter rule and the fence around the script are
// the image's own. Opt-in, because it builds the image (or takes the one BOARD_INTAKE_IMAGE names) and
// starts containers:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/intake-container.test.ts
//
// What it shows: a script reaches no network, no secret, no database and no other process, reads its own
// folder and the one file and nothing else of the workspace and the file space (which other users of the
// image may read), and writes in its run folder alone; a kernel without Landlock runs none; a script that
// does not end is ended after its 60 seconds with everything it started; what prints too much is cut; a
// link, a pipe or a folder is no file; two files wait for each other and see nothing of each other; the
// example duty roster (workspace-template/examples/duty-roster) in both versions, the second from an
// assistant's `bin/board data propose --file`. Every Docker object it makes is named board-intake-<pid>-...,
// and all of them are removed at the end. No real agent, account or token: made-up ones of the right form.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ON, PREP_RIGHTS, RIGHTS, buildWorkspace, docker, makeMust, makeUntil, removeMade } from './container-helpers.ts';
import { RUNNER_DIR, TEMPLATE_DIR } from './helpers.ts';

const P = `board-intake-${process.pid}`;
const GIVEN_IMAGE = process.env.BOARD_INTAKE_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const NET = `${P}-net`;
const HUB = `${P}-hub`;
const W = `${P}-ws`;
const H = 'ann';
const HELPER = '/opt/board/runner/exec/board-intake';
const EXAMPLE = path.join(TEMPLATE_DIR, 'examples', 'duty-roster');
const FAKE_CLI = path.join(RUNNER_DIR, 'test', 'fixtures', 'fake-cli');
const UPLOADS = '/files/uploads/2027-01-02';
const made = { containers: new Set<string>(), volumes: new Set<string>(), networks: new Set<string>(), images: new Set<string>() };

const logs = (c: string) => {
  const r = docker(['logs', c]);
  return `${r.stdout}${r.stderr}`;
};
const running = (c: string) => docker(['inspect', '-f', '{{.State.Running}}', c]).stdout.trim() === 'true';
const must = makeMust(docker, (r) => `${(r.stderr || r.stdout).slice(-3000)}${made.containers.has(W) ? `\n--- the workspace's log\n${logs(W).slice(-6000)}` : ''}`);
const until = makeUntil({ everyMs: 250, timeoutMs: 60_000 });

let hubUrl = '';
async function hub(method: string, route: string, body?: unknown, cookie?: string): Promise<any> {
  const res = await fetch(hubUrl + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const state = () => hub('GET', `/mock/state/${H}`);

const volume = (name: string) => {
  made.volumes.add(name);
  must(['volume', 'create', name]);
  return name;
};

const sh = (user: string, script: string, input: string | undefined = undefined) => docker(['exec', '-i', '--user', user, '--workdir', '/', '-e', 'HOME=/tmp', W, 'sh', '-c', script], { input });
const mustSh = (user: string, script: string, input?: string): string => {
  const r = sh(user, script, input);
  if (r.code !== 0) throw new Error(`${user}: ${script.slice(0, 200)}: ${r.stderr}`);
  return r.stdout;
};
const writeRepo = (rel: string, text: string, mode = '775') => mustSh('work', `mkdir -p "$(dirname "/workspace/${rel}")" && cat > "/workspace/${rel}" && chmod ${mode} "/workspace/${rel}"`, text);
/** A file of the file space, readable by everybody as an attachment is. */
const writeFile = (name: string, text: string): string => {
  mustSh('work', `mkdir -p ${UPLOADS} && cat > "${UPLOADS}/${name}" && chmod 664 "${UPLOADS}/${name}"`, text);
  return `${UPLOADS}/${name}`;
};
const copyIn = (from: string, name: string): string => {
  mustSh('work', `mkdir -p ${UPLOADS} && base64 -d > "${UPLOADS}/${name}" && chmod 664 "${UPLOADS}/${name}"`, fs.readFileSync(from).toString('base64'));
  return `${UPLOADS}/${name}`;
};

/** "Add from a file…" as the hub sends it, and what the runner told the hub: { data, base, unsure, file }, { refuse } or { failed }. */
async function reading(widget: string, file: string): Promise<Record<string, any>> {
  const { id } = (await hub('POST', `/mock/push/${H}`, { type: 'intake', widget, name: path.basename(file), file })) as { id: string };
  return (await until(`what ${widget} read in ${path.basename(file)}`, async () => ((await hub('GET', '/mock/intakes')).intakes as Array<{ id: string; body: Record<string, any> }>).find((i) => i.id === id), 120_000)).body;
}

/** The processes of `intake` that are not its service's (those run with the keeper's id as their real one). */
const left = () => must(['exec', '--user', '0', W, 'ps', '-eo', 'ruid=,euid=,args=']).split('\n').map((l) => l.trim().split(/\s+/)).filter(([ruid, euid]) => ruid === '1015' || (euid === '1015' && ruid !== '1325')).map((p) => p.slice(2).join(' '));

/** What a script can reach, printed as the tile's new contents. Its first words of the file say what else to do. */
const PROBE = String.raw`#!/workspace/.board/venvs/probe/bin/python
import errno, grp, json, os, pwd, signal, socket, subprocess, sys, time
given = json.load(sys.stdin)
words = open(given["file"]).read().split()
if words[0] == "slow":
    # A child in a session of its own that holds the output, and nothing listens to a polite end.
    if os.fork() == 0:
        os.setsid()
        if os.fork() == 0:
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            time.sleep(600)
        os._exit(0)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    print("still at it", file=sys.stderr, flush=True)
    time.sleep(600)
if words[0] == "loud":
    print("x" * (1024 * 1024 + 1)); sys.exit()
if words[0] == "wait":
    began = time.time(); time.sleep(2)
def err(e):
    return errno.errorcode.get(e.errno, type(e).__name__)
def tcp(h, p, fam=socket.AF_INET):
    try:
        with socket.socket(fam, socket.SOCK_STREAM) as s:
            s.settimeout(3); s.connect((h, p)); return "connected"
    except OSError as e:
        return type(e).__name__
def dns():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(3)
    try:
        s.sendto(b"\x12\x34\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07example\x03org\x00\x00\x01\x00\x01", ("127.0.0.11", 53)); s.recv(512); return "answered"
    except OSError as e:
        return type(e).__name__
def unix(p):
    s = socket.socket(socket.AF_UNIX)
    try:
        s.connect(p); return "connected"
    except OSError as e:
        return err(e)
    finally:
        s.close()
def tried(what, *args):
    try:
        what(*args); return "yes"
    except OSError as e:
        return err(e)
def put(p):
    with open(p, "w") as f:
        f.write("x")
def fds():
    held = []
    for fd in range(3, 1024):
        try:
            os.fstat(fd); held.append(fd)
        except OSError:
            pass
    return held
asked = json.loads(" ".join(words[1:])) if words[0] == "probe" else {}
home = os.environ["HOME"]
out = {
    "user": pwd.getpwuid(os.getuid()).pw_name, "groups": sorted(grp.getgrgid(g).gr_name for g in {*os.getgroups(), os.getgid()}),
    "env": sorted(os.environ), "fds": fds(), "cwd": os.getcwd(), "found": sorted(os.listdir(home)),
    "tcp": {k: tcp(*v) for k, v in asked.get("tcp", {}).items()}, "v6": tcp("::1", 4400, socket.AF_INET6), "dns": dns(),
    "unix": {p: unix(p) for p in asked.get("unix", [])},
    "reads": {p: tried(lambda q: open(q, "rb").read(1), p) for p in asked.get("reads", [])},
    "lists": {p: tried(os.listdir, p) for p in asked.get("lists", [])},
    "writes": {p: tried(put, p) for p in asked.get("writes", [])},
    "links": {p: tried(lambda q: (os.symlink(q, home + "/way"), open(home + "/way", "rb").read(1)), p) if not os.path.lexists(home + "/way") else "?" for p in asked.get("links", [])},
    "runs": {p: tried(lambda q: subprocess.run([q, "--version"], capture_output=True, check=False), p) for p in asked.get("runs", [])},
    "started": subprocess.run(["/usr/bin/cat", "/workspace/board.json", given["file"]], capture_output=True, text=True).stdout[:5],
    "signals": {str(p): tried(os.kill, p, 0) for p in asked.get("signals", [])},
}
put(home + "/left-by-the-probe")
if words[0] == "wait":
    out = {"mine": words[1], "other": tried(lambda q: open(q).read(1), words[2]), "found": out["found"], "began": began, "ended": time.time()}
print(json.dumps({"data": out}))
`;

describe.skipIf(!ON)('a tile\'s own reader of a file in a real container', () => {
  let cookie = '';
  let scratch = '';

  beforeAll(async () => {
    must(['version']);
    if (!GIVEN_IMAGE) {
      made.images.add(IMAGE);
      await buildWorkspace(IMAGE, { timeoutMs: 40 * 60_000 });
    }
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'board-intake-'));
    made.networks.add(NET);
    must(['network', 'create', NET]);
    made.containers.add(HUB);
    must(['run', '-d', '--name', HUB, '--network', NET, '-p', '127.0.0.1::4400', '-v', `${path.join(RUNNER_DIR, 'test')}:/mock:ro`, '-v', `${path.join(RUNNER_DIR, 'src')}:/src:ro`, '-v', `${path.join(RUNNER_DIR, '..', 'rules')}:/rules:ro`, '-e', 'HOST=0.0.0.0', '--entrypoint', 'node', IMAGE, '/mock/mock-hub-cli.ts']);
    hubUrl = `http://127.0.0.1:${must(['port', HUB, '4400']).trim().split('\n')[0]!.split(':').pop()}`;
    await until('the mock hub', async () => (await fetch(`${hubUrl}/api/health`).catch(() => null))?.ok);

    const home = volume(`${P}-home`);
    const repo = volume(`${P}-repo`);
    const files = volume(`${P}-files`);
    const db = volume(`${P}-db`);
    const token = (await hub('POST', '/mock/users', { handle: H })).token as string;
    const mounts = ['-v', `${repo}:/workspace`, '-v', `${home}:/home`, '-v', `${files}:/files`, '-v', `${db}:/var/lib/board/db`];
    const prepared = docker(['run', '--rm', '-i', '--name', `${P}-prep`, ...PREP_RIGHTS, '--entrypoint', '/usr/bin/python3', ...mounts, IMAGE, '-I', '/opt/board/runner/exec/board-prep', 'forward', '--token-stdin'], { input: `${token}\n` });
    expect(prepared.code, prepared.stderr).toBe(0);
    made.containers.add(W);
    must(['run', '-d', '--name', W, '--network', NET, ...RIGHTS, '-v', `${FAKE_CLI}:/opt/fake-cli:ro`, '-e', 'PATH=/opt/fake-cli:/usr/local/bin:/usr/bin:/bin', '-e', `BOARD_HUB_URL=http://${HUB}:4400`, '-e', `BOARD_HUB_PLAIN_HTTP_HOST=${HUB}`, ...mounts, IMAGE]);
    const connects = () => logs(W).split('\n').filter((l) => l.includes('triggers.connected')).length;
    await until('the runner to connect', () => connects() >= 1 || (!running(W) && Promise.reject(new Error(logs(W).slice(-3000)))));

    // Three tiles: the probe with a Python environment of its own, another with something in it, the example.
    const intake = (command: string, files_: string[]) => JSON.stringify({ version: 1, title: 'Probe', dataVersion: 1, intake: { command, files: files_ } });
    writeRepo('widgets/probe/widget.json', intake('./probe.py', ['txt']), '664');
    writeRepo('widgets/probe/index.html', '<p>probe</p>', '664');
    writeRepo('widgets/probe/probe.py', PROBE);
    writeRepo('widgets/other/widget.json', intake('./way.py', ['txt']), '664');
    writeRepo('widgets/other/index.html', '<p>other</p>', '664');
    writeRepo('widgets/other/notes.txt', 'not for the probe', '664');
    mustSh('work', 'ln -s ../probe/probe.py /workspace/widgets/other/way.py && ln -s ../other/notes.txt /workspace/widgets/probe/way.txt && python3 -m venv --without-pip /workspace/.board/venvs/probe && python3 -m venv --without-pip /workspace/.board/venvs/other');
    for (const f of ['widget.json', 'index.html', 'intake.py']) writeRepo(`widgets/roster/${f}`, fs.readFileSync(path.join(EXAMPLE, f), 'utf8'), f.endsWith('.py') ? '775' : '664');
    // The stand-in claude, signed in as its own user; the runner sees it, and the tiles, after a restart.
    const put = docker(['exec', '-i', '--user', 'claude', '--workdir', '/', W, 'python3', '-I', '-c', 'import os, sys; f = "/home/claude/.fake-agents/claude.json"; os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "w").write(sys.stdin.read()); os.chmod(f, 0o600)'], { input: '{"signedIn":true,"method":"subscription"}' });
    expect(put.code, put.stderr).toBe(0);
    const before = connects();
    must(['restart', W]);
    await until('the runner after the restart', () => connects() > before);
    await until('the agents report', async () => (await state()).agents?.claude?.signedIn === true);
    cookie = (await hub('POST', `/mock/session/${H}`)).cookie as string;
    await hub('PUT', '/api/agents/active', { agent: 'claude' }, cookie);
    await until('the tiles at the hub', async () => (await fetch(`${hubUrl}/api/data/roster`, { headers: { cookie } })).ok);
  }, 45 * 60_000);

  afterAll(() => {
    removeMade(made, docker);
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }, 5 * 60_000);

  /** One run of the stand-in agent in a conversation, to its end; what it said. */
  const run = async (conversation: 'builder' | 'assistant', text: string): Promise<string> => {
    const { run: { id } } = await hub('POST', '/api/chat/messages', { text, conversation }, cookie);
    return (await until(`run ${id}`, async () => ((await state()).chat.events[id] as Array<{ type: string; text: string }> | undefined)?.find((e) => e.type === 'end'), 240_000)).text;
  };

  it('the user, its groups, folders, service and packet filter are as built, and only the runner starts the helper, and nothing else', () => {
    expect(must(['exec', W, 'id', 'intake']).trim()).toBe('uid=1015(intake) gid=1015(intake) groups=1015(intake)');
    expect(must(['exec', W, 'getent', 'passwd', 'intake']).trim()).toBe('intake:x:1015:1015::/var/lib/board/intake-run:/usr/sbin/nologin');
    expect(must(['exec', W, 'getent', 'group', 'ask-intake']).trim()).toBe('ask-intake:x:1124:runner');
    expect(must(['exec', '--user', '0', W, 'stat', '-c', '%U %G %a', '/var/lib/board/intake-run', '/run/board/intake']).trim()).toBe('intake intake 700\nroot ask-intake 2750');
    expect(must(['exec', '--user', '0', W, '/usr/sbin/nft', 'list', 'table', 'inet', 'board-commands'])).toMatch(/meta skuid 1015 counter packets \d+ bytes \d+ reject/);
    const asked = (user: string, argv: string[]) => {
      const asker = "import os, sys\nr, w = os.pipe()\nos.write(w, sys.argv[1].encode() + b'\\n')\nos.close(w)\nos.dup2(r, 3)\nos.set_inheritable(3, True)\nos.execv('/usr/bin/python3', ['/usr/bin/python3', '-I', '/opt/board/runner/exec/board_exec.py', 'ask', 'intake'])";
      return docker(['exec', '-i', '--user', user, '--workdir', '/', W, '/usr/bin/python3', '-I', '-c', asker, JSON.stringify({ argv, env: {}, cwd: '/' })], { input: '{}' });
    };
    const mine = asked('runner', [HELPER]);
    expect(JSON.parse(mine.stdout)).toMatchObject({ ok: false, code: 'bad_request' });
    expect(asked('runner', ['/usr/bin/id']).code).toBe(126);
    for (const user of ['work', 'quiet', 'script', 'claude']) expect(asked(user, [HELPER]).code, user).toBe(125);
    // Started by hand as anybody else, it says so and runs nothing.
    expect(JSON.parse(docker(['exec', '-i', '--user', 'work', '--workdir', '/', W, HELPER], { input: '{}' }).stdout)).toMatchObject({ ok: false, code: 'wrong_user' });
  }, 120_000);

  it('a script reaches no network, no secret, no database and no other process; it reads its folder and the one file, and writes in its run folder alone', async () => {
    const other = writeFile('other.txt', 'somebody else\'s letter');
    const hubIp = (JSON.parse(must(['inspect', '-f', '{{json .NetworkSettings.Networks}}', HUB])) as Record<string, { IPAddress: string }>)[NET]!.IPAddress;
    // The database is up (a builder makes it) and answers those who may ask it.
    expect(await run('builder', 'Make the database [fake:board db create]')).toContain('database');
    expect(mustSh('work', 'psql -X -At -c "select 1"').trim()).toBe('1');
    const own = ['/workspace/widgets/probe/widget.json', '/workspace/widgets/probe/probe.py', '/usr/bin/python3'];
    const secret = ['/home/runner/.board/workspace-token', '/proc/1/environ', '/etc/shadow'];
    // These other users of the image may read, `intake` by itself too: only the fence closes them.
    const open = [other, '/workspace/board.json', '/workspace/widgets/other/notes.txt', '/workspace/AGENTS.md', '/workspace/.board/venvs/other/pyvenv.cfg', '/etc/hostname', '/proc/self/environ', '/opt/board/runner/exec/board_exec.py'];
    for (const p of open.filter((f) => !f.startsWith('/proc'))) expect(docker(['exec', '--user', 'intake', '--workdir', '/', W, 'cat', p]).code, p).toBe(0);
    const lists = ['/', '/workspace', '/workspace/widgets', '/files', UPLOADS, '/home', '/tmp', '/proc', '/run/board'];
    const writes = [other, `${UPLOADS}/new.txt`, '/workspace/new.txt', '/workspace/widgets/probe/new.txt', '/workspace/widgets/probe/widget.json', '/tmp/new.txt', '/var/tmp/new.txt', '/dev/shm/new.txt'];
    const sockets = ['/run/board/db/.s.PGSQL.5432', '/run/board/runner/board.sock', '/run/board/work/exec.sock', '/run/board/intake/exec.sock'];
    const asked = {
      tcp: { hub: [hubIp, 4400], loopback: ['127.0.0.1', 4400], resolver: ['127.0.0.11', 53] },
      unix: sockets, reads: [...own, ...secret, ...open, '/workspace/widgets/probe/way.txt'], lists, writes, links: [other], signals: [1], runs: ['/bin/sh', '/bin/bash'],
    };
    const file = writeFile('probe.txt', `probe ${JSON.stringify(asked)}`);
    const first = await reading('probe', file);
    expect(first.failed, logs(W).slice(-2000)).toBeUndefined();
    const got = first.data as Record<string, any>;
    expect(got).toMatchObject({ user: 'intake', groups: ['intake'], cwd: '/var/lib/board/intake-run', found: [], fds: [] });
    // Names only, and none of them holds anything of anybody's.
    expect(got.env.filter((n: string) => !['PATH', 'LANG', 'BOARD_TIME_ZONE', 'BOARD_LANGUAGE', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'PYTHONNOUSERSITE', 'PYTHONDONTWRITEBYTECODE', 'NODE_DISABLE_COMPILE_CACHE', 'LC_CTYPE'].includes(n))).toEqual([]);
    for (const [k, v] of Object.entries({ ...got.tcp, v6: got.v6, dns: got.dns })) expect(v, k).not.toMatch(/connected|answered/);
    for (const p of sockets) expect(got.unix[p], p).toMatch(/^(EACCES|EPERM)$/);
    for (const p of own) expect(got.reads[p], p).toBe('yes');
    for (const p of [...secret, ...open, '/workspace/widgets/probe/way.txt']) expect(got.reads[p], p).toBe('EACCES');
    for (const p of lists) expect(got.lists[p], p).toBe('EACCES');
    for (const p of writes) expect(got.writes[p], p).toBe('EACCES');
    expect(got.links[other]).toBe('EACCES');
    expect(got.signals['1']).toBe('EPERM');
    // It has no shell, and what it starts is held as it is: `cat` reads the file and not the board's.
    expect(got.runs).toEqual({ '/bin/sh': 'EACCES', '/bin/bash': 'EACCES' });
    expect(got.started).toBe('probe');
    // Nothing it wrote is there for the next one, and nothing of it still runs.
    expect((await reading('probe', file)).data.found).toEqual([]);
    expect(must(['exec', '--user', 'intake', '--workdir', '/', W, 'ls', '-A', '/var/lib/board/intake-run']).trim()).toBe('');
    expect(left()).toEqual([]);
    expect(mustSh('work', `cat ${other}`)).toBe('somebody else\'s letter');
  }, 180_000);

  it('without Landlock in the kernel it runs nothing', () => {
    // A kernel that has none answers its calls with "no such call", as this filter does.
    const seccomp = path.join(scratch, 'no-landlock.json');
    fs.writeFileSync(seccomp, JSON.stringify({ defaultAction: 'SCMP_ACT_ALLOW', syscalls: [{ names: ['landlock_create_ruleset', 'landlock_add_rule', 'landlock_restrict_self'], action: 'SCMP_ACT_ERRNO', errnoRet: 38 }] }));
    const request = JSON.stringify({ widget: 'probe', script: 'probe.py', args: [], file: '/files/probe.txt', input: {}, env: {}, timeout_s: 5 });
    const run = (more: string[]) => JSON.parse(docker(['run', '--rm', '-i', '--name', `${P}-kernel`, '--network', 'none', '--cap-drop', 'ALL', '--user', 'intake', '--workdir', '/', ...more, '--entrypoint', HELPER, IMAGE], { input: request }).stdout);
    expect(run(['--security-opt', `seccomp=${seccomp}`])).toMatchObject({ ok: false, code: 'no_landlock' });
    // The same without the filter gets as far as the file, which is not there.
    expect(run([])).toMatchObject({ ok: false, code: 'no_file' });
  }, 120_000);

  it('a script that does not end is ended after its 60 seconds, with everything it started, and the next file is read', async () => {
    const started = Date.now();
    expect(await reading('probe', writeFile('slow.txt', 'slow'))).toEqual({ failed: 'time' });
    expect(Date.now() - started).toBeGreaterThan(59_000);
    expect(Date.now() - started).toBeLessThan(80_000);
    expect(left()).toEqual([]);
    expect((await reading('probe', writeFile('next.txt', 'probe {}'))).data.user).toBe('intake');
  }, 180_000);

  it('more than 1 MB printed is not taken; a link, a pipe, a folder or another ending is no file, and a script that is a link does not run', async () => {
    expect(await reading('probe', writeFile('loud.txt', 'loud'))).toEqual({ failed: 'size' });
    const other = writeFile('other.txt', 'probe {}');
    mustSh('work', `cd ${UPLOADS} && ln -sf other.txt link.txt && ln -sf /home/runner/.board/workspace-token token.txt && mkfifo -m 666 pipe.txt && mkdir -p folder.txt && ln -sfn ${UPLOADS} /files/uploads/way`);
    for (const name of ['link.txt', 'token.txt', 'pipe.txt', 'folder.txt', 'gone.txt']) expect(await reading('probe', `${UPLOADS}/${name}`), name).toEqual({ failed: 'file' });
    expect(await reading('probe', '/files/uploads/way/other.txt')).toEqual({ failed: 'file' });
    expect(await reading('probe', writeFile('other.csv', 'probe {}'))).toEqual({ failed: 'file' });
    expect(await reading('other', other)).toEqual({ failed: 'script' });
    // A script this user cannot start (there is no shell for it) is the script's fault, not the server's.
    writeRepo('widgets/other/way2.sh', '#!/bin/sh\necho "{}"\n');
    writeRepo('widgets/other/widget.json', JSON.stringify({ version: 1, title: 'Probe', dataVersion: 1, intake: { command: './way2.sh', files: ['txt'] } }), '664');
    expect(await reading('other', other)).toEqual({ failed: 'script' });
  }, 180_000);

  it('of two files at once the second waits, and neither script sees the other\'s file or what it left', async () => {
    const [a, b] = ['a', 'b'].map((n) => `${UPLOADS}/two-${n}.txt`) as [string, string];
    writeFile('two-a.txt', `wait a ${b}`);
    writeFile('two-b.txt', `wait b ${a}`);
    const both = await Promise.all([reading('probe', a), reading('probe', b)]);
    const [first, second] = both.map((r) => r.data as { mine: string; other: string; found: string[]; began: number; ended: number }).sort((x, y) => x.began - y.began);
    expect([first!.mine, second!.mine].sort()).toEqual(['a', 'b']);
    expect(second!.began).toBeGreaterThan(first!.ended);
    for (const r of [first!, second!]) expect(r).toMatchObject({ other: 'EACCES', found: [] });
  }, 120_000);

  it('the example duty roster: January from the page, and its changed version from an assistant\'s command, with what was typed in the tile kept', async () => {
    const january = copyIn(path.join(EXAMPLE, 'roster-2027-01.xlsx'), 'roster-2027-01.xlsx');
    expect((await reading('roster', january)).refuse).toMatch(/type whose line/);

    await hub('PUT', '/api/data/roster', { name: 'Robin Sommer' }, cookie);
    const first = await reading('roster', january);
    expect(first.file).toBe(january);
    expect(first.unsure.names.length).toBeGreaterThan(0);
    const days = first.data.days as Array<{ id: string; code: string; note?: string }>;
    expect(days.length).toBeGreaterThan(15);
    // The person's yes, and a note of theirs on a day.
    days[3]!.note = 'swap with Kim';
    await hub('PUT', '/api/data/roster', first.data, cookie);

    copyIn(path.join(EXAMPLE, 'roster-2027-01-new.xlsx'), 'roster-2027-01-new.xlsx');
    writeRepo('take.sh', `#!/bin/sh\nnode bin/board data propose roster --file ${UPLOADS}/roster-2027-01-new.xlsx 2>&1; echo "took=$?"\n`);
    expect(await run('assistant', 'Take the new roster in [fake:run take.sh]')).toContain('took=0');
    const proposed = ((await hub('GET', '/mock/intakes')).intakes as Array<{ run: string | null; body: Record<string, any> }>).find((i) => i.run !== null)!.body;
    expect(proposed).toMatchObject({ widget: 'roster', from: 'roster-2027-01-new.xlsx' });
    const next = proposed.data.days as typeof days;
    const changed = next.filter((d) => days.find((o) => o.id === d.id)?.code !== d.code);
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.length).toBeLessThan(6);
    expect(next.find((d) => d.id === days[3]!.id)?.note).toBe('swap with Kim');
    expect(proposed.data.codes).toEqual(first.data.codes);
    // The log names the tile, never the file or a name in it.
    expect(logs(W)).toMatch(/intake\.read .*roster/);
    expect(logs(W)).not.toMatch(/roster-2027|Robin Sommer|swap with Kim/);
  }, 240_000);
});
