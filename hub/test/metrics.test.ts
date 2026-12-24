// The hub's numbers for Prometheus, on a listener of their own.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { seedHubBoard } from '../src/hub-board.ts';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { LABEL_VALUES, PROMETHEUS_CONTENT_TYPE } from '../src/metrics.ts';
import { TASK_KINDS } from '../src/workers.ts';
import { boardFiles, cookiesFrom, freePort, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';

const root = path.resolve(import.meta.dirname, '../..');
const TOKEN = 'm'.repeat(20) + '0123456789abcdefghij';

let activeHub: Hub | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  if (activeHub) {
    await activeHub.close();
    activeHub = null;
  }
});
afterAll(removeTempDirs);

async function tokenFile(text = TOKEN): Promise<string> {
  const file = path.join(await tempDir('hub-metrics-token-'), 'metrics-token');
  await fsp.writeFile(file, `${text}\n`, { mode: 0o600 });
  return file;
}

/** An address of this machine that is not a loopback one, or null. */
function outsideAddress(): string | null {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) if (entry.family === 'IPv4' && !entry.internal) return entry.address;
  }
  return null;
}

/** Every label of every sample in an exposition: name to the values seen. */
function labelsIn(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const braces = /^[a-z_][a-z0-9_]*\{(.*)\} /.exec(line);
    if (!braces) continue;
    for (const pair of braces[1]!.matchAll(/([a-z_]+)="((?:[^"\\]|\\.)*)"/g)) {
      const set = out.get(pair[1]!) ?? new Set<string>();
      set.add(pair[2]!);
      out.set(pair[1]!, set);
    }
  }
  return out;
}

