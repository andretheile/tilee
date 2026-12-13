// One run of an agent CLI without a person: started in the workspace folder in
// its own process group, its output read line by line through the adapter's parser, stopped with
// SIGINT, then SIGTERM, then SIGKILL on cancel, at the time limit, or when it lingers after its result.

import { byDuration, failure, say } from './said.ts';
import { plainSpawn, type ExecChild, type Spawner } from './exec.ts';
import type { Adapter, InvocationOptions, ParsedEvent, ParsedResult, ToolUse } from './agents/types.ts';
import { checkedSessionId } from './sessions.ts';

export interface AgentRunTimings {
  /** A run ends by itself after 20 minutes. */
  limitMs: number;
  /** After its final result, how long the CLI may take to exit before it is stopped. */
  exitWaitMs: number;
  /** Between SIGINT, SIGTERM and SIGKILL. */
  graceMs: number;
  /**
   * How long a run waits for the place of an earlier run of its kind that is
   * being stopped; by default twice the grace period and 30 s for the work after a run.
   */
  slotWaitMs?: number;
}

export const DEFAULT_RUN_TIMINGS: AgentRunTimings = { limitMs: 20 * 60_000, exitWaitMs: 10_000, graceMs: 3000 };

interface AgentRunOptions {
  adapter: Adapter;
  prompt: string;
  sessionId: string | null;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Passed to the adapter: what the CLI must not change (assistant runs). */
  invocation?: InvocationOptions;
  onEvent: (event: ParsedEvent) => void;
  timings?: Partial<AgentRunTimings>;
  /** How the CLI is started (as its own user, in a container). */
  spawn?: Spawner;
  /** The CLI process's own id, once it runs (bin/board's callers are placed by it). */
  onStarted?: (pid: number) => void;
  /** The CLI wrote to its standard output for the first time (for the run's timing in the log). */
  onFirstOutput?: () => void;
  /** The paths the CLI's own file tools wrote, as soon as the stream shows each write done. */
  onWrites?: (paths: string[]) => void;
}

interface AgentRunOutcome {
  result: ParsedResult;
  sessionId: string | null;
  producedOutput: boolean;
  /** The model that answered, when the CLI reported it. */
  model: string | null;
  /** The tool calls the CLI reported, with whether each failed; absent where it reports none. */
  tools?: readonly ToolUse[];
  /** The CLI said it has no login, and the run was stopped for it. */
  needsSignIn?: boolean;
}

const STDERR_KEEP = 16 * 1024;
const LINE_MAX = 16 * 1024 * 1024;

