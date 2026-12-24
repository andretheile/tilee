// A workspace that has projects of the person's: of packages from PyPI, or from a repository. A builder asks
// for one, the person says yes, and the workspace sets it up and says so.

import { createHash } from 'node:crypto';
import { Receiving, type Trigger } from './from-others.ts';
import { runnerKey } from './runner-key.ts';
import type { Answer, World } from './world.ts';

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The hashes of a package that no index has. */
const hashes = (...digits: string[]) => digits.map((digit) => ` --hash=sha256:${digit.repeat(64)}`).join('');
/** Three packages, and the same two versions later. */
export const LOCK = `garmin-sync==1.0.0${hashes('a', 'b')}\nrequests==2.32.0${hashes('c')}\nurllib3==2.2.0${hashes('d')}\n`;
export const NEXT_LOCK = `garmin-sync==1.1.0${hashes('e')}\nrequests==2.32.0${hashes('c')}\n`;
export const HOSTS = ['connect.garmin.com'];

/** What a builder asks for: a project of packages, as a tile of the library names it. */
export const PACKAGES = { kind: 'add', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK, hosts: HOSTS, purpose: 'Syncs the watch' };
export const REPOSITORY = { kind: 'add', name: 'garmin_sync', url: 'https://githost.test/alice/coach.git', commit: '1'.repeat(40), how: 'commit', hosts: HOSTS, fetchSecret: null, purpose: 'My coach', bytes: 10, fileCount: 1, locks: [] };

export class ProjectWorkspace {
  readonly #world: World;
  readonly #handle: string;
  /** What the server asks of the workspace. */
  readonly asks: Receiving;

  private constructor(world: World, handle: string, asks: Receiving) {
    [this.#world, this.#handle, this.asks] = [world, handle, asks];
  }

  static async of(world: World, handle: string): Promise<ProjectWorkspace> {
    return new ProjectWorkspace(world, handle, await Receiving.of(world, handle));
  }

  /** Each project has a user of its own here, as a project needs it that somebody else offered. */
  async separates(): Promise<void> {
    await this.#world.separateUsers(this.#handle);
    done(await this.#world.api('PUT', '/api/workspace/secrets', { token: this.#handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } }));
  }

  /** The person has this project, ready to be used. */
  async has(asked: Record<string, unknown> = PACKAGES): Promise<void> {
    const { id } = done(await this.#world.api('POST', '/api/workspace/projects/requests', { token: this.#handle, body: asked }), 201);
    done(await this.#world.api('POST', `/api/projects/requests/${id}/approve`, { as: this.#handle }), 202);
    await this.sets(await this.asks.asked('project-apply'));
  }

  /** The workspace set up what it was asked for, or it says why not. */
  async sets({ id }: Pick<Trigger, 'id'>, failure?: string): Promise<void> {
    done(await this.#world.api('POST', `/api/workspace/projects/requests/${id}/done`, { token: this.#handle, body: failure === undefined ? { ok: true } : { ok: false, message: failure } }));
  }

  /** How a project of packages stands in the workspace, by its own word. */
  async reports(state: 'building' | 'ready', lock: string | null = null): Promise<void> {
    done(await this.#world.api('PUT', '/api/workspace/projects/state', { token: this.#handle, body: { projects: [{ name: PACKAGES.name, state, commit: null, lock, env: state === 'ready' ? 'python' : null, message: null }] } }));
  }

  async removes(name: string): Promise<void> {
    done(await this.#world.api('DELETE', `/api/projects/${name}`, { as: this.#handle }));
  }

  /** The person's projects and what was asked for, as their settings show them. */
  async list(): Promise<{ projects: Record<string, any>[]; requests: Record<string, any>[] }> {
    return done(await this.#world.api('GET', '/api/projects', { as: this.#handle }));
  }

  async names(): Promise<string[]> {
    return (await this.list()).projects.map(({ name }) => name).sort();
  }
}

function done(answer: Answer<any>, status = 200): any {
  if (answer.status !== status) throw new Error(`${answer.status} instead of ${status}: ${answer.text}`);
  return answer.body;
}
