// Helpers for tests of agents, sign-in and chat: fake CLIs on PATH, a runner with agents, the page's side
// of the code encryption (Web Crypto, as a browser does it), and a few hub calls with a session.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from '../src/access.ts';
import { antigravityAdapter } from '../src/agents/antigravity.ts';
import { copilotAdapter } from '../src/agents/copilot.ts';
import { ADAPTERS } from '../src/agents/index.ts';
import type { Adapter, AgentName } from '../src/agents/types.ts';
import type { Exec } from '../src/exec.ts';
import { Git } from '../src/git.ts';
import { HubClient, type FetchLike } from '../src/hub.ts';
import { ScriptSlot, createLauncher, oneAtATime } from '../src/process.ts';
import { Runner, type RunnerOptions, type RunnerTimings } from '../src/runner.ts';
import { RUNNER_DIR, commitAll, gitEnv, initRepo, memoryLogger, tmpDir, writeWorkspace, type MemoryLogger } from './helpers.ts';
import type { MockHub, UserState } from './mock-hub.ts';

export const FAKE_CLI_DIR = path.join(RUNNER_DIR, 'test', 'fixtures', 'fake-cli');

export interface AgentWorkspace {
  dir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  first: string;
}

/** A workspace with a repo and a home folder in which the fake CLIs keep their state. */
export function agentWorkspace(): AgentWorkspace {
  const dir = tmpDir('ws-');
  const home = tmpDir('home-');
  const env = gitEnv(home, { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` });
  initRepo(dir, env);
  writeWorkspace(dir);
  const first = commitAll(dir, env, 'Initial board');
  return { dir, home, env, first };
}

export function fakeState(home: string): string {
  const dir = path.join(home, '.fake-agents');
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  return dir;
}

export function setControl(home: string, control: Record<string, unknown>): void {
  fs.writeFileSync(path.join(fakeState(home), 'control.json'), JSON.stringify(control));
}

/** Where agy 1.5.17 keeps its login with file storage. */
export const agyLoginFile = (home: string) => path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

/** Where GitHub Copilot CLI 1.0.116 keeps its login without a keychain. */
export const copilotLoginFile = (home: string) => path.join(home, '.copilot', 'config.json');

/** Where Grok Build 2.0.15 keeps its login. */
export const grokLoginFile = (home: string) => path.join(home, '.grok', 'auth.json');

/** Where OpenCode 1.19.6 keeps its keys. */
export const opencodeAuthFile = (home: string) => path.join(home, '.local', 'share', 'opencode', 'auth.json');

export function signIn(home: string, cli: 'claude' | 'codex' | 'grok' | 'agy' | 'copilot' | 'opencode', method = 'subscription'): void {
  fs.writeFileSync(path.join(fakeState(home), `${cli}.json`), JSON.stringify({ signedIn: true, method }));
  if (cli === 'opencode') {
    // The stand-in opencode, like the real one, has a key when its auth.json names one: a made-up key.
    fs.mkdirSync(path.dirname(opencodeAuthFile(home)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(opencodeAuthFile(home), JSON.stringify({ openrouter: { type: 'api', key: 'STAND-IN-not-a-real-key' } }), { mode: 0o600 });
  }
  if (cli === 'grok') {
    // The stand-in grok, like the real one, is signed in by its login file: a made-up token.
    fs.mkdirSync(path.dirname(grokLoginFile(home)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(grokLoginFile(home), JSON.stringify({ access_token: 'STAND-IN-not-a-real-token' }), { mode: 0o600 });
  }
  if (cli === 'copilot') {
    // The stand-in copilot, like the real one, is signed in by its state file: a made-up token.
    fs.mkdirSync(path.dirname(copilotLoginFile(home)), { recursive: true, mode: 0o700 });
    const user = { host: 'https://github.com', login: 'fake-user' };
    fs.writeFileSync(copilotLoginFile(home), `// User settings belong in settings.json.\n// This file is managed automatically.\n${JSON.stringify({ loggedInUsers: [user], lastLoggedInUser: user, copilotTokens: { 'https://github.com:fake-user': 'STAND-IN-not-a-real-token' } })}\n`, { mode: 0o600 });
  }
  if (cli === 'agy') {
    // The stand-in agy, like the real one, is signed in by its login file: made-up tokens.
    fs.mkdirSync(path.dirname(agyLoginFile(home)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(agyLoginFile(home), JSON.stringify({ auth_method: 'consumer', token: { access_token: 'STAND-IN-access', token_type: 'Bearer', refresh_token: 'STAND-IN-refresh', expiry: '2030-01-01T00:00:00Z' } }), { mode: 0o600 });
    placeAgyHome(home);
  }
}

/**
 * The CLI's home as runner/exec/board-agy-home sets it before every run in the image (on
 * one machine the runner sets no home): the deny rules, no hooks or MCP servers, the runner's agents.
 */
export function placeAgyHome(home: string): void {
  const r = spawnSync(process.env.BOARD_PYTHON ?? 'python3', ['-I', '-B', path.join(RUNNER_DIR, 'exec', 'board-agy-home'), '--home', home, '--source', path.join(RUNNER_DIR, '..', 'docker', 'antigravity')], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`board-agy-home: ${r.stderr}`);
}

/**
 * The Antigravity adapter with runner/exec/board-agy-login of this checkout, run with python3 and
 * looking in `home` (the image's runs as agy by its full path, in agy's home).
 */
export function testAntigravity(home: string): Adapter {
  return antigravityAdapter({ loginProgram: [process.env.BOARD_PYTHON ?? 'python3', '-I', '-B', path.join(RUNNER_DIR, 'exec', 'board-agy-login')], home, denied: [home] });
}

/**
 * The GitHub Copilot CLI adapter with runner/exec/board-copilot-login of this checkout, run with
 * python3 and looking in `home` (the image's runs as copilot by its full path, in copilot's home).
 */
export function testCopilot(home: string): Adapter {
  return copilotAdapter({ loginProgram: [process.env.BOARD_PYTHON ?? 'python3', '-I', '-B', path.join(RUNNER_DIR, 'exec', 'board-copilot-login')], home });
}

export function readPid(home: string, name: string): number | null {
  try {
    return Number(fs.readFileSync(path.join(fakeState(home), name), 'utf8').trim()) || null;
  } catch {
    return null;
  }
}

export const FAST_AGENT_TIMINGS: Partial<RunnerTimings> = {
  pollMs: 200,
  retryMinMs: 50,
  retryMaxMs: 400,
  // Longer than the mock hub's keep-alive (25 s), as in production (60 s and 25 s): with less, a
  // test that takes a while on a busy machine sees a reconnect and a second upload of everything.
  streamIdleMs: 60_000,
  eventIntervalMs: 100,
  // The runner tries a CLI that failed at once again only while more than 10 s of the run's limit
  // are left (src/chat.ts). With a limit well beyond a test's own 20 s, a slow machine cannot turn
  // a retry the test expects into none. Tests of the limit itself set a short one.
  run: { limitMs: 60_000, exitWaitMs: 1000, graceMs: 300 },
  login: { limitMs: 20_000, linkWaitMs: 10_000, exitWaitMs: 2000, graceMs: 300 },
};

export interface AgentRunnerOptions {
  timings?: Partial<RunnerTimings>;
  adapters?: Partial<Record<AgentName, Adapter>>;
  log?: MemoryLogger;
  /** Keep secrets in <home>/.board/secrets.json. */
  secrets?: boolean;
  /** Added to the environment of refresh and connect scripts (and agent runs). */
  scriptEnv?: NodeJS.ProcessEnv;
  /** The clock of the time limits. */
  clock?: Clock;
  /** How the runner reaches the hub (a test can cut it off). */
  fetch?: FetchLike;
  /** As whom programs run (a test can pretend to have users or board-sh). */
  exec?: Exec;
  /** Added to the environment of the CLIs only (their runs, checks and sign-ins). */
  cliEnv?: NodeJS.ProcessEnv;
  /** The allowance and the file space (attached files are written there). */
  allowance?: RunnerOptions['allowance'];
  /** The one turn of `script` that refresh and connect scripts share. */
  scriptSlot?: ScriptSlot;
  /** The workspace's database (a stand-in; none by default). */
  database?: RunnerOptions['database'];
  /** The helper of the tiles' own readers (a stand-in; none by default, and then no tile reads a file). */
  intake?: RunnerOptions['intake'];
}

/** The record of the agents' time limits, in the home folder. */
export const accessFile = (home: string) => path.join(home, '.board', 'agent-access.json');

/** A connection to the hub that a test can cut, as a network failure does: all of it, or the paths that `block` matches. */
export function switchableFetch(): { fetch: FetchLike; down: boolean; block: RegExp | null } {
  const net: { fetch: FetchLike; down: boolean; block: RegExp | null } = {
    down: false,
    block: null,
    fetch: ((input: Parameters<FetchLike>[0], init?: Parameters<FetchLike>[1]) =>
      net.down || net.block?.test(String(input))
        ? Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))
        : fetch(input, init)) as FetchLike,
  };
  return net;
}

export const secretsFile = (home: string) => path.join(home, '.board', 'secrets.json');

export async function startAgentRunner(ws: AgentWorkspace, hub: MockHub, token: string, cleanups: Array<() => unknown>, opts: AgentRunnerOptions = {}) {
  const log = opts.log ?? memoryLogger();
  const runEnv = { ...ws.env, ...opts.scriptEnv, ...opts.cliEnv, BOARD_HUB_URL: hub.url, BOARD_TOKEN: token };
  const cliEnv = { ...ws.env, ...opts.cliEnv };
  const runner = new Runner({
    dir: ws.dir,
    git: new Git(ws.dir, ws.env),
    hub: new HubClient(hub.url, token, opts.fetch),
    log,
    launch: opts.scriptSlot ? oneAtATime(createLauncher(runEnv), opts.scriptSlot) : createLauncher(runEnv),
    scriptSlot: opts.scriptSlot,
    timings: { ...FAST_AGENT_TIMINGS, ...opts.timings },
    agents: { adapters: { ...ADAPTERS, antigravity: testAntigravity(ws.home), copilot: testCopilot(ws.home), ...opts.adapters }, runEnv, cliEnv, home: ws.home, stateDir: path.join(ws.home, '.board-runner'), accessFile: accessFile(ws.home) },
    clock: opts.clock,
    secretsFile: opts.secrets ? secretsFile(ws.home) : undefined,
    scriptEnv: runEnv,
    exec: opts.exec,
    allowance: opts.allowance,
    database: opts.database,
    intake: opts.intake,
  });
  await runner.start();
  cleanups.push(() => runner.stop());
  return { runner, log };
}

// ------------------------------------------------------------------------------- the page's side

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

/** A JWK as Web Crypto takes it (Node's types have no DOM Jwk). */
export type Jwk = { kty?: string; crv?: string; x?: string; y?: string; d?: string };

type Fixed = { pagePrivateJwk: Jwk; pagePublicJwk: Jwk; iv: Uint8Array<ArrayBuffer> };

/** What the page does with a pasted code (of a sign-in or a Connect), in Web Crypto. */
export function pageEncrypt(runnerPublicJwk: Jwk, login: string, code: string, fixed?: Fixed): Promise<{ ephemeralKey: Jwk; iv: string; ciphertext: string }> {
  return pageSeal('board-login-code', runnerPublicJwk, login, code, fixed);
}

/** What the page does with a secret's value: info "board-secret", the name as additional data. */
export function pageEncryptSecret(runnerPublicJwk: Jwk, name: string, value: string, fixed?: Fixed): Promise<{ ephemeralKey: Jwk; iv: string; ciphertext: string }> {
  return pageSeal('board-secret', runnerPublicJwk, name, value, fixed);
}

/** What the page does with a mail connection: info "board-mail", the server's name as additional data. */
export function pageEncryptMail(runnerPublicJwk: Jwk, server: string, user: string, password: string): Promise<{ ephemeralKey: Jwk; iv: string; ciphertext: string }> {
  return pageSeal('board-mail', runnerPublicJwk, server, JSON.stringify({ user, password }));
}

async function pageSeal(info: string, runnerPublicJwk: Jwk, aad: string, text: string, fixed?: Fixed): Promise<{ ephemeralKey: Jwk; iv: string; ciphertext: string }> {
  const { subtle } = globalThis.crypto;
  const ecdh = { name: 'ECDH', namedCurve: 'P-256' } as const;
  let privateKey: Awaited<ReturnType<typeof subtle.importKey>>;
  let publicJwk: Jwk;
  if (fixed) {
    privateKey = await subtle.importKey('jwk', fixed.pagePrivateJwk, ecdh, false, ['deriveBits']);
    publicJwk = fixed.pagePublicJwk;
  } else {
    const pair = await subtle.generateKey(ecdh, true, ['deriveBits']);
    privateKey = pair.privateKey;
    const { kty, crv, x, y } = await subtle.exportKey('jwk', pair.publicKey);
    publicJwk = { kty, crv, x, y };
  }
  const iv = fixed?.iv ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
  const runnerKey = await subtle.importKey('jwk', runnerPublicJwk, ecdh, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: runnerKey }, privateKey, 256);
  const hkdf = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const aes = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(info) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) }, aes, new TextEncoder().encode(text));
  return { ephemeralKey: publicJwk, iv: b64url(iv), ciphertext: b64url(new Uint8Array(sealed)) };
}

// ------------------------------------------------------------------------------- hub calls with a session

export async function call(hub: MockHub, cookie: string, method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(hub.url + route, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/**
 * Makes the stand-in hub take a user's workspace as protected from here on, for tests of what needs
 * that (jobs, files) with a runner that has no separate users. Such a runner reports "not protected"
 * whenever it reports its secrets, and the hub then forgets the earlier report: a value set by hand
 * was lost when a report came between the setting and the test's request. So the report is fixed.
 */
export function keepProtected(user: UserState): void {
  const report = { secrets: [], publicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }, protected: true as const };
  Object.defineProperty(user, 'secrets', { get: () => report, set: () => {}, configurable: true, enumerable: true });
}
