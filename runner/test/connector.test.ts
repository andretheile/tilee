// The connector (BOARD_ROLE=connector) without Docker: what it keeps of a tile (files by the digest
// the person said yes to, refused on a mismatch), the rules file it writes and the start program
// checks (board-start --connector, loaded as a module, without root), and the runner as a connector
// against a small stand-in hub: fetch, schedule, a refresh trigger, a secret set, an approval change
// that ends it with 75, and a script that writes another tile's data, refused.
//
// The packet filter itself, the users home1 to home4 and the restart of the container are in
// connector-container.test.ts (BOARD_CONTAINER_TEST=1).

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Connector, RESTART_CODE } from '../src/connector.ts';
import {
  approvedTiles,
  checkedFiles,
  filesOnDisk,
  NO_RULES,
  placeFiles,
  reachEnv,
  readRules,
  requirementsProblem,
  rulesFor,
  rulesText,
  sameRules,
  TileRefused,
  writeRules,
  type ApprovedTile,
} from '../src/connector-tiles.ts';
import { plainExec } from '../src/exec.ts';
import { HubClient } from '../src/hub.ts';
import { tileRunDigest, type TileRunFile } from '@tilee/rules/tile-runs';
import { pageEncryptSecret } from './agents-helpers.ts';
import { cleanupTmp, memoryLogger, RUNNER_DIR, TEMPLATE_DIR, tmpDir } from './helpers.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const TOKEN = `bc_${'A'.repeat(43)}`;

function file(p: string, text: string, exec = false): TileRunFile {
  return { path: p, exec, bytes: Buffer.from(text) };
}

function sent(files: TileRunFile[]) {
  return files.map((f) => ({ path: f.path, exec: f.exec, content: f.bytes.toString('base64') }));
}

async function waitFor<T>(what: string, fn: () => T | undefined | null | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

// ---------------------------------------------------------------- the tile store

describe('a tile\'s files at the connector', () => {
  const files = [file('widget.json', '{"title":"Plug"}'), file('refresh.mjs', 'console.log(1)\n', true), file('lib/parse.mjs', 'export {}\n')];
  const digest = tileRunDigest(files);

  it('are taken when their digest, computed anew, is the one said yes to', () => {
    const got = checkedFiles({ widget: 'plug', digest, files: sent(files) }, digest);
    expect(tileRunDigest(got)).toBe(digest);
  });

  it('are refused when one byte, a file\'s mode or a file more differs, and when the hub names the digest but sends others', () => {
    const changed = sent(files);
    changed[1] = { ...changed[1]!, content: Buffer.from('console.log(2)\n').toString('base64') };
    expect(() => checkedFiles({ files: changed }, digest)).toThrow(TileRefused);
    expect(() => checkedFiles({ files: changed }, digest)).toThrow(/not .*the one the person said yes to/);
    const mode = sent(files).map((f) => (f.path === 'refresh.mjs' ? { ...f, exec: false } : f));
    expect(() => checkedFiles({ files: mode }, digest)).toThrow(TileRefused);
    expect(() => checkedFiles({ files: [...sent(files), { path: 'extra.sh', exec: true, content: '' }] }, digest)).toThrow(TileRefused);
    expect(() => checkedFiles({ digest, files: sent(files) }, '0'.repeat(64))).toThrow(TileRefused);
  });

  it('are refused with a path outside the folder, a dot name, index.html or a name twice', () => {
    for (const bad of ['../x', '/etc/passwd', 'a/../../x', '.hidden', 'a/.git/config', 'index.html', 'a\\b']) {
      const list = [...sent(files), { path: bad, exec: false, content: '' }];
      expect(() => checkedFiles({ files: list }, digest), bad).toThrow(TileRefused);
    }
    expect(() => checkedFiles({ files: [...sent(files), { path: 'Widget.json', exec: false, content: '' }] }, digest)).toThrow(/twice/);
    expect(() => checkedFiles({ nothing: true }, digest)).toThrow(TileRefused);
  });

  it('go into place in one step, replacing what was there, and read back with the same digest', async () => {
    const dir = path.join(tmpDir('conn-'), 'widgets', 'plug');
    await placeFiles(dir, [file('old.txt', 'old')], null);
    await placeFiles(dir, files, null);
    expect(fs.existsSync(path.join(dir, 'old.txt'))).toBe(false);
    expect(fs.statSync(path.join(dir, 'refresh.mjs')).mode & 0o777).toBe(0o750);
    expect(fs.statSync(path.join(dir, 'widget.json')).mode & 0o777).toBe(0o640);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o750);
    expect(tileRunDigest((await filesOnDisk(dir))!)).toBe(digest);
    expect(fs.readdirSync(path.dirname(dir))).toEqual(['plug']);
    expect(await filesOnDisk(path.join(dir, 'missing'))).toBeNull();
  });
});

