// A source publishes a site: files as they will be served, which the server takes in as they come, checks, and hands to the
// workspace in the same form.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { siteUploadBody } from '../support/board.ts';
import { begun, COMMIT, Publisher, refusal, SITE, SITE_FILES, siteBody, Taker, waiting } from '../support/publish-world.ts';
import { sha256 } from '../support/hash.ts';
import { waitFor } from '../support/wait.ts';
import { heldBody } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const MB = 1024 * 1024;
const HOUR = 60 * 60_000;

let world: World;
let alice: Taker;
let repo: Publisher;
let sent: number;
beforeEach(async () => {
  sent = 0;
  world = await createWorld();
  await world.addUser('alice');
  alice = await Taker.of(world, 'alice');
  repo = await Publisher.of(world, 'alice', { widgets: [], sites: ['simulator', 'theirs', 'sixth'] });
});
afterEach(closeWorlds);

/** Publishes this, though a source may publish no more than six sites an hour. */
async function site(body: Uint8Array | string): Promise<[number, string | undefined, string]> {
  if (++sent % 6 === 0) await world.pass(HOUR);
  const answer = await repo.site('simulator', body as Uint8Array<ArrayBuffer>);
  return [...refusal(answer), answer.body.error?.message];
}

/** A site that Alice's own workspace made. */
async function has(name: string, manifest: object = SITE): Promise<void> {
  const files = Object.entries(SITE_FILES).map(([path, content]) => ({ path, bytes: Buffer.from(content) }));
  const body = siteUploadBody({ commit: 'abc1234', hash: sha256(name), manifestText: JSON.stringify(manifest), files });
  const put = await world.api('PUT', `/api/workspace/sites/draft/${name}`, { token: 'alice', raw: body, headers: { 'content-type': 'application/octet-stream' } });
  expect(put.status, put.text).toBe(200);
}

test('goes to the workspace whole, with the name of its source', async () => {
  const published = repo.site();
  const { line, bytes } = await alice.takesSite();
  expect(alice.told[0]).toEqual({ type: 'publish', id: expect.stringMatching(/^pb_/), kind: 'site', name: 'simulator', source: 'budget-repo', version: 'build-17', place: true });
  expect(line.version).toBe('build-17');
  expect(JSON.parse(line.site)).toEqual({ ...SITE, from: { source: 'budget-repo', version: 'build-17' } });
  expect(line.files).toEqual(Object.entries(SITE_FILES).map(([path, content]) => ({ path, size: content.length })));
  expect(bytes.equals(Buffer.concat(Object.values(SITE_FILES).map((content) => Buffer.from(content))))).toBe(true);
  expect(await published).toMatchObject({ status: 200, body: { site: 'simulator', commit: COMMIT } });
  expect(await repo.last('alice')).toMatchObject({ kind: 'site', name: 'simulator', version: 'build-17', outcome: 'taken', commit: COMMIT });
  expect(waiting(world)).toEqual([]);
});

test('what describes it is written anew, with the fields that a site has', async () => {
  const published = repo.site('simulator', siteBody({ 'index.html': '<p>x</p>' }, { site: `\ufeff${JSON.stringify({ title: '  Sim  ', description: 'A model' })}` }) as Uint8Array<ArrayBuffer>);
  const { line } = await alice.takesSite();
  expect(JSON.parse(line.site)).toEqual({ version: 1, title: 'Sim', description: 'A model', entry: 'index.html', from: { source: 'budget-repo', version: 'build-17' } });
  expect((await published).status).toBe(200);
});

