// A person whose workspace asks them for projects, and its runner, which sets up what they agree to.

import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import { triggers } from './connector-world.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

const HASH = (digit: string) => `--hash=sha256:${digit.repeat(64)}`;
/** A lock that names these packages, each with a version and a digit that its hash is made of. */
export const lock = (...packages: [name: string, version: string, digit: string][]): string => packages.map(([name, version, digit]) => `${name}==${version} ${HASH(digit)}\n`).join('');
export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export const COMMITS = ['1'.repeat(40), '2'.repeat(40)] as const;
/** What a runner asks about a repository. */
export const repository = (more: object = {}) => ({
  ...{ kind: 'add', name: 'coach', url: 'https://githost.example.org/alice/coach.git', commit: COMMITS[0], how: 'tag v1.0', hosts: ['api.example.org'], fetchSecret: null, purpose: 'My running coach' },
  ...{ committedAt: '2026-11-30T10:00:00+01:00', licence: { file: 'LICENSE', line: 'MIT License' }, bytes: 12000, fileCount: 12, locks: ['requirements.txt'], ...more },
});
/** Two versions of the package "coach-tool", with what each needs. */
export const LOCKS = [
  lock(['coach-tool', '1.0.0', 'a'], ['requests', '2.32.0', 'c'], ['urllib3', '2.2.0', 'd']),
  lock(['coach-tool', '2.0.0', 'b'], ['requests', '2.32.0', 'c'], ['fitparse', '1.2.0', 'f']),
] as const;
/** What a runner asks about packages. */
export const packages = (more: object = {}) => ({ kind: 'add', source: 'packages', name: 'coach_tool', package: 'coach-tool', lock: LOCKS[0], hosts: ['api.example.org'], purpose: 'Coaching', ...more });
/** The same for its second version. */
export const newPackages = (more: object = {}) => packages({ kind: 'update', lock: LOCKS[1], fromLock: sha256(LOCKS[0]), ...more });

export class Projects {
  readonly #world: World;
  readonly handle: string;
  runner: EventStream;

  private constructor(world: World, handle: string, runner: EventStream) {
    this.#world = world;
    this.handle = handle;
    this.runner = runner;
  }

  static async of(world: World, handle: string): Promise<Projects> {
    return new Projects(world, handle, await world.runner(handle));
  }

  // ------------------------------------------------ the runner

  /** Asks the person for a project, or for a change of one. */
  asks(body: object): Promise<Answer<any>> {
    return this.#world.api('POST', '/api/workspace/projects/requests', { token: this.handle, body });
  }

