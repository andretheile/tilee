// The trial: a hub made for the tests, and the only thing they use of a server beside its own ports. There
// is one program for each server, and both answer the same requests on a socket of theirs:
//
//   hub/trial/main.ts        the hub in TypeScript (`TILEE_TRIAL` is unset, or `old`)
//   target/release/tilee-trial   the hub in Rust (`TILEE_TRIAL=new`)
//
// It is the hub itself, with four things that a real one does not have: a clock that is set, rounds that
// are made when they are asked for, shorter waits and smaller limits, and addresses in the network that
// stand for others. README.md has the rules. What this file declares is the whole contract.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** Which server the tests run against. */
export const SERVER: 'old' | 'new' = process.env.TILEE_TRIAL === 'new' ? 'new' : 'old';

/** Work that a hub does again and again by itself. In a trial each is done when it is asked for (`round`), or by itself as often as `every` says. */
export type Round =
  /** Routines that are due. */
  | 'routines'
  /** Lines of tiles due on the phone. */
  | 'line-tells'
  /** Questions whose time is up. */
  | 'asks'
  /** What must fit into the day. */
  | 'fits'
  /** Notifications that wait to be sent to devices. */
  | 'devices'
  /** What waits for a person, looked at for their devices. */
  | 'device-waits'
  /** Jobs past their limit. */
  | 'jobs'
  /** Files attached to a message that was never sent. */
  | 'uploads'
  /** Files given from a workspace, past their days. */
  | 'given-files'
  /** Runs nobody has heard from. */
  | 'runs'
  /** Jobs of the provisioner: what the admin CLI queued, and what outlived its time. */
  | 'provisioning'
  /** Workspaces that may fall asleep, and what is due in those that sleep. */
  | 'sleep'
  /** Invitations that ended. */
  | 'invitations'
  /** Galleries with an address, fetched. */
  | 'galleries'
  /** Boards' files on the disk: what several have gets one copy, and a copy that none has any more goes. */
  | 'snapshots'
  /** Files of tiles' libraries that no tile names. */
  | 'libraries'
  /** Tiles' instructions for the assistant that were hidden. */
  | 'playbooks'
  /** The index of tiles by meaning. */
  | 'index'
  /** Codes, tokens and apps of apps with access that ended. */
  | 'oauth'
  /** Accounts' files: earlier and proposed contents past their days, copies of notes nobody sees. */
  | 'files'
  /** Accounts marked as deleted, by this process or another. */
  | 'deletions'
  /** Accounts suspended by another process. */
  | 'suspensions'
  /** Mail that waits. */
  | 'mail';

/** How long something may take or waits, in milliseconds. */
export type Wait =
  /** For the runner's answer to a trigger. */
  | 'trigger'
  /** Between two looks whether a connected runner's token still holds. */
  | 'token-check'
  /** For an event of a run, before it is given up. */
  | 'run'
  /** A sign-in of an agent, and for the runner after it. */
  | 'login'
  | 'login-grace'
  /** A tile's connect script, and for the runner after it. */
  | 'connect'
  | 'connect-grace'
  /** A check of an agent. */
  | 'check'
  /** For a whole request with JSON, and with a file. */
  | 'body'
  | 'upload'
  /** For the body of a file given from a workspace. */
  | 'given-body'
  /** For the runner to take a tile and a site that a source published, and for their bodies. */
  | 'publish-widget'
  | 'publish-site'
  | 'publish-widget-body'
  | 'publish-data-body'
  | 'publish-site-body'
  /** For the answer to a tile's query. */
  | 'query'
  /** A channel's message for a runner that is away. */
  | 'telegram-offline'
  /** Deleting an account: for the runner's sign-outs, for a provisioner, for its inventory; how long a finished mark stays, a process holds one, and until a checkpoint is tried again. */
  | 'deletion-logout'
  | 'deletion-remove'
  | 'deletion-inventory'
  | 'deletion-keep'
  | 'deletion-lease'
  | 'deletion-checkpoint'
  /** The provisioner's jobs: sent and not accepted, accepted and not ended, ended and no runner, failed and tried again. */
  | 'job-sent'
  | 'job-accepted'
  | 'job-connect'
  | 'job-retry'
  /** Sleep: for a runner to wake, until a runner that said no is asked again, how long one must have been there, between two wakes for viewers, for a stop to be accepted. */
  | 'sleep-wake'
  | 'sleep-retry'
  | 'sleep-young'
  | 'sleep-viewer'
  | 'sleep-stop'
  /** How long the mail relay counts as away. */
  | 'mail-down'
  /** For an answer of a mail relay, a push service, Telegram or the gallery's host: 20 seconds. How long Telegram may hold an answer back, and is left alone after a failure, is less in the same measure. */
  | 'patience'
  /** What waits for a person's devices: gathered, and at the latest. */
  | 'device-waits-gather'
  | 'device-waits-most'
  /** What must fit: gathered, and at the latest. */
  | 'fits-gather'
  | 'fits-most'
  /** A download of tiles: for the runner, for its body, for the reader, before its rate is looked at, and between two looks. */
  | 'export'
  | 'export-body'
  | 'export-send'
  | 'export-grace'
  | 'export-look'
  /** Sending a proposal to the gallery, in all. */
  | 'gallery-send'
  /** A request to an identity provider, for an app's document, to the gallery's host, for a library. */
  | 'oidc'
  | 'client-document'
  | 'gallery-host'
  | 'library';

