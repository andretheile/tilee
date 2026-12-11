// The embedding service, board-embed.
//
// The first part runs embed/server.py itself with EMBED_BACKEND=hash, which needs nothing but
// Python, and checks every rule of its two paths: the answers, the limits, one request at a time
// with at most 32 waiting, a search request before documents, and a log without any text or vector.
//
// The second part is opt-in, because it builds the real image (about 0.6 GB, with the model) with
// the classic builder, as the server has it, and starts it as compose.embed.yaml does:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/embed-service.test.ts
//
// It checks on the real container: no network but an internal one and no way out, not root, a
// read-only root, no capabilities, the model card's own example against Google's vectors
// (embed/reference.json), the limits, and nothing of a text in `docker logs`. BOARD_EMBED_IMAGE
// names an image built before, to skip the build.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUNNER_DIR } from './helpers.ts';

const ROOT = path.resolve(RUNNER_DIR, '..');
const SERVER = path.join(ROOT, 'embed', 'server.py');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Service {
  url: string;
  log: () => string;
  stop: () => Promise<void>;
}

async function startService(env: Record<string, string> = {}, ready = true): Promise<Service> {
  const port = await freePort();
  let out = '';
  const child: ChildProcess = spawn('python3', ['-I', '-B', '-u', SERVER], {
    env: { PATH: process.env.PATH ?? '', EMBED_BACKEND: 'hash', EMBED_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (c) => (out += String(c)));
  child.stderr?.on('data', (c) => (out += String(c)));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`${url}/healthz`).catch(() => null);
    if (res?.status === (ready ? 200 : 503)) break;
    await sleep(100);
  }
  return {
    url,
    log: () => out,
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
      }),
  };
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${url}/v1/embed`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

/** A raw HTTP request, for what fetch will not send (a wrong length, a body that never ends). */
function raw(url: string, text: string, waitMs = 3000): Promise<string> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const socket = net.connect(Number(port), hostname);
    let got = '';
    socket.on('data', (c) => (got += String(c)));
    socket.on('close', () => resolve(got));
    socket.on('error', () => resolve(got));
    socket.write(text);
    setTimeout(() => {
      socket.destroy();
      resolve(got);
    }, waitMs);
  });
}

describe('the embedding service with the hash backend', () => {
  let service: Service;
  beforeAll(async () => {
    service = await startService();
  });
  afterAll(() => service.stop());

  it('GET /healthz: the model and the dimension once loaded', async () => {
    const res = await fetch(`${service.url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, model: 'hash', dim: 768 });
    expect((await fetch(`${service.url}/other`)).status).toBe(404);
  });

  it('POST /v1/embed: one vector of length 1 per text, in order, the same every time; texts that share words are close', async () => {
    const texts = ['weather forecast with rain', 'a list of tasks', 'weather forecast with rain'];
    const res = await post(service.url, { task: 'document', texts });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { model: string; dim: number; vectors: number[][]; truncated: boolean[] };
    expect(body.model).toBe('hash');
    expect(body.dim).toBe(768);
    expect(body.truncated).toEqual([false, false, false]);
    expect(body.vectors).toHaveLength(3);
    for (const v of body.vectors) {
      expect(v).toHaveLength(768);
      expect(Math.abs(Math.hypot(...v) - 1)).toBeLessThan(1e-5);
    }
    expect(body.vectors[0]).toEqual(body.vectors[2]);
    const query = ((await (await post(service.url, { task: 'query', texts: ['rain forecast'] })).json()) as { vectors: number[][] }).vectors[0]!;
    expect(cos(query, body.vectors[0]!)).toBeGreaterThan(cos(query, body.vectors[1]!) + 0.3);
    // 1 to 16 texts; an empty text and any character are fine.
    expect((await post(service.url, { task: 'query', texts: Array(16).fill('x') })).status).toBe(200);
    expect((await post(service.url, { task: 'document', texts: ['', '\u0000\ud800 €'] })).status).toBe(200);
  });

  it('cuts a text longer than it takes, and says so', async () => {
    const long = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ');
    const body = (await (await post(service.url, { task: 'document', texts: ['short', long] })).json()) as { truncated: boolean[] };
    expect(body.truncated).toEqual([false, true]);
  });

  it('400 invalid_body for anything but { task, texts }', async () => {
    const bad: unknown[] = [
      'not json',
      '[]',
      '{"task":"query"}',
      { task: 'query', texts: [] },
      { task: 'query', texts: Array(17).fill('x') },
      { task: 'other', texts: ['x'] },
      { task: 'query', texts: 'x' },
      { task: 'query', texts: [1] },
      { task: 'query', texts: ['x'], extra: true },
      '{"task":"query","texts":["x"]',
      '\xff\xfe',
      '['.repeat(100_000) + ']'.repeat(100_000),
    ];
    for (const body of bad) {
      const res = await post(service.url, body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_body');
    }
    // Without a length it does not read a body.
    expect(await raw(service.url, 'POST /v1/embed HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n')).toContain('400');
  });

  it('413 too_large beyond 512 KB, without reading it', async () => {
    const res = await post(service.url, { task: 'document', texts: ['x'.repeat(512 * 1024)] });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('too_large');
    expect(await raw(service.url, `POST /v1/embed HTTP/1.1\r\nHost: x\r\nContent-Length: ${600 * 1024}\r\n\r\n{`)).toContain('413');
  });

  it('a caller that sends its body too slowly is cut off, and the service goes on', async () => {
    const started = Date.now();
    const got = await raw(service.url, 'POST /v1/embed HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{"task"', 15_000);
    expect(Date.now() - started).toBeLessThan(14_000);
    expect(got).toBe('');
    expect((await post(service.url, { task: 'query', texts: ['still here'] })).status).toBe(200);
  }, 20_000);

  it('survives what is not HTTP, headers that are too long, and callers that hang up', async () => {
    await raw(service.url, '\u0000\u0001\u00ffgarbage\r\n\r\n', 1000);
    await raw(service.url, `POST /v1/embed HTTP/1.1\r\nHost: x\r\nX-Long: ${'a'.repeat(70_000)}\r\n\r\n`, 1000);
    await raw(service.url, `POST /v1/embed HTTP/1.1\r\nHost: x\r\nContent-Length: 40\r\n\r\n{"task":"query","texts":["half`, 300);
    await raw(service.url, `GET /${'x'.repeat(70_000)} HTTP/1.1\r\n\r\n`, 1000);
    expect((await fetch(`${service.url}/healthz`)).status).toBe(200);
    expect((await post(service.url, { task: 'query', texts: ['still here'] })).status).toBe(200);
  });

  it('logs how many texts came, how long they were and how long it took; never a text or a vector', async () => {
    const secret = 'zebracorn';
    await post(service.url, { task: 'query', texts: [`${secret} weather`] });
    await post(service.url, { task: 'document', texts: [`title: ${secret} | text: ${secret}`] });
    await post(service.url, `{"task":"query","texts":["${secret}"],"x":1}`);
    await sleep(200);
    const log = service.log();
    expect(log).not.toContain(secret);
    expect(log).not.toMatch(/0\.\d{4,}/);
    const lines = log.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.filter((l) => l.event === 'embed' && l.task === 'query').at(-1)).toMatchObject({ texts: 1, chars: [secret.length + 8], tokens: [2], truncated: 0, waited_ms: expect.any(Number), ms: expect.any(Number) });
    expect(lines.filter((l) => l.event === 'refused').at(-1)).toMatchObject({ status: 400, code: 'invalid_body' });
  });
});

