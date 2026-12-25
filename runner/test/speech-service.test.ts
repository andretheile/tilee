// The speech service, board-speech.
//
// The first part runs speech/server.py itself with SPEECH_BACKEND=length, which needs nothing but
// Python, and checks the rules of its two paths: the answers, the limits, one request at a time with
// at most 16 waiting, and a log with neither sound nor words.
//
// The second part is opt-in, because it builds the real image (about 1 GB, with the model) with the
// classic builder, as the server has it, and starts it as compose.speech.yaml does:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/speech-service.test.ts
//
// BOARD_SPEECH_IMAGE names an image built before, to skip the build.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUNNER_DIR } from './helpers.ts';

const ROOT = path.resolve(RUNNER_DIR, '..');
const SECOND = 32_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function startService(env: Record<string, string> = {}, ready = 200) {
  const port = await freePort();
  let out = '';
  const child = spawn('python3', ['-I', '-B', '-u', path.join(ROOT, 'speech', 'server.py')], {
    env: { PATH: process.env.PATH ?? '', SPEECH_BACKEND: 'length', SPEECH_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => (out += String(c)));
  child.stderr.on('data', (c) => (out += String(c)));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`${url}/healthz`).catch(() => null);
    if (res?.status === ready) break;
    await sleep(100);
  }
  return {
    url,
    log: () => out.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>),
    stop: async () => {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await gone;
    },
  };
}
type Service = Awaited<ReturnType<typeof startService>>;

/** So many seconds of sound that is not silence. */
const sound = (seconds: number) => Buffer.alloc(Math.round(seconds * SECOND), 7);
const post = (url: string, body: Buffer, signal?: AbortSignal) => fetch(`${url}/v1/words`, { method: 'POST', body, signal });
const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

/** A raw HTTP request, for what fetch does not send. */
function raw(url: string, text: string): Promise<string> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const socket = net.connect(Number(port), hostname);
    let got = '';
    socket.on('data', (c) => (got += String(c)));
    socket.on('close', () => resolve(got));
    socket.on('error', () => resolve(got));
    socket.write(text);
  });
}

describe('the speech service, with a backend that answers how long a sound was', () => {
  let service: Service;
  beforeAll(async () => {
    service = await startService();
  });
  afterAll(() => service.stop());

  it('answers with the words of a sound, and with none for silence', async () => {
    expect(await (await fetch(`${service.url}/healthz`)).json()).toEqual({ ok: true, model: 'length' });
    expect(await (await post(service.url, sound(2.5))).json()).toEqual({ model: 'length', text: '2.5 seconds' });
    expect(await (await post(service.url, sound(30))).json()).toEqual({ model: 'length', text: '30.0 seconds' });
    expect(await (await post(service.url, Buffer.alloc(SECOND))).json()).toEqual({ model: 'length', text: '' });
    expect((await fetch(`${service.url}/other`)).status).toBe(404);
  });

  it('refuses what is no sound of 0.1 to 30 seconds, a longer one without reading it', async () => {
    for (const body of [Buffer.alloc(0), Buffer.alloc(3198), Buffer.alloc(SECOND + 1)]) {
      const res = await post(service.url, body);
      expect(res.status).toBe(400);
      expect(await code(res)).toBe('invalid_body');
    }
    expect(await raw(service.url, `POST /v1/words HTTP/1.1\r\nHost: x\r\nContent-Length: ${30 * SECOND + 2}\r\n\r\nx`)).toMatch(/^HTTP\/1\.0 413[\s\S]*too_large/);
    expect(await raw(service.url, 'POST /v1/words HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n')).toContain('400');
  });

  it('cuts off a caller that never sends the rest, and goes on', async () => {
    expect(await raw(service.url, 'POST /v1/words HTTP/1.1\r\nHost: x\r\nContent-Length: 32000\r\n\r\nhalf')).toBe('');
    expect((await post(service.url, sound(1))).status).toBe(200);
  }, 20_000);

  it('logs how long a sound was and how long it took, never what was said', async () => {
    await post(service.url, sound(4.2));
    await sleep(100);
    const last = service.log().at(-1)!;
    expect(last).toEqual({ at: expect.any(String), event: 'words', seconds: 4.2, waited_ms: expect.any(Number), ms: expect.any(Number) });
  });
});

describe('one sound at a time', () => {
  it('lets 16 wait, turns the next away at once, and drops those whose caller went', async () => {
    const service = await startService({ SPEECH_TEST_DELAY_MS: '2000' });
    try {
      const callers = new AbortController();
      const first = post(service.url, sound(1));
      await sleep(200);
      const waiting = Array.from({ length: 16 }, () => post(service.url, sound(2), callers.signal).catch(() => null));
      await sleep(500);
      const refused = await post(service.url, sound(3));
      expect(refused.status).toBe(503);
      expect(await code(refused)).toBe('busy');
      callers.abort();
      await Promise.all(waiting);
      expect((await first).status).toBe(200);
      expect((await post(service.url, sound(4))).status).toBe(200);
      expect(service.log().filter((l) => l.event === 'gone')).toHaveLength(16);
    } finally {
      await service.stop();
    }
  }, 20_000);
});

describe('without its model', () => {
  it('answers 503 loading on both paths', async () => {
    const service = await startService({ SPEECH_BACKEND: 'model', SPEECH_MODEL_DIR: '/nonexistent' }, 503);
    try {
      for (const res of [await fetch(`${service.url}/healthz`), await post(service.url, sound(1))]) {
        expect(res.status).toBe(503);
        expect(await code(res)).toBe('loading');
      }
    } finally {
      await service.stop();
    }
  });
});

