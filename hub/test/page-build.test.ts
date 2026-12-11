// Which build of the page the hub serves: the id is a hash of the index.html it serves, it is written
// into the page, it changes with the page's files, and the event streams say it when they open.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, readEvents, removeTempDirs } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

let world: World;

const INDEX = '<!doctype html><html><head><meta charset="UTF-8" /><script type="module" src="/assets/index-AAAA.js"></script></head><body><div id="root"></div></body></html>';

function writeIndex(html: string): string {
  fs.mkdirSync(world.hub.config.shellDistDir, { recursive: true });
  fs.writeFileSync(path.join(world.hub.config.shellDistDir, 'index.html'), html);
  return createHash('sha256').update(html).digest('base64url').slice(0, 16);
}

async function servedMeta(pathname = '/'): Promise<string | undefined> {
  const res = await world.request('GET', pathname, { as: 'alice' });
  expect(res.status).toBe(200);
  return /<meta name="page-build" content="([^"]*)"/.exec(await res.text())?.[1];
}

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, config: { pages: true } });
  world.addUser('alice');
});
afterEach(async () => {
  await world.close();
});
afterAll(removeTempDirs);

describe('the id of the page', () => {
  it('is the hash of the index.html the hub serves, written into the page, and changes with it', async () => {
    const first = writeIndex(INDEX);
    expect(await servedMeta()).toBe(first);
    // Another build names other files.
    const second = writeIndex(INDEX.replace('index-AAAA.js', 'index-BBBB.js'));
    expect(second).not.toBe(first);
    expect(await servedMeta()).toBe(second);
    // A page of a handle is the same build.
    expect(await servedMeta('/alice')).toBe(second);
  });

  it('is said on the event stream when it opens, as it is then', async () => {
    const first = writeIndex(INDEX);
    const before = await world.shell('alice');
    expect((await before.waitFor((e) => e.event === 'build')).data).toEqual({ id: first });
    before.close();
    // The hub serves another build: a stream that opens now hears its id.
    const second = writeIndex(INDEX.replace('index-AAAA.js', 'index-BBBB.js'));
    const after = await world.shell('alice');
    expect((await after.waitFor((e) => e.event === 'build')).data).toEqual({ id: second });
  });

  it('is said on the stream of a page and of a public link too', async () => {
    const id = writeIndex(INDEX);
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
      expect(res.status, res.text).toBe(200);
    }
    const token = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
    for (const url of ['/api/pages/alice/events', `/api/public/${token}/events`]) {
      const controller = new AbortController();
      const res = await world.hub.shellApp.request(`${BASE}${url}`, { signal: controller.signal });
      const stream = await readEvents(res, controller);
      expect((await stream.waitFor((e) => e.event === 'build')).data).toEqual({ id });
      stream.close();
    }
  });

  it('is not said while there is no page to serve', async () => {
    const stream = await world.shell('alice');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(stream.events.filter((e) => e.event === 'build')).toEqual([]);
  });
});
