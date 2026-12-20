// A site of the workspace: what of `sites/<name>/` goes up, and when. A file of another kind, too
// large, with a dot, a link or a folder too deep keeps the whole site out, and the reason goes with
// the draft's problems; the working folder is read through the repo's helper, never through a link;
// the latest commit's sites go up as git has them, and one that breaks a rule keeps its last good
// version at the hub. The rules are the hub's (hub/test/sites.test.ts compares them).

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { HubError, type HubClient } from '../src/hub.ts';
import { SITE_FILE_MAX_BYTES } from '@tilee/rules/sites';
import { buildSite, commitSites, draftSites, siteBody, siteFault, SiteUploads, SitesWatcher, type SiteEntry } from '../src/sites.ts';
import { buildDraft } from '../src/snapshot.ts';
import { publishSite } from '../src/site-publish.ts';
import { cleanupTmp, commitAll, git as gitIn, gitEnv, initRepo, memoryLogger, runBoard, TEMPLATE_DIR, tmpDir, until, write, writeWorkspace } from './helpers.ts';

afterEach(() => cleanupTmp());

const gitLog = (dir: string, env: NodeJS.ProcessEnv) => gitIn(dir, env, 'log', '--format=%s').split('\n');

const MANIFEST = JSON.stringify({ version: 1, title: 'Budget', entry: 'index.html' });
const file = (p: string, size = 10): SiteEntry => ({ path: p, kind: 'file', size });

function repo() {
  const dir = tmpDir('ws-');
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  writeWorkspace(dir);
  return { dir, env, git: new Git(dir, env) };
}

function writeSite(dir: string, name: string, extra: Record<string, string | Buffer> = {}) {
  write(dir, `sites/${name}/site.json`, MANIFEST);
  write(dir, `sites/${name}/index.html`, '<!doctype html><script type="module" src="./assets/main.js"></script>');
  write(dir, `sites/${name}/assets/main.js`, 'console.log(1)');
  fs.writeFileSync(path.join(dir, `sites/${name}/assets/font.woff2`), Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 255]));
  for (const [rel, content] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(dir, `sites/${name}/${rel}`)), { recursive: true });
    fs.writeFileSync(path.join(dir, `sites/${name}/${rel}`), content);
  }
}

