// tools/deploy/deploy with stand-ins: a fake docker (fixtures/fake-docker.cjs), a local git
// repository as the remote, and a small HTTP server as GitHub's API and the hub's health address
// (fixtures/fake-github.cjs). What the deployer decides is tested here: that it takes only the
// branch's head from git and only once the workflow's deployment job for it started, the order of a
// deployment, what it refuses, waiting while somebody is busy and giving up, going back by itself and
// by hand, not going back across a migration, the lock, a run that was killed, what it prints, and
// that it leaves none of its builds' images behind but the newest one's cache.
// It needs Linux (bash 4 or later, flock, pkill).
//
//   node --test tools/deploy/test/
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEPLOY = path.join(HERE, '..', 'deploy');
const FIXTURES = path.join(HERE, 'fixtures');
const GIT_BIN = path.dirname(spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim());
const REPO = 'tilee-owner/tilee';
const TOKEN = `bw_${'A'.repeat(43)}`;

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const write = (file, text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
};
const read = (file) => fs.readFileSync(file, 'utf8');
const lines = (file) => (fs.existsSync(file) ? read(file).split('\n').filter(Boolean) : []);

// The product's scripts, as stand-ins: each notes that it ran and from which tree.
const STUB = (word) => `#!/usr/bin/env bash\necho "${word} $* from $(cat "$(dirname "$0")/../version.txt")" >> "$HOME/ran.log"\n`;
const TREE = (version, image) => ({
  'version.txt': `${version}\n`,
  'image.json': JSON.stringify(image),
  'compose.yaml': 'name: board\n',
  'docker/hub.Dockerfile': `FROM scratch\n# ${version}\n`,
  'docker/workspace.Dockerfile': `FROM scratch\n# ${version}\n`,
  'docker/provisioner.Dockerfile': `FROM scratch\n# ${version}\n`,
  'docker/embed.Dockerfile': `FROM scratch\n# ${version}\n`,
  'docker/speech.Dockerfile': `FROM scratch\n# ${version}\n`,
  'scripts/up': `${STUB('up')}if [ -f "$HOME/say-on-up" ]; then cat "$HOME/say-on-up"; fi\nif [ -f "$HOME/kill-on-up" ]; then pkill -KILL -f -- "$(cat "$HOME/kill-on-up")"; sleep 1; exit 1; fi\ndocker compose up --detach --wait\n`,
  'scripts/backup': `${STUB('backup')}n=$(( $(cat "$HOME/backups-made" 2>/dev/null || echo 0) + 1 ))\necho "$n" > "$HOME/backups-made"\nmkdir -p "$1/2026-12-03T0000$(printf %02d "$n")Z"\n`,
  'scripts/update-workspaces': `${STUB('update-workspaces')}if [ -f "$HOME/kill-on-update" ]; then pkill -KILL -f -- "$(cat "$HOME/kill-on-update")"; sleep 1; exit 1; fi\nexit "$(cat "$HOME/update-exit" 2>/dev/null || echo 0)"\n`,
});

/** The words of a list in a script, whose line begins with `before`. */
const listed = (file, before) => {
  const line = lines(file).find((each) => each.startsWith(before));
  assert.ok(line, `${file} has no line that begins with ${before}`);
  return line.slice(before.length).match(/[\w.-]+/g);
};