describe('a tile\'s requirements.txt at the connector', () => {
  it('names each package at an exact version, with extras, a marker or hashes, and nothing else', () => {
    expect(requirementsProblem('requests==2.32.3\n# a comment\n\nrich[jupyter]==13.7.1 ; python_version >= "3.10"\n')).toBeNull();
    expect(requirementsProblem(`idna==3.7 --hash=sha256:${'a'.repeat(64)}`)).toBeNull();
    for (const bad of ['requests', 'requests>=2', 'requests==2.*,<3 x', '-e .', '--index-url https://example.org/simple', '-r other.txt', './vendor/x-1.0-py3-none-any.whl', 'https://example.org/x.whl', 'x @ https://example.org/x.whl', '--extra-index-url=https://example.org']) {
      expect(requirementsProblem(bad), bad).toMatch(/exact version/);
    }
  });
});

describe('the rules the connector writes', () => {
  const tiles: ApprovedTile[] = [
    { widget: 'plug', digest: 'a'.repeat(64), reaches: { plug: '192.168.1.20' } },
    { widget: 'nas', digest: 'b'.repeat(64), reaches: { nas: '192.168.1.5', router: '192.168.1.1' } },
  ];

  it('give each tile a user of its own and keep it while the tile stays', () => {
    const first = rulesFor(tiles, NO_RULES);
    expect(first.tiles.map((t) => `${t.widget}:${t.user}`)).toEqual(['nas:home2', 'plug:home1']);
    // A new tile that sorts first does not move the others.
    const more = rulesFor([{ widget: 'a-meter', digest: 'c'.repeat(64), reaches: {} }, ...tiles], first);
    expect(more.tiles.map((t) => `${t.widget}:${t.user}`)).toEqual(['a-meter:home3', 'nas:home2', 'plug:home1']);
    // Gone: its user is free for the next one.
    const less = rulesFor([tiles[0]!, { widget: 'z', digest: 'd'.repeat(64), reaches: {} }], first);
    expect(less.tiles.map((t) => `${t.widget}:${t.user}`)).toEqual(['plug:home1', 'z:home2']);
  });

  it('are the same while only the digests change, and differ with an address', () => {
    const rules = rulesFor(tiles, NO_RULES);
    expect(sameRules(rulesFor(tiles.map((t) => ({ ...t, digest: 'e'.repeat(64) })), rules), rules)).toBe(true);
    const moved = tiles.map((t) => (t.widget === 'plug' ? { ...t, reaches: { plug: '192.168.1.21' } } : t));
    expect(sameRules(rulesFor(moved, rules), rules)).toBe(false);
    expect(rulesText(rules)).not.toMatch(/digest/);
  });

  it('take at most four tiles from the hub, and leave out what is not one', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((w) => ({ widget: w, digest: 'f'.repeat(64), reaches: {} }));
    const { tiles: got, skipped } = approvedTiles({ tiles: [...many, { widget: 'Bad', digest: 'x', reaches: {} }, { widget: 'q', digest: 'f'.repeat(64), reaches: { 'no-dash': '1.2.3.4' } }] });
    expect(got.map((t) => t.widget)).toEqual(['a', 'b', 'c', 'd']);
    expect(skipped.sort()).toEqual(['Bad', 'e', 'q']);
  });

  it('are written readable by the runner only and read back; a file that is not one reads as no rules', async () => {
    const dir = tmpDir('rules-');
    const at = path.join(dir, '.board', 'home-rules.json');
    const rules = rulesFor(tiles, NO_RULES);
    await writeRules(at, rules);
    expect(fs.statSync(at).mode & 0o777).toBe(0o600);
    expect(sameRules(await readRules(at), rules)).toBe(true);
    fs.writeFileSync(at, '{"version":1,"tiles":[{"widget":"plug","user":"root","reaches":{}}]}');
    expect(await readRules(at)).toEqual(NO_RULES);
    expect(await readRules(path.join(dir, 'missing.json'))).toEqual(NO_RULES);
  });

  it('give a script its places as BOARD_REACH_<NAME>', () => {
    expect(reachEnv({ plug: '192.168.1.20', router_2: '10.0.0.1' })).toEqual({ BOARD_REACH_PLUG: '192.168.1.20', BOARD_REACH_ROUTER_2: '10.0.0.1' });
  });
});

// ---------------------------------------------------------------- board-start's strict check

/** Calls board-start's functions (loaded as a module, nothing run as root) with `input` as JSON. */
function boardStart(program: string, input: unknown): { ok: boolean; out: unknown } {
  const loader = [
    'import importlib.machinery, importlib.util, json, sys, os',
    `l = importlib.machinery.SourceFileLoader('board_start', ${JSON.stringify(path.join(RUNNER_DIR, 'exec', 'board-start'))})`,
    "s = importlib.util.spec_from_loader('board_start', l); m = importlib.util.module_from_spec(s); l.exec_module(m)",
    'arg = json.loads(sys.stdin.read())',
    'try:',
    ...program.split('\n').map((line) => `    ${line}`),
    '    print(json.dumps({"ok": True, "out": out}))',
    'except m.RulesError as e:',
    '    print(json.dumps({"ok": False, "out": str(e)}))',
  ].join('\n');
  return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', loader], { input: JSON.stringify(input), encoding: 'utf8' })) as { ok: boolean; out: unknown };
}

const UIDS = { home1: 1401, home2: 1402, home3: 1403, home4: 1404 };