// ------------------------------------------------------------------------------------------------
// The real image (opt-in).

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const P = `board-speech-${process.pid}`;
const GIVEN_IMAGE = process.env.BOARD_SPEECH_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const C = `${P}-svc`;
const NET = `${P}-net`;
const PROBE = `${P}-probe`;

function docker(args: string[], input?: Buffer): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync('docker', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, timeout: 180_000, killSignal: 'SIGKILL' });
  return { code: r.status, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}
function must(args: string[], input?: Buffer): string {
  const r = docker(args, input);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 5).join(' ')} failed (${r.code}): ${(r.stderr || r.stdout).slice(-2000)}`);
  return r.stdout;
}

/** The service's answer to a sound that a second container on its network sends, as the hub does. */
const words = (body: Buffer) =>
  JSON.parse(must(['exec', '-i', PROBE, 'python3', '-I', '-c', "import sys, urllib.request; print(urllib.request.urlopen('http://board-speech:8080/v1/words', data=sys.stdin.buffer.read(), timeout=120).read().decode())"], body)) as { model: string; text: string };

describe.skipIf(!ON)('the real image, started as compose.speech.yaml starts it', () => {
  beforeAll(async () => {
    if (!GIVEN_IMAGE) {
      const r = spawnSync('docker', ['build', '-q', '-f', path.join(ROOT, 'docker/speech.Dockerfile'), '-t', IMAGE, ROOT], {
        encoding: 'utf8',
        env: { ...process.env, DOCKER_BUILDKIT: '0' },
        maxBuffer: 64 * 1024 * 1024,
        timeout: 3_000_000,
      });
      if (r.status !== 0) throw new Error(`docker build failed: ${(r.stderr || r.stdout).slice(-3000)}`);
    }
    must(['network', 'create', '--internal', NET]);
    // compose.speech.yaml's settings, one for one.
    must([
      'run', '-d', '--name', C, '--network', NET, '--network-alias', 'board-speech', '--init',
      '--user', '10001:10001', '--read-only', '--tmpfs', '/tmp:size=64m,mode=1777,noexec,nosuid,nodev',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
      '--memory', '2g', '--memory-swap', '2g', '--cpus', '2', '--pids-limit', '256',
      '-e', 'SPEECH_BACKEND=model', IMAGE,
    ]);
    must(['run', '-d', '--name', PROBE, '--network', NET, '--user', '10001:10001', '--read-only', '--cap-drop', 'ALL', '--entrypoint', 'sleep', IMAGE, 'infinity']);
    const deadline = Date.now() + 180_000;
    while (docker(['exec', PROBE, 'python3', '-I', '-c', "import urllib.request; urllib.request.urlopen('http://board-speech:8080/healthz', timeout=5)"]).code !== 0) {
      if (Date.now() > deadline) throw new Error(`the service did not become ready: ${docker(['logs', C]).stdout.slice(-2000)}`);
      await sleep(1000);
    }
  }, 3_600_000);

  afterAll(() => {
    docker(['rm', '-f', C, PROBE]);
    docker(['network', 'rm', NET]);
    if (!GIVEN_IMAGE && !process.env.BOARD_KEEP_IMAGE) docker(['rmi', '-f', IMAGE]);
  });

  it('runs as a user that is not root, without rights, with a read-only root and no way out', () => {
    const seen = JSON.parse(must(['exec', C, 'python3', '-I', '-c', [
      'import os, socket, json',
      'caps = [l.split()[1] for l in open("/proc/self/status") if l.startswith(("CapEff", "CapPrm", "CapBnd"))]',
      'def tries(f):',
      '    try: f(); return "yes"',
      '    except Exception: return "no"',
      'print(json.dumps({"uid": os.getuid(), "caps": caps, "root": tries(lambda: open("/opt/speech/x", "w")),',
      '  "dns": tries(lambda: socket.getaddrinfo("huggingface.co", 443)), "ip": tries(lambda: socket.create_connection(("1.1.1.1", 443), timeout=3))}))',
    ].join('\n')])) as Record<string, unknown>;
    expect(seen).toEqual({ uid: 10001, caps: Array(3).fill('0000000000000000'), root: 'no', dns: 'no', ip: 'no' });
  });

  it('understands the sentence of its reference, thirty seconds of it too, and logs neither', () => {
    // Without the 44 bytes of the WAV file's head; a second of quiet after each.
    const said = fs.readFileSync(path.join(ROOT, 'speech', 'reference.wav')).subarray(44);
    expect(words(said)).toEqual({ model: 'moondream/parakeet-ultra', text: 'Was steht heute auf meiner Liste?' });
    const once = Buffer.concat([said, Buffer.alloc(SECOND)]);
    const long = Buffer.concat(Array(12).fill(once)).subarray(0, 30 * SECOND);
    expect(words(long).text.match(/Liste/g)!.length).toBeGreaterThanOrEqual(9);
    expect(words(Buffer.alloc(3 * SECOND)).text).toBe('');
    const logs = docker(['logs', C]);
    expect(`${logs.stdout}${logs.stderr}`).not.toContain('Liste');
    // Of the init and the service in it, the service is the large one.
    const memory = must(['exec', C, 'sh', '-c', 'grep -hE "^(VmHWM|RssAnon|RssFile):.*[0-9]{5} kB" /proc/1/status /proc/$(cat /proc/1/task/1/children | cut -d" " -f1)/status']).trim().replace(/\s+/g, ' ');
    console.log(`board-speech: memory ${memory}\n${logs.stdout}`);
  }, 300_000);
});