describe('what keeps a site out, before anything is read', () => {
  it('lets a site of allowed files go, and names the first thing that keeps one out', () => {
    expect(siteFault('budget', [file('index.html'), file('assets/a-B_c.js'), file('robots.txt'), file('f.WOFF2')], 50)).toBeNull();
    const cases: [SiteEntry[], number | null, RegExp][] = [
      [[file('index.html')], null, /needs a site\.json/],
      [[file('index.html')], 20_000, /at most 16 KB/],
      [[file('index.html'), { path: 'x.js', kind: 'link', size: 0 }], 50, /symbolic link/],
      [[file('index.html'), { path: 'fifo', kind: 'other', size: 0 }], 50, /not a regular file/],
      [[file('index.html'), { path: 'a/b/', kind: 'deep', size: 0 }], 50, /folders deep/],
      [[file('index.html'), file('.env')], 50, /starts with a dot/],
      [[file('index.html'), file('.well-known/x.json')], 50, /starts with a dot/],
      [[file('index.html'), file('tool.exe')], 50, /a site has only/],
      [[file('index.html'), file('LICENSE')], 50, /a site has only/],
      [[file('index.html'), file('a b.js')], 50, /letters, digits/],
      [[file('index.html'), file('big.js', SITE_FILE_MAX_BYTES + 1)], 50, /larger than 1 MB/],
      [[file('index.html'), ...Array.from({ length: 17 }, (_, i) => file(`f${i}.js`, SITE_FILE_MAX_BYTES))], 50, /at most 16 MB/],
      [[file('index.html'), ...Array.from({ length: 500 }, (_, i) => file(`f${i}.txt`, 1))], 50, /at most 500 files/],
      [[file('index.html'), file('a.html'), file('a.html/b.html')], 50, /"a\.html" is a file of the site too/],
      [[file('index.html'), file('assets/x.js/y.js'), file('assets/x.js')], 50, /"assets\/x\.js" is a file of the site too/],
      [[file('index.html'), file('site.json/x.html')], 50, /site\.json is the site's manifest/],
    ];
    for (const [entries, manifest, reason] of cases) expect(siteFault('budget', entries, manifest)?.reason, String(reason)).toMatch(reason);
    // The fault is the path that lies inside the other.
    expect(siteFault('budget', [file('a.html/b.html'), file('index.html'), file('a.html')], 50)?.file).toBe('sites/budget/a.html/b.html');
  });

  it('builds the upload: a manifest that says what the site is, an entry that is there, and the same hash for the same files', () => {
    const files = [{ path: 'index.html', bytes: Buffer.from('<p>x</p>') }, { path: 'a.js', bytes: Buffer.from('1') }];
    const site = buildSite('budget', MANIFEST, files);
    expect('hash' in site && site.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(buildSite('budget', MANIFEST, [...files].reverse())).toEqual(site);
    expect((buildSite('budget', MANIFEST, [files[0]!, { path: 'a.js', bytes: Buffer.from('2') }]) as { hash: string }).hash).not.toBe((site as { hash: string }).hash);
    expect(buildSite('budget', '{"title": 1}', files)).toMatchObject({ file: 'sites/budget/site.json', reason: expect.stringMatching(/title is required/) });
    expect(buildSite('budget', JSON.stringify({ title: 'B', entry: 'start.html' }), files)).toMatchObject({ reason: expect.stringMatching(/start\.html/) });
    expect(buildSite('budget', 'not json', files)).toMatchObject({ reason: expect.stringMatching(/not valid JSON/) });
    // The body: one line of JSON, then the bytes as they are.
    const raw = siteBody(site as never, 'abc1234');
    const line = raw.subarray(0, raw.indexOf(10)).toString();
    expect(JSON.parse(line)).toMatchObject({ version: 1, commit: 'abc1234', site: MANIFEST, files: [{ path: 'a.js', size: 1 }, { path: 'index.html', size: 8 }] });
    expect(raw.subarray(raw.indexOf(10) + 1).toString()).toBe('1<p>x</p>');
  });
});

describe('sites of the working folder and of a commit', () => {
  it('reads the working folder through the repo\'s helper, keeps binary files as they are, and never follows a link', async () => {
    const { dir, git } = repo();
    expect((await draftSites(git.files)).sites.size).toBe(0);
    writeSite(dir, 'budget');
    writeSite(dir, 'linked', {});
    fs.symlinkSync('/etc/hostname', path.join(dir, 'sites/linked/secret.txt'));
    writeSite(dir, 'climbs');
    fs.rmSync(path.join(dir, 'sites/climbs/assets'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'outside'));
    write(dir, 'outside/main.js', 'outside');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(dir, 'sites/climbs/assets'));
    fs.mkdirSync(path.join(dir, 'elsewhere'));
    fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, 'sites/whole-link'));
    writeSite(dir, 'Bad_Name');
    const found = await draftSites(git.files);
    expect([...found.sites.keys()].sort()).toEqual(['budget', 'climbs', 'linked']);
    const budget = found.sites.get('budget') as { files: { path: string; bytes: Buffer }[] };
    expect(budget.files.map((f) => f.path)).toEqual(['assets/font.woff2', 'assets/main.js', 'index.html']);
    expect([...budget.files[0]!.bytes]).toEqual([0x77, 0x4f, 0x46, 0x32, 0, 255]);
    expect(found.sites.get('linked')).toMatchObject({ file: 'sites/linked/secret.txt', reason: expect.stringMatching(/symbolic link/) });
    expect(found.sites.get('climbs')).toMatchObject({ file: 'sites/climbs/assets', reason: expect.stringMatching(/symbolic link/) });
    expect(found.faults).toEqual(
      expect.arrayContaining([
        { file: 'sites/Bad_Name', reason: expect.stringMatching(/not a site name/) },
        { file: 'sites/whole-link', reason: expect.stringMatching(/not a symbolic link/) },
      ]),
    );
  });

  it('takes at most five sites, by name, and names the others', async () => {
    const { dir, git } = repo();
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) writeSite(dir, `s-${name}`);
    const found = await draftSites(git.files);
    expect([...found.sites.keys()]).toEqual(['s-a', 's-b', 's-c', 's-d', 's-e']);
    expect(found.faults.map((f) => f.file)).toEqual(['sites/s-f', 'sites/s-g']);
  });

  it('reads the sites of a commit as git has them: what changed after it does not count, a link keeps one out', async () => {
    const { dir, env, git } = repo();
    writeSite(dir, 'budget');
    writeSite(dir, 'linked');
    fs.symlinkSync('/etc/hostname', path.join(dir, 'sites/linked/x.txt'));
    const head = commitAll(dir, env, 'Add the sites');
    write(dir, 'sites/budget/index.html', '<p>changed, not committed</p>');
    const found = await commitSites(git, head);
    const budget = found.sites.get('budget') as { files: { path: string; bytes: Buffer }[] };
    expect(budget.files.find((f) => f.path === 'index.html')?.bytes.toString()).toContain('module');
    expect(budget.files.find((f) => f.path === 'assets/font.woff2')?.bytes).toEqual(Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 255]));
    expect(found.sites.get('linked')).toMatchObject({ file: 'sites/linked/x.txt', reason: expect.stringMatching(/symbolic link/) });
  });

  it("leaves a site tile's index.html out of the snapshot, as an embed's", async () => {
    const { dir } = repo();
    write(dir, 'widgets/budget/widget.json', JSON.stringify({ version: 1, title: 'Budget', kind: 'site', site: 'budget' }));
    write(dir, 'widgets/budget/index.html', '<p>never served</p>');
    const built = await buildDraft(dir, null);
    expect(Object.keys(built.snapshot.files)).toContain('widgets/budget/widget.json');
    expect(Object.keys(built.snapshot.files)).not.toContain('widgets/budget/index.html');
  });
});

