// A person who is asked which tables of their workspace's database its assistant may write, and the runner, which
// knows what the tables are and keeps the rights.

import { expect } from 'vitest';
import { triggers } from './connector-world.ts';
import { separates } from './database-world.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

/** What the workspace says of the table "plans". */
export const PLANS = {
  ...{ table: 'plans', exists: true, oid: 16401, kind: 'table', rows: 12, columns: [{ name: 'id', type: 'integer' }, { name: 'day', type: 'date' }] },
  ...{ rules: 0, children: ['plans_old'], cascades: [{ from: 'laps', on: 'delete', action: 'cascade' }], shape: 'a'.repeat(64) },
};
type Results = { table: string; oid: number; held: boolean; [more: string]: unknown }[];

export class Tables {
  readonly #world: World;
  readonly handle: string;
  runner: EventStream;

  private constructor(world: World, handle: string, runner: EventStream) {
    this.#world = world;
    this.handle = handle;
    this.runner = runner;
  }

  static async of(world: World, handle: string): Promise<Tables> {
    await separates(world, handle);
    return new Tables(world, handle, await world.runner(handle));
  }

  /** The runner goes away. */
  async leaves(): Promise<void> {
    this.runner.close();
    await expect.poll(async () => (await this.#world.api('GET', '/api/kept', { as: this.handle })).body.reason).toBe('workspace_offline');
  }

  async returns(): Promise<void> {
    this.runner = await this.#world.runner(this.handle);
  }

  /** Asks the person for these rights, as themselves unless a run does, while the workspace says of the table what `says` is. */
  async asks(privileges: string[], says: unknown = { table: PLANS }, init: object = { as: this.handle }): Promise<Answer<any>> {
    const before = triggers(this.runner, 'db-assistant-table').length;
    const answer = this.#world.api('POST', '/api/db/assistant-grants', { ...init, body: { table: 'plans', privileges } });
    const { id, table } = await waitFor(() => triggers(this.runner, 'db-assistant-table')[before]);
    expect(table).toBe('plans');
    await this.#world.api('POST', `/api/workspace/assistant-answers/${id}`, { token: this.handle, body: says });
    return answer;
  }

  /** What the page reads. */
  async read(): Promise<any> {
    return (await this.#world.api('GET', '/api/db/assistant-grants', { as: this.handle })).body;
  }
  /** What it shows of "plans". */
  async plans(): Promise<any> {
    return (await this.read()).grants.find(({ table }: { table: string }) => table === 'plans');
  }

  /** The person says yes to the question that they were shown. */
  allows({ wants, wantsOid, wantsDigest }: any, more: object = {}, init: object = { as: this.handle }): Promise<Answer<any>> {
    return this.#world.api('POST', '/api/db/assistant-grants/plans/approve', { ...init, body: { privileges: wants, oid: wantsOid, digest: wantsDigest, ...more } });
  }
  takesBack(init: object = { as: this.handle }): Promise<Answer<any>> {
    return this.#world.api('DELETE', '/api/db/assistant-grants/plans', init);
  }

  /** The lists of rights that the workspace was sent. */
  lists(): any[] {
    return triggers(this.runner, 'db-assistant-grants');
  }
  /** Says what of a list holds: all of it, unless a test says otherwise. */
  holds({ version, grants }: any, results: Results = grants.map(({ table, oid }: any) => ({ table, oid, held: true }))): Promise<Answer<any>> {
    return this.#world.api('PUT', '/api/workspace/assistant-grants', { token: this.handle, body: { version, results } });
  }
  /** Has the workspace confirm the list that `change` sends it, and gives what the person got. */
  async confirms(change: () => Promise<Answer<any>>): Promise<Answer<any>> {
    const before = this.lists().length;
    const answer = change();
    expect((await this.holds(await waitFor(() => this.lists()[before]))).body).toEqual({ ok: true, taken: true });
    return answer;
  }
}
