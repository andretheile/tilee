// The machine that a server's own workspaces run on, played by a stand-in for its provisioner: workspaces
// that fall asleep when nothing goes on, and wake when they are needed.

import path from 'node:path';
import { expect } from 'vitest';
import { triggers } from './connector-world.ts';
import { tempDir } from './folders.ts';
import { StandInProvisioner, type StandInJob } from './stand-in-provisioner.ts';
import type { BoardResponse, WorkspaceStatus } from './types.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

const MEMORY = 1610612736;
export const MINUTE = 60_000;
/** How long nothing has to go on before a workspace falls asleep. */
export const SLEEP_AFTER_MS = 30 * MINUTE;

/** A server with these people, whose workspaces run on its machine, each with its runner. */
export async function peopled(handles: string[], options: WorldOptions = {}): Promise<{ world: World; machine: Machine }> {
  const world = await Machine.world(options);
  for (const handle of handles) await world.addUser(handle);
  return { world, machine: await Machine.connect(world, ...handles) };
}

/** What a page was told of its person's workspace, in a word each time. */
export function told(page: EventStream): string[] {
  return page.events.filter((e) => e.event === 'workspace').map((e) => {
    const { online, sleep } = e.data as WorkspaceStatus;
    return [sleep?.state, sleep?.failed, online ? 'online' : null].filter(Boolean).join(' ');
  });
}

/** A page is closed, and the server knows it. */
export async function closes(world: World, page: EventStream): Promise<void> {
  page.close();
  await world.settled();
  await new Promise((resolve) => setTimeout(resolve, 100));
}