/** A machine with an installation, a repository in GitHub's place, GitHub's API and the stand-ins. */
function world(opts = {}) {
  const stage = opts.stage ?? 'dev';
  const branch = stage === 'prod' ? 'main' : 'dev';
  const jobName = stage === 'prod' ? 'Deploy to prod' : 'Deploy to dev';
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-test-')));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  const install = path.join(home, 'tilee');
  const state = path.join(home, 'state');
  const backups = path.join(home, 'backups');
  fs.mkdirSync(install, { recursive: true });
  fs.mkdirSync(bin);
  for (const name of ['fake-docker.cjs', 'fake-github.cjs']) fs.copyFileSync(path.join(FIXTURES, name), path.join(bin, name));
  write(path.join(bin, 'docker'), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(bin, 'fake-docker.cjs'))});\n`, 0o755);
  if (opts.role !== null) write(path.join(dir, 'board-role'), `${opts.role ?? (stage === 'prod' ? 'server' : 'stage')}\n`);
  write(path.join(home, 'other', 'keep.txt'), 'not the deployer\'s\n');

  // The repository in GitHub's place: a commit per version on the stage's branch.
  const repo = path.join(dir, 'public');
  fs.mkdirSync(repo);
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', branch);
  git('config', 'user.email', 'deploy-test@example.org');
  git('config', 'user.name', 'Deploy test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  const commits = {};
  /** A new head of the branch: version's tree, what its images do, files added and removed. */
  const commit = (version, { image = {}, extra = {}, remove = [], on = branch } = {}) => {
    if (on !== branch) git('checkout', '-q', '-B', on);
    for (const [name, text] of Object.entries({ ...TREE(version, { schema: 20, lowest: 10, stateVersion: 5, ...image }), ...extra })) write(path.join(repo, name), text, name.startsWith('scripts/') ? 0o755 : 0o644);
    for (const name of remove) fs.rmSync(path.join(repo, name), { force: true });
    git('add', '-A', '-f');
    git('commit', '-q', '-m', version);
    commits[version] = git('rev-parse', 'HEAD');
    if (on !== branch) git('checkout', '-q', branch);
    return commits[version];
  };
  commit('a', { extra: { 'old-file.txt': 'only in a\n' } });

  // What runs: the tree of a, put there by hand, with the installation's own .env; images built by hand.
  spawnSync('sh', ['-c', `git -C "${repo}" archive ${commits.a} | tar -x -C "${install}"`]);
  write(path.join(install, '.env'), opts.env ?? 'COMPOSE_FILE=compose.yaml\nPROVISIONER_SOCKET=/run/board-provision/hub.sock\n', 0o600);
  const docker = {
    images: { 'sha256:local-hub-a': { schema: 20, lowest: 10 }, 'sha256:local-ws-a': {}, 'sha256:local-prov-a': { stateVersion: 5 } },
    tags: { 'board-hub:latest': 'sha256:local-hub-a', 'board-workspace:latest': 'sha256:local-ws-a', 'board-provisioner:latest': 'sha256:local-prov-a' },
    containers: { 'board-hub': { image: 'sha256:local-hub-a', health: 'healthy' }, 'board-provisioner': { image: 'sha256:local-prov-a', health: 'none' } },
    volumes: ['board-hub-data', 'board-provisioner-state'],
    db: 20,
    provState: 5,
    busy: '',
    busyCode: 0,
    dockerRoot: home,
  };
  write(path.join(bin, 'docker-state.json'), JSON.stringify(docker, null, 1));

  // GitHub's API.
  const github = { runs: [], jobs: {} };
  const saveGithub = () => write(path.join(bin, 'github.json'), JSON.stringify(github, null, 1));
  saveGithub();
  const server = spawn(process.execPath, [path.join(bin, 'fake-github.cjs'), bin], { stdio: 'ignore' });
  cleanups.push(() => {
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // Its port, once written whole: the file may be there before its number is.
  const port = () => (fs.existsSync(path.join(bin, 'port')) ? read(path.join(bin, 'port')).trim() : '');
  for (let i = 0; !/^\d+$/.test(port()) && i < 2000; i++) sleep(10);
  const api = `http://127.0.0.1:${port()}`;

  let runId = 100;
  /** A run of the workflow for a push of <version>, and its deployment job (started unless told). */
  function request(version, { run = {}, job = {} } = {}) {
    const id = ++runId;
    const sha = commits[version];
    github.runs.unshift({
      id,
      path: '.github/workflows/test.yml',
      event: 'push',
      head_branch: branch,
      head_sha: sha,
      status: 'in_progress',
      updated_at: `2026-12-11T10:00:${String(id % 60).padStart(2, '0')}Z`,
      repository: { full_name: REPO },
      head_repository: { full_name: REPO },
      ...run,
    });
    github.jobs[id] = [
      { name: 'Hub suite', run_id: id, head_sha: sha, status: 'completed', conclusion: 'success', steps: [{ name: 'Set up job', started_at: '2026-12-11T10:00:00Z' }] },
      { name: jobName, run_id: id, head_sha: sha, status: 'in_progress', conclusion: null, steps: [{ name: 'Set up job', started_at: '2026-12-11T10:30:00Z' }], ...job },
    ];
    saveGithub();
    return id;
  }

  const config = path.join(home, `${stage}.env`);
  const settings = {
    DEPLOY_STAGE: stage,
    DEPLOY_REPOSITORY: REPO,
    DEPLOY_GIT_URL: `file://${repo}`,
    DEPLOY_API_URL: api,
    DEPLOY_INSTALL_DIR: install,
    DEPLOY_STATE_DIR: state,
    DEPLOY_BACKUP_DIR: backups,
    DEPLOY_ROLE: stage === 'prod' ? 'server' : 'stage',
    DEPLOY_ROLE_FILE: path.join(dir, 'board-role'),
    DEPLOY_HEALTH_SECONDS: '2',
    DEPLOY_BUSY_GIVE_UP_MINUTES: '30',
    DEPLOY_MIN_FREE_GB: '0',
    ...opts.settings,
  };
  const writeSettings = (text) => write(config, text, 0o600);
  writeSettings(Object.entries(settings).map(([k, v]) => `${k}=${String(v).replace('{api}', api)}\n`).join(''));
  const PATH = `${bin}:${GIT_BIN}:/usr/bin:/bin`;

  function deploy(args, env = {}) {
    const r = spawnSync('/bin/bash', [DEPLOY, '--config', config, ...args], {
      encoding: 'utf8',
      env: { PATH, HOME: home, LANG: 'C', DEPLOY_POLL_SECONDS: '0', ...env },
      cwd: home,
      timeout: 120_000,
    });
    return { code: r.status, signal: r.signal, out: `${r.stdout}${r.stderr}` };
  }
  const dockerState = () => JSON.parse(read(path.join(bin, 'docker-state.json')));
  return {
    dir, home, install, state, backups, repo, config, commits, commit, request, github, saveGithub, deploy, writeSettings, PATH, api,
    docker: dockerState,
    setDocker(change) {
      const s = dockerState();
      change(s);
      write(path.join(bin, 'docker-state.json'), JSON.stringify(s, null, 1));
    },
    dockerCalls: () => lines(path.join(bin, 'docker-calls.jsonl')).map((l) => JSON.parse(l)),
    apiCalls: () => lines(path.join(bin, 'api-calls.jsonl')).map((l) => JSON.parse(l)).filter((c) => c.path !== '/health'),
    ran: () => lines(path.join(home, 'ran.log')),
    log: () => (fs.existsSync(path.join(state, 'log')) ? read(path.join(state, 'log')) : ''),
    stateOf: (name) => (fs.existsSync(path.join(state, name)) ? read(path.join(state, name)).trim() : ''),
    version: () => read(path.join(install, 'version.txt')).trim(),
    adopt() {
      const r = deploy(['adopt', commits.a]);
      assert.equal(r.code, 0, r.out);
    },
  };
}

/** Calls that change something on the machine: everything but reads. */
const changing = (c) => c.args[0] !== 'info' && !(['image', 'container', 'volume'].includes(c.args[0]) && c.args[1] === 'inspect') && !(c.args[0] === 'exec' && c.args.includes('busy')) && c.args[0] !== 'run';
/** Nothing changed on the machine: no docker call that changes something, no script ran, the tree is a's. */
const unchanged = (w) => {
  assert.deepEqual(w.dockerCalls().filter(changing), []);
  assert.deepEqual(w.ran(), []);
  assert.equal(w.version(), 'a');
};