describe('one request at a time, at most 32 waiting', () => {
  let service: Service;
  beforeAll(async () => {
    // Every text takes 300 ms (a test switch of the hash backend), so that requests wait.
    service = await startService({ EMBED_TEST_DELAY_MS: '300' });
  });
  afterAll(() => service.stop());

  it('works on one at a time; a search request goes before waiting documents; beyond 32 waiting, 503 busy', async () => {
    const order: string[] = [];
    const ask = (task: string, name: string) => post(service.url, { task, texts: [name] }).then(async (res) => {
      order.push(name);
      return res.status;
    });
    const first = ask('document', 'd0');
    await sleep(100);
    const docs = [1, 2, 3].map((i) => ask('document', `d${i}`));
    await sleep(100);
    const query = ask('query', 'q');
    expect(await Promise.all([first, ...docs, query])).toEqual([200, 200, 200, 200, 200]);
    expect(order[0]).toBe('d0');
    expect(order[1]).toBe('q');
    await sleep(200);
    const lines = service.log().trim().split('\n').map((l) => JSON.parse(l) as { event: string; waited_ms?: number });
    expect(lines.filter((l) => l.event === 'embed').length).toBe(5);
  }, 60_000);

  it('beyond 32 waiting, 503 busy at once', async () => {
    const slow = await startService({ EMBED_TEST_DELAY_MS: '5000' });
    try {
      // 1 working, 32 waiting: the 34th is turned away at once.
      const many = Array.from({ length: 33 }, (_, i) => post(slow.url, { task: 'document', texts: [`m${i}`] }).then((r) => r.status, () => 0));
      await sleep(1500);
      const started = Date.now();
      const refused = await post(slow.url, { task: 'document', texts: ['one more'] });
      expect(refused.status).toBe(503);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('busy');
      expect(Date.now() - started).toBeLessThan(1000);
      void Promise.all(many);
    } finally {
      await slow.stop();
    }
  }, 30_000);

  it('drops a request whose caller went away while it waited', async () => {
    const first = post(service.url, { task: 'document', texts: ['busy'] });
    await sleep(50);
    const controller = new AbortController();
    const gone = fetch(`${service.url}/v1/embed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: 'document', texts: ['gone'] }), signal: controller.signal }).catch(() => null);
    await sleep(50);
    controller.abort();
    await gone;
    expect((await first).status).toBe(200);
    await sleep(600);
    expect(service.log()).toContain('"event": "gone"');
  }, 20_000);
});

describe('503 loading until the model is there', () => {
  it('answers 503 loading on both paths while it loads', async () => {
    const service = await startService({ EMBED_TEST_LOAD_DELAY_MS: '3000' }, false);
    try {
      const health = await fetch(`${service.url}/healthz`);
      expect(health.status).toBe(503);
      expect(((await health.json()) as { error: { code: string } }).error.code).toBe('loading');
      const res = await post(service.url, { task: 'query', texts: ['x'] });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('loading');
    } finally {
      await service.stop();
    }
  });
});

// ------------------------------------------------------------------------------------------------
// The real image (opt-in).

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const P = `board-embed-${process.pid}`;
const GIVEN_IMAGE = process.env.BOARD_EMBED_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const C = `${P}-svc`;
const NET = `${P}-net`;
const PROBE = `${P}-probe`;

function docker(args: string[], opts: { timeoutMs?: number; input?: string } = {}): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000, killSignal: 'SIGKILL' });
  return { code: r.status, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}
function must(args: string[], opts: { timeoutMs?: number; input?: string } = {}): string {
  const r = docker(args, opts);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 5).join(' ')} failed (${r.code}): ${(r.stderr || r.stdout).slice(-2000)}`);
  return r.stdout;
}

/** A request from a second container on the service's network, as the hub makes it. */
function fromProbe(code: string, timeoutMs = 180_000): string {
  return must(['exec', '-i', PROBE, 'python3', '-I', '-c', code], { timeoutMs });
}

let loaded = '';

describe.skipIf(!ON)('the real image, started as compose.embed.yaml starts it', () => {
  beforeAll(async () => {
    if (!GIVEN_IMAGE) {
      // The classic builder, as the server has it (no BuildKit): DOCKER_BUILDKIT=0.
      const r = spawnSync('docker', ['build', '-q', '-f', path.join(ROOT, 'docker/embed.Dockerfile'), '-t', IMAGE, ROOT], {
        encoding: 'utf8',
        env: { ...process.env, DOCKER_BUILDKIT: '0' },
        maxBuffer: 64 * 1024 * 1024,
        timeout: 3_000_000,
      });
      if (r.status !== 0) throw new Error(`docker build failed: ${(r.stderr || r.stdout).slice(-3000)}`);
    }
    must(['network', 'create', '--internal', NET]);
    // compose.embed.yaml's settings, one for one.
    must([
      'run', '-d', '--name', C, '--network', NET, '--network-alias', 'board-embed', '--init',
      '--user', '10001:10001', '--read-only', '--tmpfs', '/tmp:size=64m,mode=1777,noexec,nosuid,nodev',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
      '--memory', '3g', '--memory-swap', '3g', '--cpus', '2', '--pids-limit', '256',
      '-e', 'EMBED_BACKEND=model', IMAGE,
    ]);
    // The probe stands in for the hub: the same image, on the same network, nothing else.
    must(['run', '-d', '--name', PROBE, '--network', NET, '--user', '10001:10001', '--read-only', '--cap-drop', 'ALL', '--entrypoint', 'sleep', IMAGE, 'infinity']);
    const deadline = Date.now() + 180_000;
    for (;;) {
      const r = docker(['exec', PROBE, 'python3', '-I', '-c', "import urllib.request; print(urllib.request.urlopen('http://board-embed:8080/healthz', timeout=5).status)"]);
      if (r.stdout.trim() === '200') break;
      if (Date.now() > deadline) throw new Error(`the service did not become ready: ${docker(['logs', C]).stdout.slice(-2000)}`);
      await sleep(1000);
    }
    await sleep(3000);
    loaded = must(['exec', C, 'sh', '-c', 'cat /sys/fs/cgroup/memory.current /sys/fs/cgroup/memory.peak 2>/dev/null || true']).trim().split('\n').join(', ');
  }, 3_600_000);

  afterAll(() => {
    docker(['rm', '-f', C, PROBE]);
    docker(['network', 'rm', NET]);
    if (!GIVEN_IMAGE && !process.env.BOARD_KEEP_IMAGE) docker(['rmi', '-f', IMAGE]);
  });

  it('runs as a user that is not root, without capabilities, with a read-only root and no way out', () => {
    const inspect = JSON.parse(must(['inspect', C]))[0] as { Config: { User: string }; HostConfig: { ReadonlyRootfs: boolean; CapDrop: string[]; CapAdd: string[] | null; SecurityOpt: string[]; PortBindings: object; PidsLimit: number; Memory: number }; NetworkSettings: { Networks: Record<string, unknown>; Ports: Record<string, unknown> } };
    expect(inspect.Config.User).toBe('10001:10001');
    expect(inspect.HostConfig.ReadonlyRootfs).toBe(true);
    expect(inspect.HostConfig.CapDrop).toEqual(['ALL']);
    expect(inspect.HostConfig.CapAdd ?? []).toEqual([]);
    expect(inspect.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    expect(inspect.HostConfig.PidsLimit).toBe(256);
    expect(Object.keys(inspect.NetworkSettings.Networks)).toEqual([NET]);
    expect(JSON.parse(must(['network', 'inspect', NET]))[0].Internal).toBe(true);
    // Inside: the process's ids and rights, the root file system, and no route out.
    const inside = must(['exec', C, 'python3', '-I', '-c', [
      'import os, socket, json',
      'status = open("/proc/self/status").read()',
      'caps = [l.split()[1] for l in status.splitlines() if l.startswith(("CapEff", "CapPrm", "CapBnd"))]',
      'nnp = [l.split()[1] for l in status.splitlines() if l.startswith("NoNewPrivs")]',
      'def tries(f):',
      '    try: f(); return "yes"',
      '    except Exception as e: return type(e).__name__',
      'def connect(host):',
      '    s = socket.create_connection((host, 443), timeout=3); s.close()',
      'print(json.dumps({"uid": os.getuid(), "gid": os.getgid(), "caps": caps, "nnp": nnp,',
      '  "write_root": tries(lambda: open("/opt/embed/x", "w")), "write_tmp": tries(lambda: open("/tmp/x", "w").write("x")),',
      '  "dns": tries(lambda: socket.getaddrinfo("huggingface.co", 443)), "ip": tries(lambda: connect("1.1.1.1"))}))',
    ].join('\n')]);
    const seen = JSON.parse(inside) as Record<string, unknown>;
    expect(seen).toMatchObject({ uid: 10001, gid: 10001, caps: ['0000000000000000', '0000000000000000', '0000000000000000'], nnp: ['1'], write_tmp: 'yes' });
    expect(seen.write_root).not.toBe('yes');
    expect(seen.dns).not.toBe('yes');
    expect(seen.ip).not.toBe('yes');
  });

  it('gives the vectors of Google\'s checkpoint for the model card\'s own example', () => {
    const reference = JSON.parse(fs.readFileSync(path.join(ROOT, 'embed', 'reference.json'), 'utf8')) as Record<'query' | 'document', { text: string; vector: number[] }>;
    const ask = (task: string, text: string) =>
      JSON.parse(fromProbe(`import json, urllib.request\nreq = urllib.request.Request('http://board-embed:8080/v1/embed', data=json.dumps({"task": ${JSON.stringify(task)}, "texts": [${JSON.stringify(text)}]}).encode(), headers={'content-type': 'application/json'})\nprint(urllib.request.urlopen(req, timeout=60).read().decode())`)) as { model: string; vectors: number[][] };
    const query = ask('query', reference.query.text);
    const document = ask('document', reference.document.text);
    expect(query.model).toBe('google/embeddinggemma-2@f9972ac22e696a105c482202646979e33e4b5a1e');
    expect(cos(query.vectors[0]!, reference.query.vector)).toBeGreaterThan(0.9999);
    expect(cos(document.vectors[0]!, reference.document.vector)).toBeGreaterThan(0.9999);
    // The card's own pair: their cosine, as Google's checkpoint gives it (0.8707).
    expect(cos(query.vectors[0]!, document.vectors[0]!)).toBeCloseTo(cos(reference.query.vector, reference.document.vector), 3);
  });

  it('keeps its limits on the real model, and its log holds no text', () => {
    const secret = 'zebracorn';
    const status = (body: string) =>
      fromProbe(`import urllib.request, urllib.error\nreq = urllib.request.Request('http://board-embed:8080/v1/embed', data=${body}, headers={'content-type': 'application/json'})\ntry:\n    r = urllib.request.urlopen(req, timeout=170); print(r.status, r.read().decode()[:200])\nexcept urllib.error.HTTPError as e:\n    print(e.code, e.read().decode()[:200])`).trim();
    expect(status(`b'{"task": "query", "texts": []}'`)).toMatch(/^400 .*invalid_body/);
    // Beyond 512 KB it answers at once, without reading the body: a raw request, as urllib would
    // stop at the closed connection while it still writes.
    const big = fromProbe(`import socket\ns = socket.create_connection(('board-embed', 8080), timeout=30)\ns.sendall(b'POST /v1/embed HTTP/1.1\\r\\nHost: board-embed\\r\\nContent-Type: application/json\\r\\nContent-Length: ' + str(600 * 1024).encode() + b'\\r\\n\\r\\n{')\ngot = b''\ntry:\n    while chunk := s.recv(4096):\n        got += chunk\nexcept OSError:\n    pass\nprint(got.decode(errors='replace'))`);
    expect(big).toMatch(/^HTTP\/1\.0 413[\s\S]*too_large/);
    const memoryNow = () => must(['exec', C, 'sh', '-c', 'cat /sys/fs/cgroup/memory.current /sys/fs/cgroup/memory.peak 2>/dev/null || true']).trim().split('\n').join(', ');
    // How long it takes, for docker/README.md: a search request (median of 10), and one part of a
    // widget as the hub sends it (2,400 characters); and what it holds after them.
    const times = JSON.parse(fromProbe([
      'import json, time, urllib.request, statistics',
      'def ask(task, texts):',
      '    t = time.time()',
      '    req = urllib.request.Request("http://board-embed:8080/v1/embed", data=json.dumps({"task": task, "texts": texts}).encode(), headers={"content-type": "application/json"})',
      '    urllib.request.urlopen(req, timeout=600).read()',
      '    return time.time() - t',
      'ask("query", ["warm up"])',
      'q = statistics.median([ask("query", ["a weather widget with rain for my city"]) for _ in range(10)])',
      'part = statistics.median([ask("document", ["title: Weather | text: " + ("weather forecast with rain and wind; const day = render(data, today); " * 34)]) for _ in range(3)])',
      'print(json.dumps({"query_ms": round(q * 1000), "part_s": round(part, 2)}))',
    ].join('\n'), 600_000)) as { query_ms: number; part_s: number };
    const afterParts = memoryNow();
    // Sixteen long texts of a widget's kind, cut at the window and marked: the most one request asks.
    const long = `('${secret} ' + 'const value = compute(widget, data); ' * 800)`;
    const sixteen = fromProbe(`import json, urllib.request, time\nt = time.time()\nreq = urllib.request.Request('http://board-embed:8080/v1/embed', data=json.dumps({"task": "document", "texts": [${long}] * 16}).encode(), headers={'content-type': 'application/json'})\nb = json.loads(urllib.request.urlopen(req, timeout=900).read())\nprint(json.dumps({"n": len(b["vectors"]), "truncated": b["truncated"], "s": round(time.time() - t, 1)}))`, 900_000);
    const result = JSON.parse(sixteen) as { n: number; truncated: boolean[]; s: number };
    expect(result.n).toBe(16);
    expect(result.truncated.every(Boolean)).toBe(true);
    const afterBatch = memoryNow();
    expect(status(`'{"task": "query", "texts": ["${secret} weather"]}'.encode()`)).toMatch(/^200 /);
    const logs = docker(['logs', C]);
    expect(`${logs.stdout}${logs.stderr}`).not.toContain(secret);
    expect(`${logs.stdout}${logs.stderr}`).toContain('"event": "embed"');
    console.log(`board-embed: memory (current, peak, bytes) after loading ${loaded}; after searches and parts ${afterParts}; after 16 texts at the window ${afterBatch}; a search request ${times.query_ms} ms; a part of 2,400 characters ${times.part_s} s; 16 texts at the window ${result.s} s (${(result.s / 16).toFixed(2)} s each)`);
  }, 1_000_000);
});