  /** Says how it went to set up what the person agreed to. */
  ended(request: string, ok = true, message?: string): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/workspace/projects/requests/${request}/done`, { token: this.handle, body: { ok, message } });
  }

  /** What it is to have set up. */
  async record(): Promise<any[]> {
    return (await this.#world.api('GET', '/api/workspace/projects', { token: this.handle })).body.projects;
  }

  /** Says how the projects are. */
  reports(...projects: object[]): Promise<Answer<any>> {
    return this.#world.api('PUT', '/api/workspace/projects/state', { token: this.handle, body: { projects } });
  }

  /** Read these settings, or what else, of the contract of "coach-tool" as this lock names it. */
  reads(settings: unknown, of: string = LOCKS[0], more: object = {}): Promise<Answer<any>> {
    const contract = { lock: sha256(of), found: true, problem: null, settings, settingsProblem: null, commands: null, commandsProblem: null, ...more };
    return this.reports({ name: 'coach_tool', state: 'ready', commit: null, lock: sha256(of), env: 'python', message: null, contract });
  }

  /** What it was told, of this type. */
  told(type: string): any[] {
    return triggers(this.runner, type);
  }

  /** The values of all projects' settings that it was sent, each time. */
  lists(): any[] {
    return this.told('project-settings');
  }

  // ------------------------------------------------ the person, on the page

  async page(): Promise<{ projects: any[]; requests: any[]; slots: number; workspace: { online: boolean } }> {
    return (await this.#world.api('GET', '/api/projects', { as: this.handle })).body;
  }

  answers(request: string, what: 'approve' | 'decline', as = this.handle): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/projects/requests/${request}/${what}`, { as });
  }

  removes(name: string): Promise<Answer<any>> {
    return this.#world.api('DELETE', `/api/projects/${name}`, { as: this.handle });
  }

  settings(name = 'coach_tool'): Promise<Answer<any>> {
    return this.#world.api('GET', `/api/projects/${name}/settings`, { as: this.handle });
  }

  /** Each setting as the page shows it, by its name. */
  async setting(): Promise<Record<string, any>> {
    return named((await this.settings()).body);
  }

  sets(values: object): Promise<Answer<any>> {
    return this.#world.api('PUT', '/api/projects/coach_tool/settings', { as: this.handle, body: { values } });
  }

  // ------------------------------------------------ both

  /** The runner asks, the person says yes, and it goes well, or not: what the runner was told. */
  async agree(body: object, ok = true, message?: string): Promise<any> {
    const asked = await this.asks(body);
    expect(asked.status, asked.text).toBe(201);
    const { status, text } = await this.answers(asked.body.id, 'approve');
    expect(status, text).toBe(202);
    const told = await waitFor(() => this.told('project-apply').find(({ id }) => id === asked.body.id));
    expect((await this.ended(asked.body.id, ok, message)).status).toBe(200);
    return told;
  }
}

/** The settings of an answer, by their names. */
export const named = (shown: { settings: { env: string }[] }): Record<string, any> => Object.fromEntries(shown.settings.map((setting) => [setting.env, setting]));

const SPORTS = [{ value: 'run', label: { en: 'Running', de: 'Laufen' } }, { value: 'ride' }, { value: 'swim' }];
/** What the two versions of "coach-tool" declare that a person may set. */
export const DECLARED = [
  {
    no_dotenv_env: 'COACH_NO_DOTENV',
    optional: [
      { env: 'COACH_TZ', type: 'iana_timezone', default: 'UTC' },
      { env: 'COACH_LANGUAGE', type: 'language', default: 'en' },
      { env: 'COACH_NAME', type: 'text', default: 'Ondrix', max_length: 40, label: { en: "Coach's name", de: 'Name des Coachs' } },
      { env: 'COACH_PER_PASS', type: 'number', default: 10, min: 0, max: 50, advanced: true },
      { env: 'COACH_SPORTS', type: 'choices', default: 'run', choices: SPORTS, label: { en: 'Sports', de: 'Sportarten' } },
      { env: 'COACH_SEX', type: 'choice', default: '', choices: [{ value: 'f' }, { value: 'm' }] },
      { env: 'COACH_CYCLE', type: 'switch', default: false, consent: 'health', label: 'Cycle data' },
      { env: 'COACH_HOME', type: 'text', label: 'Where you train' },
    ],
  },
  // A shorter name, fewer in one pass, no sex, other words for the consent, and a goal that is needed.
  {
    no_dotenv_env: 'COACH_NO_DOTENV',
    optional: [
      { env: 'COACH_TZ', type: 'time_zone', default: 'UTC' },
      { env: 'COACH_NAME', type: 'text', default: 'Thr', max_length: 3 },
      { env: 'COACH_PER_PASS', type: 'number', default: 10, min: 0, max: 15 },
      { env: 'COACH_SPORTS', type: 'choices', default: 'run', choices: SPORTS, label: { en: 'Sports', de: 'Sportarten' } },
      { env: 'COACH_CYCLE', type: 'switch', default: false, consent: 'health', label: 'Cycle and pregnancy data' },
      { env: 'COACH_HOME', type: 'text', label: 'Where you train' },
      { env: 'COACH_GOAL', type: 'text', label: 'Your goal' },
    ],
  },
] as const;
