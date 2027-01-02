// What an update asks once the new version answers: whether everybody's data can be read, and whether an administrator gets
// the page and their board. What it finds decides whether the version before comes back.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { closeWorlds, createWorld, idFor, type World } from '../support/world.ts';
import { tempDir } from '../support/folders.ts';

let world: World;
let page: string;
beforeEach(async () => {
  page = await tempDir('tilee-page-');
  await mkdir(path.join(page, 'assets'));
  await writeFile(path.join(page, 'index.html'), '<!doctype html><html><head><title>Tilee</title><script type="module" src="/assets/page.js"></script></head><body></body></html>');
  await writeFile(path.join(page, 'assets/page.js'), 'export {};');
  world = await createWorld({ env: { ADMINS: 'alice', SHELL_DIST_DIR: page } });
});
afterEach(closeWorlds);

const sessions = () => world.db.prepare('SELECT count(*) AS n FROM sessions').get();

it('says that all works, and leaves no sign-in behind', async () => {
  await world.addUsers('alice', 'bob');
  const before = sessions();
  expect(await world.tryAdmin('try-itself')).toEqual({ code: 0, out: [], err: [expect.stringMatching(/2 accounts.*"alice".*all of it works/)] });
  expect(sessions()).toEqual(before);
});

it('works before anybody has an account', async () => {
  expect(await world.tryAdmin('try-itself')).toEqual({ code: 0, out: [], err: [expect.stringMatching(/0 accounts.*nobody.*all of it works/)] });
});

it('names whose data cannot be read, which the hub starts with all the same', async () => {
  await world.addUsers('alice', 'bob', 'carol');
  const { dataDir } = world;
  await world.close();
  const file = path.join(dataDir, 'users', idFor('bob'), 'data.sqlite');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, 'no database at all, but long enough to be looked at as one'.repeat(20));
  world = await createWorld({ dataDir, env: { ADMINS: 'alice', SHELL_DIST_DIR: page } });
  expect((await world.api('GET', '/api/health')).status).toBe(200);
  expect(await world.tryAdmin('try-itself')).toMatchObject({ code: 1, out: [expect.stringMatching(/^bob: ./)] });
});

it('says when the page lacks a file, and ends the sign-in then too', async () => {
  await world.addUsers('alice');
  const before = sessions();
  await writeFile(path.join(page, 'index.html'), '<!doctype html><html><head><script type="module" src="/assets/other.js"></script></head><body></body></html>');
  const { dataDir } = world;
  await world.close();
  world = await createWorld({ dataDir, env: { ADMINS: 'alice', SHELL_DIST_DIR: page } });
  expect(await world.tryAdmin('try-itself')).toMatchObject({ code: 1, out: [expect.stringMatching(/^\/assets\/other\.js: it answers with 404/)] });
  expect(sessions()).toEqual(before);
});
