// One Tilee on a server of its own, set up and run as docker/README.md tells an operator to. This is the
// only file here that knows how Tilee is installed and what its parts are called: when a part moves to
// another program, its command changes here and the journeys stay as they are.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../support/hub.ts';
import { command } from './docker.ts';
import { announce } from './internet.ts';
import { Machine } from './machine.ts';
import { currentRun } from './run.ts';

/** What an operator gets with the repository and the commands need. */
const CHECKOUT = ['scripts', 'docker', 'package.json', ...fs.readdirSync(ROOT).filter((file) => /^compose.*\.yaml$/.test(file))];

/** How a Tilee is set up differently from the others. */
export interface Setup {
  /** Compose files beside those every one has, such as compose.link.yaml. */
  compose?: string[];
  /** Lines of its .env beside those every one has. */
  env?: Record<string, string>;
  /** Set up with the ready server's one command (docker/README.md, "The ready server") by an operator of this handle, instead of from a checkout. */
  ready?: string;
}

/** Everybody whom the tests of one worker bring gets a workspace, however many tests that worker has. */
const ROOM = { MAX_WORKSPACES: '60', PROVISION_MAX_WORKSPACES: '60', PROVISION_MEMORY_BUDGET: '100g', PROVISION_CREATES_PER_DAY: '60' };

/** For the archives of the journeys, which hold made-up things only. */
const PASSPHRASE = 'four words nobody guesses';

const signedBy = (signer?: string) => (signer ? `OFFICIAL_BUILD_REPOSITORY='${signer.split('/', 2).join('/')}' OFFICIAL_BUILD_SIGNER='${signer}'` : '');

export class Tilee {
  /** Its name in the test, such as north. */
  readonly name: string;
  readonly machine: Machine;
  readonly host: string;
  readonly tilesHost: string;
  /** Where people open it, such as https://north.internal. */
  readonly url: string;
  /** The machines beside its own that run workspaces for it. */
  readonly #others: Machine[] = [];
  /** The invitation that the ready server printed for its operator, until somebody takes it. */
  #printed?: string;

  private constructor(name: string, machine: Machine, host: string, tilesHost: string) {
    this.name = name;
    this.machine = machine;
    this.host = host;
    this.tilesHost = tilesHost;
    this.url = `https://${host}`;
  }

  /**
   * A new Tilee, running, with nobody on it. Its host names end in .internal, for which Caddy signs the
   * certificates itself; the tiles' is on a site of its own, as the guide advises.
   */
  static async setUp(name: string, { compose = [], env = {}, ready }: Setup = {}): Promise<Tilee> {
    if (ready) return Tilee.#setUpReady(name, ready);
    const host = `${name}.internal`;
    const tilesHost = `${name}-tiles.internal`;
    const machine = await Machine.rent(name, [host, tilesHost]);
    const tilee = new Tilee(name, machine, host, tilesHost);
    try {
      await machine.bring('/srv/tilee', [...CHECKOUT.map((part) => path.join(ROOT, part)), path.join(ROOT, 'e2e', 'journeys', 'support', 'compose.journeys.yaml')]);
      const lines = {
        COMPOSE_FILE: ['compose.yaml', 'compose.proxy.yaml', ...compose, 'compose.journeys.yaml'].join(':'),
        BOARD_HOST: host,
        WIDGET_HOST: tilesHost,
        ACME_EMAIL: `operator@${host}`,
        PROVISIONER_SOCKET: '/run/board-provision/hub.sock',
        ...ROOM,
        ...env,
      };
      await machine.write('/srv/tilee/.env', Object.entries(lines).map(([key, value]) => `${key}=${value}\n`).join(''));
      await tilee.up();
      return tilee;
    } catch (error) {
      await tilee.close();
      throw error;
    }
  }

