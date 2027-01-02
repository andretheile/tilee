// What one run of the journeys shares, made before the first test and removed after the last: the
// images, the server's image, a certificate authority, and the network between the servers.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../../support/hub.ts';
import { docker, removeContainers } from './docker.ts';

const HERE = path.join(ROOT, 'e2e', 'journeys', 'support');
const NO_AGENTS = ['CLAUDE', 'CODEX', 'GROK', 'ANTIGRAVITY', 'COPILOT', 'OPENCODE'].flatMap((cli) => ['--build-arg', `WITH_${cli}=0`]);

/**
 * The images of a Tilee: `as` is the name the scripts look for on a server, `file` what it is built
 * from. A new part of Tilee with an image of its own gets a line here. The variable JOURNEYS_<NAME>
 * names an image to take instead of building one, such as a published release's.
 */
const IMAGES = [
  { name: 'hub', as: 'board-hub:latest', file: 'docker/hub.Dockerfile' },
  { name: 'link', as: 'board-link:latest', file: 'docker/link.Dockerfile' },
  { name: 'provisioner', as: 'board-provisioner:latest', file: 'docker/provisioner.Dockerfile' },
  { name: 'server', as: 'board-server:latest', file: 'docker/server.Dockerfile' },
  { name: 'workspace', as: 'board-workspace:latest', file: 'docker/workspace.Dockerfile', args: NO_AGENTS },
] as const;

/** What the workers are told of the run, in the environment variable JOURNEYS_RUN. */
export interface Run {
  id: string;
  /** Holds images.tar and authority/, which every server reads. */
  folder: string;
  machine: string;
  network: string;
  /** Each image's name in images.tar and the one the scripts look for. */
  images: { from: string; as: string }[];
}

export function currentRun(): Run {
  const run = process.env.JOURNEYS_RUN;
  if (!run) throw new Error('the journeys run only with their own configuration: pnpm journeys');
  return JSON.parse(run) as Run;
}

/** Every Docker object of a run carries this label, and goes with it. */
export const label = (id: string) => `tilee.journeys=${id}`;

async function build(tag: string, file: string, args: readonly string[] = []): Promise<string> {
  const started = Date.now();
  await docker(['build', '--quiet', '--tag', tag, '--file', path.join(ROOT, file), ...args, ROOT], { timeoutMs: 30 * 60_000 });
  console.log(`${file}: ${((Date.now() - started) / 1000).toFixed(0)} s`);
  return tag;
}

export default async function setUp(): Promise<() => Promise<void>> {
  const id = randomBytes(4).toString('hex');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-journeys-'));
  const network = `tilee-journeys-${id}`;
  const tearDown = async () => {
    const left = (await docker(['ps', '--all', '--quiet', '--filter', `label=${label(id)}`])).split('\n').filter(Boolean);
    if (left.length > 0) await removeContainers(left);
    await docker(['network', 'rm', '--force', network]);
    fs.rmSync(folder, { recursive: true, force: true });
  };
  try {
    const [machine, caddy, ...built] = await Promise.all([
      build('tilee-journeys/machine', 'e2e/journeys/support/machine.Dockerfile'),
      caddyImage(),
      ...IMAGES.map(async (image) => {
        const given = process.env[`JOURNEYS_${image.name.toUpperCase()}`];
        return { as: image.as as string, from: given || (await build(`tilee-journeys/${image.name}`, image.file, 'args' in image ? image.args : [])) };
      }),
    ]);
    const workspace = built.find((image) => image.as === 'board-workspace:latest')!;
    workspace.from = await build('tilee-journeys/workspace-with-stand-ins', 'e2e/journeys/support/workspace.Dockerfile', ['--build-arg', `WORKSPACE=${workspace.from}`]);
    const agents = process.env.JOURNEYS_AGENTS;
    if (agents) built.push({ as: 'board-workspace:agents', from: await build('tilee-journeys/workspace-with-agents', 'e2e/journeys/support/agents.Dockerfile', ['--build-arg', `WORKSPACE=${agents}`]) });

    const images = [...built, { from: caddy, as: caddy }];
    const authority = path.join(folder, 'authority');
    fs.mkdirSync(authority);
    await Promise.all([
      docker(['save', '--output', path.join(folder, 'images.tar'), ...images.map((image) => image.from)]),
      docker(['run', '--rm', '--entrypoint', '/authority.sh', '--volume', `${HERE}/authority.sh:/authority.sh:ro`, '--volume', `${authority}:/authority`, machine, '/authority']),
      connect(id, network),
    ]);
    process.env.JOURNEYS_RUN = JSON.stringify({ id, folder, machine, network, images } satisfies Run);
    return tearDown;
  } catch (error) {
    await tearDown();
    throw error;
  }
}

/**
 * The network between the servers, with addresses that count as public (the hub fetches from no private
 * one: crates/net/src/guard.rs) and that no server of anybody has: 192.31.196.0/24 is set aside for the
 * AS112 project's own use. A run takes 32 of them, the first that no other run on this computer has.
 */
async function connect(id: string, network: string): Promise<void> {
  for (let first = 0; ; first += 32) {
    try {
      await docker(['network', 'create', '--label', label(id), '--subnet', `192.31.196.${first}/27`, network]);
      return;
    } catch (error) {
      if (first === 224 || !String(error).includes('overlaps')) throw error;
    }
  }
}

/** Caddy's image as compose/proxy.yaml names it. */
async function caddyImage(): Promise<string> {
  const image = /image: (caddy:\S+)/.exec(fs.readFileSync(path.join(ROOT, 'compose/proxy.yaml'), 'utf8'))?.[1];
  if (!image) throw new Error('compose/proxy.yaml names no image of Caddy');
  await docker(['pull', '--quiet', image]);
  return image;
}