/** A hub that keeps what it is sent, for the three paths of the sites; `limit` uploads, then 429 as the hub's limit of uploads an hour. */
function fakeHub(opts: { refuse?: string; limit?: number; retryAfterMs?: number } = {}) {
  const sites = { draft: new Map<string, string>(), published: new Map<string, string>() };
  const calls: string[] = [];
  const state = { limit: opts.limit ?? Infinity };
  const hub = {
    async listSites() {
      calls.push('GET');
      return { draft: Object.fromEntries(sites.draft), published: Object.fromEntries(sites.published) };
    },
    async putSite(view: 'draft' | 'published', name: string, body: Buffer) {
      calls.push(`PUT ${view} ${name}`);
      if (opts.refuse === name) throw new HubError('PUT', `/api/workspace/sites/${view}/${name}`, 400, 'invalid_kind', 'no');
      if (state.limit <= 0) throw new HubError('PUT', `/api/workspace/sites/${view}/${name}`, 429, 'too_many_uploads', "an account's sites are taken at most 30 times an hour", opts.retryAfterMs);
      state.limit--;
      sites[view].set(name, JSON.parse(body.subarray(0, body.indexOf(10)).toString()).hash);
    },
    async deleteSite(view: 'draft' | 'published', name: string) {
      calls.push(`DELETE ${view} ${name}`);
      sites[view].delete(name);
    },
  };
  return { hub: hub as unknown as HubClient, sites, calls, state };
}

/** Counts what is read: the working folder's files through the repo's helper, and blobs from git. */
function countReads(git: Git) {
  const files: string[] = [];
  const blobs: string[] = [];
  const batch = git.files.batch.bind(git.files);
  git.files.batch = async (ops) => {
    for (const op of ops) if (op.op === 'read') files.push(String(op.path));
    return batch(ops);
  };
  const readBlobs = git.readBlobs.bind(git);
  git.readBlobs = async (oids) => {
    blobs.push(...oids);
    return readBlobs(oids);
  };
  const sitesOf = (paths: string[]) => [...new Set(paths.map((p) => p.split('/')[1]))].sort();
  return { files, blobs, sitesOf, clear: () => ((files.length = 0), (blobs.length = 0)) };
}

