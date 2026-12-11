// A gallery's projects of packages, in projects/<name>/ beside the tiles that name them: the check
// (the lock as a workspace's, the main package in it, the hosts public names, the texts as an idea's,
// the sizes, nothing unused, a tile with a missing or failing project failing with it), index.json
// with every project file and its hash, and the copy's renewal with projects/.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { checkFolder, pull, writeIndex } from '../shared.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-projects-'));
  made.push(dir);
  return dir;
};

const H = (c) => c.repeat(64);
const LOCK = `example-sync==1.2.0 --hash=sha256:${H('a')} --hash=sha256:${H('b')}\nrequests==2.32.3 --hash=sha256:${H('c')}\n`;
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}</style></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = String(d && d.runs); });</script></body></html>\n';
const MANIFEST = {
  version: 1,
  title: 'Sync',
  description: 'Runs from the service',
  size: { w: 4, h: 3 },
  dataVersion: 1,
  project: 'example_sync',
  refresh: { command: './refresh.py', every: '1h' },
  jobs: { import: { command: './job.py import', title: 'Import everything' } },
  setup: [{ id: 'import', title: 'Import your runs', does: 'job:import' }],
};
const CARD = { version: 1, size: { w: 4, h: 3 }, tags: ['sync'], licence: 'Apache-2.0', en: { title: 'Sync', description: 'Runs from a service.' }, de: { title: 'Abgleich', description: 'Läufe von einem Dienst.' } };
const PROJECT = { version: 1, package: 'example-sync', hosts: ['api.example.org', '*.cdn.example.org'], purpose: { en: 'Fetches your runs from the service.', de: 'Holt deine Läufe vom Dienst.' } };

function tile(manifest = MANIFEST) {
  return {
    'idea.json': `${JSON.stringify(CARD, null, 2)}\n`,
    'index.html': PAGE,
    'widget.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'example.json': '{ "runs": 3 }\n',
    'refresh.py': '#!/usr/bin/env python3\nprint("{}")\n',
    'job.py': '#!/usr/bin/env python3\nimport sys\nprint(sys.argv[1:])\n',
  };
}
const project = (card = PROJECT, lock = LOCK) => ({ 'project.json': typeof card === 'string' ? card : `${JSON.stringify(card, null, 2)}\n`, 'lock.txt': lock });

/** A checkout of a gallery: its tiles and projects, each a map of file to text. */
function gallery({ tiles = { 'example-sync': tile() }, projects = { example_sync: project() } } = {}) {
  const dir = temp();
  for (const [kind, folders] of [['tiles', tiles], ['projects', projects]]) {
    for (const [name, files] of Object.entries(folders)) {
      fs.mkdirSync(path.join(dir, kind, name), { recursive: true });
      for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, kind, name, file), text);
    }
  }
  return dir;
}
const faults = (dir) => checkFolder(dir, 'checkout').faults;
const has = (list, pattern) => assert.ok(list.some((f) => pattern.test(f)), `expected a fault like ${pattern}, got:\n${list.join('\n')}`);

