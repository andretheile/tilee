// A server: a container that behaves as a rented Ubuntu computer with Docker on it (machine.Dockerfile).

import fs from 'node:fs';
import path from 'node:path';
import { docker, removeContainers, until, type Options } from './docker.ts';
import { currentRun, label } from './run.ts';

export class Machine {
  readonly name: string;
  readonly container: string;
  readonly #hosts: string[];

  private constructor(name: string, hosts: string[]) {
    this.name = name;
    this.container = `tilee-journeys-${currentRun().id}-${name}`;
    this.#hosts = hosts;
  }

  /** A new server, up and with the run's images on it. The other servers know it by `hosts`. */
  static async rent(name: string, hosts: string[] = []): Promise<Machine> {
    const run = currentRun();
    const machine = new Machine(name, hosts);
    await docker([
      'run', '--detach', '--privileged', '--name', machine.container, '--hostname', name, '--label', label(run.id),
      // As on any server, /run is empty after a restart.
      '--tmpfs', '/run', '--publish', '127.0.0.1::443', '--publish', '127.0.0.1::8443', '--volume', `${run.folder}:/run-of-journeys:ro`,
      '--network', run.network, ...hosts.flatMap((host) => ['--network-alias', host]), run.machine,
    ]);
    await machine.#awake();
    await machine.run('docker load --quiet --input /run-of-journeys/images.tar');
    await machine.run(run.images.map((image) => `docker tag ${image.from} ${image.as}`).join(' && '));
    await machine.run('cp -r /run-of-journeys/authority /srv/authority');
    return machine;
  }

  #awake = () => until(`Docker on the server ${this.name}`, () => this.run('docker info').catch(() => null), 60_000, 200);

  /** What somebody signed in to the server types there, in Tilee's folder. */
  run(line: string, options?: Options): Promise<string> {
    return docker(['exec', ...(options?.input === undefined ? [] : ['--interactive']), this.container, 'bash', '-c', line], options);
  }

  async write(file: string, text: string): Promise<void> {
    await this.run(`mkdir -p "$(dirname '${file}')" && cat > '${file}'`, { input: text });
  }

  /** Copies files or folders of this computer into a folder of the server. */
  async bring(folder: string, sources: string[]): Promise<void> {
    await this.run(`mkdir -p '${folder}'`);
    for (const source of sources) await docker(['cp', '--quiet', source, `${this.container}:${folder}/`]);
  }

  /** A file of the server, brought to this computer. */
  async fetch(file: string, to: string): Promise<string> {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    await docker(['cp', '--quiet', `${this.container}:${file}`, to]);
    return to;
  }

  /** The port on this computer that leads to a port of the server's (443 or 8443); another one after each restart and each plugIn(). */
  async port(of = 443): Promise<number> {
    const address = await docker(['port', this.container, `${of}/tcp`]);
    return Number(address.split('\n')[0]!.split(':').at(-1));
  }

  /** The power goes, with no chance for anything on the server to end well, and comes back. */
  async powerCut(): Promise<void> {
    await docker(['kill', this.container]);
    await docker(['start', this.container]);
    await this.#awake();
  }

  /** Pulls the server's network cable: no other server and no person reaches it, and it reaches nobody. */
  async unplug(): Promise<void> {
    await docker(['network', 'disconnect', currentRun().network, this.container]);
  }

  async plugIn(): Promise<void> {
    await docker(['network', 'connect', ...this.#hosts.flatMap((host) => ['--alias', host]), currentRun().network, this.container]);
  }

  async giveBack(): Promise<void> {
    await removeContainers([this.container]);
  }
}