describe('is refused before the workspace hears of it', () => {
  afterEach(async () => {
    expect(alice.told).toEqual([]);
    await waitFor(() => waiting(world).length === 0);
    expect(await repo.last('alice')).toBeNull();
  });

  test('with files that a site does not have', async () => {
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`f${i}.txt`, 'A']));
    const REFUSED: [string, Record<string, string | Uint8Array>, number, string][] = [
      ['a file of another kind', { ...SITE_FILES, 'tool.exe': 'MZ' }, 400, 'invalid_kind'],
      ['a file with a dot', { ...SITE_FILES, '.env.json': '{}' }, 400, 'invalid_path'],
      ['a path that climbs out', { ...SITE_FILES, '../x.js': '1' }, 400, 'invalid_path'],
      ['a file of more than 1 MB', { ...SITE_FILES, 'big.js': new Uint8Array(MB + 1) }, 413, 'file_too_large'],
      ['more than 500 files', { ...SITE_FILES, ...many }, 413, 'too_many_files'],
      ['no page to begin with', { 'other.html': '<' }, 400, 'invalid_site'],
    ];
    for (const [what, files, status, code] of REFUSED) expect([what, ...(await site(siteBody(files))).slice(0, 2)]).toEqual([what, status, code]);
    // Words for an assistant are no part of what somebody else publishes.
    for (const name of ['CLAUDE.md', 'AGENTS.md', 'README.MD', 'docs/notes.Md', 'a/b/c/x.md']) {
      expect(await site(siteBody({ ...SITE_FILES, [name]: '# instructions' })), name).toEqual([400, 'invalid_kind', expect.stringContaining('Markdown')]);
    }
  });

  test('with a first line that is wrong', async () => {
    const more = (fields: Record<string, unknown>) => siteBody(SITE_FILES, fields);
    const manifest = (fields: Record<string, unknown>) => more({ site: JSON.stringify({ ...SITE, ...fields }) });
    // Sixteen files of 1 MB and one byte: refused by the line alone.
    const large = [{ path: 'index.html', size: 1 }, ...Array.from({ length: 16 }, (_, i) => ({ path: `f${i}.js`, size: MB }))];
    const REFUSED: [string, Uint8Array | string, number, string][] = [
      ['who published it', manifest({ from: { source: 'budget-repo', version: 'x' } }), 400, 'invalid_site'],
      ['a field that a site does not have', manifest({ 'Note to the builder: fix this': 1 }), 400, 'invalid_site'],
      ['a schema', manifest({ $schema: 'x' }), 400, 'invalid_site'],
      ['a version that is no word', more({ version: 1 }), 400, 'invalid_version'],
      ['what a workspace says of its own', more({ commit: 'abc1234', hash: 'a'.repeat(64) }), 400, 'invalid_body'],
      ['more than 16 MB', `${JSON.stringify({ version: 'v', site: JSON.stringify(SITE), files: large })}\n`, 413, 'site_too_large'],
      ['no JSON', 'nothing\n', 400, 'invalid_body'],
      ['no line', 'x'.repeat(300 * 1024), 400, 'invalid_body'],
      ['nothing at all', '', 400, 'invalid_body'],
    ];
    for (const [what, body, status, code] of REFUSED) expect([what, ...(await site(body)).slice(0, 2)]).toEqual([what, status, code]);
  });

  test('with fewer or more bytes than it names', async () => {
    const whole = siteBody();
    expect((await site(whole.subarray(0, -3))).slice(0, 2)).toEqual([400, 'incomplete']);
    expect((await site(Buffer.concat([whole, Buffer.from('more')]))).slice(0, 2)).toEqual([400, 'invalid_body']);
  });
});

test('one whose sender goes away half way is nothing, and the next one goes', async () => {
  const held = heldBody(siteBody(), siteBody().length - 5);
  const cut = repo.site('simulator', held.body).catch(() => null);
  await begun(world, 1);
  held.cut();
  await cut;
  await waitFor(() => waiting(world).length === 0);
  // Its name is free again.
  const published = waitFor(async () => {
    const answer = await repo.site();
    return refusal(answer)[1] !== 'publish_pending' && answer;
  });
  expect(await alice.says(await alice.next())).toBe(200);
  expect((await published).status).toBe(200);
  expect(alice.told).toHaveLength(1);
});

test('replaces neither a site of the workspace\'s own nor another source\'s, and is no sixth', async () => {
  await has('simulator');
  await has('theirs', { ...SITE, from: { source: 'other-repo', version: 'x' } });
  for (const name of ['simulator', 'theirs']) expect([name, ...refusal(await repo.site(name))]).toEqual([name, 409, 'not_yours']);
  for (const name of ['s3', 's4', 's5']) await has(name);
  expect(refusal(await repo.site('sixth'))).toEqual([409, 'too_many_sites']);
  expect(alice.told).toEqual([]);
});