/** The most of something. */
export type Most =
  | 'upload-bytes'
  | 'uploads-waiting-bytes'
  | 'given-file-bytes'
  /** A download of tiles: bytes a second it must reach, and is reckoned at; bytes held. */
  | 'export-least-rate'
  | 'export-whole-rate'
  | 'export-held-bytes'
  | 'oidc-answer-bytes'
  | 'gallery-host-answer-bytes';

export interface TrialSettings {
  /**
   * Rounds that go by themselves, every so many milliseconds. The others wait to be asked for, but for what goes to
   * Telegram and comes from there: that is looked at in any case, every 5 seconds or as often as `telegram` says.
   */
  every?: Partial<Record<Round | 'telegram', number>>;
  waits?: Partial<Record<Wait, number>>;
  most?: Partial<Record<Most, number>>;
  /** Where the hub's own requests go. Without it they fail as with no network. */
  reach?: Reach;
}

/**
 * The network as the hub finds it. The hub's own rules hold in it: it connects to public addresses only,
 * by names it looks up, and believes the certificates of the authorities it knows.
 */
export interface Reach {
  /** The addresses of each name: `{ 'gallery.test': ['93.184.215.14'] }`. A name that is not here has none. */
  names: Record<string, string[]>;
  /** What stands on this machine for an address and a port out there: `{ '93.184.215.14:443': '127.0.0.1:41234' }`. */
  stands: Record<string, string>;
  /** The certificate of one more authority, as PEM, for the stand-ins and for a mail relay. */
  authority: string;
}

export type WorkspaceMode = 'hub' | 'provisioned' | 'byo';

export interface NewPerson {
  handle: string;
  name: string;
  /** Left out: one that nobody knows. */
  password?: string;
  /** A confirmed address. */
  address?: string;
}

/** What a hub said since it was last asked. */
interface Told {
  log: string[];
}

export interface AdminRun {
  code: number;
  out: string[];
  err: string[];
}

/** Why a hub did not start: its settings, or something it needs. */
export class NotStarted extends Error {}

/** One hub of the trial. */
export class TrialHub {
  readonly #trial: Trial;
  readonly #id: string;

  constructor(trial: Trial, id: string) {
    this.#trial = trial;
    this.#id = id;
  }

  /**
   * Writes `event: trial`, with `mark` as its data, to every open event stream, after everything that was
   * said on it before; and gives the lines of the log since the last time.
   */
  told(mark: number): Promise<Told> {
    return this.#ask('told', { mark });
  }

  /** Makes one round now, and answers when it is over. */
  async round(name: Round): Promise<void> {
    await this.#ask('round', { name });
  }

