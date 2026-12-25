// Workspaces on other machines: scripts/machines at the hub and scripts/join-hub on the other machine,
// run for real with bash, each against a stand-in docker of its own. The link itself is tested in
// crates/link.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, FakeDocker, HUB, runScript, SCRIPTS, tmpDir } from './support/docker.ts';

afterEach(() => cleanupTmp());

const BP = `bp_${'p'.repeat(43)}`;
const IMAGES = ['board-link:latest', 'board-provisioner:latest'];
const LINK = 'board-link';

/** The settings of the hub's machine, whose link runs. */
const HUB_ENV = 'PROVISIONER_SOCKET=/run/board-provision/hub.sock\nPUBLIC_ORIGIN=https://tilee.example\n';

function machine(env: string): { docker: FakeDocker; run: (script: string, args: string[], input?: string) => ReturnType<typeof runScript> } {
  const docker = new FakeDocker();
  docker.update((s) => IMAGES.forEach((image, i) => (s.images[image] = `sha256:${String(i).repeat(64)}`)));
  const envFile = path.join(tmpDir('bp-env-'), '.env');
  fs.writeFileSync(envFile, env);
  return { docker, run: (script, args, input) => runScript(SCRIPTS, script, args, { docker, input, env: { BOARD_ENV_FILE: envFile } }) };
}

function hubMachine(env = HUB_ENV) {
  const m = machine(env);
  m.docker.addHub();
  m.docker.addContainer(LINK);
  return m;
}

const flag = (args: string[], name: string) => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));
const started = (docker: FakeDocker, name: string) => docker.read().containers[name]!.args;

describe('scripts/machines', () => {
  it('lets a machine in and prints its code alone on standard output, with a new provisioner token inside', () => {
    const { docker, run } = hubMachine();
    const r = run('machines', ['add', 'two']);
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ machine: 'two', address: 'tilee.example:4443', token: BP });
    expect(r.stderr).toContain('It will call this hub at tilee.example:4443');
    // The token is on standard input, never an argument.
    expect(docker.calls().filter((c) => JSON.stringify(c.args).includes(BP))).toEqual([]);
    const list = run('machines', ['list']);
    expect(list.stdout).toMatch(/^two since /);
  });

  it('takes the address from its argument, else LINK_ADDRESS, else the page\'s host with LINK_PORT', () => {
    const address = (env: string, ...more: string[]) => (JSON.parse(hubMachine(env).run('machines', ['add', 'two', ...more]).stdout) as { address: string }).address;
    expect(address(HUB_ENV, '192.0.2.7:9000')).toBe('192.0.2.7:9000');
    expect(address(`${HUB_ENV}LINK_ADDRESS=link.example:4443\n`)).toBe('link.example:4443');
    expect(address(`${HUB_ENV}LINK_PORT=5000\n`)).toBe('tilee.example:5000');
    // Behind a proxy the page's host is BOARD_HOST.
    expect(address('PROVISIONER_SOCKET=/run/board-provision/hub.sock\nBOARD_HOST=board.example\n')).toBe('board.example:4443');
    const none = hubMachine('PROVISIONER_SOCKET=/run/board-provision/hub.sock\n').run('machines', ['add', 'two']);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain('Give it as host:port');
  });

  it('removes a machine: its key is forgotten and its token replaced by one that nobody gets', () => {
    const { docker, run } = hubMachine();
    run('machines', ['add', 'two']);
    const r = run('machines', ['remove', 'two']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toContain('bp_');
    expect(docker.read()).toMatchObject({ machines: {}, tokensMade: 2 });
    const again = run('machines', ['remove', 'two']);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('no machine two is let in');
    expect(docker.read().tokensMade).toBe(2);
  });

  it('says what is missing before it makes a token: the provisioner, the link, a name that is free', () => {
    const cases: [string, (m: ReturnType<typeof hubMachine>) => void, string][] = [
      ['PUBLIC_ORIGIN=https://tilee.example\n', () => {}, 'PROVISIONER_SOCKET is not set'],
      [HUB_ENV, ({ docker }) => docker.update((s) => delete s.containers[LINK]), 'add compose.link.yaml to COMPOSE_FILE'],
      [`${HUB_ENV}PROVISION_MACHINE=two\n`, () => {}, '"two" is this machine\'s own name'],
    ];
    for (const [env, change, says] of cases) {
      const m = hubMachine(env);
      change(m);
      const r = m.run('machines', ['add', 'two']);
      expect(r.code, says).toBe(1);
      expect(r.stderr).toContain(says);
      expect(m.docker.read().tokensMade, says).toBeUndefined();
    }
  });
});

