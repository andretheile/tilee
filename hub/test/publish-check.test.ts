// tools/publish/check.mjs and the hub give the same answers: on a set
// of good and bad widget folders and site folders, each is taken or refused by both, for the same
// reasons (and, for a widget, on the same lines). The hub's side is what a publish of the folder is
// checked by: checkPublishedWidget for a widget's body, and checkSiteHeader for a site's first line.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { checkSiteHeader } from '../src/publish-api.ts';
import { checkPublishedWidget } from '../src/publish-check.ts';
import { freePort, removeTempDirs, tempDir } from './helpers.ts';
import { createWorld } from './world.ts';

afterAll(removeTempDirs);

const CHECK = fileURLToPath(new URL('../../tools/publish/check.mjs', import.meta.url));

/** check.mjs is plain JavaScript for other repositories, without types: what the test uses of it. */
interface Fault {
  file: string;
  line: number | null;
  reason: string;
}
interface Tool {
  checkWidget(folder: string): { ok: boolean; kind: string; problems: Fault[] };
  checkSite(folder: string): { ok: boolean; kind: string; problems: Fault[] };
}
const tool = (await import(new URL('../../tools/publish/check.mjs', import.meta.url).href)) as Tool;
const PAGE = '<!doctype html><p id="v">–</p><script>board.onData((d) => { v.textContent = d ? d.n : "–"; });</script>';
const MANIFEST = JSON.stringify({ version: 1, title: 'Balance', size: { w: 4, h: 3 } }, null, 2);

type Answer = { ok: boolean; problems: string[] };

/** The hub's answer for a widget folder: its regular files sent as a publish sends them. */
function hubWidget(folder: string): Answer {
  const files: Record<string, string> = {};
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) files[entry.name + (entry.isDirectory() ? '/' : '')] = entry.isFile() ? fs.readFileSync(path.join(folder, entry.name), 'utf8') : '';
  const checked = checkPublishedWidget(new TextEncoder().encode(JSON.stringify({ files, version: 'v1' })), 'src');
  if (checked.ok) return { ok: true, problems: [] };
  if (checked.status === 413) return { ok: false, problems: [`${checked.message.split(' ')[0]} . too_large`] };
  return { ok: false, problems: (checked.problems ?? [{ file: '?', line: null, reason: checked.code }]).map((p) => `${p.file} ${p.line ?? '.'} ${p.reason}`).sort() };
}

function toolWidget(folder: string): Answer {
  const result = tool.checkWidget(folder);
  return { ok: result.ok, problems: result.problems.map((p) => `${p.file} ${p.line ?? '.'} ${p.reason}`).sort() };
}

/** The hub's answer for a site folder: the first line a publish of it sends. */
function hubSite(folder: string): Answer {
  const files: { path: string; size: number }[] = [];
  let site = '';
  const walk = (dir: string, rel: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), at);
      else if (at === 'site.json') site = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      else files.push({ path: at, size: fs.statSync(path.join(dir, entry.name)).size });
    }
  };
  walk(folder, '');
  const checked = checkSiteHeader(new TextEncoder().encode(JSON.stringify({ version: 'v1', site, files })), 'src');
  return checked.ok ? { ok: true, problems: [] } : { ok: false, problems: [checked.code] };
}

function toolSite(folder: string): Answer {
  const result = tool.checkSite(folder);
  return { ok: result.ok, problems: result.problems.map((p) => p.reason) };
}

async function folder(files: Record<string, string | Buffer>): Promise<string> {
  const dir = await tempDir('publish-check-');
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

const widget = (manifest: unknown = JSON.parse(MANIFEST), page = PAGE, extra: Record<string, string> = {}) => ({ 'index.html': page, 'widget.json': typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2), ...extra });
const base = JSON.parse(MANIFEST);

const SITE_JSON = JSON.stringify({ version: 1, title: 'Simulator', entry: 'index.html' });
const site = (extra: Record<string, string | Buffer> = {}, manifest: string | null = SITE_JSON) => ({ ...(manifest === null ? {} : { 'site.json': manifest }), 'index.html': '<!doctype html><p>s</p>', 'assets/app.js': '1;', 'assets/logo.png': Buffer.from([0x89, 0x50, 0, 255]), ...extra });

/** The cases, which the new hub's check is held to as well. */
interface Cases {
  tiles: { what: string; files: Record<string, string | (string | { repeat: string; times: number })[]>; problems: string[] }[];
  sites: { what: string; 'site.json': string | null; files: Record<string, number>; refused: string | null }[];
}
const cases = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/publish.json', import.meta.url), 'utf8')) as Cases;
const whole = (parts: Cases['tiles'][number]['files'][string]) => [parts].flat().map((part) => (typeof part === 'string' ? part : part.repeat.repeat(part.times))).join('');

