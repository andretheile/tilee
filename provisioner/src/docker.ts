// What the provisioner itself asks Docker: which containers, networks and volumes exist and what
// labels they carry, whether the image and the hub are there, and the deletion of volumes after the
// grace period. Everything else that changes Docker is done by scripts/add-workspace and
// scripts/remove-workspace. Each call is the docker program with an argument array, the environment
// of run.ts, a time limit and bounded output.

import { runProgram, type RunResult } from './run.ts';

/** What this provisioner puts on what it makes, `board.provisioned=<machine>`. */
export const PROVISIONED_LABEL = 'board.provisioned';
/** scripts/lib.sh: every workspace's container, network and volumes carry `board.workspace=<handle>`. */
export const WORKSPACE_LABEL = 'board.workspace';

export interface ContainerInfo {
  id: string;
  name: string;
  labels: Record<string, string>;
  running: boolean;
  /** The memory limit in bytes; 0 for none. */
  memory: number;
  image: string;
  /** When it last started (Docker's State.StartedAt; null when it never did), and its own time to stop (Config.StopTimeout; null for Docker's default). */
  startedAt: number | null;
  stopTimeout: number | null;
}

export interface VolumeInfo {
  name: string;
  labels: Record<string, string>;
  createdAt: string;
}

interface NetworkInfo {
  /** Docker's id: a network made again under the name is another one. */
  id: string;
  name: string;
  labels: Record<string, string>;
}

class DockerError extends Error {}

interface DockerOptions {
  program: string;
  env: Record<string, string>;
  timeoutMs?: number;
}

function labelsOf(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value !== 'object' || value === null) return out;
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) if (typeof v === 'string') out[key] = v;
  return out;
}

function asArray(text: string, what: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new DockerError(`docker ${what} gave no JSON`);
  }
  if (!Array.isArray(parsed)) throw new DockerError(`docker ${what} gave no list`);
  return parsed.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null);
}