describe('the settings', () => {
  it('is off by default, and on a loopback address needs no token', () => {
    const def = loadConfig({}, []);
    expect(def.metricsPort).toBeNull();
    expect(def.metricsHost).toBe('127.0.0.1');
    expect(def.metricsTokenFile).toBeNull();
    expect(loadConfig({ METRICS_PORT: '9464' }, [])).toMatchObject({ metricsPort: 9464, metricsHost: '127.0.0.1', metricsTokenFile: null });
    expect(loadConfig({ METRICS_PORT: '9464', METRICS_HOST: '127.0.0.2' }, []).metricsHost).toBe('127.0.0.2');
    expect(loadConfig({ METRICS_PORT: '9464', METRICS_HOST: '::1' }, []).metricsHost).toBe('::1');
  });

  it('refuses any other address without a token file: every interface, one network, IPv6', () => {
    for (const host of ['0.0.0.0', '::', '192.168.241.14', '10.84.0.2', '172.18.0.3', 'fd00::1']) {
      expect(() => loadConfig({ METRICS_PORT: '9464', METRICS_HOST: host }, []), host).toThrow(/METRICS_HOST .* is not a loopback address.*METRICS_TOKEN_FILE/);
    }
  });

  it('takes another address with a token file, which must hold a token; its text is never in a message', async () => {
    const good = await tokenFile();
    expect(loadConfig({ METRICS_PORT: '9464', METRICS_HOST: '192.168.241.14', METRICS_TOKEN_FILE: good }, [])).toMatchObject({ metricsHost: '192.168.241.14', metricsTokenFile: good });
    const short = await tokenFile('too-short-a-token');
    const spaced = await tokenFile(`${'a'.repeat(20)} ${'b'.repeat(20)}`);
    for (const file of [short, spaced, path.join(path.dirname(good), 'missing')]) {
      let message = '';
      try {
        loadConfig({ METRICS_PORT: '9464', METRICS_HOST: '0.0.0.0', METRICS_TOKEN_FILE: file }, []);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(`METRICS_TOKEN_FILE ${file}`);
      expect(message).not.toContain('too-short');
      expect(message).not.toContain('aaaa');
    }
  });

  it('refuses a token in the environment, a token file without a port, a host name, a wrong port and a port of the other listeners', async () => {
    expect(() => loadConfig({ METRICS_TOKEN: TOKEN }, [])).toThrow(/never in the environment/);
    const file = await tokenFile();
    expect(() => loadConfig({ METRICS_TOKEN_FILE: file }, [])).toThrow(/without METRICS_PORT/);
    expect(() => loadConfig({ METRICS_PORT: '9464', METRICS_HOST: 'localhost' }, [])).toThrow(/METRICS_HOST must be an IP address/);
    expect(() => loadConfig({ METRICS_PORT: '9464', METRICS_HOST: '127.0.0.1 bad' }, [])).toThrow(/METRICS_HOST/);
    expect(() => loadConfig({ METRICS_PORT: '0' }, [])).toThrow(/METRICS_PORT/);
    expect(() => loadConfig({ METRICS_PORT: '70000' }, [])).toThrow(/METRICS_PORT/);
    expect(() => loadConfig({ METRICS_PORT: 'abc' }, [])).toThrow(/METRICS_PORT/);
    expect(() => loadConfig({ PORT: '4400', METRICS_PORT: '4400' }, [])).toThrow(/must differ/);
    expect(() => loadConfig({ WIDGET_PORT: '4401', METRICS_PORT: '4401' }, [])).toThrow(/must differ/);
  });

  it('the hub refuses to start on another address without a token, however its settings were made', async () => {
    const dataDir = await tempDir('hub-metrics-start-');
    const hub = createHub({ ...serverConfig(dataDir, { port: await freePort(), widgetPort: await freePort() }), metricsPort: await freePort(), metricsHost: '0.0.0.0' });
    activeHub = hub;
    await expect(hub.start()).rejects.toThrow(/not a loopback address/);
  });
});

describe('compose', () => {
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

  it('compose.yaml publishes no port for the listener', () => {
    const compose = read('compose.yaml');
    const ports = /\n {4}ports:\n((?: {6}- .*\n)+)/.exec(compose)?.[1] ?? '';
    expect(ports).toContain('4400:4400');
    expect(ports).not.toMatch(/METRICS|9464/);
  });

  it('compose.metrics.yaml: an internal network of its own, the hub at one fixed address on it and listening there, the token from a file, no port', () => {
    const text = read('compose.metrics.yaml');
    expect(text).toMatch(/\nx-metrics-address: &metrics-address \$\{METRICS_ADDRESS:-192\.168\.241\.14\}\n/);
    expect(text).toMatch(/\n {2}hub:\n {4}environment:\n {6}METRICS_PORT: \$\{METRICS_PORT:-9464\}\n {6}METRICS_HOST: \*metrics-address\n/);
    expect(text).toMatch(/\n {6}METRICS_TOKEN_FILE: \/run\/secrets\/metrics-token\n/);
    expect(text).toMatch(/\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/metrics-token\n {8}target: \/run\/secrets\/metrics-token\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n/);
    expect(text).toMatch(/\n {4}networks:\n {6}metrics:\n {8}ipv4_address: \*metrics-address\n/);
    expect(text).toMatch(/\nnetworks:\n(?: {2}#.*\n)* {2}metrics:\n {4}name: board-metrics\n {4}internal: true\n/);
    expect(text).not.toMatch(/^\s*ports:/m);
    expect(text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n')).not.toMatch(/0\.0\.0\.0|::/);
    // The token file is never in git or in an image.
    expect(read('.gitignore')).toMatch(/^\/metrics-token$/m);
    expect(read('.dockerignore')).toMatch(/^metrics-token$/m);
  });

  it('compose.events.yaml: only the token of the events, from a file it never makes, which is in neither git nor an image', () => {
    const text = read('compose.events.yaml');
    expect(text).toMatch(/\n {4}environment:\n(?: {6}#.*\n)? {6}EVENTS_TOKEN_FILE: \/run\/secrets\/events-token\n {4}volumes:\n {6}- type: bind\n {8}source: \.\/events-token\n {8}target: \/run\/secrets\/events-token\n {8}read_only: true\n {8}bind:\n {10}create_host_path: false\n$/);
    expect(read('.gitignore')).toMatch(/^\/events-token$/m);
    expect(read('.dockerignore')).toMatch(/^events-token$/m);
  });
});

describe('the listener', () => {
  it('does not listen without METRICS_PORT, and neither origin serves the numbers', async () => {
    const dataDir = await tempDir('hub-metrics-off-');
    const hub = createHub({ ...serverConfig(dataDir), port: 0, widgetPort: 0 });
    activeHub = hub;
    await hub.start();

    expect(hub.metricsAddress()).toBeNull();
    const onShell = await hub.shellApp.request('http://localhost:4400/metrics');
    expect(onShell.headers.get('content-type') ?? '').not.toContain('version=0.0.4');
    const onWidget = await hub.widgetApp.request('http://localhost:4401/metrics');
    expect(onWidget.status).toBe(404);
  });

  it('with a token: every request without it, or with another, is 401 without a body, whatever its path', async () => {
    const dataDir = await tempDir('hub-metrics-token-');
    const hub = createHub({ ...serverConfig(dataDir), port: 0, widgetPort: 0, metricsPort: 0, metricsHost: '127.0.0.1', metricsTokenFile: await tokenFile() });
    activeHub = hub;
    await hub.start();
    const addr = hub.metricsAddress()!;
    const base = `http://${addr.host}:${addr.port}`;
    for (const [url, headers] of [
      [`${base}/metrics`, {}],
      [`${base}/metrics`, { authorization: `Bearer ${TOKEN.slice(1)}x` }],
      [`${base}/metrics`, { authorization: `Basic ${Buffer.from(`x:${TOKEN}`).toString('base64')}` }],
      [`${base}/metrics`, { authorization: TOKEN }],
      [`${base}/`, {}],
      [`${base}/nothing`, { authorization: 'Bearer nope' }],
    ] as const) {
      const res = await fetch(url, { headers });
      expect(res.status, `${url} ${JSON.stringify(headers)}`).toBe(401);
      expect(await res.text()).toBe('');
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    }
    const post = await fetch(`${base}/metrics`, { method: 'POST' });
    expect(post.status).toBe(401);
    const ok = await fetch(`${base}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('tilee_runners_connected 0');
    expect((await fetch(`${base}/other`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
  });

  it('on an address of every interface with a token, a caller from outside gets 401 without it', async () => {
    const outside = outsideAddress();
    if (!outside) return;
    const dataDir = await tempDir('hub-metrics-any-');
    const metricsPort = await freePort();
    const hub = createHub({ ...serverConfig(dataDir, { port: await freePort(), widgetPort: await freePort() }), metricsPort, metricsHost: '0.0.0.0', metricsTokenFile: await tokenFile() });
    activeHub = hub;
    await hub.start();
    const res = await fetch(`http://${outside}:${metricsPort}/metrics`);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('');
  });

  it('serves Prometheus 0.0.4 on its own listener, reflects live state, and names nobody', async () => {
    const dataDir = await tempDir('hub-metrics-on-');
    const hub = createHub({ ...serverConfig(dataDir), port: 0, widgetPort: 0, metricsPort: 0, metricsHost: '127.0.0.1' });
    activeHub = hub;
    await hub.start();

    const addr = hub.metricsAddress();
    expect(addr).not.toBeNull();
    const base = `http://${addr!.host}:${addr!.port}`;

    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/api/health`)).status).toBe(404);
    const post = await fetch(`${base}/metrics`, { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');

    const head = await fetch(`${base}/metrics`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe(PROMETHEUS_CONTENT_TYPE);
    expect(head.headers.get('cache-control')).toBe('no-store');
    expect(Number(head.headers.get('content-length'))).toBeGreaterThan(0);

    const code = hub.context.server!.accounts.createInvite(null);
    const signUp = await hub.shellApp.request('http://localhost:4400/api/invites/' + code + '/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4400' },
      body: JSON.stringify({ handle: 'secretperson99', name: 'Secret Person', password: 'correct horse battery' }),
    });
    expect(signUp.status).toBe(201);
    expect(cookiesFrom(signUp).cookie).toBeTruthy();

    const wsToken = hub.context.server!.accounts.createWorkspaceToken(idFor('secretperson99'));
    const files = boardFiles({
      'widgets/privatewidget99/widget.json': JSON.stringify({ version: 1, title: 'Private Widget', size: { w: 4, h: 4 } }),
      'widgets/privatewidget99/index.html': '<!doctype html><p>secret</p>',
    });
    const upload = await hub.shellApp.request('http://localhost:4400/api/workspace/snapshot/draft', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${wsToken}` },
      body: JSON.stringify({ commit: 'abc1234', files }),
    });
    expect(upload.status).toBe(200);

    const unsubscribe = hub.context.bus.subscribe(idFor('secretperson99'), () => {});
    hub.metrics.recordHttpResponse('shell', 200);
    hub.metrics.recordHttpResponse('shell', 429);

    const res = await fetch(`${base}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(PROMETHEUS_CONTENT_TYPE);
    const text = await res.text();
    unsubscribe();

    expect(text).not.toContain('secretperson99');
    expect(text).not.toContain('Secret Person');
    expect(text).not.toContain('privatewidget99');

    for (const line of text.trimEnd().split('\n')) {
      expect(line).toMatch(/^(# (HELP|TYPE) [a-z_][a-z0-9_]* .+|tilee_[a-z0-9_]+(\{[a-z_]+="[^"]*"(,[a-z_]+="[^"]*")*\})? -?[0-9]+(\.[0-9]+)?)$/);
    }

    expect(text).toContain('tilee_sse_streams_open{bus="board"} 1');
    expect(text).toContain('tilee_snapshot_cache_entries 2');
    expect(text).toContain('tilee_http_requests_total{origin="shell",status_class="2xx"} 1');
    expect(text).toContain('tilee_http_requests_total{origin="shell",status_class="4xx"} 1');
    expect(text).toContain('tilee_rate_limit_refusals_total{origin="shell"} 1');
    expect(text).toMatch(/tilee_worker_task_duration_ms_count\{task="snapshot"\} [1-9]/);
    expect(text).toMatch(/tilee_worker_task_duration_ms_bucket\{task="snapshot",le="\+Inf"\} [1-9]/);
    expect(text).toContain('# TYPE tilee_event_loop_delay_p99_ms gauge');
    expect(text).toContain('# TYPE tilee_process_resident_memory_bytes gauge');

    const after = await (await fetch(`${base}/metrics`)).text();
    expect(after).toContain('tilee_sse_streams_open{bus="board"} 0');
  });

  it('counts a real refusal for a limit (429) under the listener that answered it, and no other kind of refusal', async () => {
    const dataDir = await tempDir('hub-metrics-429-');
    const port = await freePort();
    const hub = createHub({ ...serverConfig(dataDir, { port, widgetPort: await freePort() }), metricsPort: await freePort(), metricsHost: '127.0.0.1' });
    activeHub = hub;
    await hub.start();
    let refused = 0;
    for (let i = 0; i < 125; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/api/public/no-such-link`);
      await res.arrayBuffer();
      if (res.status === 429) refused++;
    }
    expect(refused).toBeGreaterThan(0);
    const text = hub.metrics.render();
    expect(text).toContain(`tilee_rate_limit_refusals_total{origin="shell"} ${refused}`);
    expect(text).toContain('tilee_rate_limit_refusals_total{origin="widget"} 0');
    expect(text).not.toMatch(/bucket=/);
  });
});

describe('boards on the hub', () => {
  it('shows how many boards the hub keeps in memory after writing them, and their characters, without a label', async () => {
    const dataDir = await tempDir('hub-metrics-hubboards-');
    const hub = createHub({ ...serverConfig(dataDir), port: 0, widgetPort: 0 });
    activeHub = hub;
    const server = hub.context.server!;
    expect(hub.metrics.render()).toContain('tilee_hub_boards_kept 0');
    server.accounts.acceptInvite(server.accounts.createInvite(null), { handle: 'carol', name: 'Carol', password: 'not used here' });
    server.accounts.moveWorkspace(idFor('carol'), 'hub');
    await seedHubBoard(hub.context, idFor('carol'), 'en');
    const text = hub.metrics.render();
    expect(text).toContain('tilee_hub_boards_kept 1');
    expect(Number(/^tilee_hub_boards_kept_chars (\d+)$/m.exec(text)?.[1])).toBeGreaterThan(100);
    expect(text).not.toContain('carol');
  });
});

describe('what a scrape costs', () => {
  it('a scrape asks neither the database nor the disk, also on a server with a provisioner; the workspaces\' states come from the load report\'s timer', async () => {
    const dataDir = await tempDir('hub-metrics-cost-');
    const socket = path.join(dataDir, 'p.sock');
    const hub = createHub({ ...serverConfig(dataDir, { port: await freePort(), widgetPort: await freePort() }), provisionerSocket: socket });
    activeHub = hub;
    // Before the start: no report yet, so no states, and still no query.
    const asked: string[] = [];
    const note = (what: string) => () => void asked.push(what);
    const spy = () => {
      const realPrepare = DatabaseSync.prototype.prepare;
      vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
        asked.push(`prepare ${sql.replace(/\s+/g, ' ').slice(0, 60)}`);
        return realPrepare.call(this, sql);
      });
      const realExec = DatabaseSync.prototype.exec;
      vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
        asked.push(`exec ${sql.slice(0, 60)}`);
        return realExec.call(this, sql);
      });
      for (const method of ['all', 'get', 'run', 'iterate'] as const) {
        const real = StatementSync.prototype[method] as (...args: unknown[]) => unknown;
        vi.spyOn(StatementSync.prototype, method).mockImplementation(function (this: StatementSync, ...args: unknown[]) {
          asked.push(`statement ${method}`);
          return real.apply(this, args);
        } as never);
      }
      for (const name of ['readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'openSync', 'existsSync'] as const) {
        const real = fs[name] as (...args: unknown[]) => unknown;
        vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
          note(`fs.${name}`)();
          return real(...args);
        }) as never);
      }
      for (const name of ['readFile', 'readdir', 'stat', 'lstat', 'open'] as const) {
        const real = fsp[name] as (...args: unknown[]) => unknown;
        vi.spyOn(fsp, name).mockImplementation(((...args: unknown[]) => {
          note(`fsp.${name}`)();
          return real(...args);
        }) as never);
      }
    };
    spy();
    const before = hub.metrics.render();
    expect(asked).toEqual([]);
    expect(before).not.toContain('tilee_workspaces_state');
    vi.restoreAllMocks();

    await hub.start();
    await hub.context.load.write();
    spy();
    const text = hub.metrics.render();
    expect(asked).toEqual([]);
    expect(text).toContain('tilee_workspaces_state{state="awake"} 0');
  });
});

