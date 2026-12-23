// Mail in real containers: the workspace image as it is here, the mock hub, the stand-in CLIs of
// fixtures/fake-cli, and the stand-in IMAP server (imap-stand-in-cli.ts) on a network of its own
// whose addresses (11.22.33.0/24, an internal Docker network that reaches nothing else) are outside
// every range the helper's packet filter rule closes. The runner is told the stand-in's address as
// only a test may (BOARD_MAIL_TEST_HOSTS, BOARD_MAIL_TEST_CA); everything after that is the image's
// own: the user imap, its service, its rule. Opt-in, because it builds the image (or takes the one
// BOARD_MAIL_IMAGE names) and starts containers:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/mail-container.test.ts
//
// What it shows: a routine's command takes the file out of a mail into the file space, as a file attached in
// the chat lies there, and the tile that knows it proposes what is in it, while the mailbox stays as it is
// and a builder's command and a run that may open web pages get none; a routine's command reads the mailbox with bin/board mail, through the helper as
// imap, and nothing in the mailbox changes; a builder's command is refused; imap reaches port 993 of
// the stand-in and nothing else (not another port of it, not the hub, no name lookup); quiet and a
// project's user do not reach port 993; the connection's file is the runner's alone. Every Docker
// object it makes is named board-mail-<pid>-..., and all of them are removed at the end. No real
// mailbox, account or token: made-up ones of the right form.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageEncryptMail, type Jwk } from './agents-helpers.ts';
import { ON, PREP_RIGHTS, RIGHTS, buildWorkspace, docker, makeMust, makeUntil, removeMade, sleep } from './container-helpers.ts';
import { RUNNER_DIR, TEMPLATE_DIR } from './helpers.ts';
import { makeCertificates } from './project-host.ts';

const P = `board-mail-${process.pid}`;
const GIVEN_IMAGE = process.env.BOARD_MAIL_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const NET = `${P}-net`;
const MAILNET = `${P}-mailnet`;
const HUB = `${P}-hub`;
const IMAP = `${P}-imap`;
const W = `${P}-ws`;
const H = 'ann';
const SERVER = 'imap.example.org';
const IMAP_IP = '11.22.33.25';
const EXAMPLE = path.join(TEMPLATE_DIR, 'examples', 'duty-roster');
const FAKE_CLI = path.join(RUNNER_DIR, 'test', 'fixtures', 'fake-cli');
const made = { containers: new Set<string>(), volumes: new Set<string>(), networks: new Set<string>(), images: new Set<string>() };
let certs = '';

