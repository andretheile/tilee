// Ann, whose workspace is at work: a whole server, her repository, and bin/board as the agents, the scripts
// and she herself run it there. Which server it is, e2e/api/README.md says.

import { afterEach } from 'vitest';
import { Agents, type AgentRun } from '../../api/support/agents.ts';
import { letTell, messagesOf } from '../../api/support/assistant.ts';
import { publish } from '../../api/support/board.ts';
import { Sharing } from '../../api/support/shares.ts';
import { TelegramStandIn } from '../../api/support/telegram-stand-in.ts';
import { pairTelegram, telegramEnv, toldIn } from '../../api/support/telegram-world.ts';
import type { ChatMessage, Conversation, ShareAccess } from '../../api/support/types.ts';
import { createWorld, type World, type WorldOptions } from '../../api/support/world.ts';
import { Repository, type Ran } from './repository.ts';

const HANDLE = 'ann';

/** Her chat in Telegram. */
const CHAT = 81001;

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of open.splice(0).reverse()) await one.close();
});

/** It ends with the test. */
function ending<T extends { close(): Promise<void> }>(one: T): T {
  open.push(one);
  return one;
}

const server = async (options: WorldOptions): Promise<World> => ending(await createWorld(options));

/** A board without accounts: one person's folder, which a server on their own machine reads. */
export async function localBoard(repository: Repository = Repository.withTiles()): Promise<Repository> {
  repository.env = { BOARD_HUB_URL: (await server({ env: { MODE: 'local', WORKSPACE_DIR: repository.dir } })).origin };
  return repository;
}

export class AtWork {
  readonly world: World;
  readonly repository: Repository;
  readonly #agents: Agents;
  readonly #telegram: TelegramStandIn | null;

  private constructor(world: World, repository: Repository, agents: Agents, telegram: TelegramStandIn | null) {
    this.world = world;
    this.repository = repository;
    this.#agents = agents;
    this.#telegram = telegram;
  }

  /**
   * Her workspace is connected, with Claude Code signed in, and has uploaded this repository. With `phone` her
   * assistant may tell her things in Telegram, and `env` is the server's. The server ends with the test.
   */
  static async with(repository: Repository = Repository.withTiles(), { phone = false, env = {} }: { phone?: boolean; env?: Record<string, string> } = {}): Promise<AtWork> {
    const telegram = phone ? ending(await TelegramStandIn.start()) : null;
    const world = await server(telegram ? { every: { telegram: 100 }, env: { ...env, ...(await telegramEnv(telegram)) } } : { env });
    await world.addUser(HANDLE);
    if (telegram) {
      await pairTelegram(world, telegram, HANDLE, CHAT);
      await letTell(world, HANDLE);
    }
    // What says otherwise in a call is said to be in a run, or somebody else.
    repository.env = { BOARD_HUB_URL: world.origin, BOARD_TOKEN: await world.tokenFor(HANDLE) };
    const ann = new AtWork(world, repository, await Agents.of(world, HANDLE), telegram);
    await ann.uploads();
    return ann;
  }

  /** The workspace uploads the board as it lies in the repository now. */
  uploads(): Promise<void> {
    return publish(this.world, HANDLE, this.repository.uploaded());
  }

  /** bin/board with the workspace's own token, as a script or a person in the repository has it. */
  board(args: readonly string[], input?: string): Promise<Ran> {
    return this.repository.run(args, { input });
  }

  /** The run that answers what she writes in the chat with her assistant. */
  async chat(text?: string): Promise<Run> {
    return new Run(this, this.#agents, await this.#agents.chat(HANDLE, 'assistant', text), 'assistant');
  }

  /** The run that answers what she writes on her phone. */
  async phoned(text: string): Promise<Run> {
    this.#telegram!.text(CHAT, text);
    return new Run(this, this.#agents, await this.#agents.comes(HANDLE), 'assistant');
  }

  async builder(text?: string): Promise<Run> {
    return new Run(this, this.#agents, await this.#agents.chat(HANDLE, 'builder', text), 'builder');
  }

  /** A run of a new routine of hers, or of this one that she has. */
  async routine(routine: string | Record<string, unknown> = {}): Promise<Run> {
    return new Run(this, this.#agents, typeof routine === 'string' ? await this.#agents.runs(HANDLE, routine) : await this.#agents.routine(HANDLE, routine), 'assistant');
  }

  /** Somebody else's tile that they share with her, to look at or to change. */
  async isShown(owner: string, tile: string, { access = 'view', data, manifest = {} }: { access?: ShareAccess; data?: unknown; manifest?: Record<string, unknown> } = {}): Promise<void> {
    await this.world.addUser(owner, `${owner[0]!.toUpperCase()}${owner.slice(1)}`);
    const title = `${tile[0]!.toUpperCase()}${tile.slice(1)}`;
    await publish(this.world, owner, { 'board.json': '{"version":1,"title":"Theirs","pinned":[]}', [`widgets/${tile}/widget.json`]: JSON.stringify({ version: 1, title, ...manifest }), [`widgets/${tile}/index.html`]: '<!doctype html><p>Theirs</p>' });
    if (data !== undefined) await this.world.api('PUT', `/api/data/${tile}`, { as: owner, body: data });
    await new Sharing(this.world).give(owner, HANDLE, access, tile);
  }

  /** What she was told on her phone. */
  async told(): Promise<string[]> {
    return this.#telegram ? toldIn(this.world, this.#telegram, CHAT) : [];
  }

  /** The last answer in one of her chats, as her page shows it. */
  async answer(conversation: Conversation = 'assistant'): Promise<ChatMessage> {
    return (await messagesOf(this.world, HANDLE, conversation)).filter(({ role }) => role === 'agent').at(-1)!;
  }

  /** What her page asks the server for, or has it do. */
  async page<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const answer = await this.world.api<T>(method, path, { as: HANDLE, body });
    if (answer.status >= 400) throw new Error(`${method} ${path}: ${answer.status} ${answer.text}`);
    return answer.body;
  }
}

/** One run of an agent of hers. */
export class Run {
  readonly id: string;
  /** The token that its processes have, until it ends. */
  readonly token: string;
  readonly #ann: AtWork;
  readonly #agents: Agents;
  readonly #run: AgentRun;
  readonly #mode: 'assistant' | 'builder';

  constructor(ann: AtWork, agents: Agents, run: AgentRun, mode: 'assistant' | 'builder') {
    this.id = run.run;
    this.token = run.token;
    this.#ann = ann;
    this.#agents = agents;
    this.#run = run;
    this.#mode = mode;
  }

  /** bin/board as the agent runs it: with the run's own token, and with what a run finds in its environment. */
  board(args: readonly string[], input?: string): Promise<Ran> {
    return this.#ann.repository.run(args, { input, env: { BOARD_TOKEN: this.token, BOARD_RUN: this.id, BOARD_RUN_MODE: this.#mode } });
  }

  /** The run ends with this answer. */
  end(text?: string, more?: Record<string, unknown>): Promise<void> {
    return this.#agents.end(HANDLE, this.#run, text, more);
  }
}