  /**
   * On a server that has nothing but Docker, with the one command and the answers of somebody who has one
   * name for it: the board and the tiles share it. The run's authority is there before, as the public
   * ones are on any server: in the image's own list, and for Caddy and the hub in a compose file that
   * the ready server leaves in place.
   */
  static async #setUpReady(name: string, operator: string): Promise<Tilee> {
    const host = `${name}.internal`;
    const machine = await Machine.rent(name, [host]);
    const tilee = new Tilee(name, machine, host, `${host}:8443`);
    try {
      await machine.write('/srv/server/Dockerfile', 'FROM board-server:latest\nCOPY root.crt /usr/local/share/ca-certificates/\nRUN update-ca-certificates\n');
      await machine.run('cp /srv/authority/root.crt /srv/server/ && docker build --quiet --tag board-server:latest /srv/server');
      const folder = await machine.run("docker volume create --label board.role=server tilee && docker volume inspect --format '{{.Mountpoint}}' tilee");
      await machine.bring(folder.split('\n').at(-1)!, [path.join(ROOT, 'e2e', 'journeys', 'support', 'compose.journeys.yaml')]);
      await machine.write(`${folder.split('\n').at(-1)!}/.env`, 'COMPOSE_FILE=compose.yaml:compose.journeys.yaml\n');
      // English; chat and boards; a rented server; a name for it, this one; no second name; the operator's own; yes.
      const said = await tilee.ready('', ['1', '1', '2', '1', `https://${host}/`, '', operator, 'y']);
      tilee.#printed = new RegExp(`https://${host}/invite/\\S+`).exec(said)?.[0];
      if (!tilee.#printed) throw new Error(`the ready server printed no invitation:\n${said}`);
      await tilee.#reachable();
      return tilee;
    } catch (error) {
      await tilee.close();
      throw error;
    }
  }

  /** The ready server's program with one of its commands, as its operator starts it; `typed` are their answers. */
  ready(command: string, typed: string[] = []): Promise<string> {
    const start = 'docker run --rm --interactive --volume /var/run/docker.sock:/var/run/docker.sock --env TILEE_IMAGES=here board-server:latest';
    return this.machine.run(`${start} ${command}`, { input: typed.map((line) => `${line}\n`).join('') });
  }

  /**
   * One more machine that runs workspaces for this Tilee, joined as docker/README.md says ("Workspaces on
   * other machines"); `env` are lines of that machine's own .env. This Tilee was set up with
   * compose.link.yaml.
   */
  async withMachine(name: string, env: Record<string, string> = {}): Promise<Machine> {
    const machine = await Machine.rent(name);
    this.#others.push(machine);
    await machine.bring('/srv/tilee', CHECKOUT.map((part) => path.join(ROOT, part)));
    await machine.write('/srv/tilee/.env', Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(''));
    await machine.run('scripts/join-hub --no-build', { input: `${await this.machine.run(`scripts/machines add '${name}'`)}\n` });
    return machine;
  }

  /** scripts/up, the command for every start and every update, with the images the server has. */
  async up(...options: string[]): Promise<void> {
    await this.machine.run(['scripts/up --no-build', ...options].join(' '));
    await this.#reachable();
  }

  /** An update: every container but the workspaces' is replaced by a new one, and the data stays. */
  update(): Promise<void> {
    return this.up('--force-recreate');
  }

  /**
   * Fetches the hub of an official build in place of the one the server has, once its signature is
   * good; the next update runs it. `signer` is who must have signed it instead of the release workflow
   * for that version's tag.
   */
  async fetchOfficialBuild(version: string, signer?: string): Promise<void> {
    await this.machine.run(`${signedBy(signer)} scripts/official-build get --version '${version}'`);
  }

  /** What the operator is told about the build that runs. */
  build(signer?: string): Promise<string> {
    return this.machine.run(`${signedBy(signer)} scripts/official-build show || true`);
  }

  /** The server loses its power and starts again; nobody types anything on it. */
  async powerCut(): Promise<void> {
    await this.machine.powerCut();
    await this.#reachable();
  }

  /** The server is cut off: no person reaches it, and no other server, nor does it reach one. */
  unplug(): Promise<void> {
    return this.machine.unplug();
  }

  async plugIn(): Promise<void> {
    await this.machine.plugIn();
    await this.#reachable();
  }

  /**
   * Its operator builds the hub from code they changed, whose repository they name, as
   * docker/README.md ("Official builds") tells them to.
   */
  async runChanged(): Promise<void> {
    await this.machine.run('docker build --quiet --tag board-hub:latest -', { input: 'FROM board-hub:latest\nENV BUILD_SOURCE=https://git.internal/somebody/tilee\n' });
    await this.up();
  }

