// A person whose workspace has a database, with a tile "runs" that asks it, and the runner that answers.

import { expect } from 'vitest';
import { boardFiles } from './board.ts';
import { triggers } from './connector-world.ts';
import { runnerKey } from './runner-key.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, RequestInit, World } from './world.ts';

export const QUERIES = {
  weeks: { sql: 'select week, km from weekly where week >= $1 order by week', params: ['date'] },
  one: { sql: 'select ts, hr from activity_records where activity_id = $1 order by ts', params: ['number'] },
  all: { sql: 'select * from weekly' },
};
/** What the database answers, unless a test says otherwise. */
export const ROWS = { columns: [{ name: 'week', type: 'date' }, { name: 'km', type: 'float8' }], rows: [['2026-11-16', 42.5], ['2026-11-23', 51]] as unknown[][], more: false };

/** The files of a board with "runs", which asks these queries, and "other", which asks one of its own. */
export const runsFiles = (queries: object = QUERIES, others: Record<string, string> = {}): Record<string, string> =>
  boardFiles({
    'widgets/runs/index.html': '<!doctype html><p>runs</p>',
    'widgets/runs/widget.json': JSON.stringify({ version: 1, title: 'Runs', queries }),
    'widgets/other/index.html': '<!doctype html><p>other</p>',
    'widgets/other/widget.json': JSON.stringify({ version: 1, title: 'Other', queries: { wellness: { sql: 'select * from wellness_daily' } } }),
    ...others,
  });

export async function upload(world: World, handle: string, files: Record<string, string>, views = ['published', 'draft']): Promise<void> {
  for (const view of views) {
    const { status, text } = await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(status, text).toBe(200);
  }
}

export const reportUsage = (world: World, handle: string, more: object = {}) =>
  world.api('PUT', '/api/workspace/usage', { token: handle, body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over: false, ...more } });

/** The workspace runs with separate users: the administrator marked it, and its runner says so. */
export async function separates(world: World, handle: string): Promise<void> {
  await world.separateUsers(handle);
  expect((await world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
}

/** The database behind a runner. */
export class Database {
  readonly #world: World;
  readonly handle: string;
  readonly runner: EventStream;

  private constructor(world: World, handle: string, runner: EventStream) {
    this.#world = world;
    this.handle = handle;
    this.runner = runner;
  }

  /** The person's workspace has a database, its runner is there, and its board has the tile "runs". */
  static async of(world: World, handle: string): Promise<Database> {
    await separates(world, handle);
    expect((await reportUsage(world, handle)).status).toBe(200);
    await upload(world, handle, runsFiles());
    return new Database(world, handle, await world.runner(handle));
  }

  /** What the runner was asked until now. */
  asked(type = 'db-query'): any[] {
    return triggers(this.runner, type);
  }

  answer(id: string, body: unknown = ROWS, token = this.handle): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/workspace/db-answers/${id}`, { token, body });
  }

  /** The next question that comes while `request` waits, before it is answered. */
  async waiting<T>(request: () => Promise<T>, type = 'db-query'): Promise<{ question: any; answer: Promise<T> }> {
    const before = this.asked(type).length;
    const answer = request();
    return { question: await waitFor(() => this.asked(type)[before]), answer };
  }

  /** Has `request` answered with these rows, and gives what it got. */
  async answers<T>(request: () => Promise<T>, body: unknown = ROWS): Promise<T> {
    const { question, answer } = await this.waiting(request);
    expect((await this.answer(question.id, body)).status).toBe(200);
    return answer;
  }

  /** Has something else happen while the workspace answers `request`, and gives what this got then. */
  async answersAfter<T>(request: () => Promise<T>, meanwhile: () => Promise<unknown>): Promise<T> {
    const { question, answer } = await this.waiting(request);
    await meanwhile();
    expect((await this.answer(question.id)).status).toBe(200);
    return answer;
  }

  /** Answers every question at once, until the test ends or `stop` is called. */
  answersAll(rows: (params: unknown[]) => unknown = () => ROWS): { stop: () => void } {
    let done = 0;
    const timer = setInterval(() => {
      for (const { id, params } of this.asked().slice(done)) {
        done++;
        void this.answer(id, rows(params));
      }
    }, 5);
    timer.unref();
    return { stop: () => clearInterval(timer) };
  }

  /** The runner goes away. */
  async leaves(): Promise<void> {
    this.runner.close();
    await expect.poll(async () => (await this.#world.api('GET', '/api/db', { as: this.handle })).body.reason).toBe('workspace_offline');
  }

  /** The owner's own board asks. */
  own(query: string, params?: unknown[], { view, ...init }: RequestInit & { view?: string } = {}): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/queries/runs/${query}${view ? `?view=${view}` : ''}`, { as: this.handle, body: params ? { params } : {}, ...init });
  }
}

/** The status and the code of a refusal. */
export const refusal = ({ status, body }: Answer<any>): [number, string | undefined] => [status, body.error?.code];
