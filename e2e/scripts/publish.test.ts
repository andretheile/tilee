// tools/publish, which somebody copies into the repository of their own project: check.mjs refuses a
// folder for the reasons the server has (the cases of docs/test-vectors/publish.json, which the server's
// check is held to as well), and publish.mjs brings a tile and a site to a server of the tests from outside,
// whose workspace the test plays. Its token goes nowhere it could be read on the way.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MadeSourceResponse } from '../api/support/types.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { cleanupTmp, ROOT, tmpDir } from './support/docker.ts';

afterEach(async () => {
  await closeWorlds();
  cleanupTmp();
});

/** The scripts are plain JavaScript for other repositories, without types: what the tests use of check.mjs. */
type Check = (folder: string) => { ok: boolean; problems: { file: string; line: number | null; reason: string }[] };
const TOOLS = path.join(ROOT, 'tools', 'publish');
const { checkWidget, checkSite } = (await import(path.join(TOOLS, 'check.mjs'))) as { checkWidget: Check; checkSite: Check };

type Content = string | (string | { repeat: string; times: number })[];
interface Cases {
  tiles: { what: string; files: Record<string, Content>; problems: string[] }[];
  sites: { what: string; 'site.json': string | null; files: Record<string, number>; refused: string | null }[];
}
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'test-vectors', 'publish.json'), 'utf8')) as Cases;
const whole = (content: Content) => [content].flat().map((part) => (typeof part === 'string' ? part : part.repeat.repeat(part.times))).join('');

function folder(files: Record<string, string | Buffer>): string {
  const dir = tmpDir('bp-publish-');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const TILE = {
  'index.html': '<!doctype html><p id="v">–</p><script>board.onData((d) => { v.textContent = d ? d.n : "–"; });</script>',
  'widget.json': JSON.stringify({ version: 1, title: 'Balance', size: { w: 4, h: 3 } }),
};
const WITH_JOBS = { ...TILE, 'widget.json': JSON.stringify({ ...JSON.parse(TILE['widget.json']), jobs: {} }) };
const SITE = {
  'site.json': JSON.stringify({ version: 1, title: 'Simulator', entry: 'index.html' }),
  'index.html': '<!doctype html><p>s</p>',
  'assets/app.js': '1;',
  'assets/logo.png': Buffer.from([0x89, 0x50, 0, 255]),
};

/** One of the scripts as somebody runs it, with nothing in its environment but this. */
function run(script: 'check.mjs' | 'publish.mjs', args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(TOOLS, script), ...args], { env: { PATH: process.env.PATH ?? '', ...env } });
    let [out, err] = ['', ''];
    child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (err += text));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

describe('check.mjs', () => {
  it.each(cases.tiles)('a tile: $what', ({ files, problems }) => {
    const checked = checkWidget(folder(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, whole(content)]))));
    expect(checked.problems.map(({ file, line, reason }) => `${file} ${line ?? '.'} ${reason}`).sort()).toEqual(problems);
    expect(checked.ok).toBe(problems.length === 0);
  });

  it.each(cases.sites)('a site: $what', ({ files, refused, 'site.json': manifest }) => {
    const sized = Object.fromEntries(Object.entries(files).map(([name, size]) => [name, Buffer.alloc(size)]));
    const checked = checkSite(folder(manifest === null ? sized : { 'site.json': manifest, ...sized }));
    expect(checked.problems.map((problem) => problem.reason)).toEqual(refused === null ? [] : [refused]);
    expect(checked.ok).toBe(refused === null);
  });

  it('refuses a link in a site, which the server could not see', () => {
    const site = folder(SITE);
    fs.symlinkSync('/etc/hostname', path.join(site, 'host.txt'));
    expect(checkSite(site)).toMatchObject({ ok: false, problems: [{ file: 'host.txt', reason: 'link' }] });
  });

  it('says by its exit code whether the folder is good, refused, or the command wrong', async () => {
    const good = folder(TILE);
    expect(await run('check.mjs', ['widget', good])).toMatchObject({ code: 0, out: expect.stringContaining('the hub takes it') });
    const refused = await run('check.mjs', ['widget', folder(WITH_JOBS), '--json']);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out)).toMatchObject({ ok: false, kind: 'widget', problems: [{ file: 'widget.json', reason: 'jobs' }] });
    expect((await run('check.mjs', ['site', good])).code).toBe(1);
    expect((await run('check.mjs', ['nothing'])).code).toBe(2);
    expect((await run('check.mjs', ['widget', path.join(good, 'nowhere')])).code).toBe(2);
  });
});

