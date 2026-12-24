// The provisioner itself (crates/provisioner) beside a server, with the repository's own scripts and the
// stand-in for Docker that their tests use (e2e/scripts/support). Where a test needs only what a server is
// told by a machine, machine.ts plays it.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanupTmp, FakeDocker, ROOT, SCRIPTS } from '../../scripts/support/docker.ts';
import { tempDir } from './folders.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** It refuses to run as root, as which the tests may run. */
const ITS_USER = 4411;
const PASSWORD = 'correct horse battery staple';

export class Provisioner {
  readonly #world: World;
  readonly #docker: FakeDocker;
  readonly #child: ChildProcess;

  private constructor(world: World, docker: FakeDocker, child: ChildProcess) {
    this.#world = world;
    this.#docker = docker;
    this.#child = child;
  }

  /** A server with a provisioner to come, and `ruth`, who invites people. */
  static async world({ env, ...options }: WorldOptions = {}): Promise<World> {
    const socket = path.join(await tempDir('tilee-pv-'), 'hub.sock');
    const world = await createWorld({ ...options, env: { ADMINS: 'ruth', PROVISIONER_SOCKET: socket, ...env } });
    await world.addUser('ruth');
    return world;
  }

  /** The provisioner starts, and is connected. */
  static async start(world: World): Promise<Provisioner> {
    const socket = world.env.PROVISIONER_SOCKET!;
    const folder = await tempDir('tilee-pv-');
    const token = path.join(folder, 'token');
    const state = path.join(folder, 'state');
    fs.writeFileSync(token, await world.admin('provisioner-token'), { mode: 0o400 });
    fs.mkdirSync(state);
    const docker = new FakeDocker();
    docker.addHub();
    const root = process.getuid?.() === 0;
    if (root) spawnSync('chown', ['-R', String(ITS_USER), folder, docker.dir, path.dirname(socket)]);
    const child = spawn(path.join(ROOT, 'target', 'release', 'tilee-provisioner'), ['run'], {
      stdio: ['ignore', 'pipe', 'inherit'],
      ...(root && { uid: ITS_USER }),
      env: {
        PATH: docker.searchPath,
        PROVISION_SOCKET: socket,
        PROVISION_TOKEN_FILE: token,
        PROVISION_STATE_DIR: state,
        PROVISION_SCRIPTS_DIR: SCRIPTS,
        PROVISION_DOCKER: docker.program,
      },
    });
    let log = '';
    child.stdout!.on('data', (text) => (log += text));
    await waitFor(() => {
      if (child.exitCode !== null) throw new Error(`the provisioner ended with ${child.exitCode}: ${log}`);
      return / hub\.connected/.test(log) || undefined;
    });
    return new Provisioner(world, docker, child);
  }

  /** Somebody new accepts an invitation of ruth's: the server wants a workspace for them. */
  async invited(handle: string): Promise<void> {
    const { body } = await this.#world.api<{ link: string }>('POST', '/api/admin/invitations', { as: 'ruth', body: { note: handle } });
    const { status, text } = await this.#world.api('POST', `/api/invites/${body.link.split('/').at(-1)}/accept`, { body: { handle, name: `${handle} Example`, password: PASSWORD } });
    if (status !== 201) throw new Error(`${handle} was not let in: ${status} ${text}`);
  }

  /** Where the job of a workspace stands, and how often it has failed, as the operator's list has it. */
  async job(handle: string): Promise<{ state: string; failed: number }> {
    const rows = (await this.#world.admin('jobs')).split('\n').map((line) => line.trim().split(/ {2,}/));
    const row = rows.find((cells) => cells[2] === handle);
    if (!row) throw new Error(`no job for ${handle}`);
    return { state: row[3]!, failed: Number(row[6]) };
  }

  /** From now on `docker run` of these containers stands until it is let go. */
  holds(...containers: string[]): void {
    this.#docker.update((machine) => (machine.faults.wait = containers));
  }

  async isHeld(container: string): Promise<void> {
    await waitFor(() => fs.existsSync(path.join(this.#docker.dir, `waiting-${container}`)) || undefined, 40_000);
  }

  letGo(container: string): void {
    fs.writeFileSync(path.join(this.#docker.dir, `go-${container}`), '');
  }

  /** The tokens that were put into a workspace, one for each time that it was made. */
  tokensOf(handle: string): string[] {
    return this.#docker
      .calls()
      .filter(({ args, stdin }) => args[0] === 'run' && stdin !== undefined && args.includes(`board-prep-${handle}`))
      .map(({ stdin }) => stdin!.trim());
  }

  /** The runner of the workspace that was made connects, with the token that is in it. */
  runner(handle: string): Promise<EventStream> {
    return this.#world.events('/api/workspace/triggers', { headers: { authorization: `Bearer ${this.tokensOf(handle).at(-1)}` } });
  }

  /** Stops it as Docker does. */
  async stop(): Promise<void> {
    const ended = new Promise((resolve) => this.#child.once('exit', resolve));
    this.#child.kill('SIGTERM');
    await ended;
    cleanupTmp();
  }
}
