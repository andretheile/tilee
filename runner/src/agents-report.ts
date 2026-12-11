// The agents report: for each CLI, whether it is installed, its version and
// its login state, checked without spending model usage. Only our own short texts go into
// `detail`; nothing a CLI prints is passed on, so no account name, email address or token can.

import { detailOf, say } from './said.ts';
import { parseVersion, truncate } from './agents/common.ts';
import type { Adapter, AgentName, AgentState, LoginState, RunCommand } from './agents/types.ts';
import { AGENT_NAMES } from './agents/types.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';

export const DETAIL_MAX = 200;

export async function checkAgent(adapter: Adapter, run: RunCommand): Promise<AgentState> {
  const version = await run(adapter.binary, ['--version'], { timeoutMs: 20_000, env: adapter.env });
  if (version.failure === 'missing') {
    return { installed: false, version: null, signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_installed', { agent: adapter.label })) };
  }
  if (version.failure === 'timeout') {
    return { installed: true, version: null, signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.no_answer', { agent: adapter.label })) };
  }
  const state = await adapter.status(run).catch((): LoginState => ({ signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: adapter.label })) }));
  const detail = truncate(state.detail, DETAIL_MAX);
  return {
    installed: true,
    version: parseVersion(`${version.stdout}\n${version.stderr}`),
    signedIn: state.signedIn,
    method: state.method,
    expiresAt: state.expiresAt,
    detail,
    // The code goes with the whole detail only.
    ...(state.detailSaid && detail === state.detail ? { detailSaid: state.detailSaid } : {}),
  };
}

export class AgentMonitor {
  private readonly adapters: Readonly<Record<AgentName, Adapter>>;
  private readonly run: RunCommand;
  private readonly log: Logger;
  private report: Record<AgentName, AgentState> | null = null;
  private checking: Promise<Record<AgentName, AgentState>> | null = null;
  private following: Promise<Record<AgentName, AgentState>> | null = null;
  private stopped = false;

  constructor(adapters: Readonly<Record<AgentName, Adapter>>, run: RunCommand, log: Logger) {
    this.adapters = adapters;
    this.run = run;
    this.log = log;
  }

  /** The last report, checking first when there is none. */
  async current(): Promise<Record<AgentName, AgentState>> {
    return this.report ?? this.check();
  }

  /**
   * Checks every CLI again (in parallel). While a check is running, the answer is the one after it,
   * which starts once it is over: a check asked for right after a sign-out must not report what the
   * running one saw before it. Everyone who asks meanwhile shares that next check.
   */
  check(): Promise<Record<AgentName, AgentState>> {
    // A stopped runner starts no CLI any more: the last report stands.
    if (this.stopped) return this.checking ?? (this.report ? Promise.resolve(this.report) : Promise.reject(new Error('the runner is stopping')));
    if (this.checking) {
      this.following ??= this.checking.catch(() => {}).then(() => {
        this.following = null;
        return this.check();
      });
      return this.following;
    }
    this.checking = (async () => {
      try {
        const states = await Promise.all(
          AGENT_NAMES.map((name) =>
            checkAgent(this.adapters[name], this.run).catch((error: unknown) => {
              this.log.warn('agents.check-failed', { agent: name, error: errorText(error) });
              return { installed: false, version: null, signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.not_checked')) } satisfies AgentState;
            }),
          ),
        );
        // Which internet levels each CLI can give, from its adapter, and the number of the way it is
        // run, with which the hub keeps a check's result.
        const report = Object.fromEntries(AGENT_NAMES.map((name, i) => [name, { ...states[i]!, internetLevels: [...this.adapters[name].internetLevels], separationRev: this.adapters[name].separationRev }])) as unknown as Record<AgentName, AgentState>;
        this.report = report;
        this.log.info('agents.checked', Object.fromEntries(AGENT_NAMES.map((name) => [name, describe(report[name])])));
        return report;
      } finally {
        this.checking = null;
      }
    })();
    return this.checking;
  }

  /** No new checks from now on; resolves once the one that is running (if any) is over. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.checking?.catch(() => {});
  }
}

/** For the log: "2.1.326,signed-in", "missing". */
function describe(state: AgentState): string {
  if (!state.installed) return 'missing';
  const login = state.signedIn === null ? 'unknown' : state.signedIn ? 'signed-in' : 'signed-out';
  return `${state.version ?? '?'},${login}`;
}
