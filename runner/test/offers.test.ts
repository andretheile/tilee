// Prepared offers: what of `offers/<widget>/` goes up to the hub, and when. Only index.html,
// widget.json, example.json, the refresh, connect and job scripts and playbook.md, each within its limits; everything
// else is a fault that names the file; the value of a secret never leaves the workspace (the file
// goes up redacted, with a fault and its line); the runner uploads the copies of the latest commit,
// deletes what is gone, and asks the hub after every connect what it has.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { OFFER_FILE_MAX_BYTES, OFFER_TOTAL_MAX_BYTES, offerInFolder, offersAt, prepareCopy, type RawEntry } from '../src/offers.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { cleanupTmp, commitAll, gitEnv, initRepo, memoryLogger, tmpDir, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const file = (name: string, text: string | Buffer): RawEntry => ({ name, kind: 'file', data: Buffer.isBuffer(text) ? text : Buffer.from(text) });
const SECRET = 'sk-test-0123456789abcdef';
const finder = (values: Record<string, string>) => {
  const list = Object.entries(values).map(([name, value]) => ({ name, value }));
  // The store's own functions, on a list of values (secrets.ts).
  return {
    valuesIn: (text: string) => list.filter((v) => text.includes(v.value)).map((v) => ({ name: v.name, at: text.indexOf(v.value) })),
    redactValues: (text: string) => list.reduce((t, v) => t.split(v.value).join(`[secret ${v.name}]`), text),
  };
};