describe('board-start --connector\'s check of the rules file', () => {
  const parse = 'out = [[u, w, [str(n) for n in nets]] for u, w, nets in m.parse_home_rules(arg)]';

  it('takes the runner\'s rules, and sets each user\'s exact addresses before the reject of all four', () => {
    const rules = rulesText(rulesFor([{ widget: 'plug', digest: 'a'.repeat(64), reaches: { plug: '192.168.1.20', lan: '192.168.1.0/30', v6: 'fd00::20' } }], NO_RULES));
    expect(boardStart(parse, rules)).toEqual({ ok: true, out: [['home1', 'plug', ['192.168.1.0/30', '192.168.1.20/32', 'fd00::20/128']]] });
    const text = boardStart(`out = m.home_rules_text(m.parse_home_rules(arg), ${JSON.stringify(UIDS)}, 1003, [m.ipaddress.ip_address('127.0.0.11'), m.ipaddress.ip_address('192.168.1.1')])`, rules).out as string;
    const lines = text.split('\n').map((l) => l.trim());
    const own = lines.indexOf('meta skuid 1401 ip daddr { 192.168.1.0/30, 192.168.1.20/32 } accept');
    const reject = lines.indexOf('meta skuid { 1401, 1402, 1403, 1404 } counter reject');
    expect(own).toBeGreaterThan(0);
    expect(lines).toContain('meta skuid 1401 ip6 daddr { fd00::20/128 } accept');
    expect(reject).toBeGreaterThan(own);
    // No other user has an accept, and none of them a name server.
    expect(lines.filter((l) => /skuid 140[2-4] .*accept/.test(l))).toEqual([]);
    // work asks the name servers and is refused the home ranges.
    expect(lines).toContain('meta skuid 1003 ip daddr { 127.0.0.11, 192.168.1.1 } meta l4proto { tcp, udp } th dport 53 accept');
    expect(lines).toContain('meta skuid 1003 ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } counter reject');
    expect(lines).toContain('meta skuid 1003 ip6 daddr { fc00::/7, fe80::/10 } counter reject');
    expect(lines.indexOf('meta skuid 1003 ip daddr { 127.0.0.11, 192.168.1.1 } meta l4proto { tcp, udp } th dport 53 accept')).toBeLessThan(lines.indexOf('meta skuid 1003 ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } counter reject'));
  });

  it('takes a range given with an address inside it as that range, as the hub does', () => {
    const raw = JSON.stringify({ version: 1, tiles: [{ widget: 'plug', user: 'home1', reaches: { lan: '192.168.1.20/24' } }] });
    expect(boardStart(parse, raw)).toEqual({ ok: true, out: [['home1', 'plug', ['192.168.1.0/24']]] });
  });

  it('with no tile, every home user is refused everything', () => {
    const text = boardStart(`out = m.home_rules_text(m.parse_home_rules(arg), ${JSON.stringify(UIDS)}, 1003, [])`, rulesText(NO_RULES)).out as string;
    expect(text).not.toMatch(/skuid 140\d .*accept/);
    expect(text).toMatch(/meta skuid \{ 1401, 1402, 1403, 1404 \} counter reject/);
  });

  it('refuses a name, an address outside the home ranges, a user twice or not one, too many places or tiles, and anything more', () => {
    const tile = (over: Record<string, unknown>) => JSON.stringify({ version: 1, tiles: [{ widget: 'plug', user: 'home1', reaches: { plug: '192.168.1.20' }, ...over }] });
    const refused: Array<[string, string, RegExp]> = [
      ['a host name', tile({ reaches: { plug: 'plug.fritz.box' } }), /names are not taken/],
      ['an address on the internet', tile({ reaches: { plug: '93.184.216.34' } }), /not inside the ranges/],
      ['loopback', tile({ reaches: { plug: '127.0.0.1' } }), /not inside the ranges/],
      ['everything', tile({ reaches: { plug: '0.0.0.0/0' } }), /not inside the ranges/],
      ['a range larger than a home range', tile({ reaches: { plug: '192.0.0.0/2' } }), /not inside the ranges/],
      ['a prefix too long', tile({ reaches: { plug: '192.168.1.0/33' } }), /no IP address or range/],
      ['a zone', tile({ reaches: { plug: 'fe80::1%eth0' } }), /no IP address or range/],
      ['root as the user', tile({ user: 'root' }), /user of its own/],
      ['work as the user', tile({ user: 'work' }), /user of its own/],
      ['a place that is no name', tile({ reaches: { 'Plug!': '192.168.1.20' } }), /places by name/],
      ['nine places', tile({ reaches: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, `192.168.1.${i + 1}`])) }), /at most 8/],
      ['a key more', tile({ digest: 'x' }), /"widget", "user", "reaches"/],
      ['not JSON', '{', /not JSON/],
      ['another version', JSON.stringify({ version: 2, tiles: [] }), /version/],
      ['one user twice', JSON.stringify({ version: 1, tiles: [{ widget: 'a', user: 'home1', reaches: {} }, { widget: 'b', user: 'home1', reaches: {} }] }), /user of its own/],
      ['one tile twice', JSON.stringify({ version: 1, tiles: [{ widget: 'a', user: 'home1', reaches: {} }, { widget: 'a', user: 'home2', reaches: {} }] }), /each once/],
      ['five tiles', JSON.stringify({ version: 1, tiles: ['a', 'b', 'c', 'd', 'e'].map((w, i) => ({ widget: w, user: `home${(i % 4) + 1}`, reaches: {} })) }), /more than 4/],
    ];
    for (const [what, raw, why] of refused) {
      const got = boardStart(parse, raw);
      expect(got.ok, what).toBe(false);
      expect(got.out, what).toMatch(why);
    }
  });

  it('reads the file only when it is a plain file of the runner\'s that nobody else may write, never through a link', () => {
    const dir = tmpDir('rules-');
    const at = path.join(dir, 'home-rules.json');
    const read = `out = [w for _u, w, _n in (m.read_home_rules(arg, owner=os.getuid()) or [])]`;
    expect(boardStart(read, at)).toEqual({ ok: true, out: [] });
    fs.writeFileSync(at, rulesText(rulesFor([{ widget: 'plug', digest: 'a'.repeat(64), reaches: { plug: '10.0.0.2' } }], NO_RULES)), { mode: 0o600 });
    expect(boardStart(read, at)).toEqual({ ok: true, out: ['plug'] });
    fs.chmodSync(at, 0o620);
    expect(boardStart(read, at)).toMatchObject({ ok: false, out: expect.stringMatching(/only the runner may write/) });
    fs.chmodSync(at, 0o600);
    expect(boardStart(`out = m.read_home_rules(arg, owner=os.getuid() + 1)`, at)).toMatchObject({ ok: false, out: expect.stringMatching(/only the runner may write/) });
    const link = path.join(dir, 'link.json');
    fs.symlinkSync(at, link);
    expect(boardStart(read, link)).toMatchObject({ ok: false, out: expect.stringMatching(/cannot be opened/) });
    fs.writeFileSync(at, ' '.repeat(64 * 1024 + 1));
    expect(boardStart(read, at)).toMatchObject({ ok: false, out: expect.stringMatching(/larger than 64 KB/) });
  });

  it('names the kernel modules it needs when the filter cannot be set', () => {
    const source = fs.readFileSync(path.join(RUNNER_DIR, 'exec', 'board-start'), 'utf8');
    expect(source).toMatch(/NFT_MODULES = 'nf_tables, nf_conntrack, nft_ct, nft_reject and nft_reject_inet'/);
    expect(source).toMatch(/these modules of the computer\\'s kernel: \{NFT_MODULES\}/);
  });
});

