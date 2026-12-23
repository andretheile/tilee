// What the provisioner takes from Docker's answers: one container by its name, those that run, and
// above all that a Docker which cannot be asked is never read as one that has no containers.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Docker } from '../src/docker.ts';
import { cleanupTmp, FakeDocker, tmpDir } from './helpers.ts';

afterEach(() => cleanupTmp());

const asked = (d: FakeDocker) => new Docker({ program: d.program, env: { PATH: d.searchPath } });

/** A docker whose every inspect prints these two texts and ends with 1; its list has one id. */
function answering(stdout: string, stderr: string): Docker {
  const file = path.join(tmpDir('bp-answers-'), 'docker');
  fs.writeFileSync(file, `#!${process.execPath}\nif (process.argv[3] === 'ls') console.log('${'c'.repeat(64)}');\nelse { process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = 1; }\n`, { mode: 0o755 });
  return new Docker({ program: file, env: { PATH: '/usr/bin:/bin' } });
}

describe('one container', () => {
  it('is asked for by its name alone, however many the machine has, and found by its whole id too', async () => {
    const d = new FakeDocker();
    for (let i = 0; i < 30; i++) d.addHandMade(`w${i}`, { running: i % 10 === 0 });
    const docker = asked(d);
    const one = (await docker.container('board-ws-w10'))!;
    expect(one).toMatchObject({ name: 'board-ws-w10', running: true, memory: 1536 * 1024 ** 2, labels: { 'board.workspace': 'w10' } });
    expect(d.calls().map((c) => c.args)).toEqual([['container', 'inspect', 'board-ws-w10']]);
    expect(await docker.container(one.id)).toEqual(one);
    expect((await docker.containers()).find((c) => c.name === 'board-ws-w10')).toEqual(one);
    expect(await docker.container('board-ws-nobody')).toBeNull();
  });

  it('is not one that Docker found by the beginning of its id', async () => {
    const file = path.join(tmpDir('bp-prefix-'), 'docker');
    fs.writeFileSync(file, `#!${process.execPath}\nconsole.log(JSON.stringify([{ Id: '${'cafe'.repeat(16)}', Name: '/other' }]));\n`, { mode: 0o755 });
    expect(await new Docker({ program: file, env: {} }).container('cafe')).toBeNull();
  });
});

describe('the containers that run', () => {
  it('are all a budget asks about: those that sleep are not described', async () => {
    const d = new FakeDocker();
    for (let i = 0; i < 30; i++) d.addHandMade(`w${i}`, { running: i % 10 === 0 });
    const names = (await asked(d).containers('running')).map((c) => c.name).sort();
    expect(names).toEqual(['board-ws-w0', 'board-ws-w10', 'board-ws-w20']);
    expect(d.calls().at(-1)!.args).toHaveLength(2 + 3);
    expect(await asked(d).containers()).toHaveLength(30);
  });
});

describe('an inspect that fails', () => {
  const GONE = 'Error response from daemon: No such container: board-ws-ann\n';
  // Printed by Docker 29 with "[]" on its output when the daemon is away.
  const AWAY = 'failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running\n';

  it('means none only where Docker says there is no such container', async () => {
    expect(await answering('[]\n', GONE).container('board-ws-ann')).toBeNull();
    expect(await answering('[]\n', 'Error: No such container: board-ws-ann\n').container('board-ws-ann')).toBeNull();
    // One that went between the list and the look is left out of the list.
    expect(await answering('[]\n', GONE).containers()).toEqual([]);
  });

  it('is thrown for every other reason, also with an empty list beside it', async () => {
    for (const [stdout, stderr] of [['[]\n', AWAY], ['', AWAY], ['[]\n', ''], ['[]\n', `${GONE}${AWAY}`]] as const) {
      await expect(answering(stdout, stderr).container('board-ws-ann'), JSON.stringify(stderr)).rejects.toThrow('docker container inspect failed');
      await expect(answering(stdout, stderr).containers(), JSON.stringify(stderr)).rejects.toThrow('docker container inspect failed');
    }
    const none = new Docker({ program: '/nonexistent/docker', env: {} });
    await expect(none.container('board-ws-ann')).rejects.toThrow('docker container inspect failed');
  });
});