describe('a deployment', () => {
  it('deploys the head once its deployment job started: tree, images, backup, previous, up, health, workspaces, in that order', () => {
    const w = world();
    w.adopt();
    const b = w.commit('b', { image: { schema: 21 }, remove: ['old-file.txt'] });
    w.request('b');
    const r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);

    // The scripts: the backup of the tree that ran, then up and the workspaces from the new tree.
    assert.deepEqual(w.ran(), [`backup ${w.backups} from a`, 'up --no-build from b', 'update-workspaces  from b']);
    // The tree is b's: its files, a's file that b removed is gone, .env and other files are kept.
    assert.equal(w.version(), 'b');
    assert.equal(fs.existsSync(path.join(w.install, 'old-file.txt')), false);
    assert.match(read(path.join(w.install, '.env')), /PROVISIONER_SOCKET/);
    assert.equal(read(path.join(w.home, 'other', 'keep.txt')), 'not the deployer\'s\n');

    // The images: the ones that ran are :previous; b's, built from its tree, are :latest and :<b>.
    const d = w.docker();
    assert.equal(d.tags['board-hub:previous'], 'sha256:local-hub-a');
    assert.equal(d.tags['board-workspace:previous'], 'sha256:local-ws-a');
    assert.equal(d.tags['board-provisioner:previous'], 'sha256:local-prov-a');
    for (const kind of ['hub', 'workspace', 'provisioner']) {
      assert.equal(d.tags[`board-${kind}:latest`], `sha256:built-${kind}-b`);
      assert.equal(d.tags[`board-${kind}:${b}`], `sha256:built-${kind}-b`);
    }
    assert.equal(d.tags['board-embed:latest'], undefined, 'the embedding service is not used here');
    assert.equal(d.tags['board-speech:latest'], undefined, 'the speech service is not used here');
    assert.equal(d.images['sha256:built-hub-b'].revision, b);
    const builds = w.dockerCalls().filter((c) => c.args[0] === 'build');
    assert.deepEqual(builds.map((c) => c.buildkit), ['0', '0', '0'], 'the classic builder');
    const hubBuild = builds.find((c) => c.args.some((a) => a.endsWith('docker/hub.Dockerfile')));
    assert.ok(hubBuild.args.includes(`REVISION=${b}`));
    assert.ok(hubBuild.args.includes(`org.opencontainers.image.revision=${b}`));
    const wsBuild = builds.find((c) => c.args.some((a) => a.endsWith('docker/workspace.Dockerfile')));
    assert.ok(!wsBuild.args.includes('--label'));
    // Built from the deployer's own copy of the tree, not from the folder that runs.
    for (const c of builds) assert.ok(c.args.at(-1).startsWith(path.join(w.state, 'tree.')), c.args.at(-1));
    assert.equal(fs.readdirSync(w.state).filter((f) => f.startsWith('tree.')).length, 0, 'the copy is removed');

    // The order of what changed: the builds, the previous tags, the latest tags, up.
    const order = w.dockerCalls().filter(changing).map((c) => (c.args[0] === 'tag' ? `tag ${c.args[2].replace(b, '<b>')}` : c.args[0] === 'compose' ? 'up' : c.args[0]));
    assert.deepEqual(order, ['build', 'build', 'build', 'tag board-hub:previous', 'tag board-workspace:previous', 'tag board-provisioner:previous', 'tag board-hub:latest', 'tag board-workspace:latest', 'tag board-provisioner:latest', 'up']);
    // Only the product's Docker objects.
    for (const c of w.dockerCalls()) {
      const [cmd, sub] = c.args;
      const named = cmd === 'tag' ? c.args.slice(1) : cmd === 'build' ? [c.args[c.args.indexOf('--tag') + 1]] : cmd === 'exec' ? [c.args[1]] : cmd === 'compose' ? [] : cmd === 'run' ? [c.args[c.args.indexOf('--name') + 1]] : sub === 'rm' || sub === 'inspect' ? [c.args.at(-1)] : [];
      for (const n of named) assert.match(n, /^(board-|sha256:)/, JSON.stringify(c.args));
    }

    // GitHub's API: two calls, without signing in.
    const calls = w.apiCalls();
    assert.equal(calls.length, 2);
    assert.match(calls[0].path, /^\/repos\/tilee-owner\/tilee\/actions\/workflows\/test\.yml\/runs$/);
    assert.match(calls[0].query, new RegExp(`head_sha=${b}&event=push&branch=dev`));
    assert.match(calls[1].path, /\/actions\/runs\/101\/jobs$/);
    assert.ok(calls.every((c) => c.auth === null && c.agent === 'tilee-deploy'));
    assert.match(w.stateOf('deployed'), new RegExp(`^${b} `));
    assert.match(w.log(), /the workflow asked for .*\n.*deploying .*\n[\s\S]*DEPLOYED/);

    // Run again: nothing to do, nothing changes, no call to GitHub.
    const before = w.dockerCalls().filter(changing).length;
    const again = w.deploy(['run']);
    assert.equal(again.code, 0, again.out);
    assert.equal(w.dockerCalls().filter(changing).length, before);
    assert.equal(w.ran().length, 3);
    assert.equal(w.apiCalls().length, 2);
  });

  // The second as .env named them until 0.7.1.
  for (const [embed, speech] of [['compose/embed.yaml', 'compose/speech.yaml'], ['compose.embed.yaml', 'compose.speech.yaml']]) it(`builds the images of search and speech when .env uses ${embed} and ${speech}, and leaves the provisioner alone when .env does not`, () => {
    const w = world({ env: `COMPOSE_FILE=compose.yaml\nPROVISIONER_SOCKET=\nCOMPOSE_FILE="compose.yaml:${embed}:${speech}" # with search and speech\n` });
    w.adopt();
    w.commit('b');
    w.request('b');
    const r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    const d = w.docker();
    assert.equal(d.tags['board-embed:latest'], 'sha256:built-embed-b');
    assert.equal(d.tags['board-speech:latest'], 'sha256:built-speech-b');
    assert.equal(d.images['sha256:built-embed-b'].label, `org.opencontainers.image.revision=${w.commits.b}`);
    assert.equal(d.tags['board-provisioner:latest'], 'sha256:local-prov-a');
  });

  it('names the commit at the health address, and counts a hub there that names another as not healthy', () => {
    const w = world({ settings: { DEPLOY_HEALTH_URL: '{api}/health' } });
    w.adopt();
    w.commit('b');
    w.request('b');
    assert.equal(w.deploy(['run']).code, 0);
    assert.match(w.log(), /DEPLOYED/);
    // c's hub names another commit: c is not taken, and b, which names b, runs again.
    w.commit('c', { image: { revision: 'f'.repeat(40) } });
    w.request('c');
    const r = w.deploy(['run']);
    assert.equal(r.code, 1, r.out);
    assert.match(w.log(), /names revision f{40}/);
    assert.match(w.log(), /went back: .* runs again/);
    assert.equal(w.version(), 'b');
  });

  it('keeps trying the busy workspaces at later runs, and leaves a workspace that stopped the update to a person', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    fs.writeFileSync(path.join(w.home, 'update-exit'), '4\n');
    assert.equal(w.deploy(['run']).code, 0);
    assert.match(w.stateOf('workspaces'), /busy ones left/);
    fs.writeFileSync(path.join(w.home, 'update-exit'), '0\n');
    assert.equal(w.deploy(['run']).code, 0);
    assert.deepEqual(w.ran().slice(-2), ['update-workspaces  from b', 'update-workspaces  from b']);
    assert.equal(w.stateOf('workspaces'), '');

    w.commit('c');
    w.request('c');
    fs.writeFileSync(path.join(w.home, 'update-exit'), '5\n');
    assert.equal(w.deploy(['run']).code, 0);
    assert.match(w.stateOf('workspaces'), /stopped at a workspace/);
    const count = w.ran().length;
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.ran().length, count);
  });

  it('removes the images built two deployments ago, and only their commit tags', () => {
    const w = world();
    w.adopt();
    for (const v of ['b', 'c', 'd']) {
      w.commit(v);
      w.request(v);
      assert.equal(w.deploy(['run']).code, 0);
    }
    const tags = w.docker().tags;
    assert.equal(tags[`board-hub:${w.commits.b}`], undefined);
    assert.equal(tags[`board-hub:${w.commits.c}`], 'sha256:built-hub-c');
    assert.equal(tags['board-hub:previous'], 'sha256:built-hub-c');
    assert.equal(tags['board-hub:latest'], 'sha256:built-hub-d');
  });

  it('leaves none of its builds\' images behind: after deployments, a build that failed and one that went back, only the last two commits\' tags, :latest, :previous and the newest build\'s steps (its cache)', () => {
    const w = world();
    const base = `sha256:4d00acb4bcc4${'0'.repeat(52)}`;
    const others = `sha256:${'e'.repeat(64)}`;
    w.setDocker((s) => {
      s.images[base] = {};
      s.tags['node:24'] = base;
      s.images[others] = {}; // somebody else's untagged image
    });
    w.adopt();
    const kinds = ['hub', 'workspace', 'provisioner'];
    /** The images no tag names, as "<kind> <step input>"; and the board- tags, as "<tag> <version>". */
    const untagged = () => {
      const d = w.docker();
      const named = new Set(Object.values(d.tags));
      return Object.entries(d.images).filter(([id]) => !named.has(id)).map(([id, i]) => (i.step ? `${i.kind} ${i.input}` : id)).sort();
    };
    const tagged = () => {
      const d = w.docker();
      return Object.entries(d.tags).filter(([t]) => t.startsWith('board-')).map(([t, id]) => `${t.replace(/:[0-9a-f]{40}$/, (m) => `:<${Object.keys(w.commits).find((v) => `:${w.commits[v]}` === m)}>`)} ${d.images[id]?.version ?? id}`).sort();
    };
    const expect = (latest, last, previous = last) => {
      assert.deepEqual(tagged(), kinds.flatMap((k) => [`board-${k}:<${latest}> ${latest}`, `board-${k}:<${last}> ${last}`, `board-${k}:latest ${latest}`, `board-${k}:previous ${previous}`]).sort());
      // Untagged: only the steps of the newest build that ended, and what is not the deployer's:
      // somebody else's image and the ones built by hand that ran before the first deployment.
      const byHand = ['sha256:local-hub-a', 'sha256:local-ws-a', 'sha256:local-prov-a'];
      assert.deepEqual(untagged(), [...kinds.flatMap((k) => ['install', `src ${latest}`, `build ${latest}`, 'env', `copy ${latest}`].map((i) => `${k} ${i}`)), others, ...byHand].sort());
    };
    for (const v of ['b', 'c', 'd', 'e']) {
      w.commit(v);
      w.request(v);
      const r = w.deploy(['run']);
      assert.equal(r.code, 0, r.out);
    }
    // Without --no-prune, removing d's or c's images would have taken the steps that every version
    // shares (install, env) with them: e's cache.
    expect('e', 'd');

    // A build that fails part-way: its images go, e's steps stay.
    w.commit('f', { extra: { 'build-fails': 'workspace' } });
    w.request('f');
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /the workspace image did not build/);
    expect('e', 'd');

    // A deployment that went back: its images go too; e runs again, as :latest and :previous.
    w.commit('g', { image: { healthy: false }, remove: ['build-fails'] });
    w.request('g');
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /went back: .* runs again/);
    expect('e', 'd', 'e');

    // It removed only board- tags and, by id and one by one, images its builds made: never the base
    // image of a FROM line, never somebody else's.
    assert.equal(w.docker().tags['node:24'], base);
    for (const c of w.dockerCalls().filter((c) => c.args[0] === 'image' && c.args[1] === 'rm')) {
      const ref = c.args.at(-1);
      assert.ok(/^board-[a-z]+:[0-9a-f]{40}$/.test(ref) || (/^[0-9a-f]{12}$/.test(ref) && c.args.includes('--no-prune')), JSON.stringify(c.args));
      assert.ok(!base.includes(ref) && !others.includes(ref), JSON.stringify(c.args));
    }
  });
});

