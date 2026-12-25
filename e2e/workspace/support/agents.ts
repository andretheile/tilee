// What the program of an agent does in a test, and what is seen of it. Each is a stand-in that knows the real
// one's words (runner/test/fixtures/fake-cli/fake-cli.mjs) and reads what a test wants of it from its home.

import { waitFor } from '../../api/support/wait.ts';
import type { AgentName } from '../../api/support/types.ts';
import type { Workspace, WorkspaceUser } from './workspace.ts';

const USERS = { claude: 'claude', codex: 'codex', grok: 'grok', antigravity: 'agy', copilot: 'copilot', opencode: 'opencode' } as const satisfies Record<AgentName, WorkspaceUser>;

export class StandIn {
  readonly #workspace: Workspace;
  readonly #user: WorkspaceUser;

  constructor(workspace: Workspace, agent: AgentName) {
    this.#workspace = workspace;
    this.#user = USERS[agent];
  }

  /** How it behaves from its next start on, such as `{ login: 'evil-host' }`. */
  async will(control: Record<string, unknown>): Promise<void> {
    await this.home(`mkdir -p .fake-agents; printf %s '${JSON.stringify(control)}' > .fake-agents/control.json`);
  }

  /** The person has said yes at the vendor's page. */
  async allowed(): Promise<void> {
    await this.home('touch .fake-agents/approved');
  }

  /** The person signs in at a terminal, without the page. */
  async signsIn(): Promise<void> {
    await this.home(`mkdir -p .fake-agents; echo '{"signedIn":true}' > .fake-agents/${this.#user}.json`);
  }

  /** How often it was asked to sign out. */
  async signOuts(): Promise<number> {
    return (await this.home(`grep -c '^${this.#user}$' .fake-agents/logouts.log || true`)).split('\n').map(Number)[0] ?? 0;
  }

  /** Waits until its sign-in has begun, and gives what tells later whether that still runs. */
  async signingIn(): Promise<{ over(): Promise<boolean> }> {
    const pid = await waitFor(async () => (await this.home('cat .fake-agents/login.pid 2> /dev/null || true')).trim() || undefined);
    return { over: async () => (await this.home(`kill -0 ${pid} 2> /dev/null || echo over`)).trim() === 'over' };
  }

  home(script: string): Promise<string> {
    return this.#workspace.as(this.#user, script);
  }
}