function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false; // ESRCH: the group is gone
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class AgentRun {
  readonly done: Promise<AgentRunOutcome>;
  private readonly opts: AgentRunOptions;
  private readonly timings: AgentRunTimings;
  private pid: number | undefined;
  private exited = false;
  private stopReason: 'cancelled' | 'timeout' | 'lingering' | 'needs-sign-in' | null = null;
  private stopping: Promise<void> | null = null;
  private resolveExit!: () => void;
  private readonly exitedPromise = new Promise<void>((resolve) => {
    this.resolveExit = resolve;
  });

  constructor(opts: AgentRunOptions) {
    this.opts = opts;
    this.timings = { ...DEFAULT_RUN_TIMINGS, ...opts.timings };
    this.done = this.run();
  }

  /** Stops the run; it ends with the error kind `cancelled`. */
  cancel(): Promise<void> {
    return this.stop('cancelled');
  }

  private stop(reason: 'cancelled' | 'timeout' | 'lingering' | 'needs-sign-in'): Promise<void> {
    if (this.exited || this.pid === undefined) return Promise.resolve();
    this.stopReason ??= reason;
    this.stopping ??= (async () => {
      const pid = this.pid as number;
      for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        signalGroup(pid, signal);
        const waited = await Promise.race([this.exitedPromise.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), this.timings.graceMs))]);
        if (waited) return;
      }
      signalGroup(pid, 'SIGKILL');
      await this.exitedPromise;
    })();
    return this.stopping;
  }

  private async run(): Promise<AgentRunOutcome> {
    const { adapter, cwd } = this.opts;
    // An id goes to a CLI, and comes back from it, only in the form the runner
    // keeps; a chat's conversation and a check's rounds both pass here.
    const invocation = adapter.invocation(this.opts.prompt, checkedSessionId(this.opts.sessionId), cwd, this.opts.invocation);
    const parser = adapter.parser(cwd);
    let stderr = '';
    let startError: string | undefined;
    let startMissing: string | undefined;
    let code: number | null = null;
    let signal: NodeJS.Signals | null = null;

    let child: ExecChild;
    try {
      child = (this.opts.spawn ?? plainSpawn)(invocation.command, invocation.args, {
        cwd,
        env: { ...this.opts.env, ...adapter.env, ...invocation.env },
        detached: true,
        stdio: [invocation.stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.exited = true;
      this.resolveExit();
      return { result: parser.result({ code: null, signal: null, stderr: '', startError: (error as Error).message }), sessionId: null, producedOutput: false, model: null, tools: parser.tools };
    }
    this.pid = child.pid;
    void child.started.then((pid) => {
      if (pid !== null) this.opts.onStarted?.(pid);
    });
    if (invocation.stdin !== null) {
      child.stdin?.on('error', () => {}); // the CLI may exit before reading it all
      child.stdin?.end(invocation.stdin);
    }

    const limit = setTimeout(() => void this.stop('timeout'), this.timings.limitMs);
    let linger: ReturnType<typeof setTimeout> | undefined;
    let buffer = '';
    const decoder = new TextDecoder('utf-8');
    // A CLI that waits for a login instead of ending is stopped at once. Only its
    // error output is read for it: what it prints as its answer could quote any text.
    let told = '';
    const watchSignIn = (text: string) => {
      if (!adapter.needsSignIn || this.stopReason) return;
      told = (told + text).slice(-4096);
      if (adapter.needsSignIn.test(told)) void this.stop('needs-sign-in');
    };
    const handleLine = (line: string) => {
      if (!line.trim()) return;
      let events: ParsedEvent[] = [];
      try {
        events = parser.feed(line);
      } catch {
        events = [];
      }
      for (const event of events) this.opts.onEvent(event);
      const written = parser.takeWrites?.() ?? [];
      if (written.length) this.opts.onWrites?.(written);
      if (parser.finished && !linger) linger = setTimeout(() => void this.stop('lingering'), this.timings.exitWaitMs);
    };
    let output = false;
    child.stdout?.on('data', (chunk: Buffer) => {
      if (!output) {
        output = true;
        this.opts.onFirstOutput?.();
      }
      buffer += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        handleLine(line);
      }
      if (buffer.length > LINE_MAX) buffer = ''; // a line this long is not an event; drop it
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEEP);
      watchSignIn(chunk);
    });

    await new Promise<void>((resolve) => {
      child.on('error', (error: NodeJS.ErrnoException) => {
        startError = error.code === 'ENOENT' ? `${invocation.command} is not installed` : error.message;
        if (error.code === 'ENOENT') startMissing = invocation.command;
        resolve();
      });
      child.on('exit', (c: number | null, s: NodeJS.Signals | null) => {
        code = c;
        signal = s;
        this.exited = true;
        this.resolveExit();
        // Whatever the agent left running in its group (a dev server, a watcher) goes with it, so
        // that it cannot hold the output open; then the rest of the output is read.
        setTimeout(() => {
          if (this.pid !== undefined && groupAlive(this.pid)) signalGroup(this.pid, 'SIGKILL');
        }, 300);
        setTimeout(resolve, 3000);
      });
      child.on('close', () => resolve());
    });
    this.exited = true;
    this.resolveExit();
    clearTimeout(limit);
    if (linger) clearTimeout(linger);
    buffer += decoder.decode();
    if (buffer) handleLine(buffer);
    if (this.pid !== undefined && groupAlive(this.pid)) signalGroup(this.pid, 'SIGKILL');

    let result = parser.result({ code, signal, stderr, startError, ...(startMissing ? { startMissing } : {}) });
    if (this.stopReason === 'needs-sign-in') {
      const error = failure('auth', say('run.needs_sign_in', { agent: adapter.label }));
      return { result: { ok: false, text: result.text, error }, sessionId: checkedSessionId(parser.sessionId), producedOutput: parser.producedOutput, model: parser.model, tools: parser.tools, needsSignIn: true };
    }
    if (this.stopReason === 'cancelled') {
      result = { ok: false, text: result.text, error: failure('cancelled', say('run.stopped')) };
    } else if (this.stopReason === 'timeout' && !parser.finished) {
      const limit = byDuration(this.timings.limitMs);
      result = { ok: false, text: result.text, error: failure('timeout', say(limit.unit === 'minutes' ? 'run.time_limit_minutes' : 'run.time_limit_seconds', { n: limit.n })) };
    }
    return { result, sessionId: checkedSessionId(parser.sessionId), producedOutput: parser.producedOutput, model: parser.model, tools: parser.tools };
  }
}