describe('the head and the request', () => {
  it('deploys nothing without a started deployment job for the head, whatever else GitHub says', () => {
    const cases = [
      ['no run at all', () => {}],
      ['a run of an older commit', (w) => w.request('a')],
      ['a run for another branch', (w) => w.request('b', { run: { head_branch: 'feature' } })],
      ['a run started by hand', (w) => w.request('b', { run: { event: 'workflow_dispatch' } })],
      ['a run of a pull request', (w) => w.request('b', { run: { event: 'pull_request' } })],
      ['a run of another workflow', (w) => w.request('b', { run: { path: '.github/workflows/other.yml' } })],
      ['a run in a fork', (w) => w.request('b', { run: { head_repository: { full_name: 'someone/tilee' } } })],
      ['a run in another repository', (w) => w.request('b', { run: { repository: { full_name: 'someone/tilee' } } })],
      ['a run whose record names another commit', (w) => w.request('b', { run: { head_sha: w.commits.a } })],
      ['the other stage\'s job', (w) => w.request('b', { job: { name: 'Deploy to prod' } })],
      ['the job queued', (w) => w.request('b', { job: { status: 'queued', steps: [] } })],
      ['the job waiting for an approval', (w) => w.request('b', { job: { status: 'waiting', steps: [] } })],
      ['the job skipped (a check failed)', (w) => w.request('b', { run: { status: 'completed' }, job: { status: 'completed', conclusion: 'skipped', steps: [] } })],
      ['the job of another commit in the run', (w) => w.request('b', { job: { head_sha: w.commits.a } })],
    ];
    for (const [name, setUp] of cases) {
      const w = world();
      w.adopt();
      w.commit('b');
      setUp(w);
      const r = w.deploy(['run']);
      assert.equal(r.code, 0, `${name}: ${r.out}`);
      assert.match(w.log(), /is the head of dev, not asked for yet/, name);
      unchanged(w);
      assert.equal(w.stateOf('attempt'), '', name);
      assert.equal(w.stateOf('given-up'), '', name);
    }
  });

  it('takes only the head from git: a request for an older commit or another branch\'s commit changes nothing', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    w.commit('c');
    w.commit('x', { on: 'feature' });
    w.request('x', { run: { head_branch: 'dev' } });
    const r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    assert.match(w.log(), new RegExp(`${w.commits.c} is the head of dev, not asked for yet`));
    unchanged(w);
    w.request('c');
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'c');
    assert.deepEqual(w.dockerCalls().filter((c) => c.args[0] === 'build').map((c) => c.args[c.args.indexOf('--tag') + 1].split(':')[1]), [w.commits.c, w.commits.c, w.commits.c]);
  });

  it('counts a deployment job that ran and ended (its wait timed out) as asked for', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b', { run: { status: 'completed' }, job: { status: 'completed', conclusion: 'failure' } });
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'b');
  });

  it('a run that ended without its job costs one call per timer run until it changes (a re-run)', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    const id = w.request('b', { run: { status: 'completed' }, job: { status: 'completed', conclusion: 'skipped', steps: [] } });
    w.deploy(['run']);
    assert.equal(w.apiCalls().length, 2);
    w.deploy(['run']);
    assert.equal(w.apiCalls().length, 3);
    // Re-run: the run changes, and its job starts.
    Object.assign(w.github.runs[0], { status: 'in_progress', updated_at: '2026-12-11T11:00:00Z' });
    Object.assign(w.github.jobs[id][1], { status: 'in_progress', conclusion: null, steps: [{ name: 'Set up job', started_at: '2026-12-11T11:00:00Z' }] });
    w.saveGithub();
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'b');
  });

  it('a used-up rate limit or no answer from GitHub is "try later", not a failure of the commit', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    w.github.limited = true;
    w.saveGithub();
    let r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    assert.match(w.log(), /rate limit for this address is used up; trying again later/);
    unchanged(w);
    assert.equal(w.stateOf('attempt'), '');

    const settings = read(w.config);
    w.writeSettings(settings.replace(/DEPLOY_API_URL=.*/, 'DEPLOY_API_URL=http://127.0.0.1:9'));
    r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    assert.match(w.log(), /no answer from http:\/\/127\.0\.0\.1:9, trying again later/);
    unchanged(w);
    assert.equal(w.stateOf('attempt'), '');
    assert.equal(w.stateOf('given-up'), '');

    w.writeSettings(settings);
    w.github.limited = false;
    w.saveGithub();
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'b');
  });

  it('asks GitHub once per commit: waiting while busy makes no further calls', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    w.setDocker((s) => {
      s.busy = 'ann: an agent run';
    });
    w.deploy(['run']);
    w.deploy(['run']);
    assert.equal(w.apiCalls().length, 2);
  });

  it('a branch that cannot be read is "try later"', () => {
    const w = world();
    w.adopt();
    w.writeSettings(`${read(w.config)}DEPLOY_BRANCH=nowhere\n`);
    const r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    assert.match(w.log(), /the head of nowhere could not be read: the repository has no branch nowhere/);
    assert.deepEqual(w.apiCalls(), []);
  });
});