// The start program is root WITHOUT DAC_OVERRIDE or DAC_READ_SEARCH: to the runner's home (0700,
// runner's) it is a stranger, as any other user is. So everything it does there is done as runner
// (as_runner). A developer who is not root stands where that root stands before a folder of mode 0.
describe('board-start --connector reads the runner\'s files as runner', () => {
  it('touches the token file and the rules file only inside a task given to as_runner', () => {
    const check = [
      'import ast',
      `tree = ast.parse(open(${JSON.stringify(path.join(RUNNER_DIR, 'exec', 'board-start'))}).read())`,
      'out = []',
      "FILES = {'CONNECTOR_TOKEN_FILE', 'RULES_FILE'}",
      "funcs = {f.name: f for f in tree.body if isinstance(f, ast.FunctionDef)}",
      "for name in ('connector_main', 'connector_filter', 'check_connector_token'):",
      '    def walk(node, inside):',
      "        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'as_runner':",
      '            inside = True',
      '        if isinstance(node, ast.Call) and not inside:',
      '            names = {n.id for a in node.args for n in ast.walk(a) if isinstance(n, ast.Name)}',
      "            if names & FILES and not (isinstance(node.func, ast.Name) and node.func.id in ('fail', 'say')) and not (isinstance(node.func, ast.Attribute) and node.func.attr in ('say',)):",
      '                out.append(f"{name}: {ast.unparse(node)[:120]}")',
      '        for child in ast.iter_child_nodes(node):',
      '            walk(child, inside)',
      '    walk(funcs[name], False)',
    ].join('\n');
    expect(boardStart(check, null)).toEqual({ ok: true, out: [] });
  });

  it('runs a task with another user\'s ids and gives back its answer, its refusal or its failure', () => {
    const run = (task: string) => boardStart(`out = m.as_runner(${task}, drop=lambda user: None)`, null);
    expect(run("lambda: ['a', 1]")).toEqual({ ok: true, out: ['a', 1] });
    expect(run('lambda: None')).toEqual({ ok: true, out: null });
    expect(run("lambda: (_ for _ in ()).throw(m.RulesError('not right'))")).toEqual({ ok: false, out: 'not right' });
    expect(() => run("lambda: open('/nonexistent/x')")).toThrow(/FileNotFoundError/);
    // A child that could not become the user answers nothing: a refusal, not a hang.
    expect(boardStart("out = m.as_runner(lambda: 1, drop=lambda user: os._exit(70))", null)).toMatchObject({ ok: false, out: expect.stringMatching(/ended without an answer/) });
  });

  it.skipIf(process.getuid?.() === 0)('tells a token file that is missing from one it cannot read, and says which to the person', () => {
    const dir = tmpDir('token-');
    const board = path.join(dir, '.board');
    fs.mkdirSync(board, { mode: 0o700 });
    const token = path.join(board, 'connector-token');
    expect(boardStart('out = m.token_state(arg)', token)).toEqual({ ok: true, out: 'missing' });
    fs.writeFileSync(token, `${TOKEN}\n`, { mode: 0o600 });
    expect(boardStart('out = m.token_state(arg)', token)).toEqual({ ok: true, out: 'ok' });
    fs.symlinkSync(token, path.join(board, 'link'));
    expect(boardStart('out = m.token_state(arg)', path.join(board, 'link'))).toEqual({ ok: true, out: 'not a plain file' });
    // Where root without DAC_OVERRIDE stood: before the runner's home of mode 0700.
    fs.chmodSync(board, 0o000);
    try {
      expect(boardStart('out = m.token_state(arg)', token)).toEqual({ ok: true, out: 'unreadable: Permission denied' });
      expect(boardStart('out = m.read_home_rules(arg)', path.join(board, 'home-rules.json'))).toEqual({ ok: false, out: 'it cannot be opened (Permission denied)' });
    } finally {
      fs.chmodSync(board, 0o700);
    }
    const said = (state: string) => spawnSync('python3', ['-I', '-B', '-c', `import importlib.machinery, importlib.util\nl = importlib.machinery.SourceFileLoader('b', ${JSON.stringify(path.join(RUNNER_DIR, 'exec', 'board-start'))})\ns = importlib.util.spec_from_loader('b', l); m = importlib.util.module_from_spec(s); l.exec_module(m)\nm.check_connector_token(${JSON.stringify(state)})\nprint('passed')`], { encoding: 'utf8' });
    expect(said('missing').stderr).toMatch(/token is not in \/home\/runner\/\.board\/connector-token/);
    expect(said('unreadable: Permission denied').stderr).toMatch(/is there, but the runner cannot read it \(unreadable: Permission denied\)/);
    expect(said('ok').stdout).toContain('passed');
  });
});

