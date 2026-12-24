// A server that has a workspace made on a machine of its own for everybody who is invited, with ruth as its
// administrator; its machines, each with a stand-in for its provisioner; and what each side is told of it.

import path from 'node:path';
import { expect } from 'vitest';
import { tempDir } from './folders.ts';
import { StandInProvisioner, type StandInJob } from './stand-in-provisioner.ts';
import type { AdminAccountsResponse, OnboardingResponse, WorkspaceSetup } from './types.ts';
import type { EventStream } from './wire.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** A job as it is kept. */
interface KeptJob {
  id: string;
  type: StandInJob['type'];
  state: 'queued' | 'sent' | 'held' | 'accepted' | 'done' | 'failed';
  step: string | null;
  code: string | null;
  attempts: number;
  machine: string | null;
}

export class Making {
  readonly world: World;

  private constructor(world: World) {
    this.world = world;
  }

  static async world({ env, ...options }: WorldOptions = {}): Promise<Making> {
    const socket = path.join(await tempDir('tilee-machine-'), 'hub.sock');
    const world = await createWorld({ ...options, env: { ADMINS: 'ruth', MAX_WORKSPACES: '100', PROVISIONER_SOCKET: socket, ...env } });
    await world.addUser('ruth');
    return new Making(world);
  }

  /** The provisioner of a machine connects: with a new token, or with the one that an earlier one had. */
  async machine(name = 'main', token?: string): Promise<StandInProvisioner> {
    const provisioner = new StandInProvisioner(this.world.env.PROVISIONER_SOCKET!, token ?? (await this.world.admin('provisioner-token', name)).trim());
    expect(await provisioner.connect()).toBe(200);
    return provisioner;
  }

  /** The provisioner goes away and comes back, and has the jobs that it is given then. */
  async again(provisioner: StandInProvisioner): Promise<StandInProvisioner> {
    await this.leaves(provisioner);
    return this.machine(undefined, provisioner.token);
  }

  /** The provisioner goes away, and the server knows it. */
  async leaves(provisioner: StandInProvisioner): Promise<void> {
    const gone = () => this.world.logged('provision.disconnected').length;
    const before = gone();
    await provisioner.disconnect();
    await expect.poll(async () => (await this.world.caughtUp(), gone())).toBeGreaterThan(before);
  }

  /** Somebody makes an account with an invitation of ruth's, signed in here. */
  async joins(handle: string): Promise<void> {
    const { world } = this;
    const { status, body, text } = await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: { note: handle } });
    expect(status, text).toBe(201);
    const joined = await world.api('POST', `/api/invites/${body.link.split('/').at(-1)}/accept`, { body: { handle, name: 'Pia Example', password: 'correct horse battery staple' } });
    expect(joined.status, joined.text).toBe(201);
    await world.session(handle);
  }

  /** The same, and this machine is given the job to make their workspace. */
  async given(handle: string, to: StandInProvisioner): Promise<StandInJob> {
    const from = to.jobs.length;
    await this.joins(handle);
    return to.waitForJob((job) => job.handle === handle, 4000, from);
  }

  /** The same, and it makes it. The runner is still to come. */
  async made(handle: string, on: StandInProvisioner): Promise<StandInJob> {
    const job = await this.given(handle, on);
    await this.makes(job, on);
    return job;
  }

  async makes({ id }: StandInJob, on: StandInProvisioner): Promise<void> {
    await on.steps(id);
    expect((await on.done(id, true)).status).toBe(200);
  }

  /** The runner of a workspace connects with the token that the machine was given for it. */
  runner({ token }: StandInJob): Promise<EventStream> {
    return this.world.events('/api/workspace/triggers', { headers: { authorization: `Bearer ${token}` } });
  }

  /** Whether a workspace token still counts. */
  async counts(token: string | undefined): Promise<boolean> {
    return (await this.world.api('GET', '/api/check', { headers: { authorization: `Bearer ${token}` } })).status !== 401;
  }

  /** What their page says of the making. */
  async setup(handle: string): Promise<WorkspaceSetup> {
    return (await this.world.api<OnboardingResponse>('GET', '/api/onboarding', { as: handle })).body.workspace;
  }

  /** What the administrators' list says of it. */
  async listed(handle: string): Promise<AdminAccountsResponse['accounts'][number]['workspace']> {
    const { accounts } = (await this.world.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as: 'ruth' })).body;
    return accounts.find((account) => account.handle === handle)!.workspace;
  }

  /** The newest job for their workspace. */
  job(handle: string): KeptJob {
    return this.world.db.prepare('SELECT id, type, state, step, code, attempts, machine FROM workspace_jobs WHERE handle = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(handle) as unknown as KeptJob;
  }

  /** Time passes, and the server looks at its jobs. */
  async passes(ms: number): Promise<void> {
    await this.world.pass(ms);
    await this.world.round('provisioning');
  }

  retry(handle: string) {
    return this.world.api<{ job: string; error: { code: string } }>('POST', `/api/admin/workspaces/${handle}/retry`, { as: 'ruth' });
  }
}