describe('tools/publish/check.mjs and the hub', () => {
  it.each(cases.tiles)('a widget folder: $what', async ({ files, problems }) => {
    const dir = await folder(Object.fromEntries(Object.entries(files).map(([file, parts]) => [file, whole(parts)])));
    const answer = { ok: problems.length === 0, problems };
    expect(hubWidget(dir)).toEqual(answer);
    expect(toolWidget(dir)).toEqual(answer);
  });

  it.each(cases.sites)('a site folder: $what', async ({ files, refused, 'site.json': manifest }) => {
    const dir = await folder({ ...(manifest === null ? {} : { 'site.json': manifest }), ...Object.fromEntries(Object.entries(files).map(([file, size]) => [file, Buffer.alloc(size)])) });
    const answer = { ok: refused === null, problems: refused === null ? [] : [refused] };
    expect(hubSite(dir)).toEqual(answer);
    expect(toolSite(dir)).toEqual(answer);
  });

  it('refuses a link in a site, which the hub could not see, and works as a command with exit codes', async () => {
    const dir = await folder(site());
    fs.symlinkSync('/etc/hostname', path.join(dir, 'host.txt'));
    expect(tool.checkSite(dir)).toMatchObject({ ok: false, problems: [{ file: 'host.txt', reason: 'link' }] });
    const run = (...args: string[]) => spawnSync(process.execPath, [CHECK, ...args], { encoding: 'utf8' });
    const good = await folder(widget());
    expect(run('widget', good)).toMatchObject({ status: 0, stdout: expect.stringContaining('the hub takes it') });
    const bad = await folder(widget({ ...base, jobs: {} }));
    const refused = run('widget', bad, '--json');
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ ok: false, kind: 'widget', problems: [{ file: 'widget.json', reason: 'jobs' }] });
    expect(run('site', dir).status).toBe(1);
    expect(run('nothing').status).toBe(2);
    expect(run('widget', path.join(dir, 'nowhere')).status).toBe(2);
  });
});

describe('tools/publish/publish.mjs', () => {
  const PUBLISH = fileURLToPath(new URL('../../tools/publish/publish.mjs', import.meta.url));
  const run = (args: string[], env: Record<string, string>) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [PUBLISH, ...args], { env: { PATH: process.env.PATH ?? '', ...env } });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
      child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });

  it('sends a token over https only, or to this computer itself', async () => {
    const widgetDir = await folder(widget());
    const token = `bs_${'a'.repeat(43)}`;
    for (const url of ['http://example.org', 'http://tilee.example.org:8080', 'http://localhost.example.org', 'http://localhost@example.org', 'http://192.168.1.20:8080', 'http://0.0.0.0:9']) {
      const sent = await run(['widget', widgetDir, '--name', 'balance', '--version', 'v1'], { TILEE_URL: url, TILEE_SOURCE_TOKEN: token });
      expect(sent.status, url).toBe(2);
      expect(sent.stderr, url).toContain('https');
      expect(sent.stdout + sent.stderr).not.toContain('a'.repeat(43));
    }
  });

  it('sends a widget folder and a site folder that the hub takes, and checks first', async () => {
    const ports = { port: await freePort(), widgetPort: await freePort() };
    const world = await createWorld({ config: ports, publishAnswerMs: { widget: 5000, site: 5000 } });
    await world.hub.start();
    try {
      world.addUser('alice');
      const made = await world.api('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['balance'], sites: ['simulator'], place: true, ends: null } });
      const env = { TILEE_URL: `http://localhost:${ports.port}`, TILEE_SOURCE_TOKEN: made.body.token as string };
      const runner = await world.runner('alice');
      // The runner's part: every publish fetched and taken.
      let taken = 0;
      const play = setInterval(async () => {
        const triggers = runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'publish').map((e) => e.data as { id: string; kind: string });
        for (const trigger of triggers.slice(taken)) {
          taken++;
          const fetched = await world.request('GET', `/api/workspace/publish/${trigger.id}`, { token: 'alice' });
          await fetched.arrayBuffer();
          await world.request('POST', `/api/workspace/publish/${trigger.id}/done`, { token: 'alice', body: { ok: true, commit: 'e'.repeat(40) } });
        }
      }, 50);
      try {
        const widgetDir = await folder(widget());
        const data = path.join(await tempDir('publish-data-'), 'data.json');
        fs.writeFileSync(data, JSON.stringify({ n: 5 }));
        const sent = await run(['widget', widgetDir, '--name', 'balance', '--version', 'v1.0.0', '--data', data], env);
        expect(sent.stderr).toBe('');
        expect(sent).toMatchObject({ status: 0, stdout: expect.stringContaining('"widget":"balance"') });
        const siteDir = await folder(site());
        expect(await run(['site', siteDir, '--name', 'simulator', '--version', 'build-17'], env)).toMatchObject({ status: 0, stdout: expect.stringContaining('"site":"simulator"') });
        expect(taken).toBe(2);
        // Refused before anything is sent, by the same check as check.mjs's.
        const bad = await run(['widget', await folder(widget({ ...base, jobs: {} })), '--name', 'balance', '--version', 'v2'], env);
        expect(bad.status).toBe(1);
        expect(bad.stderr).toContain('(jobs)');
        // The hub's refusal: a name the source was not given.
        const other = await run(['widget', widgetDir, '--name', 'other', '--version', 'v2'], env);
        expect(other).toMatchObject({ status: 1, stderr: expect.stringContaining('403 name_not_allowed') });
        // Without the token, or with it on the command line: nothing goes.
        expect((await run(['widget', widgetDir, '--name', 'balance', '--version', 'v2'], { TILEE_URL: env.TILEE_URL })).status).toBe(2);
        expect(sent.stdout + bad.stderr + other.stderr).not.toContain(env.TILEE_SOURCE_TOKEN.slice(3));
        expect(taken).toBe(2);
      } finally {
        clearInterval(play);
      }
    } finally {
      await world.close();
    }
  });
});
