// scripts/official-build, run for real with bash against the stand-in docker program: an image gets the
// name the server starts only when the release workflow signed exactly it for exactly that version. And
// what scripts/up hands the hub about the image it starts, and that the script, the workflow and the hub
// name the same images and the same signer. The workflow's own last job runs the script against the real
// registry and the real signature (.github/workflows/release.yml).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, FakeDocker, HUB, ROOT, runScript, tmpDir, type FakeState } from './support/docker.ts';

afterEach(() => cleanupTmp());

const HUB_NAME = 'ghcr.io/andretheile/tilee-hub';
const WORKSPACE_NAME = 'ghcr.io/andretheile/tilee-workspace';
const HUB_DIGEST = `sha256:${'1'.repeat(64)}`;
const WORKSPACE_DIGEST = `sha256:${'2'.repeat(64)}`;
const COMMIT = 'c'.repeat(40);
const signerOf = (version: string) => `https://github.com/andretheile/tilee/.github/workflows/release.yml@refs/tags/v${version}`;

/** A copy of the scripts in a folder that holds `version`, without git unless `git` is set. */
function release(version = '0.6.0', git = false): { scripts: string; commit: string } {
  const dir = tmpDir('bp-release-');
  fs.cpSync(path.join(ROOT, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'tilee', version, private: true }, null, 2)}\n`);
  if (!git) return { scripts: path.join(dir, 'scripts'), commit: COMMIT };
  const run = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Ann', '-c', 'user.email=ann@example.org', ...args], { encoding: 'utf8' }).trim();
  run('init', '--quiet');
  run('add', '--all');
  run('commit', '--quiet', '--message', 'A release');
  return { scripts: path.join(dir, 'scripts'), commit: run('rev-parse', 'HEAD') };
}

function registry(version: string, commit = COMMIT, signedBy: string | undefined = signerOf(version)): FakeState['registry'] {
  const labels = { 'org.opencontainers.image.version': version, 'org.opencontainers.image.revision': commit };
  return {
    [`${HUB_NAME}:${version}`]: { digest: HUB_DIGEST, labels, signedBy },
    [`${WORKSPACE_NAME}:${version}`]: { digest: WORKSPACE_DIGEST, labels, signedBy },
  };
}

function docker(found: FakeState['registry']): FakeDocker {
  const d = new FakeDocker();
  d.update((s) => {
    s.registry = found;
    s.images = { 'board-hub:latest': `sha256:${'a'.repeat(64)}`, 'board-workspace:latest': `sha256:${'b'.repeat(64)}` };
  });
  return d;
}
const named = (d: FakeDocker) => [d.read().images['board-hub:latest'], d.read().images['board-workspace:latest']];

describe('scripts/official-build get', () => {
  it('names the hub of this folder\'s version once its signature is good, and nothing else', () => {
    const { scripts } = release();
    const d = docker(registry('0.6.0'));
    const [, workspaceBefore] = named(d);
    const r = runScript(scripts, 'official-build', ['get'], { docker: d });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain(`board-hub:latest is the official build 0.6.0, signed: ${HUB_NAME}@${HUB_DIGEST}`);
    const images = d.read().images;
    expect(images['board-hub:latest']).toBe(images[`${HUB_NAME}@${HUB_DIGEST}`]);
    expect(images['board-workspace:latest']).toBe(workspaceBefore);
    // It checks the image it names, by its checksum, before it names it.
    const calls = d.calls().map((c) => c.args);
    const check = calls.findIndex((a) => a.includes('verify-attestation'));
    expect(calls[check]!.at(-1)).toBe(`${HUB_NAME}@${HUB_DIGEST}`);
    expect(calls.findIndex((a) => a[0] === 'tag')).toBeGreaterThan(check);
    expect(calls.find((a) => a[0] === 'tag')).toEqual(['tag', `${HUB_NAME}@${HUB_DIGEST}`, 'board-hub:latest']);
    // The program that checks has no rights, and nothing of the server.
    expect(calls[check]).toEqual(expect.arrayContaining(['--rm', '--read-only', '--cap-drop', 'ALL', 'no-new-privileges:true']));
    expect(calls[check]!.some((a) => /^(-v|--volume|--mount|--privileged|--network)/.test(a))).toBe(false);
  });

  it('takes the workspace image and another version when asked', () => {
    const { scripts } = release();
    const d = docker(registry('0.7.0-rc.1'));
    const r = runScript(scripts, 'official-build', ['get', '--version', 'v0.7.0-rc.1', 'hub', 'workspace'], { docker: d });
    expect(r.code, r.stderr).toBe(0);
    const images = d.read().images;
    expect(named(d)).toEqual([images[`${HUB_NAME}@${HUB_DIGEST}`], images[`${WORKSPACE_NAME}@${WORKSPACE_DIGEST}`]]);
  });

  it('names nothing when the signature is missing, another version\'s, a branch\'s or another repository\'s', () => {
    const { scripts } = release();
    const others = [undefined, signerOf('0.5.9'), signerOf('0.6.0').replace('refs/tags/v0.6.0', 'refs/heads/main'), signerOf('0.6.0').replace('andretheile/', 'mallory/'), signerOf('0.6.0').replace('release.yml', 'other.yml')];
    for (const signedBy of others) {
      const d = docker({ ...registry('0.6.0'), [`${HUB_NAME}:0.6.0`]: { digest: HUB_DIGEST, labels: { 'org.opencontainers.image.revision': COMMIT }, signedBy } });
      const before = named(d);
      const r = runScript(scripts, 'official-build', ['get'], { docker: d });
      expect(r.code, String(signedBy)).toBe(1);
      expect(r.stderr).toContain('has no good signature of');
      expect(r.stderr).not.toContain('\u001b');
      expect(named(d)).toEqual(before);
    }
  });

  it('names neither image when one of the two fails', () => {
    const { scripts } = release();
    const d = docker({ ...registry('0.6.0'), [`${WORKSPACE_NAME}:0.6.0`]: { digest: WORKSPACE_DIGEST, labels: { 'org.opencontainers.image.revision': COMMIT } } });
    const before = named(d);
    expect(runScript(scripts, 'official-build', ['get', 'hub', 'workspace'], { docker: d }).code).toBe(1);
    expect(named(d)).toEqual(before);
  });

  it('refuses an image of another commit than this folder holds, and takes the one of its commit', () => {
    const { scripts, commit } = release('0.6.0', true);
    const other = docker(registry('0.6.0'));
    const r = runScript(scripts, 'official-build', ['get'], { docker: other });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`is of commit ${COMMIT}, and this folder holds ${commit}`);
    expect(r.stderr).toContain('git checkout v0.6.0');
    const own = docker(registry('0.6.0', commit));
    const taken = runScript(scripts, 'official-build', ['get'], { docker: own });
    expect(taken.code, taken.stderr).toBe(0);
  });

  it('says so when the version was never published, and refuses what is no version', () => {
    const { scripts } = release('0.5.0');
    const d = docker({});
    const r = runScript(scripts, 'official-build', ['get'], { docker: d });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`${HUB_NAME}:0.5.0 could not be fetched`);
    d.clearCalls();
    for (const version of ['latest', '0.6', '0.6.0@sha256', '--quiet', 'sha-0123456789ab']) {
      expect(runScript(scripts, 'official-build', ['get', '--version', version], { docker: d }).stderr, version).toContain('is no version');
    }
    expect(runScript(scripts, 'official-build', ['get', 'link'], { docker: d }).code).toBe(1);
    expect(d.calls()).toEqual([]);
  });
});

describe('scripts/official-build show, and what scripts/up tells the hub', () => {
  /** The hub's container, made from the image that has the name now. */
  const startHub = (d: FakeDocker) => {
    d.addHub();
    d.update((s) => {
      s.containers[HUB]!.image = s.images['board-hub:latest']!;
      s.containers[HUB]!.env = [`REVISION=${COMMIT}`];
    });
  };
  const handedIn = (d: FakeDocker) => d.calls().find((c) => c.args[0] === 'compose')!.env.HUB_IMAGE;
  const up = (scripts: string, d: FakeDocker, args: string[], env: Record<string, string> = {}) => {
    d.clearCalls();
    runScript(scripts, 'up', args, { docker: d, env });
    return handedIn(d);
  };

  it('an official build: named with its checksum, and handed to the hub', () => {
    const { scripts } = release();
    const d = docker(registry('0.6.0'));
    expect(runScript(scripts, 'official-build', ['get'], { docker: d }).code).toBe(0);
    startHub(d);
    const r = runScript(scripts, 'official-build', ['show'], { docker: d });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain(`runs the official build 0.6.0, commit ${COMMIT}`);
    expect(r.stdout).toContain(`${HUB_NAME}@${HUB_DIGEST}`);
    expect(up(scripts, d, ['--no-build'])).toBe(`${HUB_NAME}@${HUB_DIGEST}`);
    // With a build, the image is made here, whatever had the name before.
    expect(up(scripts, d, [])).toBe('');
  });

  it('a build made here: exit code 1, and the hub gets nothing, also when the environment names an image', () => {
    const { scripts } = release();
    const d = docker(registry('0.6.0'));
    startHub(d);
    const r = runScript(scripts, 'official-build', ['show'], { docker: d });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain(`runs no official build, but one made on this server from commit ${COMMIT}`);
    expect(up(scripts, d, ['--no-build'], { HUB_IMAGE: `${HUB_NAME}@${HUB_DIGEST}` })).toBe('');
  });

  it('a fetched image without a good signature is no official build', () => {
    const { scripts } = release();
    const d = docker(registry('0.6.0'));
    expect(runScript(scripts, 'official-build', ['get'], { docker: d }).code).toBe(0);
    startHub(d);
    d.update((s) => delete s.registry![`${HUB_NAME}:0.6.0`]!.signedBy);
    const r = runScript(scripts, 'official-build', ['show'], { docker: d });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('has no good signature');
  });
});

describe('the release workflow, the script and the hub name the same things', () => {
  const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const workflow = read('.github/workflows/release.yml');

  it('the signer the script asks for is the workflow, and its images are the parts it publishes', () => {
    expect(read('scripts/official-build')).toContain('/.github/workflows/release.yml@refs/tags/v$1');
    const parts = ['hub', 'provisioner', 'server', 'workspace'];
    expect(/^ {8}part: \[(.+)\]$/m.exec(workflow)?.[1]?.split(', ').sort()).toEqual(parts);
    const publish = workflow.slice(workflow.indexOf('\n  publish:\n'), workflow.indexOf('\n  list:\n'));
    expect([...publish.matchAll(/^ {10}- part: (\w+)$/gm)].map((m) => m[1]).sort()).toEqual(parts);
    // Each is there for the journeys, and is fetched as a server does.
    for (const word of ['for part in', 'scripts/official-build get --version "$VERSION"']) {
      const line = workflow.split('\n').find((one) => one.includes(word) && one.includes('hub workspace'))!;
      expect(parts.filter((part) => line.includes(` ${part}`)), word).toEqual(parts);
    }
    expect(workflow).toContain('/tilee-${{ matrix.part }}');
    expect(read('scripts/official-build')).toContain(`${parts.join(' | ')}) parts+=`);
    expect(read('crates/sharing/src/servers/build.rs')).toContain(`"${HUB_NAME}"`);
    expect(read('.github/actions/known-holes/action.yml'), 'looked at every night').toContain(`for part in ${parts.join(' ')}; do`);
  });

  it('the page asks for the programs for a computer at home that a release has', () => {
    const page = read('shell/src/entry/admin/AddModel.tsx');
    expect(page).toContain('/releases/download/v${version}/tilee-ai`');
    for (const name of ['tilee-ai-Windows-x86_64.exe', 'tilee-ai-Darwin-arm64', 'tilee-ai-Linux-x86_64']) expect(workflow).toContain(` files/${name}`);
    expect(page).toContain('${PROGRAM}-Windows-x86_64.exe');
    expect(page).toContain('${PROGRAM}-$(uname -s)-$(uname -m)');
  });

  it('the installers have the names that the page links, and the page the command of the guide', () => {
    const page = read('shell/src/page/SelfHostPage.tsx');
    const linked = [...page.matchAll(/'(Tilee-Server-[\w.-]+)'/g)].map((m) => m[1]).sort();
    expect(linked).toEqual(['Tilee-Server-Linux-amd64.deb', 'Tilee-Server-Linux-arm64.deb', 'Tilee-Server-Mac.dmg', 'Tilee-Server-Windows.exe']);
    expect(read('crates/installer/package/mac.sh')).toContain('$to/Tilee-Server-Mac.dmg');
    expect(read('crates/installer/package/linux.sh')).toContain('$to/Tilee-Server-Linux-$architecture.deb');
    expect(read('.github/workflows/installer.yml')).toContain('out/Tilee-Server-Windows.exe');
    const command = /^const COMMAND = '(.+)';$/m.exec(page)?.[1];
    expect(read('docs/running-a-server.md')).toContain(`\n${command}\n`);
    expect(read('crates/installer/src/official.rs')).toContain(`"${command?.split(' ').at(-1)}:latest"`);
  });

  it('of the agents\' programs only OpenCode is in a published image, with its licence', () => {
    const args = [...workflow.matchAll(/^ {14}WITH_([A-Z]+)=(\w+)$/gm)].map((m) => [m[1], m[2]]);
    expect(args.filter(([, on]) => on === '1')).toEqual([['OPENCODE', '1']]);
    // What each person can have put in their own workspace, by the vendor's own package.
    expect(args.filter(([, on]) => on === 'offer').map(([name]) => name)).toEqual(['CLAUDE', 'CODEX', 'GROK', 'ANTIGRAVITY', 'COPILOT']);
    expect(args.every(([, on]) => ['0', '1', 'offer'].includes(on!))).toBe(true);
    expect(args.map(([name]) => name).sort()).toEqual(['ANTIGRAVITY', 'CLAUDE', 'CODEX', 'COPILOT', 'GROK', 'OPENCODE']);
    expect(read('docker/workspace.Dockerfile')).toContain('COPY docker/opencode/LICENSE /opt/board/opencode/');
    expect(read('docker/opencode/LICENSE')).toMatch(/^MIT License\n\nCopyright /);
  });

  it('one BuildKit, whichever workflow builds an image', () => {
    const files = ['release.yml', 'hub-image.yml', 'workspace-image.yml'].map((f) => read(`.github/workflows/${f}`));
    const used = files.flatMap((text) => [...text.matchAll(/image=(moby\/buildkit:\S+)/g)].map((m) => m[1]));
    expect(used).toHaveLength(4);
    expect(new Set(used).size).toBe(1);
  });

  it('only the jobs that sign may ask for a certificate, and none of them checks out or builds code', () => {
    const jobs = workflow.slice(workflow.indexOf('\njobs:\n')).split(/\n(?= {2}[a-z]+:\n)/).slice(1);
    const signing = jobs.filter((job) => /^ {6}id-token: write$/m.test(job));
    expect(signing.map((job) => job.trim().split(':')[0])).toEqual(['publish', 'list', 'downloads']);
    for (const job of signing) expect(job).not.toMatch(/actions\/checkout|build-push-action/);
  });
});