describe('what the deployer refuses', () => {
  it('a tree that brings a file the installation keeps for itself', () => {
    const w = world();
    w.adopt();
    w.commit('b', { extra: { '.env': 'ADMINS=someone\n' } });
    w.request('b');
    const r = w.deploy(['run']);
    assert.equal(r.code, 1, r.out);
    assert.match(w.log(), /GAVE UP on .*refused its tree: it has a file \.env/);
    unchanged(w);
    assert.doesNotMatch(read(path.join(w.install, '.env')), /someone/);
  });

  it('files of the folder changed by hand, and a file of the new tree that is in the folder already', () => {
    let w = world();
    w.adopt();
    fs.appendFileSync(path.join(w.install, 'scripts', 'up'), '# changed on the server\n');
    w.commit('b');
    w.request('b');
    let r = w.deploy(['run']);
    assert.equal(r.code, 1, r.out);
    assert.match(w.log(), /differ from the tree put there last: scripts\/up/);
    unchanged(w);
    // It stays stopped for a person; run --force goes on once the file is put back.
    assert.equal(w.deploy(['run']).code, 1);
    spawnSync('git', [`--git-dir=${path.join(w.state, 'repo.git')}`, `--work-tree=${w.install}`, 'checkout', w.commits.a, '--', 'scripts/up']);
    assert.equal(w.deploy(['run', '--force']).code, 0);
    assert.equal(w.version(), 'b');

    w = world();
    w.adopt();
    write(path.join(w.install, 'notes.md'), 'the operator\'s own\n');
    w.commit('b', { extra: { 'notes.md': 'the product\'s\n' } });
    w.request('b');
    r = w.deploy(['run']);
    assert.equal(r.code, 1, r.out);
    assert.match(w.log(), /notes\.md \(not in the tree that runs\)/);
    assert.equal(read(path.join(w.install, 'notes.md')), 'the operator\'s own\n');
  });

  it('a commit whose hub cannot read the database as it is', () => {
    for (const [image, why] of [
      [{ schema: 19 }, /knows the database schema 19, the data is at 20/],
      [{ schema: 30, lowest: 25 }, /reads databases from schema 25 on, the data is at 20/],
    ]) {
      const w = world();
      w.adopt();
      w.commit('b', { image });
      w.request('b');
      const r = w.deploy(['run']);
      assert.equal(r.code, 1, r.out);
      assert.match(w.log(), why);
      assert.deepEqual(w.ran(), []);
      assert.equal(w.version(), 'a');
      assert.equal(w.docker().tags['board-hub:latest'], 'sha256:local-hub-a');
    }
  });

  it('builds that fail: tried again at later runs, then given up', () => {
    const w = world({ settings: { DEPLOY_MAX_FAILURES: '2' } });
    w.adopt();
    w.commit('b', { extra: { 'build-fails': '' } });
    w.request('b');
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /the hub image did not build\); trying again at the next run \(1 of 2\)/);
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /GAVE UP on .*did not build \(2 times\)/);
    assert.equal(w.deploy(['run']).code, 0);
    assert.match(w.log(), /given up on .* before/);
    assert.deepEqual(w.ran(), []);
  });

  it('a machine that is not the stage, settings others can write, a second run at once', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    fs.writeFileSync(path.join(w.dir, 'board-role'), 'test\n');
    let r = w.deploy(['run']);
    assert.equal(r.code, 1);
    assert.match(r.out, /says "test", not stage: this is not the machine for dev/);
    fs.writeFileSync(path.join(w.dir, 'board-role'), 'stage\n');
    fs.chmodSync(w.config, 0o620);
    r = w.deploy(['run']);
    assert.equal(r.code, 1);
    assert.match(r.out, /can be written by others/);
    fs.chmodSync(w.config, 0o600);
    const held = spawnSync('flock', ['-n', path.join(w.state, 'lock'), '/bin/bash', DEPLOY, '--config', w.config, 'run'], { encoding: 'utf8', env: { PATH: w.PATH, HOME: w.home, DEPLOY_POLL_SECONDS: '0' } });
    assert.equal(held.status, 75, held.stdout + held.stderr);
    assert.match(w.log(), /another deployment or a reset runs on this machine now/);
    unchanged(w);
  });

  it('leaves no process of git behind that still holds the lock, or writes into what was removed', () => {
    const w = world();
    // git from 2.47 on tidies up after a fetch in a process of its own, unless it is told not to. This
    // one does so with any git, and takes long enough for a run right after to meet it.
    const git = path.join(GIT_BIN, 'git');
    write(path.join(w.dir, 'bin', 'git'), `#!/usr/bin/env bash
"${git}" "$@"
code=$?
own=()
for word in "$@"; do if [ "$word" = fetch ]; then break; fi; own+=("$word"); done
if [ "\${#own[@]}" -lt "$#" ] && [ "$("${git}" "\${own[@]}" config --bool --default true maintenance.autoDetach)" = true ]; then
  echo started >> "$HOME/tidying"
  sleep 5 >/dev/null 2>&1 </dev/null &
fi
exit "$code"
`, 0o755);
    const free = () => assert.equal(spawnSync('flock', ['-n', path.join(w.state, 'lock'), 'true']).status, 0, 'the lock is still held');
    w.adopt();
    free();
    w.commit('b');
    w.request('b');
    const r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    assert.equal(w.version(), 'b');
    free();
    assert.deepEqual(lines(path.join(w.home, 'tidying')), []);
  });

  it('settings that name Docker objects outside the product, unknown settings, and settings that would run something', () => {
    for (const [line, why] of [
      ['DEPLOY_HUB_CONTAINER=traefik', /"traefik" is not a name of the product's Docker objects/],
      ['DEPLOY_PROVISIONER_VOLUME=someone-else', /not a name of the product's Docker objects/],
      ['DEPLOY_HUB_VOLUME=postgres-data', /not a name of the product's Docker objects/],
      ['DEPLOY_COSIGN=/usr/bin/cosign', /unknown setting DEPLOY_COSIGN/],
      ['export DEPLOY_STAGE=dev', /not NAME=value/],
      ['DEPLOY_STAGE=$(touch PWNED)', /DEPLOY_STAGE must be dev or prod/],
      ['DEPLOY_API_URL=http://example.org', /DEPLOY_API_URL must be https/],
    ]) {
      const w = world();
      w.writeSettings(`${read(w.config)}${line}\n`);
      const r = spawnSync('/bin/bash', [DEPLOY, '--config', w.config, 'status'], { encoding: 'utf8', cwd: w.home, env: { PATH: w.PATH, HOME: w.home } });
      assert.equal(r.status, 1, line);
      assert.match(r.stderr, why, line);
      assert.deepEqual(w.dockerCalls(), [], line);
      assert.equal(fs.existsSync(path.join(w.home, 'PWNED')), false);
    }
  });

  it('a hub container of another Compose project', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    w.setDocker((s) => {
      s.containers['board-hub'].project = 'someone-else';
    });
    const r = w.deploy(['run']);
    assert.equal(r.code, 1);
    assert.match(r.out, /belongs to the Compose project "someone-else", not "board"/);
    unchanged(w);
  });

  it('waits while somebody is busy, then gives up on that commit; --force tries again', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    w.setDocker((s) => {
      s.busy = 'ann: an agent run';
    });
    let r = w.deploy(['run'], { DEPLOY_TEST_NOW: '1000000' });
    assert.equal(r.code, 0, r.out);
    assert.match(w.log(), /busy, so not now .*\n.* {2}ann: an agent run/);
    assert.doesNotMatch(r.out, /ann/, 'who is busy goes to the log alone, not to the terminal or the journal');
    assert.deepEqual(w.ran(), [], 'not even a backup while busy');
    assert.equal(w.dockerCalls().filter((c) => c.args[0] === 'build').length, 0, 'nothing built while busy');
    r = w.deploy(['run'], { DEPLOY_TEST_NOW: String(1000000 + 29 * 60) });
    assert.doesNotMatch(w.log(), /GAVE UP/);
    r = w.deploy(['run'], { DEPLOY_TEST_NOW: String(1000000 + 31 * 60) });
    assert.match(w.log(), /GAVE UP on .*busy for 30 minutes/);
    w.setDocker((s) => {
      s.busy = '';
    });
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'a');
    r = w.deploy(['run', '--force']);
    assert.equal(r.code, 0, r.out);
    assert.equal(w.version(), 'b');
  });

  it('a hub that cannot say whether it is busy counts as busy', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    w.setDocker((s) => {
      s.busyCode = 1;
      s.busy = 'Error: database is locked';
    });
    assert.equal(w.deploy(['run']).code, 0);
    assert.match(w.log(), /the hub could not say/);
    assert.deepEqual(w.ran(), []);
  });
});