describe('the runner keeps the hub\'s sites as the workspace has them', () => {
  it('sends each site that changed, removes one that is gone, and asks the hub again after a connect', async () => {
    const { dir, env, git } = repo();
    writeSite(dir, 'budget');
    const head = commitAll(dir, env, 'Add the site');
    const { hub, calls, sites } = fakeHub();
    let told = 0;
    const uploads = new SiteUploads({ hub, git, log: memoryLogger(), onProblems: () => told++ });
    await uploads.upload(head);
    expect(calls).toEqual(['GET', 'PUT draft budget', 'PUT published budget']);
    expect(uploads.problems()).toEqual([]);
    // Nothing changed: nothing goes.
    await uploads.upload(head);
    expect(calls).toHaveLength(3);
    // A change in the folder: the draft only.
    write(dir, 'sites/budget/index.html', '<p>new</p>');
    await uploads.upload(head);
    expect(calls.slice(3)).toEqual(['PUT draft budget']);
    // The folder is gone from the working folder, and then from the commit.
    fs.rmSync(path.join(dir, 'sites'), { recursive: true });
    await uploads.upload(head);
    expect(calls.slice(4)).toEqual(['DELETE draft budget']);
    const next = commitAll(dir, env, 'Remove the site');
    await uploads.upload(next);
    expect(calls.slice(5)).toEqual(['DELETE published budget']);
    expect(sites.published.size + sites.draft.size).toBe(0);
    expect(told).toBe(0);
    uploads.forget();
    await uploads.upload(next);
    expect(calls.at(-1)).toBe('GET');
  });

  it('keeps a broken site out whole: the draft loses it at the hub, the latest commit keeps its last good one, and both say why', async () => {
    const { dir, env, git } = repo();
    writeSite(dir, 'budget');
    const good = commitAll(dir, env, 'Add the site');
    const { hub, calls } = fakeHub();
    let told = 0;
    const uploads = new SiteUploads({ hub, git, log: memoryLogger(), onProblems: () => told++ });
    await uploads.upload(good);
    write(dir, 'sites/budget/tool.exe', 'MZ');
    await uploads.upload(good);
    expect(calls.slice(3)).toEqual(['DELETE draft budget']);
    expect(uploads.problems()).toEqual([{ level: 'error', file: 'sites/budget/tool.exe', message: expect.stringMatching(/^Not uploaded: a site has only/) }]);
    expect(told).toBe(1);
    const bad = commitAll(dir, env, 'Add a tool');
    await uploads.upload(bad);
    // The published one stays as it was; nothing is sent or removed for it.
    expect(calls.slice(4)).toEqual([]);
    expect(uploads.problems()).toEqual([
      expect.objectContaining({ file: 'sites/budget/tool.exe', message: expect.stringMatching(/^Not uploaded/) }),
      expect.objectContaining({ file: 'sites/budget/tool.exe', message: expect.stringMatching(new RegExp(`^Commit ${bad.slice(0, 7)} was not published for this site`)) }),
    ]);
    fs.rmSync(path.join(dir, 'sites/budget/tool.exe'));
    const fixed = commitAll(dir, env, 'Remove the tool');
    await uploads.upload(fixed);
    expect(uploads.problems()).toEqual([]);
  });

  it('says what the hub refused', async () => {
    const { dir, env, git } = repo();
    writeSite(dir, 'budget');
    const head = commitAll(dir, env, 'Add the site');
    const log = memoryLogger();
    const refusing = fakeHub({ refuse: 'budget' });
    const again = new SiteUploads({ hub: refusing.hub, git, log, onProblems: () => {} });
    await again.upload(head);
    expect(again.problems()[0]).toMatchObject({ file: 'sites/budget', message: expect.stringMatching(/the hub refused it/) });
  });
});