  /** People find it, now or again: after a start, or once it is plugged in, its server has another port on this computer. */
  async #reachable(): Promise<void> {
    announce([this.host, this.tilesHost], await this.machine.port());
    if (this.tilesHost.endsWith(':8443')) announce([this.tilesHost], await this.machine.port(8443));
  }

  /** One person's workspace as an archive for another server, with their AI's sign-in, encrypted. */
  async exportWorkspace(handle: string, to: string): Promise<string> {
    await this.machine.run(`scripts/export-workspace '${handle}' /root/export --encrypt --with-logins`, { input: `${PASSPHRASE}\n${PASSPHRASE}\n` });
    return this.machine.fetch('/root/export', to);
  }

  /** Puts such an archive in place of the new workspace of `handle`. */
  async importWorkspace(handle: string, archive: string): Promise<void> {
    await this.machine.bring('/root/import', [archive]);
    await this.machine.run(`scripts/import-workspace '/root/import/${path.basename(archive)}' --as '${handle}' --replace --managed main`, { input: `${PASSPHRASE}\n${handle}\n` });
  }

  /** Tonight's backup: everyone's boards, workspaces and data, as a folder of this computer. */
  async backup(to: string): Promise<string> {
    await this.machine.run('scripts/backup /srv/backups --files');
    const files = (await this.machine.run('ls -d /srv/backups/2*')).trim();
    return this.machine.fetch(files, to);
  }

  /**
   * Puts such a backup on this server, which is new, with nobody on it: the hub's data and, for each of
   * `handles`, the workspace, as docker/README.md has it under "Restoring". Everybody signs in again.
   */
  async restore(backup: string, handles: string[]): Promise<void> {
    await this.machine.bring('/srv/restore', [`${backup}/.`]);
    const unpack = (volume: string) =>
      `docker run --rm --network none --user 0 --entrypoint tar -v ${volume}:/target -v /srv/restore:/backup:ro board-hub:latest -xzf /backup/${volume}.tar.gz -C /target`;
    await this.machine.run(`docker compose rm --stop --force hub && docker volume rm board-hub-data && docker volume create board-hub-data && ${unpack('board-hub-data')}`);
    await this.machine.run('docker compose up --detach --wait && scripts/connect-hub && scripts/start-provisioner --no-build --new-token');
    await this.#reachable();
    for (const handle of handles) {
      const repo = `board-ws-${handle}-repo`;
      await this.machine.run(`docker volume create --label board.workspace=${handle} --label board.provisioned=main ${repo} && ${unpack(repo)} && scripts/add-workspace ${handle} --managed main`);
    }
    await this.admin('sign-out-everyone');
  }

  /**
   * Whether its hub finds `other` as it finds any server on the internet: by the name server's answer,
   * over TLS with a certificate it trusts.
   */
  async reaches(other: Tilee): Promise<boolean> {
    const program = `
      const [address] = await (await import("node:dns/promises")).resolve4("${other.host}");
      const answer = await fetch("${other.url}/api/health", { signal: AbortSignal.timeout(5000) });
      if (!address || !answer.ok) process.exit(1);`;
    // The hub's image has no program to ask with: a workspace's has, in the hub's place in the network.
    const authority = '--volumes-from board-hub --env NODE_EXTRA_CA_CERTS=/srv/authority/root.crt';
    return this.machine.run(`docker run --rm --network container:board-hub ${authority} --entrypoint node board-workspace:latest --input-type=module --eval '${program}'`).then(() => true, () => false);
  }

  /** The admin CLI, as an operator runs it on the server. */
  admin(...args: string[]): Promise<string> {
    return this.machine.run(`docker exec board-hub tilee-hub admin ${args.map((arg) => `'${arg}'`).join(' ')}`);
  }

  /** A link that lets one new person in. */
  async invite(): Promise<string> {
    const printed = this.#printed;
    this.#printed = undefined;
    if (printed) return printed;
    return (await this.admin('invite')).split('\n').at(-1)!;
  }

  /** Whether the workspace of `handle` runs, sleeps or is not there: on this Tilee's machine, or `on` another. */
  async workspace(handle: string, on = this.machine): Promise<'running' | 'stopped' | 'none'> {
    const state = await on.run(`docker container inspect --format '{{.State.Running}}' 'board-ws-${handle}' 2>/dev/null || true`);
    return state === '' ? 'none' : state === 'true' ? 'running' : 'stopped';
  }

  /** What each part of it logged, by the name of its container, for the report of a test that failed. */
  async logs(): Promise<Record<string, string>> {
    const ofOne = async (machine: Machine, where: string) => {
      const names = (await machine.run("docker ps --all --format '{{.Names}}'")).split('\n').filter(Boolean);
      return Promise.all(names.map(async (name) => [`${name}${where}`, await machine.run(`docker logs --timestamps --tail 2000 '${name}' 2>&1`)] as const));
    };
    const logs = await Promise.all([ofOne(this.machine, ''), ...this.#others.map((machine) => ofOne(machine, ` on ${machine.name}`))]);
    return Object.fromEntries(logs.flat());
  }

  async close(): Promise<void> {
    for (const machine of [...this.#others, this.machine]) await machine.giveBack();
  }
}

/** The run's authority as the browser's switch takes it: the key whose certificates it trusts. */
export function trustedKey(): Promise<string> {
  return command('cat', [path.join(currentRun().folder, 'authority', 'intermediate.spki')]);
}