describe('what an installation keeps for itself', () => {
  it('is in a copy of the server too, but for what has a copy of its own or is made anew', () => {
    const kept = listed(DEPLOY, 'read -r -a KEEP_FILES <<<"$(setting DEPLOY_KEEP_FILES ');
    const copied = listed(path.join(HERE, '..', '..', '..', 'scripts', 'copies'), 'KEPT=(');
    assert.deepEqual(kept, [...copied, 'models', 'workspace-token', 'copies']);
  });
});

describe('going back', () => {
  it('goes back to the images and the tree before by itself when the hub is not healthy', () => {
    const w = world();
    w.adopt();
    w.commit('b', { image: { healthy: false }, remove: ['old-file.txt'] });
    w.request('b');
    const r = w.deploy(['run']);
    assert.equal(r.code, 1, r.out);
    assert.deepEqual(w.ran(), [`backup ${w.backups} from a`, 'up --no-build from b', 'up --no-build from a']);
    const d = w.docker();
    assert.equal(d.tags['board-hub:latest'], 'sha256:local-hub-a');
    assert.equal(d.tags['board-workspace:latest'], 'sha256:local-ws-a');
    assert.equal(d.tags['board-provisioner:latest'], 'sha256:local-prov-a');
    assert.equal(d.containers['board-hub'].health, 'healthy');
    assert.equal(w.version(), 'a');
    assert.equal(fs.existsSync(path.join(w.install, 'old-file.txt')), true);
    assert.match(w.log(), /went back: .* runs again and the hub is healthy/);
    assert.match(w.log(), /GAVE UP on .*not healthy/);
    assert.match(w.stateOf('deployed'), new RegExp(`^${w.commits.a} `));
    assert.equal(w.ran().some((l) => l.startsWith('update-workspaces')), false, 'the workspaces were never touched');
  });

  it('does not go back across a migration of the hub\'s database: a person restores the backup first', () => {
    const w = world();
    w.adopt();
    w.commit('b', { image: { schema: 22, healthy: false } });
    w.request('b');
    const r = w.deploy(['run']);
    assert.equal(r.code, 1, r.out);
    assert.match(w.log(), /NOT going back .*schema 22, the hub before knows 20: a migration ran; restore the hub's data from .*2026-12-03T000001Z/);
    assert.deepEqual(w.ran().filter((l) => l.startsWith('up')), ['up --no-build from b']);
    assert.equal(w.docker().tags['board-hub:latest'], 'sha256:built-hub-b');
    // The next run stops for a person; by hand it is refused while the data is newer, also with the flag.
    assert.equal(w.deploy(['run']).code, 1);
    assert.equal(w.deploy(['rollback']).code, 2);
    assert.equal(w.deploy(['rollback', '--backup-restored']).code, 2);
    w.setDocker((s) => {
      s.db = 20;
    });
    const back = w.deploy(['rollback', '--backup-restored']);
    assert.equal(back.code, 0, back.out);
    assert.equal(w.version(), 'a');
    assert.equal(w.docker().tags['board-hub:latest'], 'sha256:local-hub-a');
    assert.equal(w.stateOf('stopped'), '');
    assert.equal(w.stateOf('switching'), '');
  });

  it('does not go back by itself across a newer state of the provisioner', () => {
    const w = world();
    w.adopt();
    w.commit('b', { image: { stateVersion: 6, healthy: false } });
    w.request('b');
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /NOT going back .*provisioner's state is at version 6, it was 5/);
    assert.ok(fs.existsSync(path.join(w.state, `provisioner-state-before-${w.commits.b.slice(0, 12)}.json`)), 'the state from before is kept');
    w.setDocker((s) => {
      s.provState = 5;
    });
    const back = w.deploy(['rollback', '--backup-restored']);
    assert.equal(back.code, 0, back.out);
    assert.equal(w.docker().tags['board-provisioner:latest'], 'sha256:local-prov-a');
  });

  it('goes back by hand after a deployment that worked; the commit left is not taken again, a newer head is', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    assert.equal(w.deploy(['run']).code, 0);
    const r = w.deploy(['rollback']);
    assert.equal(r.code, 0, r.out);
    assert.equal(w.version(), 'a');
    assert.equal(w.docker().tags['board-hub:latest'], 'sha256:local-hub-a');
    assert.match(w.stateOf('deployed'), new RegExp(`^${w.commits.a} `));
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'a');
    w.commit('c');
    w.request('c');
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'c');
  });

  it('a run killed while it switched leaves a state the next run reads: it stops for a person, and rollback goes back', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    fs.writeFileSync(path.join(w.home, 'kill-on-up'), `--config ${w.config} run`);
    const killed = w.deploy(['run']);
    assert.equal(killed.signal, 'SIGKILL', killed.out);
    fs.rmSync(path.join(w.home, 'kill-on-up'));
    assert.equal(w.stateOf('switching'), w.commits.b);
    assert.equal(w.docker().tags['board-hub:latest'], 'sha256:built-hub-b');
    const next = w.deploy(['run']);
    assert.equal(next.code, 1, next.out);
    assert.match(w.log(), /was interrupted while it switched/);
    assert.equal(w.docker().tags['board-hub:previous'], 'sha256:local-hub-a', 'the images before are kept as they were');
    const status = w.deploy(['status']);
    assert.match(status.out, /Interrupted while switching to: /);
    const back = w.deploy(['rollback']);
    assert.equal(back.code, 0, back.out);
    assert.equal(w.version(), 'a');
    assert.equal(w.docker().tags['board-hub:latest'], 'sha256:local-hub-a');
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.version(), 'a', 'the commit left is not taken again by the timer');
  });
});