/** The server looks at its workspaces again and again until this is over, as it does by itself. */
export async function looking<T>(world: World, what: Promise<T>): Promise<T> {
  let over = false;
  const ends = what.finally(() => (over = true));
  while (!over) {
    await world.round('sleep');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return ends;
}

export class Machine {
  provisioner: StandInProvisioner;
  readonly #world: World;
  readonly #runners = new Map<string, EventStream>();
  /** The questions that a runner answered, and the jobs that ended. */
  readonly #over = new Set<string>();

  private constructor(world: World, provisioner: StandInProvisioner) {
    this.#world = world;
    this.provisioner = provisioner;
  }

  /** A server with a provisioner to come. */
  static async world(options: WorldOptions = {}): Promise<World> {
    return createWorld(await Machine.settings(options));
  }

  /** What such a server has set, for a world that has something else besides. */
  static async settings({ env, waits, ...options }: WorldOptions = {}): Promise<WorldOptions> {
    const socket = path.join(await tempDir('tilee-machine-'), 'hub.sock');
    return { ...options, env: { PROVISIONER_SOCKET: socket, SLEEP_AFTER: '30', ...env }, waits: { 'sleep-young': 0, ...waits } };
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

  /** What the connected runner was asked: whether its workspace can stop. */
  asked(handle: string): { id: string }[] {
    return triggers(this.stream(handle), 'sleep');
  }

  /** The runner answers the question that it was asked, or is asked next. */
  async answers(handle: string, yes: boolean, why = ''): Promise<void> {
    const { id } = await waitFor(() => this.asked(handle).find((question) => !this.#over.has(question.id)));
    this.#over.add(id);
    expect(await this.#world.answer(handle, id, yes, why)).toBe(200);
  }

  /** The runner says that it is in the middle of something, and its workspace stays. */
  async stays(handle: string): Promise<void> {
    await this.answers(handle, false, 'busy');
    await waitFor(async () => (await this.state(handle)) === 'awake');
  }

  /** The newest job of this kind for this workspace that did not end yet. */
  nextJob(type: StandInJob['type'], handle: string): Promise<StandInJob> {
    return waitFor(() => this.jobs(type, handle).findLast((job) => !this.#over.has(job.id)));
  }

  /** Carries out the next job of this kind; `meanwhile` happens after it took it on. */
  async carryOut(type: StandInJob['type'], handle: string, meanwhile: () => void = () => {}): Promise<StandInJob> {
    const job = await this.nextJob(type, handle);
    this.#over.add(job.id);
    expect((await this.provisioner.step(job.id, 'accepted')).status).toBe(200);
    meanwhile();
    expect((await this.provisioner.done(job.id, true, null, type === 'stop' ? 'stopped' : 'started')).status).toBe(200);
    return job;
  }

  /** The machine cannot start the workspace that the server asked it for. */
  async cannotStart(handle: string, code: 'start_failed' | 'memory_budget'): Promise<void> {
    const job = await this.nextJob('start', handle);
    this.#over.add(job.id);
    expect((await this.provisioner.done(job.id, false, code, 'it did not go')).status).toBe(200);
  }

  /** Time passes, and the server looks at its workspaces, as it does by itself every few seconds. */
  async passes(ms: number): Promise<void> {
    await this.#world.pass(ms);
    await this.#world.round('sleep');
  }

  /** The time before falling asleep passes with nothing to do: once to start the clock, once after it. */
  async idle(ms = SLEEP_AFTER_MS + 1000): Promise<void> {
    await this.#world.round('sleep');
    await this.passes(ms);
  }

  /** Nothing goes on for long enough and the runner says yes: the stop that the machine is given then. */
  async dozes(handle: string, ms?: number): Promise<StandInJob> {
    const before = this.jobs('stop', handle).length;
    await this.idle(ms);
    await this.answers(handle, true);
    return waitFor(() => this.jobs('stop', handle)[before]);
  }

  /** Nothing goes on for long enough, and the machine stops the workspace. */
  async fallAsleep(handle: string): Promise<void> {
    await this.dozes(handle);
    await this.stops(handle);
  }

  /** The server took this stop back, and the workspace is awake: a machine that takes it on now is told to leave it. */
  async tookBack({ id, handle }: StandInJob): Promise<void> {
    expect(await this.state(handle)).toBe('awake');
    expect(await this.#world.admin('jobs')).toMatch(new RegExp(`${id} +stop +${handle} +failed .*not_needed`));
    const late = await this.provisioner.step(id, 'accepted');
    expect([late.status, late.body.error.code]).toEqual([409, 'job_ended']);
  }

  /** The machine stops the workspace that the server asked it to stop. */
  async stops(handle: string): Promise<void> {
    await this.carryOut('stop', handle, () => this.runnerDown(handle));
    expect(await this.state(handle)).toBe('asleep');
  }

  /** The machine starts the workspace that the server asked it for, and its runner connects. */
  async wake(handle: string): Promise<EventStream> {
    await this.carryOut('start', handle);
    const stream = await this.runner(handle);
    expect(await this.state(handle)).toBe('awake');
    return stream;
  }

  /** What the person's page says of their workspace. */
  async status(handle: string): Promise<WorkspaceStatus> {
    return (await this.#world.api<BoardResponse>('GET', '/api/board', { as: handle })).body.workspace!;
  }

  async state(handle: string): Promise<string | undefined> {
    return (await this.status(handle)).sleep?.state;
  }

  disconnect(): Promise<void> {
    return this.provisioner.disconnect();
  }

  /** The provisioner goes away while the server runs, and the server knows it. */
  async leaves(): Promise<void> {
    const gone = () => this.#world.logged('provision.disconnected').length;
    const before = gone();
    await this.disconnect();
    await waitFor(async () => (await this.#world.caughtUp(), gone() > before));
  }

  /** The provisioner connects again, as after a restart of either: it has the jobs that it is given from now on. */
  async returns(): Promise<void> {
    await this.disconnect();
    this.provisioner = new StandInProvisioner(this.provisioner.socketPath, this.provisioner.token);
    expect(await this.provisioner.connect()).toBe(200);
  }

  /** The server ends, without its machine and the runners, and starts again after `meanwhile`. */
  async restarts(meanwhile: () => void | Promise<unknown> = () => {}): Promise<void> {
    await this.disconnect();
    for (const handle of [...this.#runners.keys()]) this.runnerDown(handle);
    await this.#world.restart(async () => void (await meanwhile()));
  }
}
