// The agents report: for each CLI, whether it is installed, its version and
// its login state, checked without spending model usage. Only our own short texts go into
// `detail`; nothing a CLI prints is passed on, so no account name, email address or token can. The
// one exception is the names of the account's models where the CLI lists them, each a model name
// that does not look private (cleanModelList).

import { detailOf, say } from './said.ts';
import { parseVersion, truncate } from './agents/common.ts';
import { cleanModelList } from '@tilee/rules/model-names';
import type { Adapter, AgentName, AgentState, LoginState, RunCommand } from './agents/types.ts';
import { AGENT_NAMES } from './agents/types.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { sleep } from './timing.ts';

export const DETAIL_MAX = 200;

/**
 * One CLI's state. `mayAsk`: whether the CLI may be asked for its models now (a signed-in agent
 * that is not paused, whose time is not up, with no run going); otherwise the report keeps what an
 * earlier listing of the same login gave.
 */
export async function checkAgent(adapter: Adapter, run: RunCommand, mayAsk: () => boolean = () => false): Promise<AgentState> {
  const version = await run(adapter.binary, ['--version'], { timeoutMs: 20_000, env: adapter.env });
  if (version.failure === 'missing') {
    return { installed: false, version: null, signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_installed', { agent: adapter.label })), models: [] };
  }
  if (version.failure === 'timeout') {
    return { installed: true, version: null, signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.no_answer', { agent: adapter.label })), models: [] };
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
    models: state.signedIn === true ? await listModels(adapter, run, mayAsk()) : [],
  };
}

/** The account's models, never later than the adapter's own time limit: a CLI that hangs costs the report no more. */
async function listModels(adapter: Adapter, run: RunCommand, ask: boolean): Promise<string[]> {
  if (!adapter.listModels) return [];
  const done = new AbortController();
  const late = sleep((adapter.listModelsMs ?? 0) + 1000, done.signal).then(() => [] as string[]);
  try {
    const names = await Promise.race([adapter.listModels(run, ask).catch(() => [] as string[]), late]);
    return cleanModelList(adapter.name, names);
  } finally {
    done.abort();
  }
}

export class AgentMonitor {
  private readonly adapters: Readonly<Record<AgentName, Adapter>>;
  private readonly run: RunCommand;
  private readonly log: Logger;
  private report: Record<AgentName, AgentState> | null = null;
  private checking: Promise<Record<AgentName, AgentState>> | null = null;
  private following: Promise<Record<AgentName, AgentState>> | null = null;
  private stopped = false;

  private readonly mayAsk: (agent: AgentName) => boolean;

  /** `mayAsk`: whether a CLI may be asked for its account's models now (checkAgent). */
  constructor(adapters: Readonly<Record<AgentName, Adapter>>, run: RunCommand, log: Logger, mayAsk: (agent: AgentName) => boolean = () => false) {
    this.adapters = adapters;
    this.run = run;
    this.log = log;
    this.mayAsk = mayAsk;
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
            checkAgent(this.adapters[name], this.run, () => this.mayAsk(name)).catch((error: unknown) => {
              this.log.warn('agents.check-failed', { agent: name, error: errorText(error) });
              return { installed: false, version: null, signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.not_checked')), models: [] } satisfies AgentState;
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