describe('labels: every value from a fixed list, never input', () => {
  it('every label of every sample is a known one, and every value is in its fixed list, after input that stands out has passed through', async () => {
    const dataDir = await tempDir('hub-metrics-labels-');
    const port = await freePort();
    const widgetPort = await freePort();
    const socket = path.join(dataDir, 'p.sock');
    const hub = createHub({ ...serverConfig(dataDir, { port, widgetPort }), provisionerSocket: socket, metricsPort: await freePort(), metricsHost: '127.0.0.1' });
    activeHub = hub;
    await hub.start();
    const odd = 'zz9label-leak';
    const code = hub.context.server!.accounts.createInvite(null);
    await hub.shellApp.request(`http://localhost:4400/api/invites/${code}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4400' },
      body: JSON.stringify({ handle: odd.replace(/-/g, ''), name: odd, password: 'correct horse battery' }),
    });
    for (const p of [`/${odd}`, `/api/${odd}`, `/p/${odd}`, `/f/${odd}`, `/api/public/${odd}?x=${odd}`, '/%0a%22}', '/"quoted"']) {
      await (await fetch(`http://127.0.0.1:${port}${p}`, { headers: { 'user-agent': odd, 'x-forwarded-for': '203.0.113.9' } })).arrayBuffer();
      await (await fetch(`http://127.0.0.1:${widgetPort}${p}`, { headers: { 'user-agent': odd } })).arrayBuffer();
    }
    await hub.context.load.write();
    const addr = hub.metricsAddress()!;
    const text = await (await fetch(`http://${addr.host}:${addr.port}/metrics`)).text();
    expect(text).not.toContain(odd);
    expect(text).not.toContain(odd.replace(/-/g, ''));
    expect(text).not.toContain('203.0.113.9');
    const labels = labelsIn(text);
    // A new label is a decision: it is added to LABEL_VALUES with its fixed list, and here.
    // Those of given files: `answer` of /f/, `reason` of the picture lane's refusals and `outcome`
    // of its drawings.
    expect([...labels.keys()].sort()).toEqual(['answer', 'bus', 'le', 'origin', 'outcome', 'reason', 'state', 'status_class', 'task']);
    expect(Object.keys(LABEL_VALUES).sort()).toEqual(['answer', 'bus', 'le', 'origin', 'outcome', 'reason', 'state', 'status_class', 'task']);
    for (const [name, values] of labels) {
      for (const value of values) expect(LABEL_VALUES[name], `${name}="${value}"`).toContain(value);
    }
    // The fixed lists themselves hold no word of a request. `task` is the workers' kinds, and so
    // follows them: `search` is among them, and shows in the exposition.
    expect(LABEL_VALUES.task).toEqual(TASK_KINDS);
    expect(LABEL_VALUES.task).toContain('search');
    expect(text).toContain('tilee_worker_tasks_queued{task="search"} 0');
    expect(text).toMatch(/tilee_worker_task_duration_ms_count\{task="search"\} \d+/);
    expect(LABEL_VALUES.origin).toEqual(['shell', 'widget']);
    expect(LABEL_VALUES.status_class).toEqual(['1xx', '2xx', '3xx', '4xx', '5xx']);
    expect(LABEL_VALUES.bus).toEqual(['board', 'pages', 'public', 'admin']);
    expect(LABEL_VALUES.state).toEqual(['awake', 'falling_asleep', 'asleep', 'waking']);
    expect(LABEL_VALUES.answer).toEqual(['served', 'not_valid', 'not_found', 'too_many']);
    expect(LABEL_VALUES.reason).toEqual(['lane_full', 'account']);
    expect(LABEL_VALUES.outcome).toEqual(['drawn', 'not_picture', 'timed_out', 'memory', 'failed']);
    // An odd request reached /f/ too, and was counted under a fixed answer, never by what it asked.
    expect(text).toMatch(/tilee_given_file_answers_total\{answer="not_valid"\} [1-9]\d*/);
  });
});
