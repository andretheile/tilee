// Workspaces in which agents run: a run of somebody's chat or of a routine, with the token that its
// processes have, and its end, as a runner has them.

import { haveClaude } from './board.ts';
import type { Conversation } from './types.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

export interface AgentRun {
  run: string;
  token: string;
  /** What the agent is asked, as its runner gets it. */
  prompt: string;
}

export class Agents {
  readonly #world: World;
  readonly #runners = new Map<string, EventStream>();
  /** The runs that were given out. */
  readonly #seen = new Set<string>();

  constructor(world: World) {
    this.#world = world;
  }

  /** These people's workspaces connect, with Claude Code signed in. */
  static async of(world: World, ...handles: string[]): Promise<Agents> {
    const agents = new Agents(world);
    await haveClaude(world, ...handles);
    for (const handle of handles) agents.#runners.set(handle, await world.runner(handle));
    return agents;
  }

  /** The person writes to their chat, and the run that answers has begun. */
  async chat(handle: string, conversation: Conversation = 'assistant', text = 'Put milk on the list'): Promise<AgentRun> {
    return this.#begun(handle, await this.#world.api('POST', '/api/chat/messages', { as: handle, body: { text, conversation } }));
  }

  /** A new routine of the person's own that runs now; `more` of what a routine has, such as `writes`. */
  async routine(handle: string, more: Record<string, unknown> = {}): Promise<AgentRun> {
    return this.runs(handle, await this.newRoutine(handle, more));
  }

  /** A new routine of the person's own: its id. */
  async newRoutine(handle: string, more: Record<string, unknown> = {}): Promise<string> {
    const made = await this.#world.api('POST', '/api/routines', { as: handle, body: { title: 'Lists', prompt: 'Keep the lists.', schedule: { kind: 'every', minutes: 60 }, ...more } });
    if (made.status !== 201) throw new Error(`the routine was refused: ${made.text}`);
    return made.body.id;
  }

  /** A routine runs now. */
  async runs(handle: string, routine: string): Promise<AgentRun> {
    return this.#begun(handle, await this.#world.api('POST', `/api/routines/${routine}/run`, { as: handle }));
  }

  async #begun(handle: string, { status, body, text }: { status: number; body: any; text: string }): Promise<AgentRun> {
    if (status !== 202) throw new Error(`no run: ${status} ${text}`);
    return this.#taken(handle, (run) => run === body.run.id);
  }

  /** What the person's workspace is told. */
  runner(handle: string): EventStream {
    return this.#runners.get(handle)!;
  }

  /** The person's workspace is away from now on. */
  async leaves(handle: string): Promise<void> {
    this.runner(handle).close();
    await waitFor(async () => !(await this.#world.online(handle)));
  }

  /** How many runs the person's workspace was asked for so far. */
  asked(handle: string): number {
    return this.runner(handle).events.filter(({ event, data }) => event === 'trigger' && (data as { type: string }).type === 'agent-run').length;
  }

  /** The run that something else began for the person, such as their message in Telegram. */
  comes(handle: string): Promise<AgentRun> {
    return this.#taken(handle, (run) => !this.#seen.has(run));
  }

  async #taken(handle: string, which: (run: string) => boolean): Promise<AgentRun> {
    const { data } = await this.runner(handle).waitFor(({ event, data }) => event === 'trigger' && (data as { type: string }).type === 'agent-run' && which((data as { run: string }).run));
    const { id, run, runToken, prompt } = data as { id: string; run: string; runToken: string; prompt: string };
    this.#seen.add(run);
    await this.#world.answer(handle, id, true);
    return { run, token: runToken, prompt };
  }

  /** The run ends well, with this answer; `more` of what a runner says of an end, such as the tiles it changed. */
  async end(handle: string, run: Pick<AgentRun, 'run'>, text = 'Done.', more: Record<string, unknown> = {}): Promise<void> {
    const ended = await this.tryEnd(handle, run, { ok: true, text, error: null, commit: null, ...more });
    if (ended.status !== 200) throw new Error(`the end was refused: ${ended.text}`);
  }

  tryEnd(handle: string, { run }: Pick<AgentRun, 'run'>, said: Record<string, unknown>): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/workspace/runs/${run}/events`, { token: handle, body: { events: [{ type: 'end', ...said }] } });
  }
}