describe('a site is read and sent only when it changed', () => {
  it("reads the draft's site that changed and no other, and the commit's sites only when HEAD changed, only those that changed in it", async () => {
    const { dir, env, git } = repo();
    for (const name of ['s-a', 's-b', 's-c', 's-d', 's-e']) writeSite(dir, name);
    const head = commitAll(dir, env, 'Five sites');
    const read = countReads(git);
    const { hub, calls } = fakeHub();
    const uploads = new SiteUploads({ hub, git, log: memoryLogger(), onProblems: () => {} });
    await uploads.upload(head);
    expect(calls.filter((c) => c.startsWith('PUT'))).toHaveLength(10);
    // Nothing changed: nothing is read.
    read.clear();
    await uploads.upload(head);
    expect([read.files, read.blobs]).toEqual([[], []]);
    // One file of one site, of the same size as before: that site alone, and nothing of the commit.
    write(dir, 'sites/s-c/assets/main.js', 'console.log(2)');
    await uploads.upload(head);
    expect(read.sitesOf(read.files)).toEqual(['s-c']);
    expect(read.blobs).toEqual([]);
    expect(calls.slice(11)).toEqual(['PUT draft s-c']);
    // The change committed: of the commit's sites, the one that changed is read, and the draft not at all.
    read.clear();
    const next = commitAll(dir, env, 'Change s-c');
    await uploads.upload(next);
    expect(read.files).toEqual([]);
    expect(read.blobs).toHaveLength(4);
    expect(calls.slice(12)).toEqual(['PUT published s-c']);
    // A commit that changes no site reads none.
    read.clear();
    write(dir, 'widgets/echo/index.html', '<p>a widget changed</p>');
    await uploads.upload(commitAll(dir, env, 'Change a widget'));
    expect([read.files, read.blobs]).toEqual([[], []]);
    expect(calls).toHaveLength(13);
    // A site that comes first by name pushes the fifth out: the new one is read, the fifth only removed.
    read.clear();
    writeSite(dir, 'a-first');
    await uploads.upload(await git.head());
    expect(read.sitesOf(read.files)).toEqual(['a-first']);
    expect(calls.slice(13)).toEqual(['PUT draft a-first', 'DELETE draft s-e']);
    // It goes again: the fifth is back, read again because the hub no longer has it.
    read.clear();
    fs.rmSync(path.join(dir, 'sites/a-first'), { recursive: true });
    await uploads.upload(await git.head());
    expect(read.sitesOf(read.files)).toEqual(['s-e']);
    expect(calls.slice(15)).toEqual(['PUT draft s-e', 'DELETE draft a-first']);
  });

  it('tells a refusal for the hour as a problem, sends nothing more, and tries again once, when the hub says', async () => {
    const { dir, env, git } = repo();
    writeSite(dir, 'budget');
    writeSite(dir, 'other');
    const head = commitAll(dir, env, 'Two sites');
    const { hub, calls, state } = fakeHub({ limit: 1, retryAfterMs: 20 * 60_000 });
    let told = 0;
    const retries: number[] = [];
    let now = 1_000_000;
    const log = memoryLogger();
    const uploads = new SiteUploads({ hub, git, log, onProblems: () => told++, onRetry: (ms) => retries.push(ms), now: () => now });
    // The second upload is refused: no error for the runner's loop, nothing more sent this round.
    await uploads.upload(head);
    expect(calls).toEqual(['GET', 'PUT draft budget', 'PUT draft other']);
    expect(uploads.problems()).toEqual([{ level: 'warning', file: 'sites', message: expect.stringMatching(/^Not uploaded yet: the hub takes an account's sites at most 30 times an hour.*in about 20 minutes/) }]);
    expect(told).toBe(1);
    expect(retries).toEqual([20 * 60_000]);
    expect(log.has('upload.sites-limited')).toBe(true);
    // Asked again before then (another change, a connect): nothing read, nothing sent, no second timer.
    write(dir, 'sites/budget/index.html', '<p>changed meanwhile</p>');
    const read = countReads(git);
    now += 60_000;
    await uploads.upload(head);
    uploads.forget();
    await uploads.upload(head);
    expect(calls).toHaveLength(3);
    expect([read.files, read.blobs]).toEqual([[], []]);
    expect(retries).toHaveLength(1);
    // At its time, what is still to go goes, as it is now.
    now += 19 * 60_000;
    state.limit = Infinity;
    await uploads.upload(head);
    expect(calls.slice(3)).toEqual(['GET', 'PUT draft budget', 'PUT draft other', 'PUT published budget', 'PUT published other']);
    expect(uploads.problems()).toEqual([]);
    expect(told).toBe(2);
  });
});

describe('the watch of sites/', () => {
  it('notices a file that a build writes, once it is done', async () => {
    const { dir } = repo();
    let changes = 0;
    const watcher = new SitesWatcher(dir, () => changes++);
    watcher.start(200);
    try {
      writeSite(dir, 'budget');
      await until(() => changes > 0, 5000, 'a change of sites/');
      const seen = changes;
      write(dir, 'sites/budget/assets/deep/more.js', 'x');
      await until(() => changes > seen, 5000, 'a change deeper down');
    } finally {
      watcher.stop();
    }
  });
});

describe('bin/board and sites', () => {
  function workspace() {
    const dir = tmpDir('board-');
    fs.cpSync(TEMPLATE_DIR, dir, { recursive: true });
    return dir;
  }
  const offline = (dir: string, args: string[]) => runBoard(dir, args, { BOARD_HUB_URL: 'http://127.0.0.1:9' });

  it('makes a site\'s tile and a first page, and check finds nothing wrong with them', async () => {
    const dir = workspace();
    const made = await offline(dir, ['new', 'budget', '--site', 'simulator']);
    expect(made.status, made.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'widgets/budget/widget.json'), 'utf8'))).toMatchObject({ kind: 'site', site: 'simulator', size: { w: 12, h: 8 } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'sites/simulator/site.json'), 'utf8'))).toMatchObject({ version: 1, title: 'Budget', entry: 'index.html' });
    expect(fs.existsSync(path.join(dir, 'widgets/budget/index.html'))).toBe(false);
    const checked = await offline(dir, ['check']);
    expect(checked.stdout).not.toMatch(/sites\/simulator|widgets\/budget/);
    expect((await offline(dir, ['widgets'])).stdout).toContain('site sites/simulator/');
  });

  it('checks a site as the hub will, and names what keeps it out', async () => {
    const dir = workspace();
    await offline(dir, ['new', 'budget', '--site', 'simulator']);
    const check = async () => (await offline(dir, ['check'])).stdout;
    write(dir, 'sites/simulator/tool.exe', 'MZ');
    expect(await check()).toMatch(/error +sites\/simulator\/tool\.exe +a site has only .*; the site is not uploaded/);
    fs.rmSync(path.join(dir, 'sites/simulator/tool.exe'));
    write(dir, 'sites/simulator/.env.json', '{}');
    expect(await check()).toMatch(/sites\/simulator\/\.env\.json +its name, or a folder on its way, starts with a dot/);
    fs.rmSync(path.join(dir, 'sites/simulator/.env.json'));
    fs.symlinkSync('/etc/hostname', path.join(dir, 'sites/simulator/host.txt'));
    expect(await check()).toMatch(/sites\/simulator\/host\.txt +it is a symbolic link/);
    // unlink, not rm: where the link's target does not exist, Node 25's rmSync leaves the link.
    fs.unlinkSync(path.join(dir, 'sites/simulator/host.txt'));
    fs.writeFileSync(path.join(dir, 'sites/simulator/big.js'), Buffer.alloc(SITE_FILE_MAX_BYTES + 1));
    expect(await check()).toMatch(/sites\/simulator\/big\.js +larger than 1 MB/);
    fs.rmSync(path.join(dir, 'sites/simulator/big.js'));
    write(dir, 'sites/simulator/site.json', JSON.stringify({ title: 'Simulator', entry: 'start.html' }));
    expect(await check()).toMatch(/sites\/simulator\/site\.json +it names "start\.html" as the entry/);
    write(dir, 'sites/simulator/site.json', JSON.stringify({ title: 'Simulator' }));
    // A page that loads its files from the root of the address works nowhere but at a root.
    write(dir, 'sites/simulator/index.html', '<!doctype html><script type="module" src="/assets/index.js"></script>');
    expect(await check()).toMatch(/warning +sites\/simulator\/index\.html +it loads a file by a path that starts with "\/"/);
    write(dir, 'widgets/budget/widget.json', JSON.stringify({ version: 1, title: 'Budget', kind: 'site', site: 'elsewhere' }));
    expect(await check()).toMatch(/widgets\/budget\/widget\.json +there is no sites\/elsewhere\//);
  });
});