// ---------------------------------------------------------------- the runner as a connector

interface Hub {
  url: string;
  tiles: Array<{ widget: string; digest: string; reaches: Record<string, string> }>;
  files: Map<string, unknown>;
  data: Map<string, unknown>;
  dataWrites: string[];
  results: Array<{ id: string; ok: boolean; message: string }>;
  secretReports: Array<{ secrets: Array<{ name: string }>; publicKey: unknown }>;
  statuses: Array<Record<string, { ok?: boolean | null; message?: string }>>;
  fileAsks: string[];
  auth: string[];
  trigger(t: Record<string, unknown>): void;
  connected(): boolean;
}

async function connectorHub(): Promise<Hub> {
  const streams = new Set<http.ServerResponse>();
  const hub: Omit<Hub, 'url'> = {
    tiles: [],
    files: new Map(),
    data: new Map(),
    dataWrites: [],
    results: [],
    secretReports: [],
    statuses: [],
    fileAsks: [],
    auth: [],
    trigger: (t) => {
      for (const res of streams) res.write(`event: trigger\ndata: ${JSON.stringify(t)}\n\n`);
    },
    connected: () => streams.size > 0,
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://hub');
    hub.auth.push(String(req.headers.authorization ?? ''));
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const body = text ? (JSON.parse(text) as unknown) : undefined;
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: { code: 'unauthorized', message: 'no' } });
    const p = url.pathname;
    if (p === '/api/connector/triggers') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': hello\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      res.on('close', () => streams.delete(res));
      return;
    }
    if (p === '/api/connector/tiles' && req.method === 'GET') return json(200, { tiles: hub.tiles });
    const files = /^\/api\/connector\/tiles\/([^/]+)\/files$/.exec(p);
    if (files && req.method === 'GET') {
      hub.fileAsks.push(`${files[1]}@${url.searchParams.get('digest')}`);
      const answer = hub.files.get(files[1]!);
      return answer ? json(200, answer) : json(404, { error: { code: 'unknown_widget', message: 'no' } });
    }
    if (p === '/api/connector/refresh-status' && req.method === 'GET') return json(200, { widgets: {} });
    if (p === '/api/connector/refresh-status' && req.method === 'PUT') {
      hub.statuses.push((body as { widgets: Hub['statuses'][number] }).widgets);
      return json(200, { ok: true });
    }
    if (p === '/api/connector/secrets' && req.method === 'PUT') {
      hub.secretReports.push(body as Hub['secretReports'][number]);
      return json(200, { ok: true });
    }
    const result = /^\/api\/connector\/triggers\/([^/]+)\/result$/.exec(p);
    if (result && req.method === 'POST') {
      hub.results.push({ id: decodeURIComponent(result[1]!), ...(body as { ok: boolean; message: string }) });
      return json(200, { ok: true });
    }
    const data = /^\/api\/data\/([^/]+)$/.exec(p);
    if (data) {
      if (req.method === 'PUT') {
        hub.dataWrites.push(data[1]!);
        hub.data.set(data[1]!, body);
        return json(200, { updatedAt: new Date().toISOString() });
      }
      return json(200, { data: hub.data.get(data[1]!) ?? null, updatedAt: null });
    }
    return json(404, { error: { code: 'not_found', message: `${req.method} ${p}` } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        for (const res of streams) res.destroy();
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return Object.assign(hub, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
}

// The plug's script writes what it was given: its place's address, and whether its secret is there.
const PLUG_SCRIPT = `#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
const board = new URL('../../bin/board', import.meta.url).pathname;
const value = JSON.stringify({ address: process.env.BOARD_REACH_PLUG ?? null, password: Boolean(process.env.PLUG_PASSWORD), at: Date.now() });
execFileSync(process.execPath, [board, 'data', 'set', 'plug', '-'], { input: value, stdio: ['pipe', 'inherit', 'inherit'] });
`;

// The nosy tile's script tries to write the plug's data, then writes its own with what it was told.
const NOSY_SCRIPT = `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
const board = new URL('../../bin/board', import.meta.url).pathname;
const tried = spawnSync(process.execPath, [board, 'data', 'set', 'plug', '-'], { input: '{"address":"stolen"}', encoding: 'utf8' });
const other = spawnSync(process.execPath, [board, 'secrets'], { encoding: 'utf8' });
const own = JSON.stringify({ status: tried.status, said: tried.stderr, check: other.stderr, reach: process.env.BOARD_REACH_PLUG ?? null });
const done = spawnSync(process.execPath, [board, 'data', 'set', 'nosy', '-'], { input: own, encoding: 'utf8' });
process.exit(done.status ?? 1);
`;

function tileFiles(widget: string, script: string, secrets: string[] = []): TileRunFile[] {
  return [
    file('widget.json', JSON.stringify({ version: 1, title: widget, runsAt: 'home', reaches: [{ name: widget, label: 'Its address' }], refresh: { command: './refresh.mjs', every: '1h', ...(secrets.length ? { secrets } : {}) } })),
    file('refresh.mjs', script, true),
  ];
}

function offer(hub: Hub, widget: string, files: TileRunFile[], reaches: Record<string, string>) {
  const digest = tileRunDigest(files);
  hub.tiles = [...hub.tiles.filter((t) => t.widget !== widget), { widget, digest, reaches }].sort((a, b) => (a.widget < b.widget ? -1 : 1));
  hub.files.set(widget, { widget, digest, files: sent(files) });
  return digest;
}

async function startConnector(hub: Hub, opts: { rules?: 'from-hub' | 'none'; dir?: string } = {}) {
  const dir = opts.dir ?? tmpDir('connector-');
  const workspaceDir = path.join(dir, 'workspace');
  const homeDir = path.join(dir, 'home');
  fs.mkdirSync(workspaceDir, { recursive: true });
  const rulesFile = path.join(homeDir, '.board', 'home-rules.json');
  if ((opts.rules ?? 'from-hub') === 'from-hub') await writeRules(rulesFile, rulesFor(approvedTiles({ tiles: hub.tiles }).tiles, await readRules(rulesFile)));
  const log = memoryLogger();
  const restarts: string[] = [];
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, LANG: 'C.UTF-8' };
  const connector = new Connector({
    hub: new HubClient(hub.url, TOKEN),
    log,
    exec: plainExec(homeDir),
    workspaceDir,
    templateDir: TEMPLATE_DIR,
    rulesFile,
    secretsFile: path.join(homeDir, '.board', 'secrets.json'),
    scriptEnv: env,
    onRestart: (reason) => restarts.push(reason),
    timings: { retryMinMs: 50, retryMaxMs: 200, refreshTimeLimitMs: 20_000 },
  });
  await connector.start();
  cleanups.push(() => connector.stop());
  return { connector, log, restarts, dir, workspaceDir, rulesFile };
}

describe('the runner as a connector', () => {
  it('fetches the tiles said yes to, runs each with its places, and carries out a refresh trigger', async () => {
    const hub = await connectorHub();
    const digest = offer(hub, 'plug', tileFiles('plug', PLUG_SCRIPT), { plug: '192.168.1.20' });
    const { log, workspaceDir, restarts } = await startConnector(hub);

    const first = await waitFor('the plug\'s data', () => hub.data.get('plug') as { address: string; at: number } | undefined);
    expect(first.address).toBe('192.168.1.20');
    expect(hub.fileAsks).toEqual([`plug@${digest}`]);
    expect(log.has('connector.connected')).toBe(true);
    expect(fs.readFileSync(path.join(workspaceDir, 'widgets', 'plug', 'refresh.mjs'), 'utf8')).toBe(PLUG_SCRIPT);
    expect(hub.auth.every((a) => a === `Bearer ${TOKEN}`)).toBe(true);
    // Its status goes to the hub.
    await waitFor('a status of the plug', () => hub.statuses.some((s) => s.plug?.ok === true));

    hub.trigger({ id: 'tr-1', type: 'refresh', widget: 'plug' });
    const answer = await waitFor('the refresh\'s answer', () => hub.results.find((r) => r.id === 'tr-1'));
    expect(answer.ok).toBe(true);
    expect((hub.data.get('plug') as { at: number }).at).toBeGreaterThan(first.at);

    // A trigger a connector does not know is answered, not carried out.
    hub.trigger({ id: 'tr-2', type: 'run', conversation: 'c1' });
    expect((await waitFor('the answer', () => hub.results.find((r) => r.id === 'tr-2'))).ok).toBe(false);
    // The files fetched once; a tiles trigger with nothing new fetches nothing again.
    hub.trigger({ id: 'tr-3', type: 'tiles' });
    await waitFor('the tiles answer', () => hub.results.find((r) => r.id === 'tr-3'));
    expect(hub.fileAsks).toHaveLength(1);
    expect(restarts).toEqual([]);
  });

  it('refuses files whose digest is not the one said yes to, and writes none of them', async () => {
    const hub = await connectorHub();
    const files = tileFiles('plug', PLUG_SCRIPT);
    offer(hub, 'plug', files, { plug: '192.168.1.20' });
    // The hub (or someone in its place) sends other files under the approved digest.
    const other = tileFiles('plug', '#!/usr/bin/env node\nconsole.log("something else")\n');
    hub.files.set('plug', { widget: 'plug', digest: tileRunDigest(files), files: sent(other) });
    const { log, workspaceDir } = await startConnector(hub);
    const refused = await waitFor('the refusal', () => log.events.find((e) => e.event === 'connector.tile-refused'));
    expect(String(refused.fields.error)).toMatch(/the one the person said yes to/);
    expect(fs.existsSync(path.join(workspaceDir, 'widgets', 'plug'))).toBe(false);
    await waitFor('the plug\'s status', () => hub.statuses.some((s) => s.plug?.ok === false && /said yes to/.test(String(s.plug.message))));
    expect(hub.data.has('plug')).toBe(false);
  });

  it('keeps a secret set from the page for its own key, reports it, and gives it to the script that declares it', async () => {
    const hub = await connectorHub();
    offer(hub, 'plug', tileFiles('plug', PLUG_SCRIPT, ['PLUG_PASSWORD']), { plug: '192.168.1.20' });
    await startConnector(hub);
    const report = await waitFor('the first secrets report', () => hub.secretReports[0]);
    expect(report.secrets).toEqual([]);
    await waitFor('the first run', () => hub.data.get('plug'));
    // Until that run is over and reported: a refresh asked for while the script still runs is
    // answered with that run, which started before the secret was there.
    await waitFor('the first run\'s status', () => hub.statuses.some((s) => s.plug?.ok === true));
    const sealed = await pageEncryptSecret(report.publicKey as Parameters<typeof pageEncryptSecret>[0], 'PLUG_PASSWORD', 'made-up-password-123');
    hub.trigger({ id: 'tr-s', type: 'secret-set', name: 'PLUG_PASSWORD', ...sealed });
    expect((await waitFor('the secret\'s answer', () => hub.results.find((r) => r.id === 'tr-s'))).ok).toBe(true);
    await waitFor('a report that names it', () => hub.secretReports.find((r) => r.secrets.some((s) => s.name === 'PLUG_PASSWORD')));
    hub.trigger({ id: 'tr-r', type: 'refresh', widget: 'plug' });
    await waitFor('the refresh', () => hub.results.find((r) => r.id === 'tr-r'));
    expect((hub.data.get('plug') as { password: boolean }).password).toBe(true);
    expect(JSON.stringify(hub.secretReports)).not.toContain('made-up-password-123');
    hub.trigger({ id: 'tr-d', type: 'secret-delete', name: 'PLUG_PASSWORD' });
    expect((await waitFor('the delete\'s answer', () => hub.results.find((r) => r.id === 'tr-d'))).ok).toBe(true);
    await waitFor('a report without it', () => hub.secretReports.at(-1)!.secrets.length === 0);
  });

  it('writes new rules and asks to start again (75) when a tile is said yes to or its address changes; the next start runs it', async () => {
    const hub = await connectorHub();
    const dir = tmpDir('connector-');
    // No rules yet: the start program set none, and the hub names a tile.
    offer(hub, 'plug', tileFiles('plug', PLUG_SCRIPT), { plug: '192.168.1.20' });
    const first = await startConnector(hub, { rules: 'none', dir });
    await waitFor('the restart', () => first.restarts.length > 0);
    expect(RESTART_CODE).toBe(75);
    expect(first.log.events.find((e) => e.event === 'connector.restart')?.fields).toMatchObject({ code: 75, tiles: 'plug:home1' });
    expect(hub.fileAsks).toEqual([]);
    expect(hub.data.has('plug')).toBe(false);
    expect((await readRules(first.rulesFile)).tiles).toEqual([{ widget: 'plug', user: 'home1', reaches: { plug: '192.168.1.20' } }]);
    await first.connector.stop();

    // The container started again with those rules: the tile runs.
    const second = await startConnector(hub, { rules: 'none', dir });
    await waitFor('the plug\'s data', () => hub.data.get('plug'));
    expect(second.restarts).toEqual([]);

    // The person gave another address: the runner ends again, before anything runs with the new one.
    offer(hub, 'plug', tileFiles('plug', PLUG_SCRIPT), { plug: '192.168.1.21' });
    hub.trigger({ id: 'tr-t', type: 'tiles' });
    await waitFor('the second restart', () => second.restarts.length > 0);
    expect((await readRules(second.rulesFile)).tiles[0]!.reaches).toEqual({ plug: '192.168.1.21' });
  });

  it('does not start again for rules the start program refused at this start: the tiles wait, and a change starts it again', async () => {
    const hub = await connectorHub();
    const dir = tmpDir('connector-');
    offer(hub, 'plug', tileFiles('plug', PLUG_SCRIPT), { plug: '192.168.1.20' });
    // As board-start leaves it after a refusal: the file moved aside, no rules applied.
    const refused = path.join(dir, 'home', '.board', 'home-rules.json.refused');
    fs.mkdirSync(path.dirname(refused), { recursive: true });
    fs.writeFileSync(refused, rulesText(rulesFor(approvedTiles({ tiles: hub.tiles }).tiles, NO_RULES)));
    const { log, restarts } = await startConnector(hub, { rules: 'none', dir });
    await waitFor('the refusal', () => log.events.find((e) => e.event === 'connector.rules-refused'));
    await waitFor('the plug\'s status', () => hub.statuses.some((s) => s.plug?.ok === false && /refused the addresses/.test(String(s.plug.message))));
    expect(restarts).toEqual([]);
    expect(hub.fileAsks).toEqual([]);
    offer(hub, 'plug', tileFiles('plug', PLUG_SCRIPT), { plug: '192.168.1.21' });
    hub.trigger({ id: 'tr-new', type: 'tiles' });
    await waitFor('a restart', () => restarts.length > 0);
  });

  it('lets a script write its own tile\'s data only: another tile\'s data and every other command answer a sentence', async () => {
    const hub = await connectorHub();
    offer(hub, 'nosy', tileFiles('nosy', NOSY_SCRIPT), { nosy: '192.168.1.30' });
    hub.data.set('plug', { address: 'mine' });
    await startConnector(hub);
    const got = await waitFor('nosy\'s data', () => hub.data.get('nosy') as { status: number; said: string; check: string; reach: string | null } | undefined);
    expect(got.status).not.toBe(0);
    expect(got.said).toMatch(/At the connector a tile's script reads and writes its own tile's data \(bin\/board data get nosy, bin\/board data set nosy\)/);
    expect(got.check).toMatch(/nothing else of bin\/board works here/);
    expect(got.reach).toBeNull();
    expect(hub.data.get('plug')).toEqual({ address: 'mine' });
    expect(hub.dataWrites).toEqual(['nosy']);
  });
});

// ---------------------------------------------------------------- compose.connector.yaml

describe('compose.connector.yaml', () => {
  const ROOT = path.resolve(RUNNER_DIR, '..');
  const compose = fs.readFileSync(path.join(ROOT, 'compose.connector.yaml'), 'utf8');
  const service = (name: string) => {
    const lines = compose.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    const start = lines.findIndex((l) => l === `  ${name}:`);
    expect(start, name).toBeGreaterThan(-1);
    const end = lines.findIndex((l, i) => i > start && /^ {0,2}\S/.test(l));
    return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
  };
  const prep = service('connector-prep');
  const connector = service('connector');

  it('prepares with no network and four rights, the token from its file and from no environment', () => {
    expect(prep).toContain('network_mode: none');
    expect(prep).toMatch(/cap_drop:\n\s+- ALL\n\s+cap_add:\n\s+- CHOWN\n\s+- DAC_OVERRIDE\n\s+- FOWNER\n\s+- FSETID/);
    expect(prep).toContain('no-new-privileges:true');
    expect(prep).toMatch(/- forward\n\s+- --connector\n\s+- --token-file\n\s+- \/run\/secrets\/connector_token/);
    expect(compose).toMatch(/^secrets:\n {2}connector_token:\n {4}file: \.\/connector-token$/m);
    expect(compose).not.toMatch(/BOARD_TOKEN|bc_[A-Za-z0-9_-]{43}/);
  });

  it('starts the workspace\'s image without agent programs as a connector, with three rights, a small memory limit and a restart on 75', () => {
    // A name of its own: a workspace on the same computer keeps its image, which has its agents.
    expect(connector).toMatch(/image: \$\{TILEE_CONNECTOR_IMAGE:-tilee-connector:local\}/);
    expect(prep).toMatch(/image: \$\{TILEE_CONNECTOR_IMAGE:-tilee-connector:local\}/);
    expect(connector).toContain('dockerfile: docker/workspace.Dockerfile');
    for (const cli of ['CLAUDE', 'CODEX', 'GROK', 'ANTIGRAVITY', 'COPILOT', 'OPENCODE']) expect(connector).toContain(`WITH_${cli}: "0"`);
    expect(connector).toContain('command: ["--connector"]');
    expect(connector).toMatch(/cap_drop:\n\s+- ALL\n\s+cap_add:\n\s+- SETUID\n\s+- SETGID\n\s+- NET_ADMIN/);
    expect(connector).toContain('restart: unless-stopped');
    expect(connector).toMatch(/mem_limit: \$\{BOARD_CONNECTOR_MEMORY:-512m\}\n\s+memswap_limit: \$\{BOARD_CONNECTOR_MEMORY:-512m\}/);
    expect(connector).not.toMatch(/ports:|privileged|docker\.sock|network_mode/);
    for (const line of connector.split('\n').filter((l) => /^\s+- \S+:\//.test(l))) expect(line).toMatch(/^\s+- connector-home:\/home$/);
  });

  it('the token file is in no build context and no commit', () => {
    for (const f of ['.dockerignore', ...fs.readdirSync(path.join(ROOT, 'docker')).filter((n) => n.endsWith('.dockerignore')).map((n) => path.join('docker', n))]) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/^connector-token$/m);
    }
    expect(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')).toMatch(/^\/connector-token$/m);
  });
});