const logs = (c: string) => {
  const r = docker(['logs', c]);
  return `${r.stdout}${r.stderr}`;
};
const running = (c: string) => docker(['inspect', '-f', '{{.State.Running}}', c]).stdout.trim() === 'true';
const must = makeMust(docker, (r) => `${(r.stderr || r.stdout).slice(-3000)}${made.containers.has(W) ? `\n--- the workspace's log\n${logs(W).slice(-6000)}` : ''}`);
const until = makeUntil({ everyMs: 250, timeoutMs: 60_000 });

let hubUrl = '';
async function hub(method: string, route: string, body?: unknown, cookie?: string): Promise<any> {
  let res: Response | null = null;
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await fetch(hubUrl + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (error) {
      if (attempt >= 3) throw error;
      await sleep(200);
    }
  }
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

/** Python as `user` in the workspace, from the root folder: no home is needed (imap has none). */
const py = (user: string, code: string, args: readonly string[] = []) => docker(['exec', '-i', '--user', user, '--workdir', '/', '-e', 'HOME=/tmp', W, 'python3', '-I', '-c', code, ...args]);

/** What `user` gets connecting to host:port: "connected", or the error's name (a name lookup's too). */
function reach(user: string, host: string, port: number): string {
  const r = py(user, [
    'import socket, sys',
    'try:',
    '    socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=5).close()',
    '    print("connected")',
    'except OSError as e:',
    '    print(type(e).__name__)',
  ].join('\n'), [host, String(port)]);
  return (r.stdout.trim() || r.stderr.trim()).split('\n').pop()!;
}

function writeRepo(rel: string, text: string, mode = '775'): void {
  const r = docker(['exec', '-i', '--user', 'work', '--workdir', '/workspace', '-e', 'HOME=/home/work', W, 'sh', '-c', `mkdir -p "$(dirname "/workspace/${rel}")" && cat > "/workspace/${rel}" && chmod ${mode} "/workspace/${rel}"`], { input: text });
  if (r.code !== 0) throw new Error(`writing ${rel}: ${r.stderr}`);
}

describe.skipIf(!ON)('mail in real containers: the helper as imap, behind its packet filter rule', () => {
  let cookie = '';

  beforeAll(async () => {
    must(['version']);
    if (!GIVEN_IMAGE) {
      made.images.add(IMAGE);
      await buildWorkspace(IMAGE, { timeoutMs: 40 * 60_000 });
    }
    // The stand-in's certificate, of a CA of the test's own; readable by every user (imap reads the CA).
    certs = fs.mkdtempSync(path.join(os.tmpdir(), 'board-mail-certs-'));
    makeCertificates(certs, SERVER);
    fs.chmodSync(certs, 0o755);
    for (const f of fs.readdirSync(certs)) fs.chmodSync(path.join(certs, f), 0o644);

    made.networks.add(NET);
    must(['network', 'create', NET]);
    made.networks.add(MAILNET);
    must(['network', 'create', '--internal', '--subnet', '11.22.33.0/24', MAILNET]);

    made.containers.add(HUB);
    must(['run', '-d', '--name', HUB, '--network', NET, '-p', '127.0.0.1::4400', '-v', `${path.join(RUNNER_DIR, 'test')}:/mock:ro`, '-v', `${path.join(RUNNER_DIR, 'src')}:/src:ro`, '-v', `${path.join(RUNNER_DIR, '..', 'rules')}:/rules:ro`, '-e', 'HOST=0.0.0.0', '--entrypoint', 'node', IMAGE, '/mock/mock-hub-cli.ts']);
    hubUrl = `http://127.0.0.1:${must(['port', HUB, '4400']).trim().split('\n')[0]!.split(':').pop()}`;
    await until('the mock hub', async () => (await fetch(`${hubUrl}/api/health`).catch(() => null))?.ok);

    made.containers.add(IMAP);
    must(['run', '-d', '--name', IMAP, '--network', MAILNET, '--ip', IMAP_IP, '-v', `${RUNNER_DIR}:/runner:ro`, '-v', `${path.join(RUNNER_DIR, '..', 'rules')}:/rules:ro`, '-v', `${certs}:/certs:ro`, '-v', `${EXAMPLE}:/example:ro`, '--entrypoint', 'node', IMAGE, '/runner/test/imap-stand-in-cli.ts', '/certs', '993', '8993', '/example/roster-2027-01.xlsx']);
    await until('the stand-in IMAP server', () => logs(IMAP).includes('ready 993') || (!running(IMAP) && Promise.reject(new Error(logs(IMAP)))), 30_000);

    // The workspace, prepared as scripts/add-workspace prepares it, on both networks.
    const home = volume(`${P}-home`);
    const repo = volume(`${P}-repo`);
    const files = volume(`${P}-files`);
    const token = (await hub('POST', '/mock/users', { handle: H })).token as string;
    const prepared = docker(['run', '--rm', '-i', '--name', `${P}-prep`, ...PREP_RIGHTS, '--entrypoint', '/usr/bin/python3', '-v', `${repo}:/workspace`, '-v', `${home}:/home`, '-v', `${files}:/files`, IMAGE, '-I', '/opt/board/runner/exec/board-prep', 'forward', '--token-stdin'], { input: `${token}\n` });
    expect(prepared.code, prepared.stderr).toBe(0);
    made.containers.add(W);
    must(['create', '--name', W, '--network', NET, ...RIGHTS, '-v', `${FAKE_CLI}:/opt/fake-cli:ro`, '-e', 'PATH=/opt/fake-cli:/usr/local/bin:/usr/bin:/bin', '-e', `BOARD_HUB_URL=http://${HUB}:4400`, '-e', `BOARD_HUB_PLAIN_HTTP_HOST=${HUB}`, '-v', `${repo}:/workspace`, '-v', `${home}:/home`, '-v', `${files}:/files`, '-v', `${certs}:/certs:ro`, '-e', `BOARD_MAIL_TEST_HOSTS=${SERVER}=${IMAP_IP}:993`, '-e', 'BOARD_MAIL_TEST_CA=/certs/ca.pem', IMAGE]);
    must(['network', 'connect', MAILNET, W]);
    must(['start', W]);
    const connects = () => logs(W).split('\n').filter((l) => l.includes('triggers.connected')).length;
    await until('the runner to connect', () => connects() >= 1 || (!running(W) && Promise.reject(new Error(logs(W).slice(-3000)))));
    // The stand-in claude, signed in as its own user; the runner sees it after a restart.
    const put = docker(['exec', '-i', '--user', 'claude', '--workdir', '/', W, 'python3', '-I', '-c', 'import os, sys; f = "/home/claude/.fake-agents/claude.json"; os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "w").write(sys.stdin.read()); os.chmod(f, 0o600)'], { input: '{"signedIn":true,"method":"subscription"}' });
    expect(put.code, put.stderr).toBe(0);
    // A tile that knows a duty roster, as the builder would have made it.
    for (const f of ['widget.json', 'index.html', 'intake.py']) writeRepo(`widgets/roster/${f}`, fs.readFileSync(path.join(EXAMPLE, f), 'utf8'), f.endsWith('.py') ? '775' : '664');
    const before = connects();
    must(['restart', W]);
    await until('the runner after the restart', () => connects() > before);
    await until('the agents report', async () => (await state()).agents?.claude?.signedIn === true);
    cookie = (await hub('POST', `/mock/session/${H}`)).cookie as string;
    await hub('PUT', '/api/agents/active', { agent: 'claude' }, cookie);

    // The person connects the mailbox: the user name and password sealed for the runner's key.
    await until('the runner to take the connection', async () => {
      const key = (await state()).secrets?.publicKey as Jwk | undefined;
      if (!key) return false;
      const sealed = await pageEncryptMail(key, SERVER, 'bob@example.org', 'correct horse battery staple');
      return (await hub('POST', `/mock/trigger/${H}`, { type: 'mail-set', server: SERVER, ...sealed }).catch(() => null))?.ok === true;
    });
  }, 45 * 60_000);

  afterAll(() => {
    removeMade(made, docker);
    if (certs) fs.rmSync(certs, { recursive: true, force: true });
  }, 5 * 60_000);

  const runEnd = async (runId: string) =>
    (await until(`run ${runId}`, async () => ((await state()).chat.events[runId] as Array<{ type: string; text: string }> | undefined)?.find((e) => e.type === 'end'), 240_000)).text;

  it('a routine\'s command reads the mailbox through the helper as imap, and nothing in the mailbox changes; a builder\'s is refused', async () => {
    writeRepo('mail.sh', [
      '#!/bin/sh',
      'node bin/board connections 2>&1 | grep -o "This run may read it"',
      'out=$(node bin/board mail list --limit 2 2>&1); echo "list=$?"',
      'echo "$out" | grep -o "INBOX: 5 mails in all"',
      'echo "$out" | grep -c "^4711-1[45] " | sed "s/^/ids=/"',
      'node bin/board mail read 4711-11 2>&1 | grep -o "Shall we meet at noon?"',
      'node bin/board mail read 4711-13 2>&1 | grep -c SECRET-ATTACHMENT-CONTENT | sed "s/^/attachment=/"',
      '',
    ].join('\n'));
    const routine = await hub('POST', '/api/routines', { title: 'Mail', prompt: 'Look at the mail [fake:run mail.sh]', schedule: { kind: 'daily', times: ['07:00'] } }, cookie);
    const started = await hub('POST', `/api/routines/${routine.id}/run`, undefined, cookie);
    const text = await runEnd(started.run.id);
    expect(text).toContain('This run may read it');
    expect(text).toContain('list=0');
    expect(text).toContain('INBOX: 5 mails in all');
    expect(text).toContain('ids=2');
    expect(text).toContain('Shall we meet at noon?');
    expect(text).toContain('attachment=0');
    // The helper signed in, as the runner's log says without a word of the mail.
    expect(logs(IMAP)).toMatch(/logins [1-9]/);
    const said = logs(W);
    expect(said).toContain('mail.call');
    for (const words of ['bob@example.org', 'correct horse', 'Lunch on Friday', 'Shall we meet', 'ann@example.org']) expect(said, words).not.toContain(words);
    // A builder's command is refused before anything is asked.
    const loginsBefore = logs(IMAP).match(/logins \d+/g)?.pop();
    const { run } = await hub('POST', '/api/chat/messages', { text: 'Look at the mail [fake:run mail.sh]', conversation: 'builder' }, cookie);
    const built = await runEnd(run.id);
    expect(built).toContain('list=1');
    expect(built).not.toContain('INBOX: 5 mails');
    await sleep(500);
    expect(logs(IMAP).match(/logins \d+/g)?.pop()).toBe(loginsBefore);
    // Read only: no SELECT, no flag set, nothing moved, no FETCH without PEEK.
    expect(logs(IMAP)).not.toContain('change ');
  }, 10 * 60_000);

  it('a routine takes the plan out of its mail, as if the person had attached it, and the tile proposes what it reads; no other run gets it', async () => {
    writeRepo('plan.sh', [
      '#!/bin/sh',
      'node bin/board mail search Station --folder Plans 2>&1 | grep -o "812-1"',
      'saved=$(node bin/board mail save 812-1 1 --folder Plans 2>&1); echo "saved=$?"',
      'path=$(echo "$saved" | head -n 1); echo "$path"',
      'echo "$saved" | grep -o "\\[[a-z_]*\\]"',
      'node bin/board mail save 812-1 2 --folder Plans 2>&1 | grep -o "\\[no_attachment\\]"',
      'case "$path" in /files/*) node bin/board data propose roster --file "$path" 2>&1; echo "proposed=$?";; esac',
      '',
    ].join('\n'));
    await until('the tile at the hub', async () => (await fetch(`${hubUrl}/api/data/roster`, { headers: { cookie } })).ok);
    await hub('PUT', '/api/data/roster', { name: 'Robin Sommer' }, cookie);
    const routine = await hub('POST', '/api/routines', { title: 'Plan', prompt: 'Take the plan in [fake:run plan.sh]', schedule: { kind: 'daily', times: ['18:00'] } }, cookie);
    const byRoutine = async () => runEnd((await hub('POST', `/api/routines/${routine.id}/run`, undefined, cookie)).run.id);
    const text = await byRoutine();
    expect(text).toContain('saved=0');
    const saved = /\/files\/uploads\/\d{4}-\d{2}-\d{2}\/roster-2027-01\.xlsx/.exec(text)?.[0];
    expect(saved, text).toBeDefined();
    expect(text).toContain('[no_attachment]');
    expect(text).toContain('proposed=0');
    // As the writer of attached files leaves it: work's, readable by all, the bytes that were sent.
    expect(must(['exec', '--user', 'quiet', '--workdir', '/', W, 'stat', '-c', '%U %a', saved!]).trim()).toBe('work 644');
    const sent = fs.readFileSync(path.join(EXAMPLE, 'roster-2027-01.xlsx'));
    expect(must(['exec', '--user', 'quiet', '--workdir', '/', W, 'base64', '-w0', saved!]).trim()).toBe(sent.toString('base64'));
    const { intakes } = (await hub('GET', '/mock/intakes')) as { intakes: Array<{ body: Record<string, any> }> };
    expect(intakes).toHaveLength(1);
    expect(intakes[0]!.body).toMatchObject({ widget: 'roster', from: 'roster-2027-01.xlsx', data: { name: 'Robin Sommer' } });

    // A builder's command, and a routine that may open web pages: refused, and the server is not asked.
    const logins = () => logs(IMAP).match(/logins \d+/g)?.pop();
    await sleep(500);
    const before = logins();
    const { run } = await hub('POST', '/api/chat/messages', { text: 'Take the plan in [fake:run plan.sh]', conversation: 'builder' }, cookie);
    expect(await runEnd(run.id)).toMatch(/saved=1[\s\S]*\[not_for_builder\]/);
    await hub('PUT', `/mock/internet/${H}`, { routine: 'open' });
    expect(await byRoutine()).toMatch(/saved=1[\s\S]*\[web_open\]/);
    await hub('PUT', `/mock/internet/${H}`, { routine: 'off' });
    await sleep(500);
    expect(logins()).toBe(before);
    expect(must(['exec', '--user', 'quiet', '--workdir', '/', W, 'find', '/files/uploads', '-type', 'f']).trim()).toBe(saved);
    expect(logs(IMAP)).not.toContain('change ');
    expect(logs(W)).not.toMatch(/roster-2027|Station Office|Robin Sommer/);
  }, 10 * 60_000);

  it('imap reaches port 993 of a public address and nothing else; quiet and a project\'s user do not reach port 993', () => {
    const hubIp = (JSON.parse(must(['inspect', '-f', '{{json .NetworkSettings.Networks}}', HUB])) as Record<string, { IPAddress: string }>)[NET]!.IPAddress;
    expect(reach('imap', IMAP_IP, 993)).toBe('connected');
    expect(reach('imap', IMAP_IP, 8993)).toBe('ConnectionRefusedError');
    expect(reach('imap', hubIp, 4400)).toBe('ConnectionRefusedError');
    // No name lookup: Docker's resolver is on the loopback, which the rule closes.
    expect(reach('imap', HUB, 4400)).toBe('gaierror');
    // The stand-in's other port is there: work, whose reach is as it was, gets to it.
    expect(reach('work', IMAP_IP, 8993)).toBe('connected');
    for (const user of ['quiet', 'project1']) expect(reach(user, IMAP_IP, 993), user).not.toBe('connected');
    expect(must(['exec', '--user', '0', W, '/usr/sbin/nft', 'list', 'table', 'inet', 'board-imap'])).toMatch(/tcp dport 993 accept/);
  });

  it('keeps the connection in a file only the runner reads, and the helper starts only by its service', () => {
    expect(must(['exec', '--user', 'runner', W, 'stat', '-c', '%U:%G %a', '/home/runner/.board/mail.json']).trim()).toBe('runner:runner 600');
    for (const user of ['quiet', 'work', 'script', 'imap', 'claude']) {
      expect(py(user, 'import sys\ntry:\n    open(sys.argv[1]).read(1)\n    print("READ")\nexcept OSError as e:\n    print(type(e).__name__)', ['/home/runner/.board/mail.json']).stdout.trim(), user).not.toBe('READ');
    }
    expect(must(['exec', '--user', 'runner', W, 'id', '-Gn', 'imap']).trim()).toBe('imap');
  });
});
