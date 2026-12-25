// `pnpm dev`, as whoever changes the page has it: Vite in front, which reloads the page's code, and the hub behind
// it, which has everything else and whose rules hold for the page too.

import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { built } from '../api/support/trial.ts';
import { cleanupTmp, ROOT, tmpDir, until } from './support/docker.ts';

let dev: ChildProcess;
let port: number;
let said = '';

/** Four free ports in a row: the page's, the tiles', the hot reload's and the hub's. */
async function freeRow(): Promise<number> {
  for (;;) {
    const first = 20_000 + Math.floor(Math.random() * 10_000);
    const listeners = await Promise.allSettled([0, 1, 2, 3].map((i) => new Promise<net.Server>((resolve, reject) => {
      const server = net.createServer().once('error', reject).listen(first + i, '127.0.0.1', () => resolve(server));
    })));
    const taken = listeners.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []));
    const ports = taken.map((server) => (server.address() as AddressInfo).port);
    await Promise.all(taken.map((server) => new Promise((resolve) => server.close(resolve))));
    if (ports.length === 4) return first;
  }
}

/** What a browser gets that opens `path`, by the name `host`. It asks `localhost`, which is ::1 for Vite on some machines. */
const open = (path: string, host = `localhost:${port}`) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    http
      .get({ host: 'localhost', port, path, headers: { host, accept: 'text/html' } }, (res) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
      })
      .on('error', reject);
  });

beforeAll(async () => {
  port = await freeRow();
  dev = spawn(process.execPath, [path.join(ROOT, 'tools', 'dev', 'start.mjs')], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, MODE: 'server', DATA_DIR: tmpDir('tilee-dev-'), PORT: String(port), TILEE_HUB: built('tilee-hub') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const from of [dev.stdout!, dev.stderr!]) from.on('data', (chunk: Buffer) => (said += chunk.toString()));
  await until('the board', async () => {
    if (dev.exitCode !== null) throw new Error(`it ended with ${dev.exitCode}: ${said}`);
    return (await open('/').catch(() => null))?.status === 200;
  }, 30_000).catch((error: Error) => {
    throw new Error(`${error.message}: ${said}`);
  });
});

afterAll(async () => {
  const ended = new Promise((resolve) => dev.once('exit', resolve));
  dev.kill('SIGTERM');
  await ended;
  await expect(open('/')).rejects.toThrow();
  cleanupTmp();
});

it('a page is the hub\'s document with Vite\'s code in it, and says which build it is', async () => {
  const { text, headers } = await open('/widget/todo');
  expect(text).toContain('/@vite/client');
  expect(text).toMatch(/<meta name="page-build" content="[\w-]+"/);
  expect(headers['content-security-policy']).toBeUndefined();
  const code = await fetch(`http://localhost:${port}/src/App.tsx`);
  expect(await code.text()).toContain('/@react-refresh');
});

it('what is not the page\'s code is the hub\'s', async () => {
  expect(await (await fetch(`http://localhost:${port}/api/health`)).json()).toEqual({ ok: true });
  expect((await fetch(`http://localhost:${port}/api/me`)).status).toBe(401);
  expect(await (await fetch(`http://localhost:${port}/manifest.webmanifest`)).json()).toMatchObject({ name: 'Tilee' });
});

it('a page is answered at the board\'s address, and by no other name', async () => {
  expect((await open('/', `127.0.0.1:${port}`)).status).toBe(421);
  expect((await open('/', 'rebound.example')).status).toBe(403);
});
