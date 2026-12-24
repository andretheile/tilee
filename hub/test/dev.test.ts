// Dev mode: Vite serves the shell inside the hub, and the Host rules still apply to its pages.

import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { pageBuildOf } from '../src/page-build.ts';
import { copyFixture, freePort, removeTempDirs, tempDir, testConfig } from './helpers.ts';

const SHELL = fileURLToPath(new URL('../../shell', import.meta.url));
let hub: Hub;
let port: number;

beforeAll(async () => {
  port = await freePort();
  const config = testConfig(await copyFixture(), await tempDir('hub-data-'), { port, widgetPort: await freePort() });
  hub = createHub({ ...config, dev: true, shellSourceDir: SHELL });
  await hub.start();
}, 30_000);
afterAll(async () => {
  await hub?.close();
  await removeTempDirs();
});

function getWithHost(host: string, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('dev mode', () => {
  it('serves the shell through Vite on PUBLIC_ORIGIN', async () => {
    const res = await fetch(`http://localhost:${port}/widget/todo`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('/@vite/client');
  });

  it('writes the id of the page into it, the hash of the index.html Vite serves it from', async () => {
    const html = await (await fetch(`http://localhost:${port}/`)).text();
    expect(/<meta name="page-build" content="([^"]*)"/.exec(html)?.[1]).toBe(pageBuildOf(fs.readFileSync(`${SHELL}/index.html`)));
  });

  it('redirects pages opened on 127.0.0.1 to PUBLIC_ORIGIN', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/widget/todo?x=1`, { redirect: 'manual' });
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`http://localhost:${port}/widget/todo?x=1`);
  });

  it('does not redirect API calls, and refuses unknown hosts', async () => {
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200);
    expect(await getWithHost('rebound.example', '/')).toBe(421);
    expect(await getWithHost(`localhost:${port}`, '/')).toBe(200);
  });
});