describe('scripts/join-hub', () => {
  const code = JSON.stringify({ machine: 'two', address: 'tilee.example:4443', token: BP });

  it('starts the link under the hub\'s name, then the provisioner as the machine of the code', () => {
    const { docker, run } = machine('PROVISION_MAX_WORKSPACES=20\n');
    docker.addHandMade('ann');
    const r = run('join-hub', ['--no-build'], `${code}\n`);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toContain('bp_');
    const link = started(docker, HUB);
    expect(link.slice(-2)).toEqual(['board-link:latest', 'machine']);
    expect(link).toContain('--read-only');
    expect(flag(link, '--cap-drop')).toEqual(['ALL']);
    expect(flag(link, '--publish')).toEqual([]);
    expect(flag(link, '--restart')).toEqual(['unless-stopped']);
    expect(flag(link, '--mount')).toEqual(['type=volume,source=board-link-state,target=/var/lib/tilee-link', 'type=volume,source=board-provision,target=/run/board-provision']);
    // The workspaces that are here already find it as their hub.
    expect(docker.read().networks['board-ws-ann']!.containers).toContain(HUB);
    expect(flag(started(docker, 'board-provisioner'), '--env')).toEqual(
      expect.arrayContaining(['PROVISION_MACHINE=two', 'PROVISION_SOCKET=/run/board-provision/hub.sock', `PROVISION_HUB_CONTAINER=${HUB}`, 'PROVISION_MAX_WORKSPACES=20']),
    );
    expect(docker.read().storedToken).toBe(BP);
    expect(docker.calls().filter((c) => JSON.stringify(c.args).includes(BP))).toEqual([]);
  });

  it('starts both again without a code once it has joined, and takes a new one with --new-code', () => {
    const { docker, run } = machine('');
    expect(run('join-hub', ['--no-build'], code).code).toBe(0);
    const first = docker.read().containers[HUB]!.id;
    const again = run('join-hub', ['--no-build'], 'not read');
    expect(again.code, again.stderr).toBe(0);
    expect(docker.read().containers[HUB]!.id).not.toBe(first);
    const other = code.replaceAll('two', 'three').replaceAll(BP, `bp_${'q'.repeat(43)}`);
    expect(run('join-hub', ['--no-build', '--new-code'], other).code).toBe(0);
    expect(docker.read().storedToken).toBe(`bp_${'q'.repeat(43)}`);
    expect(flag(started(docker, 'board-provisioner'), '--env')).toContain('PROVISION_MACHINE=three');
  });

  it('the scripts there ask the hub through the provisioner: a workspace made again, and one removed', () => {
    const { docker, run } = machine('');
    expect(run('join-hub', ['--no-build'], code).code).toBe(0);
    docker.addHandMade('ann');
    docker.clearCalls();
    const again = run('add-workspace', ['ann', '--recreate', '--no-wait']);
    expect(again.code, again.stderr).toBe(0);
    const removed = run('remove-workspace', ['ann']);
    expect(removed.code, removed.stderr).toBe(0);
    expect(removed.stdout).toContain('Revoked the workspace token');
    const asked = docker.calls().filter((c) => c.args[0] === 'exec' && c.args[3] === 'hub-admin');
    expect(asked.map((c) => c.args.slice(1))).toEqual([
      ['board-provisioner', 'board-provisioner', 'hub-admin', 'hold', 'ann', '--check'],
      ['board-provisioner', 'board-provisioner', 'hub-admin', 'workspace-token', 'ann'],
      ['board-provisioner', 'board-provisioner', 'hub-admin', 'separate-users', 'ann', 'on'],
      ['board-provisioner', 'board-provisioner', 'hub-admin', 'hold', 'ann', '--check'],
      ['board-provisioner', 'board-provisioner', 'hub-admin', 'revoke-token', 'ann'],
    ]);
  });

  it('changes nothing that runs when the hub is not reached, and says why', () => {
    const { docker, run } = machine('');
    expect(run('join-hub', ['--no-build'], code).code).toBe(0);
    const before = docker.read().containers;
    docker.update((s) => (s.faults.linkCheck = 'the hub does not know this machine'));
    const r = run('join-hub', ['--no-build']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('the hub was not reached: the hub does not know this machine');
    expect(docker.read().containers).toEqual(before);
  });

  it('asks for a new code when the provisioner\'s token is gone, for the hub that makes it is not here', () => {
    const { docker, run } = machine('');
    expect(run('join-hub', ['--no-build'], code).code).toBe(0);
    docker.update((s) => delete s.storedToken);
    const r = run('join-hub', ['--no-build']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('scripts/join-hub --new-code');
    expect(run('join-hub', ['--no-build', '--new-code'], code).code).toBe(0);
  });

  it('never touches a machine that has a hub, or a volume it did not make', () => {
    const own = machine('');
    own.docker.addHub();
    const before = own.docker.read();
    for (const args of [['--no-build'], ['--leave']]) {
      const r = own.run('join-hub', args, code);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('this machine has a hub');
    }
    expect(own.docker.read()).toEqual(before);
    const other = machine('');
    other.docker.addVolume('board-provision');
    const r = other.run('join-hub', ['--no-build'], code);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('a volume named board-provision exists that scripts/join-hub did not make');
    expect(other.docker.read().containers).toEqual({});
  });

  it('refuses what is no code before it starts anything, and leaves with --leave', () => {
    const { docker, run } = machine('');
    expect(run('join-hub', ['--no-build'], 'hello').stderr).toContain('this is no code');
    expect(docker.read().containers).toEqual({});
    expect(run('join-hub', ['--no-build'], code).code).toBe(0);
    docker.addHandMade('ann');
    expect(run('join-hub', ['--leave']).code).toBe(0);
    expect(Object.keys(docker.read().containers)).toEqual(['board-ws-ann']);
    expect(Object.keys(docker.read().volumes)).toEqual(expect.arrayContaining(['board-link-state', 'board-provisioner-state']));
  });
});