/** Docker's State.StartedAt as a time; its zero time (never started) as null. */
function startedAt(value: unknown): number | null {
  if (typeof value !== 'string' || value.startsWith('0001-')) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Whether an inspect failed only for containers that do not exist. A Docker that cannot be reached
 * prints an empty list too and ends with the same code, and nobody may take that for an empty machine.
 */
function onlyMissing(r: RunResult): boolean {
  const said = r.stderr.split('\n').filter((line) => line.trim() !== '');
  return said.length > 0 && said.every((line) => /no such container/i.test(line));
}

/** What the checks need of one entry of `docker container inspect`. */
function containerInfo(c: Record<string, unknown>): ContainerInfo {
  const config = (c.Config ?? {}) as Record<string, unknown>;
  const state = (c.State ?? {}) as Record<string, unknown>;
  const host = (c.HostConfig ?? {}) as Record<string, unknown>;
  return {
    id: String(c.Id ?? ''),
    name: String(c.Name ?? '').replace(/^\//, ''),
    labels: labelsOf(config.Labels),
    running: state.Running === true,
    memory: typeof host.Memory === 'number' ? host.Memory : 0,
    image: String(c.Image ?? ''),
    startedAt: startedAt(state.StartedAt),
    stopTimeout: typeof config.StopTimeout === 'number' && Number.isInteger(config.StopTimeout) && config.StopTimeout >= 0 ? config.StopTimeout : null,
  };
}

export class Docker {
  private readonly opts: DockerOptions;

  constructor(opts: DockerOptions) {
    this.opts = opts;
  }

  async run(args: readonly string[]): Promise<RunResult> {
    return runProgram(this.opts.program, args, { env: this.opts.env, timeoutMs: this.opts.timeoutMs ?? 60_000, maxOutput: 32 * 1024 * 1024 });
  }

  private async must(args: readonly string[]): Promise<string> {
    const r = await this.run(args);
    if (r.code !== 0) throw new DockerError(`docker ${args.slice(0, 2).join(' ')} failed: ${(r.error ?? r.stderr ?? '').trim().split('\n').slice(-2).join(' ').slice(0, 300) || `exit ${r.code}`}`);
    return r.stdout;
  }

  private names(stdout: string): string[] {
    return stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  }

  /**
   * Every container of the machine, or only those that run: what a count or a budget is made of. It
   * costs Docker a description of each, so one container is asked for by its name (container).
   */
  async containers(which: 'all' | 'running' = 'all'): Promise<ContainerInfo[]> {
    const ids = this.names(await this.must(['container', 'ls', ...(which === 'all' ? ['--all'] : []), '--quiet', '--no-trunc']));
    if (ids.length === 0) return [];
    // One that went away between the two calls makes inspect fail for it alone: once more.
    for (let attempt = 0; ; attempt++) {
      const r = await this.run(['container', 'inspect', ...ids]);
      if (r.code === 0 || attempt >= 1) {
        if (r.code !== 0 && !onlyMissing(r)) throw new DockerError(`docker container inspect failed: ${(r.error ?? r.stderr).trim().slice(0, 300)}`);
        return asArray(r.stdout, 'container inspect').map(containerInfo);
      }
    }
  }

  /**
   * The container of that name or of that whole id; null only when Docker says there is none. Whoever
   * asks deletes volumes or ends an adoption on a null, so every other failure throws.
   */
  async container(nameOrId: string): Promise<ContainerInfo | null> {
    const r = await this.run(['container', 'inspect', nameOrId]);
    if (r.code !== 0) {
      if (onlyMissing(r)) return null;
      throw new DockerError(`docker container inspect failed: ${(r.error ?? r.stderr).trim().slice(0, 300)}`);
    }
    // Docker also takes the beginning of an id: a container found that way is not the one asked for.
    return asArray(r.stdout, 'container inspect').map(containerInfo).find((c) => c.name === nameOrId || c.id === nameOrId) ?? null;
  }

  async volumes(names: readonly string[]): Promise<VolumeInfo[]> {
    const existing = new Set(this.names(await this.must(['volume', 'ls', '--quiet'])));
    const wanted = names.filter((n) => existing.has(n));
    if (wanted.length === 0) return [];
    return asArray(await this.must(['volume', 'inspect', ...wanted]), 'volume inspect').map((v) => ({
      name: String(v.Name ?? ''),
      labels: labelsOf(v.Labels),
      createdAt: String(v.CreatedAt ?? ''),
    }));
  }

  async networks(names: readonly string[]): Promise<NetworkInfo[]> {
    const existing = new Set(this.names(await this.must(['network', 'ls', '--no-trunc', '--format', '{{.Name}}'])));
    const wanted = names.filter((n) => existing.has(n));
    if (wanted.length === 0) return [];
    return asArray(await this.must(['network', 'inspect', ...wanted]), 'network inspect').map((n) => ({ id: String(n.Id ?? ''), name: String(n.Name ?? ''), labels: labelsOf(n.Labels) }));
  }

  /** The image's id when it is there, null when it is not. Never pulls. */
  async imageId(reference: string): Promise<string | null> {
    const r = await this.run(['image', 'inspect', '--format', '{{.Id}}', reference]);
    if (r.code === 0) return r.stdout.trim() || null;
    if (/no such image/i.test(r.stderr)) return null;
    throw new DockerError(`docker image inspect failed: ${(r.error ?? r.stderr).trim().slice(0, 300)}`);
  }

  /**
   * Stops one container by its id, giving it `seconds` to end before Docker kills it; whether it
   * ended by itself (false when Docker had to kill it, exit code 137).
   */
  async stopContainer(id: string, seconds: number): Promise<{ clean: boolean }> {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new DockerError('not a container id');
    // Within the 60 seconds every call to Docker has (STOP_SECONDS_MOST of provisioner.ts).
    await this.must(['stop', '--time', String(seconds), id]);
    const code = await this.run(['container', 'inspect', '--format', '{{.State.ExitCode}}', id]);
    return { clean: code.code !== 0 || code.stdout.trim() !== '137' };
  }

  /** Starts one container by its id, as it is: its image, mounts, limits and networks stay. */
  async startContainer(id: string): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new DockerError('not a container id');
    await this.must(['start', id]);
  }

  async removeVolume(name: string): Promise<void> {
    // Without --force: Docker refuses a volume that a container still uses, whatever state it is in.
    await this.must(['volume', 'rm', name]);
  }
}