describe('publish.mjs', () => {
  it('sends a token over https, or to this computer itself, and nowhere else', async () => {
    const secret = 'a'.repeat(43);
    for (const url of ['http://example.org', 'http://tilee.example.org:8080', 'http://localhost.example.org', 'http://localhost@example.org', 'http://192.168.1.20:8080', 'http://0.0.0.0:9']) {
      const sent = await run('publish.mjs', ['widget', folder(TILE), '--name', 'balance', '--version', 'v1'], { TILEE_URL: url, TILEE_SOURCE_TOKEN: `bs_${secret}` });
      expect(sent, url).toMatchObject({ code: 2, err: expect.stringContaining('https') });
      expect(sent.out + sent.err).not.toContain(secret);
    }
  });

  it('brings a tile with its data, new data alone, and a site', async () => {
    const { env, taken } = await account();
    const data = path.join(folder({ 'data.json': '{"n":5}' }), 'data.json');
    expect(await run('publish.mjs', ['widget', folder(TILE), '--name', 'balance', '--version', 'v1.0.0', '--data', data], env)).toMatchObject({ code: 0, out: expect.stringContaining('"widget":"balance"'), err: '' });
    expect(await run('publish.mjs', ['site', folder(SITE), '--name', 'simulator', '--version', 'build-17'], env)).toMatchObject({ code: 0, out: expect.stringContaining('"site":"simulator"'), err: '' });
    expect(taken).toEqual(['widget balance v1.0.0', 'site simulator build-17']);
  });

  it('checks a folder before anything is sent, and says why the server refuses', async () => {
    const { env, taken } = await account();
    const refused = await run('publish.mjs', ['widget', folder(WITH_JOBS), '--name', 'balance', '--version', 'v2'], env);
    expect(refused).toMatchObject({ code: 1, err: expect.stringMatching(/\(jobs\)[^]*not sent/) });
    // A name that the source was not given.
    const other = await run('publish.mjs', ['widget', folder(TILE), '--name', 'other', '--version', 'v2'], env);
    expect(other).toMatchObject({ code: 1, err: expect.stringContaining('403 name_not_allowed') });
    // Without the token nothing goes.
    expect((await run('publish.mjs', ['widget', folder(TILE), '--name', 'balance', '--version', 'v2'], { TILEE_URL: env.TILEE_URL })).code).toBe(2);
    expect(refused.err + other.err).not.toContain(env.TILEE_SOURCE_TOKEN);
    expect(taken).toEqual([]);
  });
});

/** Somebody's account with a source that may publish the tile `balance` and the site `simulator`, and what its workspace took. */
async function account(): Promise<{ env: { TILEE_URL: string; TILEE_SOURCE_TOKEN: string }; taken: string[] }> {
  const world = await createWorld();
  await world.addUser('alice');
  const taken: string[] = [];
  await workspace(world, taken);
  const made = await world.api<MadeSourceResponse>('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['balance'], sites: ['simulator'], place: true, ends: null } });
  return { env: { TILEE_URL: world.origin, TILEE_SOURCE_TOKEN: made.body.token }, taken };
}

interface Published {
  type: string;
  id: string;
  kind: string;
  name: string;
  version: string;
}

/** Alice's workspace: it takes whatever is published, and notes it. */
async function workspace(world: World, taken: string[]): Promise<void> {
  const stream = await world.runner('alice');
  void (async () => {
    for (const done = new Set<string>(); ; ) {
      const next = await stream.waitFor(({ event, data }) => event === 'trigger' && (data as Published).type === 'publish' && !done.has((data as Published).id), 60_000).catch(() => null);
      if (!next) return;
      const { id, kind, name, version } = next.data as Published;
      done.add(id);
      taken.push(`${kind} ${name} ${version}`);
      const fetched = await world.request('GET', `/api/workspace/publish/${id}`, { token: 'alice' });
      await fetched.arrayBuffer();
      await world.api('POST', `/api/workspace/publish/${id}/done`, { token: 'alice', body: { ok: true, commit: 'e'.repeat(40) } });
    }
  })();
}
