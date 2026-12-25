// A person's workspace for a test: a real runner on a real server (../../api/support/world.ts), which knows
// nothing of being tested. Which runner, TILEE_RUNNER says:
//
//   old     the runner in TypeScript, as the user who runs the tests (unset means this one)
//   new     the runner in Rust, in a workspace's container with the image's users. It needs root.

import { waitFor } from './wait.ts';
import type { World } from '../../api/support/world.ts';
import { runAlone } from './alone.ts';
import { runInContainer } from './container.ts';
import type { MailServer } from './mail-server.ts';
import type { OutThere } from './out-there.ts';

export const RUNNER: 'old' | 'new' = process.env.TILEE_RUNNER === 'new' ? 'new' : 'old';
/** Whether agents, scripts and the runner are users of their own. Without that a workspace keeps no secrets. */
export const APART = RUNNER === 'new';

/** Who has a home that a test looks into: the runner, and the program of each agent. */
export type WorkspaceUser = 'runner' | 'claude' | 'codex' | 'grok' | 'agy' | 'copilot' | 'opencode';

/** One start of a workspace. What it keeps stays for the next. */
export interface Running {
  /** Every line that the runner logged. */
  log: string[];
  /** Runs a shell script in the repository, as the user whose it is; what it wrote. */
  sh(script: string): Promise<string>;
  /** The same as root, who sees everything of it. */
  asRoot(script: string): Promise<string>;
  /** The same in the home of one of its users, as that one. Without users of their own, all of them have one home. */
  as(user: WorkspaceUser, script: string): Promise<string>;
  /** Tells it to stop, as an update does; its exit code. */
  stop(): Promise<number | null>;
  /** Once it has ended, by itself or not. */
  ended: Promise<number | null>;
}

/** What a workspace is started with, or the box at a person's home (box.ts). */
export interface Setting {
  hub: string;
  token: string;
  /** What is at that home, by its address there: the port of this machine that answers for it. A workspace has none. */
  home?: Record<string, number>;
  /** What its administrator says of it beside that, as variables of its environment. */
  more: Record<string, string>;
  /** What stands for the hosts out there that its projects come from. Only one with users of its own keeps projects. */
  outThere?: OutThere;
  /** What stands for the server of its person's mailbox, which only one with users of its own reads. */
  mailServer?: MailServer;
}

export class Workspace {
  readonly #world: World;
  readonly #handle: string;
  readonly #start: (setting: Setting) => Promise<Running>;
  /** What its next start is told beside where its server is. */
  readonly settings: Record<string, string> = {};
  /** What its projects find out there from its next start on. */
  outThere?: OutThere;
  /** The server of its person's mailbox, from its next start on. */
  mailServer?: MailServer;
  #running: Running | null = null;

  constructor(world: World, handle: string, start: (setting: Setting) => Promise<Running>) {
    this.#world = world;
    this.#handle = handle;
    this.#start = start;
  }

  /** Starts it with this token, or with the account's; back once the server has it on its line. */
  async start(token?: string): Promise<void> {
    await this.begin(token);
    await waitFor(() => this.logged('triggers.connected').length > 0 && this.#world.online(this.#handle), 20_000).catch(() => {
      throw new Error(`the workspace is not connected:\n${this.log.join('\n')}`);
    });
  }

  /** The same without waiting for the server. */
  async begin(token?: string): Promise<void> {
    // Where it finds the server is another address than people have.
    const { settings: more, outThere, mailServer } = this;
    this.#running = await this.#start({ hub: `http://localhost:${this.#world.env.PORT}`, token: token ?? (await this.#world.tokenFor(this.#handle)), more, outThere, mailServer });
  }

  get log(): string[] {
    return this.#now.log;
  }

  /** The lines of one event, or of those that begin so (`trigger.`). */
  logged(event: string): string[] {
    return this.log.filter((line) => (event.endsWith('.') ? line.includes(` ${event}`) : line.split(' ').includes(event)));
  }

  sh(script: string): Promise<string> {
    return this.#now.sh(script);
  }

  asRoot(script: string): Promise<string> {
    return this.#now.asRoot(script);
  }

  /** The processes of one of its users, beside the ones that are there to start and end them. */
  runningAs(user: string): Promise<string> {
    return this.asRoot(`pgrep -u ${user} -a | grep -vE ' (serve|keep) ${user}$| end-every-process$' || true`);
  }

  as(user: WorkspaceUser, script: string): Promise<string> {
    return this.#now.as(user, script);
  }

  async stop(): Promise<number | null> {
    const running = this.#now;
    this.#running = null;
    return running.stop();
  }

  get ended(): Promise<number | null> {
    return this.#now.ended;
  }

  async close(): Promise<void> {
    if (this.#running) await this.stop();
  }

  get #now(): Running {
    if (!this.#running) throw new Error('the workspace does not run');
    return this.#running;
  }
}

const open: Workspace[] = [];

/** A new place for the runner, which keeps what it has from one start to the next. */
export const newPlace = (): Promise<(setting: Setting) => Promise<Running>> => (RUNNER === 'new' ? runInContainer() : runAlone());

/** The workspace of this person, which has never been started. */
export async function newWorkspace(world: World, handle: string): Promise<Workspace> {
  const workspace = new Workspace(world, handle, await newPlace());
  open.push(workspace);
  return workspace;
}

/** Stops every workspace that a test left running. */
export async function closeWorkspaces(): Promise<void> {
  await Promise.all(open.splice(0).map((workspace) => workspace.close()));
}