  /** Answers when nothing goes on that the hub began by itself or after an answer, and that waits for nobody and no time. */
  async settled(): Promise<void> {
    await this.#ask('settled', {});
  }

  /** An account with a session, as one that was made long ago: past its first visit, whatever the settings ask of new ones. */
  person(person: NewPerson): Promise<{ session: string }> {
    return this.#ask('person', person);
  }

  /** A new session of a person. */
  session(handle: string): Promise<{ session: string }> {
    return this.#ask('session', { handle });
  }

  /** Moves the account's workspace, as the ways of the page do it in the end. */
  async workspace(handle: string, to: WorkspaceMode): Promise<void> {
    await this.#ask('workspace', { handle, to });
  }

  /** Stops the hub as SIGTERM does. */
  async close(): Promise<void> {
    await this.#ask('close', {});
  }

  #ask<T>(what: string, body: object): Promise<T> {
    return this.#trial.ask(`/hubs/${this.#id}/${what}`, body);
  }
}

/** The process that has the hubs of one test file. */
export class Trial {
  readonly #socket: string;
  readonly #agent = new http.Agent({ keepAlive: true });

  private constructor(socket: string) {
    this.#socket = socket;
  }

  static async start(): Promise<Trial> {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-trial-'));
    const socket = path.join(folder, 'trial.sock');
    const [program, ...args] = SERVER === 'new' ? [path.join(ROOT, 'target', 'release', 'tilee-trial')] : [process.execPath, path.join(ROOT, 'hub', 'trial', 'main.ts')];
    // It ends when its standard input does, so that none is left over from a test that broke off.
    const child = spawn(program!, [...args, socket], { stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env.PATH, TZ: process.env.TZ } });
    process.once('exit', () => {
      child.kill('SIGKILL');
      fs.rmSync(folder, { recursive: true, force: true });
    });
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`the trial ended with ${code} before it listened: ${[program, ...args].join(' ')}`)));
      // Its first bytes say that it listens.
      child.stdout.once('data', () => resolve());
    });
    child.unref();
    for (const pipe of [child.stdin, child.stdout] as { unref?(): void }[]) pipe.unref?.();
    return new Trial(socket);
  }

  /** Starts a hub with these settings of the environment, and no others. */
  async hub(env: Record<string, string>, settings: TrialSettings): Promise<TrialHub> {
    const { id } = await this.ask<{ id: string }>('/hubs', { env, settings });
    return new TrialHub(this, id);
  }

  /** The admin CLI, for the data folder that `env` names, in the network of `settings`; `input` is what stands on its standard input. */
  admin(env: Record<string, string>, settings: TrialSettings, args: readonly string[], input = ''): Promise<AdminRun> {
    return this.ask('/admin', { env, settings, args, input });
  }

  /**
   * The clock of all hubs here. `at`: it stands there until it is set again; `by`: it goes on from where it
   * is by so many milliseconds; `null` for `at`: the real time again.
   */
  clock(change: { at: number | null } | { by: number }): Promise<{ now: number }> {
    return this.ask('/clock', change);
  }

  async ask<T>(route: string, body: object): Promise<T> {
    const sent = JSON.stringify(body);
    const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const request = http.request({ socketPath: this.#socket, path: route, method: 'POST', agent: this.#agent, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(sent) } }, (answer) => {
        const parts: Buffer[] = [];
        answer.on('data', (part: Buffer) => parts.push(part));
        answer.on('end', () => resolve({ status: answer.statusCode ?? 0, text: Buffer.concat(parts).toString('utf8') }));
        answer.on('error', reject);
      });
      request.on('error', reject);
      request.end(sent);
    });
    if (status === 200) return JSON.parse(text) as T;
    const { error } = JSON.parse(text) as { error: string };
    if (route === '/hubs' && status === 422) throw new NotStarted(error);
    throw new Error(`the trial answered ${route} with ${status}: ${error}`);
  }
}

let running: Promise<Trial> | null = null;

/** The trial of this test file, started when it is first needed. */
export function theTrial(): Promise<Trial> {
  return (running ??= Trial.start());
}
