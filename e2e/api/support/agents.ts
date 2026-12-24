// Workspaces in which agents run: a run of somebody's chat or of a routine, with the token that its
// processes have, and its end, as a runner has them.

import { haveClaude } from './board.ts';
import type { Conversation } from './types.ts';
import type { EventStream } from './wire.ts';
import type { World } from './world.ts';

export interface AgentRun {
  run: string;
  token: string;
}

export class Agents {
  readonly #world: World;
  readonly #runners = new Map<string, EventStream>();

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
    const made = await this.#world.api('POST', '/api/routines', { as: handle, body: { title: 'Lists', prompt: 'Keep the lists.', schedule: { kind: 'every', minutes: 60 }, ...more } });
    if (made.status !== 201) throw new Error(`the routine was refused: ${made.text}`);
    return this.#begun(handle, await this.#world.api('POST', `/api/routines/${made.body.id}/run`, { as: handle }));
  }

  async #begun(handle: string, { status, body, text }: { status: number; body: any; text: string }): Promise<AgentRun> {
    if (status !== 202) throw new Error(`no run: ${status} ${text}`);
    const run: string = body.run.id;
    const { data } = await this.#runners.get(handle)!.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === run);
    const trigger = data as { id: string; runToken: string };
    await this.#world.answer(handle, trigger.id, true);
    return { run, token: trigger.runToken };
  }

  /** The run ends well. */
  async end(handle: string, { run }: AgentRun): Promise<void> {
    const { status, text } = await this.#world.api('POST', `/api/workspace/runs/${run}/events`, { token: handle, body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });
    if (status !== 200) throw new Error(`the end was refused: ${text}`);
  }
}