describe('the other commands, and what it prints', () => {
  it('status says what runs and what the branch holds, and asks GitHub nothing', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    const r = w.deploy(['status']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`Runs: ${w.commits.a}`));
    assert.match(r.out, new RegExp(`Head of dev: ${w.commits.b}`));
    assert.deepEqual(w.apiCalls(), []);
  });

  it('adopt names the files that differ from the commit, and run refuses until they do not', () => {
    const w = world();
    fs.appendFileSync(path.join(w.install, 'compose.yaml'), '# by hand\n');
    const r = w.deploy(['adopt', w.commits.a]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /these files differ from that commit[\s\S]*compose\.yaml/);
    w.commit('b');
    w.request('b');
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /differ from the tree put there last: compose\.yaml/);
  });

  it('run before adopt, and adopt of something that is no commit id, are refused', () => {
    const w = world();
    assert.match(w.deploy(['run']).out, /was never adopted/);
    assert.match(w.deploy(['adopt', 'main']).out, /adopt needs the whole id/);
  });

  it('prints no token of the product\'s kinds and nothing unprintable from other programs', () => {
    const w = world();
    w.adopt();
    w.commit('b', { image: { healthy: false } });
    w.request('b');
    const pem = ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', '-----END PRIVATE KEY-----'].join('\n');
    const plain = 'Q'.repeat(43);
    fs.writeFileSync(path.join(w.home, 'say-on-up'), `the token ${TOKEN} and Bearer abcdefghijklmnop \u001b[31mred\u0007\nkey sk-ant-api03-${'x'.repeat(40)} bot 123456789:${'B'.repeat(35)} code ${plain}.\n${pem}\nafter\n`);
    const r = w.deploy(['run']);
    assert.equal(r.code, 1);
    const logs = fs.readdirSync(path.join(w.state, 'logs')).map((f) => read(path.join(w.state, 'logs', f))).join('');
    for (const text of [r.out, w.log(), logs]) {
      assert.ok(!text.includes(TOKEN));
      assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text));
    }
    assert.match(logs, /the token bw_\.\.\. and Bearer \.\.\./);
    assert.match(logs, /key sk-ant-\.\.\. bot <bot>:\.\.\. code \.\.\.\.\n\(a PEM block, not shown\)\nafter/);
    for (const text of [r.out, w.log(), logs]) assert.ok(!text.includes(plain) && !text.includes('MIIEvQ') && !text.includes('x'.repeat(40)));
  });
});