describe('a gallery with a project of packages', () => {
  it('passes with a tile that names it and runs its jobs, scripts and set-up steps; index.json names both project files with their hashes', () => {
    const dir = gallery();
    const result = checkFolder(dir, 'checkout');
    assert.deepEqual(result.faults, []);
    const out = temp();
    fs.rmSync(out, { recursive: true });
    const written = writeIndex(dir, out);
    assert.equal(written.written, true);
    const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
    const sha = (text) => createHash('sha256').update(text).digest('hex');
    assert.deepEqual(index.projects, [
      {
        name: 'example_sync',
        version: 1,
        files: [
          { path: 'projects/example_sync/project.json', sha256: sha(project()['project.json']), size: Buffer.byteLength(project()['project.json']) },
          { path: 'projects/example_sync/lock.txt', sha256: sha(LOCK), size: Buffer.byteLength(LOCK) },
        ],
      },
    ]);
    assert.deepEqual(index.ideas[0].files.map((f) => f.path), ['tiles/example-sync/idea.json', 'tiles/example-sync/index.html', 'tiles/example-sync/widget.json', 'tiles/example-sync/example.json', 'tiles/example-sync/job.py', 'tiles/example-sync/refresh.py']);
    // The served folder has projects/ beside tiles/, and is itself a published gallery that passes.
    assert.equal(fs.readFileSync(path.join(out, 'projects/example_sync/lock.txt'), 'utf8'), LOCK);
    assert.deepEqual(checkFolder(out, 'published').faults, []);
  });

  it('refuses a lock that is not a workspace\'s: an unpinned line, a line without a hash, a line that is no wheel pin, and a main package not in it', () => {
    has(faults(gallery({ projects: { example_sync: project(PROJECT, `example-sync>=1.2 --hash=sha256:${H('a')}\n`) } })), /projects\/example_sync\/lock\.txt: lock\.txt is not a lock as a workspace takes it: line 1/);
    has(faults(gallery({ projects: { example_sync: project(PROJECT, 'example-sync==1.2.0\n') } })), /lock\.txt is not a lock as a workspace takes it: line 1 of the lock is not name==version/);
    has(faults(gallery({ projects: { example_sync: project(PROJECT, `-e git+https://example.org/x.git#egg=example-sync\n${LOCK}`) } })), /lock\.txt is not a lock/);
    has(faults(gallery({ projects: { example_sync: project(PROJECT, `--index-url https://example.org/simple\n${LOCK}`) } })), /lock\.txt is not a lock/);
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, package: 'other-sync' }) } })), /"package" is other-sync, which is not a line of lock\.txt/);
    // A tile whose project fails fails with it.
    has(faults(gallery({ projects: { example_sync: project(PROJECT, 'example-sync==1.2.0\n') } })), /tiles\/example-sync\/widget\.json: widget\.json names the project example_sync of the gallery, which does not pass its check/);
  });

  it('refuses a host that is an address or a name of a private network, too many hosts, and a host twice', () => {
    for (const host of ['192.0.2.1', '[2001:db8::1]', 'printer.local', 'api.internal', 'nas.home.arpa', 'localhost', 'box.lan', 'service.test']) {
      const list = faults(gallery({ projects: { example_sync: project({ ...PROJECT, hosts: [host] }) } }));
      has(list, /projects\/example_sync\/project\.json: project\.json is not accepted as it is: "hosts": /);
    }
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, hosts: Array.from({ length: 21 }, (_, i) => `h${i}.example.org`) }) } })), /"hosts" must be a list of at most 20/);
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, hosts: ['api.example.org', 'api.example.org'] }) } })), /"hosts" names a host twice/);
  });

  it('judges the purpose as an idea\'s texts: its length, a hidden character, an address and a key', () => {
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, purpose: { en: 'x'.repeat(301) } }) } })), /"purpose"\.en must be 1 to 300 characters/);
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, purpose: { en: 'Fetches runs ‮ backwards' } }) } })), /"purpose"\.en has a control character/);
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, purpose: { en: 'Write to anna.miller@example.org' } }) } })), /projects\/example_sync\/project\.json:\d+: .*email/i);
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, purpose: { en: `Uses ghp_${'A1b2C3d4'.repeat(5)}` } }) } })), /projects\/example_sync\/project\.json:\d+: .*key/i);
    has(faults(gallery({ projects: { example_sync: project({ ...PROJECT, extra: 1 }) } })), /it has a field "extra", which project\.json does not have/);
    has(faults(gallery({ projects: { example_sync: project('{ "version": 1, ') } })), /project\.json is not valid JSON/);
  });

  it('refuses a tile that names a project the gallery does not have, a project no tile names, and anything else in a project\'s folder', () => {
    has(faults(gallery({ projects: {} })), /tiles\/example-sync\/widget\.json: widget\.json names the project example_sync, which the gallery does not have in projects\/example_sync\//);
    has(faults(gallery({ projects: { example_sync: project(), unused_sync: project() } })), /^projects\/unused_sync: no tile names this project/);
    has(faults(gallery({ projects: { example_sync: { ...project(), 'setup.py': 'print(1)\n' } } })), /projects\/example_sync\/setup\.py: A project's folder holds exactly project\.json and lock\.txt/);
    has(faults(gallery({ projects: { example_sync: { 'project.json': project()['project.json'] } } })), /projects\/example_sync\/lock\.txt: A project's folder holds exactly/);
    has(faults(gallery({ projects: { 'Example-Sync': project() } })), /projects\/Example-Sync: Example-Sync is not a project's name/);
    // Jobs without a project are still refused.
    const { project: _p, ...withoutProject } = MANIFEST;
    has(faults(gallery({ tiles: { 'example-sync': tile(withoutProject) }, projects: {} })), /tiles\/example-sync\/widget\.json: .*jobs/i);
  });

  it('refuses a lock larger than a workspace takes, a project.json over 8 KB, and a lock of more than 300 lines', () => {
    const many = Array.from({ length: 301 }, (_, i) => `p${i}==1.0 --hash=sha256:${H('d')}`).join('\n');
    has(faults(gallery({ projects: { example_sync: project(PROJECT, `${LOCK}${many}\n`) } })), /lock\.txt is not a lock as a workspace takes it: the lock names more than 300 packages/);
    const big = Array.from({ length: 1400 }, (_, i) => `p${i}==1.0 --hash=sha256:${H('d')} --hash=sha256:${H('e')}`).join('\n');
    has(faults(gallery({ projects: { example_sync: project(PROJECT, `${LOCK}${big}\n`) } })), /projects\/example_sync\/lock\.txt: This file is larger than 192 KB, the most a project's lock\.txt may be/);
    has(faults(gallery({ projects: { example_sync: project(`${JSON.stringify(PROJECT)}${' '.repeat(9000)}`) } })), /projects\/example_sync\/project\.json: This file is larger than 8 KB, the most a project's project\.json may be/);
  });
});

describe('pnpm gallery:pull with projects', () => {
  it('renews the copy with projects/ beside tiles/, and a pulled copy passes the check', () => {
    const checkout = gallery();
    fs.writeFileSync(path.join(checkout, 'README.md'), '# A gallery\n');
    const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'gallery');
    const into = temp();
    fs.writeFileSync(path.join(into, 'source.json'), '{ "repository": "", "commit": "" }\n');
    fs.mkdirSync(path.join(into, 'projects', 'old_sync'), { recursive: true });
    const result = pull(checkout, { into });
    assert.deepEqual(result.faults, []);
    assert.equal(fs.existsSync(path.join(into, 'projects', 'old_sync')), false);
    assert.equal(fs.readFileSync(path.join(into, 'projects/example_sync/lock.txt'), 'utf8'), LOCK);
    assert.deepEqual(checkFolder(into, 'copy').faults, []);
  });
});
