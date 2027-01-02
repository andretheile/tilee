// The image of the embedding service, board-embed. The rules of its two paths are tested without an image and without
// the model in crates/embed/tests/service.rs.
//
// This is opt-in, because it builds the real image (about 0.45 GB, with the model) with the classic builder, as the
// server has it, and starts it as compose/embed.yaml does:
//
//   BOARD_CONTAINER_TEST=1 pnpm scripts:test embed-service
//
// It checks on the real container: no network but an internal one and no way out, not root, a
// read-only root, no capabilities, the model card's own example against Google's vectors
// (docker/embed/reference.json), the limits, and nothing of a text in `docker logs`. BOARD_EMBED_IMAGE
// names an image built before, to skip the build.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const P = `board-embed-${process.pid}`;
const GIVEN_IMAGE = process.env.BOARD_EMBED_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const C = `${P}-svc`;
const NET = `${P}-net`;
const PROBE = `${P}-probe`;
/** An image with Python, for what stands in for the hub: the one that fetches the model for the build. */
const PYTHON = /^ARG PYTHON_IMAGE=(\S+)$/m.exec(fs.readFileSync(path.join(ROOT, 'docker/embed.Dockerfile'), 'utf8'))![1]!;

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

/** What the container holds now, and the most that it held, with either version of cgroups. */
const MEMORY = 'cd /sys/fs/cgroup; cat memory.current memory.peak 2>/dev/null || cat memory/memory.usage_in_bytes memory/memory.max_usage_in_bytes';

let loaded = '';

describe.skipIf(!ON)('the real image, started as compose/embed.yaml starts it', () => {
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
    // compose/embed.yaml's settings, one for one.
    must([
      'run', '-d', '--name', C, '--network', NET, '--network-alias', 'board-embed', '--init',
      '--user', '10001:10001', '--read-only', '--tmpfs', '/tmp:size=64m,mode=1777,noexec,nosuid,nodev',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
      '--memory', '3g', '--memory-swap', '3g', '--cpus', '2', '--pids-limit', '256',
      '-e', 'EMBED_BACKEND=model', IMAGE,
    ]);
    // The probe stands in for the hub, on the same network, and has nothing else.
    must(['run', '-d', '--name', PROBE, '--network', NET, '--user', '10001:10001', '--read-only', '--cap-drop', 'ALL', PYTHON, 'sleep', 'infinity']);
    const deadline = Date.now() + 180_000;
    for (;;) {
      const r = docker(['exec', PROBE, 'python3', '-I', '-c', "import urllib.request; print(urllib.request.urlopen('http://board-embed:8080/healthz', timeout=5).status)"]);
      if (r.stdout.trim() === '200') break;
      if (Date.now() > deadline) throw new Error(`the service did not become ready: ${docker(['logs', C]).stdout.slice(-2000)}`);
      await sleep(1000);
    }
    await sleep(3000);
    loaded = must(['exec', C, 'sh', '-c', MEMORY]).trim().split('\n').join(', ');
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
    const inside = must(['exec', C, 'bash', '-c', [
      'tries() { if "$@" >/dev/null 2>&1; then echo yes; else echo no; fi; }',
      'write() { echo x >"$1"; }',
      'connect() { timeout 3 bash -c "exec 3<>/dev/tcp/$1/443"; }',
      'echo "ids $(id -u) $(id -g)"',
      'grep -E "^(CapEff|CapPrm|CapBnd|NoNewPrivs)" /proc/self/status | tr -d "\\t"',
      'echo "root $(tries write /opt/embed/x) tmp $(tries write /tmp/x) name $(tries timeout 5 getent hosts huggingface.co) address $(tries connect 1.1.1.1)"',
    ].join('\n')]);
    const none = '0000000000000000';
    expect(inside.trim().split('\n')).toEqual(['ids 10001 10001', `CapPrm:${none}`, `CapEff:${none}`, `CapBnd:${none}`, 'NoNewPrivs:1', 'root no tmp yes name no address no']);
  });

  it('gives the vectors of Google\'s checkpoint for the model card\'s own example', () => {
    const reference = JSON.parse(fs.readFileSync(path.join(ROOT, 'docker', 'embed', 'reference.json'), 'utf8')) as Record<'query' | 'document', { text: string; vector: number[] }>;
    const ask = (task: string, text: string) =>
      JSON.parse(fromProbe(`import json, urllib.request\nreq = urllib.request.Request('http://board-embed:8080/v1/embed', data=json.dumps({"task": ${JSON.stringify(task)}, "texts": [${JSON.stringify(text)}]}).encode(), headers={'content-type': 'application/json'})\nprint(urllib.request.urlopen(req, timeout=60).read().decode())`)) as { model: string; vectors: number[][] };
    const query = ask('query', reference.query.text);
    const document = ask('document', reference.document.text);
    expect(query.model).toBe('google/embeddinggemma-2@f9972ac22e696a105c482202646979e33e4b5a1e');
    expect(cos(query.vectors[0]!, reference.query.vector)).toBeGreaterThan(0.9998);
    expect(cos(document.vectors[0]!, reference.document.vector)).toBeGreaterThan(0.9998);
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
    expect(big).toMatch(/^HTTP\/1\.1 413[\s\S]*too_large/);
    const memoryNow = () => must(['exec', C, 'sh', '-c', MEMORY]).trim().split('\n').join(', ');
    // How long it takes, for docs/running-a-server.md: a search request (median of 10), and one part of a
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
    expect(`${logs.stdout}${logs.stderr}`).toContain('embed task=query texts=1');
    console.log(`board-embed: memory (current, peak, bytes) after loading ${loaded}; after searches and parts ${afterParts}; after 16 texts at the window ${afterBatch}; a search request ${times.query_ms} ms; a part of 2,400 characters ${times.part_s} s; 16 texts at the window ${result.s} s (${(result.s / 16).toFixed(2)} s each)`);
  }, 1_000_000);
});
