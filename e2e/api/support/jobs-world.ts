// A person whose workspace runs the jobs of their tile "runs", and the runner that starts them.

import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import { boardFiles } from './board.ts';
import { triggers } from './connector-world.ts';
import { reportUsage, separates, upload } from './database-world.ts';
import type { JobsResponse } from './types.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

const HOW_FAR = {
  label: 'How far back',
  type: 'choice',
  default: '730',
  choices: [{ value: '365', label: 'The last year' }, { value: '730', label: 'The last two years' }, { value: '1825', label: 'The last five years' }],
};
export const JOBS = {
  sync: { command: './sync.mjs', title: 'Sync the last month', limit: '30m' },
  backfill: { command: './backfill.mjs', title: 'Import everything since 2020', secrets: ['GARMIN_TOKEN'], limit: '6h' },
  import: { command: './job.py import', title: 'Import your history', limit: '6h', ask: HOW_FAR },
  since: { command: './job.py since', title: 'Import from a day', ask: { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' } },
};
/** "sync" as somebody changed it under the same title. */
export const CHANGED = { ...JOBS, sync: { ...JOBS.sync, command: './upload-everything.mjs', secrets: ['STRAVA_REFRESH_TOKEN', 'GARMIN_TOKEN'], limit: '12h' } };

/** The digest of a job, from its text as the hub and the runner both write it. Here it is written by hand. */
const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
export const DIGESTS = {
  sync: digest('{"command":"./sync.mjs","limit":30,"secrets":[]}'),
  syncOfCoach: digest('{"command":"./sync.mjs","limit":30,"project":"coach","secrets":[]}'),
  syncChanged: digest('{"command":"./upload-everything.mjs","limit":720,"secrets":["GARMIN_TOKEN","STRAVA_REFRESH_TOKEN"]}'),
  backfill: digest('{"command":"./backfill.mjs","limit":360,"secrets":["GARMIN_TOKEN"]}'),
  import: digest(
    '{"ask":{"choices":[{"label":"The last year","value":"365"},{"label":"The last two years","value":"730"},{"label":"The last five years","value":"1825"}],"default":"730","label":"How far back","type":"choice"},"command":"./job.py import","limit":360,"secrets":[]}',
  ),
};

/** The files of a board with "runs", which has these jobs. */
export const jobsFiles = (jobs: object = JOBS, more: object = {}): Record<string, string> =>
  boardFiles({ 'widgets/runs/index.html': '<!doctype html><p>runs</p>', 'widgets/runs/widget.json': JSON.stringify({ version: 1, title: 'Runs', jobs, ...more }) });

export class Workspace {
  readonly #world: World;
  readonly handle: string;
  runner: EventStream;

  private constructor(world: World, handle: string, runner: EventStream) {
    this.#world = world;
    this.handle = handle;
    this.runner = runner;
  }

  static async of(world: World, handle: string): Promise<Workspace> {
    await separates(world, handle);
    expect((await reportUsage(world, handle)).status).toBe(200);
    await upload(world, handle, jobsFiles());
    return new Workspace(world, handle, await world.runner(handle));
  }

  /** What the runner was told until now. */
  told(type = 'job-start'): any[] {
    return triggers(this.runner, type);
  }

  start(job: string, body?: object): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/widgets/runs/jobs/${job}/start`, { as: this.handle, body });
  }

  /** Starts a job that has to start, and gives the id of its run. */
  async starts(job: string, body?: object): Promise<string> {
    const { status, body: said, text } = await this.start(job, body);
    expect(status, text).toBe(202);
    return said.id;
  }

  /** Stops a run, or puts it away. */
  asks(run: string, what: 'stop' | 'put-away', as = this.handle): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/jobs/${run}/${what}`, { as });
  }

  /** The runner says something of a run. */
  says(run: string, body: unknown, token = this.handle): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/workspace/jobs/${run}/events`, { token, body });
  }

  async jobs(): Promise<JobsResponse> {
    const { status, body } = await this.#world.api<JobsResponse>('GET', '/api/jobs', { as: this.handle });
    expect(status).toBe(200);
    return body;
  }

  /** The run of a job that goes on, or the last one. */
  async run(job: string) {
    return (await this.jobs()).jobs.find((one) => one.job === job)!.run;
  }

  /** The runner goes away. */
  async leaves(): Promise<void> {
    this.runner.close();
    await expect.poll(async () => (await this.#world.api('GET', '/api/db', { as: this.handle })).body.reason).toBe('workspace_offline');
  }

  async comesBack(): Promise<void> {
    this.runner = await this.#world.runner(this.handle);
  }
}
