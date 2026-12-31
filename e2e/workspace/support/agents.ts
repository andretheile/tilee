// What the program of an agent does in a test, and what is seen of it. Each is a stand-in that knows the real
// one's words (e2e/fixtures/fake-cli/fake-cli.mjs) and reads what a test wants of it from its home.

import { waitFor } from './wait.ts';
import type { SignInAgent } from '../../../shell/src/rules/agent-words.ts';
import type { Workspace, WorkspaceUser } from './workspace.ts';

/** What the program of an agent has below its home when it is signed in. Nobody was ever given one of these logins. */
const LOGINS: Record<SignInAgent, Record<string, string>> = {
  // The stand-ins of the first two go by a file of their own, and never open that of the real one.
  claude: { '.fake-agents/claude.json': '{"signedIn":true}', '.claude/.credentials.json': '{"claudeAiOauth":{"accessToken":"STAND-IN"}}' },
  codex: { '.fake-agents/codex.json': '{"signedIn":true}', '.codex/auth.json': '{"tokens":{"access_token":"STAND-IN"}}' },
  grok: { '.grok/auth.json': '{"access_token":"STAND-IN"}' },
  antigravity: { '.gemini/antigravity-cli/antigravity-oauth-token': '{"auth_method":"consumer","token":{"access_token":"STAND-IN","token_type":"Bearer","refresh_token":"STAND-IN","expiry":"2030-01-01T00:00:00Z"}}' },
  copilot: { '.copilot/config.json': '{"loggedInUsers":[{"host":"https://github.com","login":"nobody"}],"copilotTokens":{"https://github.com:nobody":"STAND-IN"}}' },
  opencode: { '.local/share/opencode/opencode.db': '[{"id":"cred_1","integrationID":"openrouter","value":{"type":"key","key":"STAND-IN"}}]' },
};

const USERS = { claude: 'claude', codex: 'codex', grok: 'grok', antigravity: 'agy', copilot: 'copilot', opencode: 'opencode' } as const satisfies Record<SignInAgent, WorkspaceUser>;

export class StandIn {
  readonly #workspace: Workspace;
  readonly #agent: SignInAgent;
  readonly #user: WorkspaceUser;

  constructor(workspace: Workspace, agent: SignInAgent) {
    this.#workspace = workspace;
    this.#agent = agent;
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
    for (const [file, login] of Object.entries(LOGINS[this.#agent])) await this.home(`umask 077; mkdir -p $(dirname ${file}); echo '${login}' > ${file}`);
  }

  /** The same, and its login is gone. */
  async losesLogin(): Promise<void> {
    await this.home(`rm ${Object.keys(LOGINS[this.#agent]).join(' ')}`);
  }

  /** What it was asked in each of its conversations, in no order. */
  async wasAsked(): Promise<string[][]> {
    const said = await this.home('for one in .fake-agents/sessions/*.json; do [ -e "$one" ] || continue; cat "$one"; echo; done');
    return said.split('\n').flatMap((one) => (one ? [JSON.parse(one).prompts] : []));
  }

  /** The arguments that it was started with in a run, for each start of it. */
  async startedWith(run: string): Promise<string[][]> {
    return JSON.parse(await this.home(`cat .fake-agents/argv-${run}.json`));
  }

  /** Waits until it is where its message said `[fake:mark <place>]`. */
  async reaches(place: string): Promise<void> {
    await waitFor(async () => (await this.home(`[ -e .fake-agents/${place} ] && echo there || true`)) !== '', 15_000);
  }

  /** Has it go on from where its message said `[fake:wait-for <place>]`. */
  async goesOn(place: string): Promise<void> {
    await this.home(`touch .fake-agents/${place}`);
  }

  /** Whether a process of it is there whose number it wrote in this file. */
  async lives(file: string): Promise<boolean> {
    return (await this.home(`kill -0 "$(cat .fake-agents/${file}.pid)" 2> /dev/null && echo lives || true`)) !== '';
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