describe('modes, reads that fail, and leftovers', () => {
  it('builds from a tree and puts a tree in place that the images\' and the containers\' own users can read', () => {
    const w = world();
    w.adopt();
    w.commit('b', { extra: { 'docker/hub/new.txt': 'new\n' } });
    w.request('b');
    assert.equal(w.deploy(['run']).code, 0);
    assert.deepEqual(w.docker().contextModes, { root: '755', 'compose.yaml': '644', docker: '755', 'scripts/up': '755' });
    const mode = (f) => (fs.statSync(path.join(w.install, f)).mode & 0o777).toString(8);
    // What the commit changed or brought (an unchanged file keeps the mode it had).
    assert.equal(mode('version.txt'), '644');
    assert.equal(mode('docker/hub'), '755');
    assert.equal(mode('docker/hub/new.txt'), '644');
    // Its own state stays the account's alone.
    assert.equal((fs.statSync(path.join(w.state, 'log')).mode & 0o777).toString(8), '600');
    assert.equal((fs.statSync(w.state).mode & 0o777).toString(8), '700');
  });

  it('a read of the database\'s version or the provisioner\'s state that fails is a failure of the attempt, never a pass', () => {
    for (const what of ['db', 'prov']) {
      const w = world({ settings: { DEPLOY_MAX_FAILURES: '2' } });
      w.adopt();
      w.commit('b', { image: { schema: 21 } });
      w.request('b');
      w.setDocker((s) => {
        s.failRead = what;
      });
      const r = w.deploy(['run']);
      assert.equal(r.code, 1, `${what}: ${r.out}`);
      assert.match(w.log(), /could not be read\); trying again at the next run \(1 of 2\)/, what);
      assert.deepEqual(w.ran(), [], what);
      assert.equal(w.docker().tags['board-hub:latest'], 'sha256:local-hub-a', what);
      assert.equal(w.version(), 'a', what);
      w.setDocker((s) => {
        delete s.failRead;
      });
      assert.equal(w.deploy(['run']).code, 0, what);
      assert.equal(w.version(), 'b', what);
    }
  });

  it('does not go back when the database\'s version cannot be read after the switch; rollback --backup-restored does', () => {
    const w = world();
    w.adopt();
    w.commit('b', { image: { schema: 22, healthy: false } });
    w.request('b');
    w.setDocker((s) => {
      s.failReadAfterUp = 'db';
    });
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /NOT going back .*the version of the hub's database could not be read, so a migration cannot be ruled out/);
    assert.equal(w.docker().tags['board-hub:latest'], 'sha256:built-hub-b');
    assert.equal(w.deploy(['rollback']).code, 2);
    // The person restored the backup; the version still cannot be read.
    w.setDocker((s) => {
      s.db = 20;
      delete s.failReadAfterUp;
    });
    const back = w.deploy(['rollback', '--backup-restored']);
    assert.equal(back.code, 0, back.out);
    assert.equal(w.docker().tags['board-hub:latest'], 'sha256:local-hub-a');
  });

  it('a run killed while the workspaces were updated leaves them to the next run', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    fs.writeFileSync(path.join(w.home, 'kill-on-update'), `--config ${w.config} run`);
    assert.equal(w.deploy(['run']).signal, 'SIGKILL');
    fs.rmSync(path.join(w.home, 'kill-on-update'));
    assert.match(w.stateOf('workspaces'), /pending/);
    assert.equal(w.deploy(['run']).code, 0);
    assert.equal(w.ran().filter((l) => l.startsWith('update-workspaces')).length, 2);
    assert.equal(w.stateOf('workspaces'), '');
  });

  it('keeps the newest backups it made itself and never touches another folder', () => {
    const w = world({ settings: { DEPLOY_KEEP_BACKUPS: '1' } });
    w.adopt();
    const foreign = path.join(w.backups, '2020-01-01T000000Z');
    write(path.join(foreign, 'keep.txt'), 'the operator\'s\n');
    for (const v of ['b', 'c']) {
      w.commit(v);
      w.request(v);
      assert.equal(w.deploy(['run']).code, 0);
    }
    assert.deepEqual(fs.readdirSync(w.backups).sort(), ['2020-01-01T000000Z', '2026-12-03T000002Z']);
    assert.match(w.log(), /removed the backup .*2026-12-03T000001Z/);
  });

  it('too little free room is "try later"', () => {
    const w = world({ settings: { DEPLOY_MIN_FREE_GB: '999999' } });
    w.adopt();
    w.commit('b');
    w.request('b');
    const r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    assert.match(w.log(), /too little room to deploy .* GB free, DEPLOY_MIN_FREE_GB is 999999; trying again/);
    unchanged(w);
    assert.equal(w.stateOf('attempt'), '');
  });

  it('removes the copy of the tree however a run ends, and the images of a build that failed part-way', () => {
    const w = world();
    w.adopt();
    w.commit('b', { extra: { 'build-fails': 'workspace\n' } });
    w.request('b');
    assert.equal(w.deploy(['run']).code, 1);
    assert.equal(w.docker().tags[`board-hub:${w.commits.b}`], undefined, 'the hub image built before the failure is gone');
    assert.deepEqual(fs.readdirSync(w.state).filter((f) => f.startsWith('tree.')), []);
    fs.mkdirSync(path.join(w.state, 'tree.left'));
    w.deploy(['run']);
    assert.deepEqual(fs.readdirSync(w.state).filter((f) => f.startsWith('tree.')), []);
  });

  it('a link or a file where the new tree has a folder, and state or backups inside the installation folder', () => {
    let w = world();
    w.adopt();
    fs.symlinkSync(path.join(w.home, 'other'), path.join(w.install, 'media'));
    w.commit('b', { extra: { 'media/logo.txt': 'logo\n' } });
    w.request('b');
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /media \(not in the tree that runs; the new tree has a folder there\)/);
    assert.equal(read(path.join(w.home, 'other', 'keep.txt')), 'not the deployer\'s\n');
    assert.ok(fs.lstatSync(path.join(w.install, 'media')).isSymbolicLink());

    w = world();
    w.adopt();
    write(path.join(w.install, 'notes'), 'a file\n');
    w.commit('b', { extra: { 'notes/x/y.txt': 'y\n' } });
    w.request('b');
    assert.equal(w.deploy(['run']).code, 1);
    assert.match(w.log(), /notes \(not in the tree that runs/);
    assert.equal(read(path.join(w.install, 'notes')), 'a file\n');

    for (const [name, where] of [['DEPLOY_STATE_DIR', 'state'], ['DEPLOY_BACKUP_DIR', 'backups']]) {
      w = world();
      w.writeSettings(`${read(w.config)}${name}=${path.join(w.install, where)}\n`);
      const r = w.deploy(['status']);
      assert.equal(r.code, 1, name);
      assert.match(r.out, /is inside DEPLOY_INSTALL_DIR/, name);
    }
  });

  it('the machine must say what it is, and dev runs only on a stage, prod only on the server', () => {
    let w = world({ role: null });
    assert.match(w.deploy(['status']).out, /board-role does not exist: this machine does not say what it is/);
    w = world({ role: 'server' });
    assert.match(w.deploy(['status']).out, /says "server", not stage/);
    w = world({ settings: { DEPLOY_ROLE: 'server' }, role: 'server' });
    assert.match(w.deploy(['status']).out, /DEPLOY_ROLE must be stage for DEPLOY_STAGE=dev/);
    w = world({ stage: 'prod', role: 'stage', settings: { DEPLOY_ROLE: 'stage' } });
    assert.match(w.deploy(['status']).out, /DEPLOY_ROLE must be server for DEPLOY_STAGE=prod/);
    w = world({ stage: 'prod' });
    const r = w.deploy(['status']);
    assert.equal(r.code, 0, r.out);
  });

  it('numbers in its state files are never evaluated', () => {
    const w = world();
    w.adopt();
    w.commit('b');
    w.request('b');
    w.setDocker((s) => {
      s.busy = 'ann: an agent run';
    });
    write(path.join(w.state, 'attempt'), `${w.commits.b} a[$(touch PWNED)] b[$(touch PWNED2)] busy\n`, 0o600);
    const r = w.deploy(['run']);
    assert.equal(r.code, 0, r.out);
    assert.equal(fs.existsSync(path.join(w.home, 'PWNED')), false);
    assert.equal(fs.existsSync(path.join(w.home, 'PWNED2')), false);
    assert.match(w.stateOf('attempt'), new RegExp(`^${w.commits.b} [0-9]+ 0 busy$`));
  });

  it('adopt takes only a commit of the stage\'s branch whose tree it accepts', () => {
    let w = world();
    w.commit('x', { on: 'feature' });
    let r = w.deploy(['adopt', w.commits.x]);
    assert.equal(r.code, 1);
    assert.match(r.out, /is not on dev of .*: only a commit of the stage's branch is adopted/);
    w = world();
    w.commit('b', { extra: { '.env': 'X=1\n' } });
    r = w.deploy(['adopt', w.commits.b]);
    assert.equal(r.code, 1);
    assert.match(r.out, /is refused: it has a file \.env/);
    assert.equal(w.stateOf('deployed'), '');
  });
});
