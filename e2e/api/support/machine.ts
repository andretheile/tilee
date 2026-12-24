// The machine that a server's own workspaces run on, played by a stand-in for its provisioner: workspaces
// that fall asleep when nothing goes on, and wake when they are needed.

import path from 'node:path';
import { expect } from 'vitest';
import { tempDir } from './folders.ts';
import { StandInProvisioner, type StandInJob } from './stand-in-provisioner.ts';
import type { BoardResponse, WorkspaceStatus } from './types.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

const MEMORY = 1610612736;
/** How long nothing has to go on before a workspace falls asleep. */
export const SLEEP_AFTER_MS = 30 * 60_000;

export class Machine {
  readonly provisioner: StandInProvisioner;
  readonly #world: World;
  readonly #runners = new Map<string, EventStream>();
  readonly #carriedOut = new Set<string>();

  private constructor(world: World, provisioner: StandInProvisioner) {
    this.#world = world;
    this.provisioner = provisioner;
  }

  /** A server with a provisioner to come. */
  static async world({ env, waits, ...options }: WorldOptions = {}): Promise<World> {
    const socket = path.join(await tempDir('tilee-machine-'), 'hub.sock');
    return createWorld({ ...options, env: { PROVISIONER_SOCKET: socket, SLEEP_AFTER: '30', ...env }, waits: { 'sleep-young': 0, ...waits } });
  }

  /** The provisioner connects, and has these people's workspaces, each running and with its runner. */
  static async connect(world: World, ...handles: string[]): Promise<Machine> {
    const provisioner = new StandInProvisioner(world.env.PROVISIONER_SOCKET!, (await world.admin('provisioner-token')).trim());
    expect(await provisioner.connect()).toBe(200);
    const machine = new Machine(world, provisioner);
    await machine.has(handles.map((handle) => ({ handle })));
    for (const handle of handles) await machine.runner(handle);
    return machine;
  }

  /** Says what runs on it. */
  async has(workspaces: { handle: string; running?: boolean; sleep?: boolean }[]): Promise<void> {
    const res = await this.provisioner.inventory({
      machine: 'main',
      workspaces: workspaces.map(({ handle, running = true, sleep = true }) => ({ handle, running, managed: true, memory: MEMORY, deleteAt: null, sleep })),
      capacity: { maxWorkspaces: 8, workspaces: workspaces.length, memoryBudget: '12g', memoryCommitted: workspaces.length * MEMORY },
    });
    expect(res.status, res.text).toBe(200);
  }

  /** The runner of a workspace connects, in the place of the one before. */
  async runner(handle: string): Promise<EventStream> {
    this.#runners.get(handle)?.close();
    const stream = await this.#world.runner(handle);
    this.#runners.set(handle, stream);
    return stream;
  }

  /** The stream of the runner that is connected. */
  stream(handle: string): EventStream {
    const stream = this.#runners.get(handle);
    if (!stream) throw new Error(`no runner of ${handle} is connected`);
    return stream;
  }

  runnerDown(handle: string): void {
    this.#runners.get(handle)?.close();
    this.#runners.delete(handle);
  }

  jobs(type: StandInJob['type'], handle: string): StandInJob[] {
    return this.provisioner.jobs.filter((job) => job.type === type && job.handle === handle);
  }

  /** The next job of this kind for this workspace that was not carried out yet. */
  nextJob(type: StandInJob['type'], handle: string): Promise<StandInJob> {
    return waitFor(() => this.jobs(type, handle).find((job) => !this.#carriedOut.has(job.id)));
  }

  /** Carries out the next job of this kind; `meanwhile` happens after it took it on. */
  async carryOut(type: StandInJob['type'], handle: string, meanwhile: () => void = () => {}): Promise<StandInJob> {
    const job = await this.nextJob(type, handle);
    this.#carriedOut.add(job.id);
    expect((await this.provisioner.step(job.id, 'accepted')).status).toBe(200);
    meanwhile();
    expect((await this.provisioner.done(job.id, true, null, type === 'stop' ? 'stopped' : 'started')).status).toBe(200);
    return job;
  }

  /** The next start is refused, or fails. */
  async cannotStart(handle: string, code: string): Promise<void> {
    const job = await this.nextJob('start', handle);
    this.#carriedOut.add(job.id);
    expect((await this.provisioner.done(job.id, false, code, 'it did not go')).status).toBe(200);
  }

  /** The time before falling asleep passes with nothing to do: once to start the clock, once after it. */
  async idle(ms = SLEEP_AFTER_MS + 1000): Promise<void> {
    await this.#world.round('sleep');
    await this.#world.pass(ms);
    await this.#world.round('sleep');
  }

  /** Nothing goes on for long enough: the runner says yes to the question, and the machine stops the workspace. */
  async fallAsleep(handle: string): Promise<void> {
    const runner = this.stream(handle);
    const asked = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'sleep').map((e) => e.data as { id: string });
    const before = asked().length;
    await this.idle();
    const ask = await waitFor(() => asked()[before]);
    expect(await this.#world.answer(handle, ask.id, true)).toBe(200);
    await this.carryOut('stop', handle, () => this.runnerDown(handle));
    expect((await this.status(handle)).sleep?.state).toBe('asleep');
  }

  /** The machine starts the workspace that the server asked it for, and its runner connects. */
  async wake(handle: string): Promise<EventStream> {
    await this.carryOut('start', handle);
    const stream = await this.runner(handle);
    expect((await this.status(handle)).sleep?.state).toBe('awake');
    return stream;
  }

  /** What the person's page says of their workspace. */
  async status(handle: string): Promise<WorkspaceStatus> {
    return (await this.#world.api<BoardResponse>('GET', '/api/board', { as: handle })).body.workspace!;
  }

  disconnect(): Promise<void> {
    return this.provisioner.disconnect();
  }
}