describe('a site a source publishes, taken into the repository as one commit', () => {
  const files = () => [
    { path: 'index.html', bytes: Buffer.from('<!doctype html><p>published</p>') },
    { path: 'assets/deep/font.woff2', bytes: Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 255]) },
  ];
  const publish = (overrides: Partial<Parameters<typeof publishSite>[1]> = {}) => ({
    name: 'budget',
    manifestText: MANIFEST,
    files: files(),
    message: 'Publish sites/budget/ from budget-repo (9f2c1e7)',
    mayReplace: () => true,
    ...overrides,
  });

  it('writes the folder whole, as git objects and into the working folder, in one commit, and replaces it whole', async () => {
    const { dir, env, git } = repo();
    const before = commitAll(dir, env, 'Initial board');
    const result = await publishSite(git, publish({ mayReplace: (existing) => existing === null }));
    expect(result).toMatchObject({ ok: true });
    expect(await git.head()).not.toBe(before);
    expect(gitLog(dir, env)).toEqual(['Publish sites/budget/ from budget-repo (9f2c1e7)', 'Initial board']);
    expect(fs.readFileSync(path.join(dir, 'sites/budget/assets/deep/font.woff2'))).toEqual(Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 255]));
    expect(fs.readFileSync(path.join(dir, 'sites/budget/site.json'), 'utf8')).toBe(MANIFEST);
    // The next publish replaces it whole: a file it no longer has is gone.
    let seen: string | null = 'unset';
    const again = await publishSite(git, publish({ files: [{ path: 'index.html', bytes: Buffer.from('<p>two</p>') }], mayReplace: (existing) => ((seen = existing), true) }));
    expect(again).toMatchObject({ ok: true });
    expect(seen).toBe(MANIFEST);
    expect(fs.existsSync(path.join(dir, 'sites/budget/assets'))).toBe(false);
    expect((await commitSites(git, (await git.head())!)).sites.get('budget')).toMatchObject({ files: [{ path: 'index.html' }] });
  });

  it('refuses what keeps a site out, a folder that is not the source\'s, a sixth site, and a folder changed meanwhile, and moves nothing then', async () => {
    const { dir, env, git } = repo();
    for (const name of ['a', 'b', 'c', 'd', 'e']) writeSite(dir, `s-${name}`);
    commitAll(dir, env, 'Five sites');
    const head = await git.head();
    expect(await publishSite(git, publish({ files: [...files(), { path: '.env.json', bytes: Buffer.from('{}') }] }))).toMatchObject({ ok: false, code: 'invalid_site' });
    expect(await publishSite(git, publish({ files: [...files(), { path: 'tool.exe', bytes: Buffer.from('MZ') }] }))).toMatchObject({ ok: false, code: 'invalid_site' });
    expect(await publishSite(git, publish({ manifestText: '{"version":1}' }))).toMatchObject({ ok: false, code: 'invalid_site' });
    expect(await publishSite(git, publish())).toMatchObject({ ok: false, code: 'too_many_sites' });
    expect(await publishSite(git, publish({ name: 's-a', mayReplace: () => false }))).toMatchObject({ ok: false, code: 'not_yours' });
    write(dir, 'sites/s-a/index.html', '<p>the builder is at work here</p>');
    // A change in the folder is found before the trees are read, and named.
    expect(await publishSite(git, publish({ name: 's-a' }))).toMatchObject({ ok: false, code: 'workspace_changes' });
    expect(await git.head()).toBe(head);
    expect(fs.readFileSync(path.join(dir, 'sites/s-a/index.html'), 'utf8')).toBe('<p>the builder is at work here</p>');
  });

  it('refuses a name that would be a file and a folder at once, and never commits a tree git counts as corrupt', async () => {
    const { dir, env, git } = repo();
    const head = commitAll(dir, env, 'Initial board');
    const page = (p: string) => ({ path: p, bytes: Buffer.from(`<p>${p}</p>`) });
    for (const extra of [[page('a.html'), page('a.html/b.html')], [page('site.json/x.html')], [page('assets/deep/font.woff2/x.html')]]) {
      const result = await publishSite(git, publish({ files: [...files(), ...extra] }));
      expect(result, extra.map((f) => f.path).join(' ')).toMatchObject({ ok: false, code: 'invalid_site' });
    }
    // Twice the same path, which the checks before leave to the hub, still makes no tree with a name twice.
    expect(await publishSite(git, publish({ files: [...files(), page('index.html')] }))).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/"index\.html" is there twice/) });
    expect(await git.head()).toBe(head);
    expect(fs.existsSync(path.join(dir, 'sites/budget'))).toBe(false);
    gitIn(dir, env, 'fsck', '--no-dangling', '--strict');
  });
});
