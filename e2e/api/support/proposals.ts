// New contents for a tile that wait for the person's yes: as the run of an agent proposes them, and as the
// person's page has them.

import { Agents, type AgentRun } from './agents.ts';
import type { NoticesResponse, ProposedContents, ProposedResponse } from './types.ts';
import type { Answer, World } from './world.ts';

/** What a list of this kind holds. */
export const items = (...names: string[]) => ({ items: names.map((text) => ({ id: text, text, done: false })) });

export class Proposals {
  readonly agents: Agents;
  readonly #world: World;

  constructor(world: World, agents: Agents) {
    [this.#world, this.agents] = [world, agents];
  }

  /** These people's workspaces connect, with an agent that answers their chat. */
  static async of(world: World, ...handles: string[]): Promise<Proposals> {
    return new Proposals(world, await Agents.of(world, ...handles));
  }

  /** The run proposes `data` for a tile, `todo` unless `more` names another, over what is in none yet unless `more` has its `base`. */
  tryPropose(by: AgentRun, data: unknown, more: Record<string, unknown> = {}, run = by.run): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/workspace/runs/${run}/propose`, { token: by.token, body: { widget: 'todo', base: null, from: 'plan.jpg', data, ...more } });
  }

  /** The same in a new run of the person's chat, or in `by`, which ends then; what the run was told. */
  async propose(handle: string, data: unknown, more: Record<string, unknown> = {}, by?: AgentRun): Promise<{ id: number; replaced: number; changes: ProposedContents['changes'] }> {
    const run = by ?? (await this.agents.chat(handle));
    const made = await this.tryPropose(run, data, more);
    if (made.status !== 201) throw new Error(`the proposal was refused: ${made.text}`);
    await this.agents.end(handle, run);
    return made.body;
  }

  /** What was proposed to the person, the last one first, with what became of it. */
  async list(as = 'alice'): Promise<ProposedContents[]> {
    const listed = await this.#world.api<ProposedResponse>('GET', '/api/proposed', { as });
    if (listed.status !== 200) throw new Error(listed.text);
    return listed.body.proposed;
  }

  /** The proposed contents themselves. */
  look(id: number, as = 'alice'): Promise<Answer<any>> {
    return this.#world.api('GET', `/api/proposed/${id}`, { as });
  }

  /** The person takes it over, undoes that, or closes it with a no or, with `body`, by asking for it once more. */
  answer(id: number, what: 'take' | 'undo' | 'close', as = 'alice', body: unknown = { take: undefined, undo: {}, close: { answer: 'no' } }[what]): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/proposed/${id}/${what}`, { as, body });
  }

  /** What of it waits in the person's bell. */
  async waiting(as = 'alice'): Promise<NoticesResponse['notices']> {
    return (await this.#world.api<NoticesResponse>('GET', '/api/notices', { as })).body.notices.filter(({ kind }) => kind === 'proposed-data');
  }
}