describe('the copy that goes up', () => {
  it('takes exactly index.html, widget.json, example.json, the refresh, connect and job scripts and playbook.md, and names everything else as a fault', () => {
    const copy = prepareCopy(
      [
        file('index.html', '<p>x</p>'),
        file('widget.json', '{"title":"X"}'),
        file('example.json', '{"items":[]}'),
        file('refresh.mjs', '#!/usr/bin/env node'),
        file('connect.py', 'print(1)'),
        file('job.py', 'print(2)'),
        file('playbook.md', '# X\n'),
        file('playbook.txt', 'x'),
        file('job.py.orig', 'old'),
        file('notes.txt', 'mine'),
        file('refresh.mjs.bak', 'old'),
        file('README.md', 'x'),
        { name: 'lib', kind: 'dir' },
        { name: 'index2.html', kind: 'link' },
        { name: 'fifo', kind: 'other' },
      ],
      null,
    );
    expect(copy.files.map((f) => f.path)).toEqual(['connect.py', 'example.json', 'index.html', 'job.py', 'playbook.md', 'refresh.mjs', 'widget.json']);
    expect(copy.problems).toEqual([
      { file: 'README.md', line: null, reason: 'not_allowed' },
      { file: 'fifo', line: null, reason: 'not_allowed' },
      { file: 'index2.html', line: null, reason: 'link' },
      { file: 'job.py.orig', line: null, reason: 'not_allowed' },
      { file: 'lib/', line: null, reason: 'not_allowed' },
      { file: 'notes.txt', line: null, reason: 'not_allowed' },
      { file: 'playbook.txt', line: null, reason: 'not_allowed' },
      { file: 'refresh.mjs.bak', line: null, reason: 'not_allowed' },
    ]);
    expect(copy.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('leaves out a file over 256 KB and one that is not UTF-8, and sends nothing when all is over 512 KB', () => {
    const big = prepareCopy([file('index.html', 'x'.repeat(OFFER_FILE_MAX_BYTES + 1)), { name: 'refresh.mjs', kind: 'too_large' }, file('widget.json', Buffer.from([0xff, 0xfe, 0x00]))], null);
    expect(big.files).toEqual([]);
    expect(big.problems).toEqual([
      { file: 'index.html', line: null, reason: 'too_large' },
      { file: 'refresh.mjs', line: null, reason: 'too_large' },
      { file: 'widget.json', line: null, reason: 'not_text' },
    ]);
    const quarter = 'y'.repeat(OFFER_FILE_MAX_BYTES - 10);
    const total = prepareCopy([file('index.html', quarter), file('refresh.mjs', quarter), file('connect.mjs', 'z'.repeat(100)), file('widget.json', '{}')], null);
    expect(OFFER_FILE_MAX_BYTES * 2).toBeLessThanOrEqual(OFFER_TOTAL_MAX_BYTES);
    expect(total.files).toEqual([]);
    expect(total.problems).toEqual([{ file: '.', line: null, reason: 'too_large_total' }]);
    const fits = prepareCopy([file('index.html', quarter), file('widget.json', '{}')], null);
    expect(fits.problems).toEqual([]);
  });

  it('sends a file with a secret\'s value redacted, with a fault that names the secret and its line, never the value', () => {
    const copy = prepareCopy([file('refresh.mjs', `const a = 1;\nconst b = 2;\nconst KEY = '${SECRET}';\nfetch(KEY + '${SECRET}');\n`), file('index.html', '<p>clean</p>')], finder({ API_KEY: SECRET }));
    expect(copy.problems).toEqual([{ file: 'refresh.mjs', line: 3, reason: 'secret_value', secret: 'API_KEY' }]);
    const sent = JSON.stringify(copy);
    expect(sent).not.toContain(SECRET);
    expect(copy.files.find((f) => f.path === 'refresh.mjs')?.content).toBe("const a = 1;\nconst b = 2;\nconst KEY = '[secret API_KEY]';\nfetch(KEY + '[secret API_KEY]');\n");
    expect(copy.files.find((f) => f.path === 'index.html')?.content).toBe('<p>clean</p>');
  });

  it('gives the same hash for the same copy, and another for a change of a file or a fault', () => {
    const a = prepareCopy([file('index.html', 'a'), file('widget.json', '{}')], null);
    expect(prepareCopy([file('widget.json', '{}'), file('index.html', 'a')], null).hash).toBe(a.hash);
    expect(prepareCopy([file('index.html', 'b'), file('widget.json', '{}')], null).hash).not.toBe(a.hash);
    expect(prepareCopy([file('index.html', 'a'), file('widget.json', '{}'), file('x.txt', '')], null).hash).not.toBe(a.hash);
  });
});

describe('offers of a commit and of the working folder', () => {
  function repo() {
    const dir = tmpDir();
    const env = gitEnv(tmpDir('home-'));
    initRepo(dir, env);
    writeWorkspace(dir);
    return { dir, env, g: new Git(dir, env) };
  }

  it('reads offers/<widget>/ of a commit as git has it: blobs, links, deeper paths, other folders left out', async () => {
    const { dir, env, g } = repo();
    write(dir, 'offers/clock/index.html', '<p>clock</p>');
    write(dir, 'offers/clock/widget.json', '{"title":"Clock"}');
    write(dir, 'offers/clock/refresh.mjs', '#!/usr/bin/env node', 0o755);
    write(dir, 'offers/clock/sub/deep.js', 'x');
    write(dir, 'offers/clock/sub/deeper.js', 'x');
    write(dir, 'offers/clock/big.html', 'x'.repeat(10));
    write(dir, 'offers/clock/example.json', 'e'.repeat(OFFER_FILE_MAX_BYTES + 5));
    fs.symlinkSync('/etc/passwd', path.join(dir, 'offers/clock/connect.mjs'));
    write(dir, 'offers/Not_A_Name/index.html', 'x');
    write(dir, 'offers/stray.txt', 'x');
    const head = commitAll(dir, env, 'Prepare the clock');
    const { offers, skipped } = await offersAt(g, head);
    expect([...offers.keys()]).toEqual(['clock']);
    expect(skipped).toEqual(['Not_A_Name']);
    const copy = prepareCopy(offers.get('clock')!, null);
    expect(copy.files.map((f) => f.path)).toEqual(['index.html', 'refresh.mjs', 'widget.json']);
    expect(copy.problems).toEqual([
      { file: 'big.html', line: null, reason: 'not_allowed' },
      { file: 'connect.mjs', line: null, reason: 'link' },
      { file: 'example.json', line: null, reason: 'too_large' },
      { file: 'sub/', line: null, reason: 'not_allowed' },
    ]);
    // Nothing but the commit counts: a change in the folder after it is not there.
    write(dir, 'offers/clock/index.html', '<p>changed, not committed</p>');
    const again = await offersAt(g, head);
    expect(prepareCopy(again.offers.get('clock')!, null).files.find((f) => f.path === 'index.html')?.content).toBe('<p>clock</p>');
  });

  it('reads the working folder through the repo\'s helper, never through a link, and knows a missing folder', async () => {
    const { dir, g } = repo();
    expect(await offerInFolder(g.files, 'clock')).toBeNull();
    write(dir, 'offers/clock/index.html', '<p>now</p>');
    write(dir, 'offers/clock/widget.json', '{}');
    write(dir, 'offers/clock/example.json', 'e'.repeat(OFFER_FILE_MAX_BYTES + 1));
    write(dir, 'offers/clock/notes.txt', 'mine');
    fs.mkdirSync(path.join(dir, 'offers/clock/lib'));
    fs.symlinkSync('/etc/hostname', path.join(dir, 'offers/clock/refresh.mjs'));
    const copy = prepareCopy((await offerInFolder(g.files, 'clock'))!, null);
    expect(copy.files.map((f) => f.path)).toEqual(['index.html', 'widget.json']);
    expect(copy.problems).toEqual([
      { file: 'example.json', line: null, reason: 'too_large' },
      { file: 'lib/', line: null, reason: 'not_allowed' },
      { file: 'notes.txt', line: null, reason: 'not_allowed' },
      { file: 'refresh.mjs', line: null, reason: 'link' },
    ]);
    // The folder itself a link: nothing behind it is read.
    fs.mkdirSync(path.join(dir, 'elsewhere'));
    write(dir, 'elsewhere/index.html', 'outside');
    fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, 'offers/linked'));
    expect(prepareCopy((await offerInFolder(g.files, 'linked'))!, null)).toMatchObject({ files: [], problems: [{ file: '.', reason: 'link' }] });
  });
});

describe('the runner uploads the copies of the latest commit', () => {
  async function setup(opts: { secrets?: Record<string, string> } = {}) {
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const dir = tmpDir('ws-');
    const env = gitEnv(tmpDir('home-'));
    initRepo(dir, env);
    writeWorkspace(dir);
    write(dir, 'offers/clock/index.html', '<p>clock</p>');
    write(dir, 'offers/clock/widget.json', '{"title":"Clock"}');
    write(dir, 'offers/clock/example.json', '{"now":"12:00"}');
    write(dir, 'offers/timer/index.html', `<p>timer ${opts.secrets ? SECRET : ''}</p>`);
    write(dir, 'offers/timer/widget.json', '{"title":"Timer"}');
    const first = commitAll(dir, env, 'Prepare two offers');
    let secretsFile: string | undefined;
    if (opts.secrets) {
      secretsFile = path.join(tmpDir('secrets-'), 'secrets.json');
      fs.writeFileSync(secretsFile, JSON.stringify({ version: 1, secrets: Object.fromEntries(Object.entries(opts.secrets).map(([k, v]) => [k, { value: v, updatedAt: new Date().toISOString() }])) }), { mode: 0o600 });
    }
    const log = memoryLogger();
    const start = async () => {
      const runner = new Runner({ dir, git: new Git(dir, env), hub: new HubClient(hub.url, token), log, launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 }, ...(secretsFile ? { secretsFile } : {}) });
      await runner.start();
      cleanups.push(() => runner.stop());
      return runner;
    };
    const runner = await start();
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.snapshots.published && user.history, 10_000, 'runner ready');
    return { hub, dir, env, user, log, first, runner, start };
  }

  it('uploads each prepared copy once, with the commit; a new commit that changes one uploads that one; a removed folder is deleted', async () => {
    const s = await setup();
    await s.hub.waitFor(() => s.user.offers.size === 2, 10_000, 'two offers');
    expect(s.user.offers.get('clock')).toMatchObject({ commit: s.first, problems: [], files: [{ path: 'example.json', content: '{"now":"12:00"}' }, { path: 'index.html', content: '<p>clock</p>' }, { path: 'widget.json', content: '{"title":"Clock"}' }] });
    expect(s.user.offerUploads).toEqual([{ method: 'PUT', widget: 'clock' }, { method: 'PUT', widget: 'timer' }]);
    // Never a widget: not in either snapshot.
    expect(Object.keys(s.user.snapshots.published!.files).some((p) => p.startsWith('offers/'))).toBe(false);
    expect(Object.keys(s.user.snapshots.draft!.files).some((p) => p.startsWith('offers/'))).toBe(false);

    write(s.dir, 'offers/clock/index.html', '<p>clock, better</p>');
    write(s.dir, 'offers/clock/notes.txt', 'mine');
    const second = commitAll(s.dir, s.env, 'Improve the clock offer');
    await s.hub.waitFor(() => s.user.offers.get('clock')?.commit === second, 10_000, 'the changed offer');
    expect(s.user.offers.get('clock')?.problems).toEqual([{ file: 'notes.txt', line: null, reason: 'not_allowed' }]);
    expect(s.user.offerUploads.slice(2)).toEqual([{ method: 'PUT', widget: 'clock' }]);

    fs.rmSync(path.join(s.dir, 'offers/timer'), { recursive: true });
    commitAll(s.dir, s.env, 'Drop the timer offer');
    await s.hub.waitFor(() => !s.user.offers.has('timer'), 10_000, 'the deleted offer');
    expect(s.user.offerUploads.slice(3)).toEqual([{ method: 'DELETE', widget: 'timer' }]);
  });

  it('asks the hub after a connect what it has: deletes a copy it no longer has a folder for, and sends nothing that is the same', async () => {
    const s = await setup();
    await s.hub.waitFor(() => s.user.offers.size === 2, 10_000, 'two offers');
    // The hub keeps a copy of a folder that went while it did not listen.
    s.user.offers.set('gone', { commit: 'x', files: [], problems: [], hash: 'h' });
    const uploads = s.user.offerUploads.length;
    s.hub.dropConnections('ann');
    await s.hub.waitFor(() => !s.user.offers.has('gone'), 10_000, 'the stale copy deleted');
    expect(s.user.offerUploads.slice(uploads)).toEqual([{ method: 'DELETE', widget: 'gone' }]);
  });

  it('redacts the value of a secret in a prepared copy and names it with its line', async () => {
    const s = await setup({ secrets: { TIMER_KEY: SECRET } });
    await s.hub.waitFor(() => s.user.offers.size === 2, 10_000, 'two offers');
    const timer = s.user.offers.get('timer')!;
    expect(timer.problems).toEqual([{ file: 'index.html', line: 1, reason: 'secret_value', secret: 'TIMER_KEY' }]);
    expect(JSON.stringify([...s.user.offers.values()])).not.toContain(SECRET);
    expect(timer.files.find((f) => f.path === 'index.html')?.content).toBe('<p>timer [secret TIMER_KEY]</p>');
  });
});
