// The agents of a workspace: which there are, and how a person signs in to one at the page and out of it again,
// also when its time to stay signed in is up. Their programs are stand-ins (./support/agents.ts).

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptLoginCode } from '../../shell/src/server/login-crypto.ts';
import type { AgentInfo, AgentName, AgentsResponse, LoginEvent } from '../api/support/types.ts';
import { waitFor } from './support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { StandIn } from './support/agents.ts';
import { Page } from './support/page.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
  workspace = await newWorkspace(world, 'alice');
  await workspace.start();
  page = await Page.open(world, 'alice');
  await waitFor(async () => (await page.get<AgentsResponse>('/api/agents')).agents.claude !== undefined, 15_000);
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

const agents = () => page.get<AgentsResponse>('/api/agents');
/** Waits until the page shows an agent so. */
const shows = (agent: AgentName, that: Partial<AgentInfo>) =>
  waitFor(async () => {
    const shown = (await agents()).agents[agent];
    return shown && Object.entries(that).every(([name, value]) => shown[name as keyof AgentInfo] === value) && shown;
  }, 15_000);

/** The person says something at the page that the server alone answers. */
async function says(method: string, path: string, body?: unknown) {
  const answer = await world.api(method, path, { as: 'alice', body });
  expect(answer.status, answer.text).toBeLessThan(300);
  return answer.body;
}

/** The person presses "Sign in" of an agent. */
async function signIn(agent: AgentName) {
  const id: string = (await says('POST', `/api/agents/${agent}/login`)).login;
  const steps: LoginEvent[] = [];
  /** The next step that the page hears of. */
  const next = async () => {
    const step = await page.hears<LoginEvent>('login', (told) => told.login === id && !steps.some((known) => known === told));
    steps.push(step);
    const { login: _, agent: of, ...said } = step;
    expect(of).toBe(agent);
    return said;
  };
  return {
    id,
    next,
    /** The person pastes the code of the vendor's page, once the sign-in asks for one. */
    async pastes(code: string, id_ = id) {
      const step = await next();
      if (step.step !== 'need-code') throw new Error(`the sign-in asks for no code: ${JSON.stringify(step)}`);
      return page.asks('POST', `/api/agents/logins/${id}/code`, await encryptLoginCode(code, id_, step.publicKey));
    },
    cancel: () => says('POST', `/api/agents/logins/${id}/cancel`),
  };
}

const IN_A_TERMINAL = (user: string) => `Sign in from a terminal instead, as the user ${user}, with the program's own sign-in; Settings, Your AI, says under Details how to open one.`;

test('are shown with their versions, and with who is signed in, also by a terminal', async () => {
  const { agents: shown, active } = await agents();
  expect(active).toBeNull();
  const state = Object.fromEntries(Object.entries(shown).map(([agent, { installed, version, signedIn }]) => [agent, `${installed} ${version} ${signedIn}`]));
  expect(state).toEqual({ claude: 'true 2.1.326 false', codex: 'true 0.172.0 false', grok: 'true 2.0.15 false', antigravity: 'true 1.5.17 false', copilot: 'true 1.0.116 false', opencode: 'true 2.6.7 false' });
  expect(shown.claude).toMatchObject({ method: null, expiresAt: null, detail: 'Not signed in.', models: [], internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1 });
  expect(shown.codex).toMatchObject({ internetLevels: ['off', 'search', 'open'], separationRev: 2 });
  expect(shown.opencode).toMatchObject({ detail: 'OpenCode has no key of a provider yet.', internetLevels: ['off', 'open'], separationRev: 2 });

  await new StandIn(workspace, 'codex').signsIn();
  await workspace.stop();
  await workspace.start();
  expect(await shows('codex', { signedIn: true })).toMatchObject({ method: 'subscription', detail: '' });
  // The only one that is signed in answers the chat.
  expect((await agents()).active).toBe('codex');
});

test('a sign-in with the code of the vendor\'s page', async () => {
  const claude = new StandIn(workspace, 'claude');
  await claude.will({ code: 'fake-c0de#fake-state' });
  const login = await signIn('claude');
  const link = await login.next();
  expect(link).toMatchObject({ step: 'link', url: expect.stringMatching(/^https:\/\/claude\.com\/cai\/oauth\/authorize\?.*state=FAKEstate$/), userCode: null });
  // Encrypted for another sign-in, and then with a key that types: neither gets to the program, which would end.
  expect(await login.pastes('fake-c0de#fake-state', 'lg_of_somebody_else')).toMatchObject({ ok: false, message: 'The code could not be decrypted. Paste it again.' });
  expect(await login.pastes('fake-c0de\r#fake-state')).toMatchObject({ ok: false });
  expect(await login.pastes('fake-c0de#fake-state')).toMatchObject({ ok: true });
  expect(await login.next()).toMatchObject({ step: 'done', ok: true, message: 'Signed in to Claude.' });
  expect(await shows('claude', { signedIn: true })).toMatchObject({ method: 'subscription', expiresAt: '2030-01-01T00:00:00.000Z' });
  expect(await (await claude.signingIn()).over()).toBe(true);
  expect(workspace.log.join('\n')).not.toMatch(/fake-c0de|FAKEstate|Paste code|fake-user/);
});

test('a sign-in with a code to type at the vendor\'s page', async () => {
  const codex = new StandIn(workspace, 'codex');
  await codex.will({ userCode: 'QX7P-4KD9M' });
  const first = await signIn('codex');
  expect(await first.next()).toEqual({ step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'QX7P-4KD9M' });
  const program = await codex.signingIn();
  expect(await program.over()).toBe(false);
  await first.cancel();
  expect(await first.next()).toMatchObject({ step: 'done', ok: false, message: 'The sign-in was cancelled.' });
  await waitFor(() => program.over());

  const second = await signIn('codex');
  await second.next();
  await codex.allowed();
  expect(await second.next()).toMatchObject({ step: 'done', ok: true, message: 'Signed in to ChatGPT.' });
  await shows('codex', { signedIn: true });
});

test('a sign-in that does not work says why, and nothing of it goes on', async () => {
  const claude = new StandIn(workspace, 'claude');
  // A link to anybody but the vendor is not shown.
  await claude.will({ login: 'evil-host' });
  const elsewhere = await signIn('claude');
  expect(await elsewhere.next()).toMatchObject({ step: 'done', ok: false, message: `Claude showed a sign-in link to a site that is not one of its vendor's sign-in sites, so it is not shown. ${IN_A_TERMINAL('claude')}` });
  await waitFor(async () => (await claude.signingIn()).over());

  await claude.will({ code: 'the-right-one' });
  const refused = await signIn('claude');
  await refused.next();
  await refused.pastes('a-wrong-one');
  expect(await refused.next()).toMatchObject({ step: 'done', ok: false, message: 'The sign-in did not finish: Claude exited with code 1.' });

  await new StandIn(workspace, 'codex').will({ login: 'fail' });
  const failed = await signIn('codex');
  await failed.next();
  expect(await failed.next()).toMatchObject({ step: 'done', ok: false, message: expect.stringMatching(/^The sign-in did not finish: ChatGPT exited with code 1\. ./) });

  expect((await agents()).agents).toMatchObject({ claude: { signedIn: false }, codex: { signedIn: false } });
});

test('a sign-in with a menu before its link', async () => {
  const grok = new StandIn(workspace, 'grok');
  const login = await signIn('grok');
  expect(await login.next()).toMatchObject({ step: 'link', url: expect.stringMatching(/^https:\/\/cursor\.com\/api\/auth\/login\?/), userCode: null });
  expect((await grok.home('cat .fake-agents/grok-menu.log')).trim()).toBe('Sign in with Grok');
  await grok.allowed();
  expect(await login.next()).toMatchObject({ step: 'done', ok: true });
  await shows('grok', { signedIn: true });

  expect(await page.asks('POST', '/api/agents/grok/logout')).toMatchObject({ ok: true, message: '' });
  await shows('grok', { signedIn: false });
  expect(await grok.signOuts()).toBe(1);
});

describe('whose login is a file that a helper reads', () => {
  test('Google AI is asked once more after its sign-in, and signed out by its file', async () => {
    const agy = new StandIn(workspace, 'antigravity');
    await agy.will({ code: 'agy-code-4/0Afake' });
    const wrong = await signIn('antigravity');
    expect(await wrong.next()).toMatchObject({ step: 'link', url: expect.stringMatching(/^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/) });
    await wrong.pastes('agy-code-of-another-day');
    expect(await wrong.next()).toMatchObject({ step: 'done', ok: false, message: expect.stringContaining('did not accept the code. Each sign-in link takes one code') });

    const login = await signIn('antigravity');
    await login.next();
    await login.pastes('agy-code-4/0Afake');
    expect(await login.next()).toMatchObject({ step: 'done', ok: true });
    // The program itself goes on after its last line.
    expect(await (await agy.signingIn()).over()).toBe(true);
    const { models } = await shows('antigravity', { signedIn: true });
    expect(models.length).toBeGreaterThan(1);
    expect(await agy.home('grep -v storage=file .fake-agents/agy-starts.log || true; grep acp-login .fake-agents/agy-starts.log | sort -u')).toBe('acp-login storage=file ssh=yes\n');

    expect(await page.asks('POST', '/api/agents/antigravity/logout')).toMatchObject({ ok: true });
    await shows('antigravity', { signedIn: false });
    expect(await agy.home('ls .gemini/antigravity-cli')).toBe('');
  });

  test('GitHub Copilot is told to keep its login in a file', async () => {
    const copilot = new StandIn(workspace, 'copilot');
    const login = await signIn('copilot');
    expect(await login.next()).toEqual({ step: 'link', url: 'https://github.com/login/device', userCode: 'FAKE-1234' });
    await copilot.allowed();
    expect(await login.next()).toMatchObject({ step: 'done', ok: true });
    await shows('copilot', { signedIn: true });
    expect(await page.asks('POST', '/api/agents/copilot/logout')).toMatchObject({ ok: true });
    await shows('copilot', { signedIn: false });
  });
});

test('OpenCode takes the keys of providers, and forgets them all with its sign-out', async () => {
  const opencode = new StandIn(workspace, 'opencode');
  const keys = async () => JSON.parse(await opencode.home('cat .local/share/opencode/opencode.db')).map((one: { integrationID: string; value: unknown }) => [one.integrationID, one.value]);
  for (const pasted of ['openrouter two words', 'no-provider made-up-key']) {
    const no = await signIn('opencode');
    await no.pastes(pasted);
    expect(await no.next()).toMatchObject({ step: 'done', ok: false, messageSaid: { code: 'login.key_not_kept' } });
  }

  for (const pasted of ['openrouter sk-or-made-up', 'mistral made-up-first', 'mistral made-up-too']) {
    const login = await signIn('opencode');
    expect(await login.pastes(pasted)).toMatchObject({ ok: true });
    expect(await login.next()).toMatchObject({ step: 'done', ok: true });
  }
  expect(await shows('opencode', { signedIn: true })).toMatchObject({ method: 'api-key' });
  expect(await keys()).toEqual([['openrouter', { type: 'key', key: 'sk-or-made-up' }], ['mistral', { type: 'key', key: 'made-up-too' }]]);

  expect(await page.asks('POST', '/api/agents/opencode/logout')).toMatchObject({ ok: true });
  await shows('opencode', { signedIn: false });
  expect(await keys()).toEqual([]);
});

const RECORD = '.board/agent-access.json';
const record = async () => JSON.parse(await workspace.as('runner', `cat ${RECORD}`)).agents;

describe('the time to stay signed in', () => {
  const HOUR = 3_600_000;
  let codex: StandIn;

  /** Signs in for an hour of which these are left: the server's clock stands so far back. Until when it is. */
  async function signsInFor(ms: number): Promise<string> {
    codex = new StandIn(workspace, 'codex');
    await codex.allowed();
    await says('PUT', '/api/agents/codex/access', { staySignedIn: 1 });
    await world.setClock(Date.now() - HOUR + ms);
    const login = await signIn('codex');
    await login.next();
    expect(await login.next()).toMatchObject({ step: 'done', ok: true });
    return (await shows('codex', { signedIn: true })).access.signedInUntil!;
  }

  test('is kept, and at its end the agent is signed out', async () => {
    const signedInUntil = await signsInFor(6000);
    await waitFor(async () => (await record()).codex.signedInUntil === signedInUntil);
    expect((await record()).codex).toEqual({ staySignedIn: 1, signedInUntil, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null });
    expect(await codex.signOuts()).toBe(0);
    await shows('codex', { signedIn: false });
    expect(Date.now()).toBeGreaterThan(Date.parse(signedInUntil));
    expect(await codex.signOuts()).toBe(1);
    // The choice stays for the next time.
    await waitFor(async () => (await record()).codex.signedInUntil === null);
    expect((await record()).codex).toMatchObject({ staySignedIn: 1 });
  });

  test('also ends where the workspace does not run at that moment', async () => {
    const signedInUntil = await signsInFor(4000);
    await waitFor(async () => (await record()).codex.signedInUntil === signedInUntil);
    await workspace.stop();
    await waitFor(() => Date.now() > Date.parse(signedInUntil), 10_000);
    await workspace.start();
    await shows('codex', { signedIn: false });
    expect(await codex.signOuts()).toBe(1);
  });

  test('has ended for one that cannot be signed out, and the page says what to do', async () => {
    await signsInFor(4000);
    await codex.will({ logout: 'fail' });
    const said = await waitFor(async () => (await agents()).agents.codex?.detail || undefined, 15_000);
    expect(said).toBe('Its time to stay signed in has ended, but it is still signed in after its sign-out (it exited with code 1). The runner tries again; or sign out in a terminal, as the user codex.');
    await shows('codex', { signedIn: true });
    // By hand it goes, once that works again, and then there is nothing to say.
    await codex.will({});
    expect(await page.asks('POST', '/api/agents/codex/logout')).toMatchObject({ ok: true });
    await shows('codex', { signedIn: false, detail: 'Not signed in.' });
  });
});

test('a sign-out that does not work leaves the agent signed in, and says so', async () => {
  const claude = new StandIn(workspace, 'claude');
  await claude.signsIn();
  await claude.will({ logout: 'fail' });
  expect(await page.asks('POST', '/api/agents/claude/logout')).toMatchObject({
    ok: false,
    message: "Claude's sign-out exited with code 1, and it is still signed in. Sign out in a terminal, as the user claude.",
  });
  await shows('claude', { signedIn: true });
});

test('a pause is kept, and ends by hand', async () => {
  const pause = async (hours: number | null) => (await says('POST', '/api/agents/claude/pause', { hours })).access;
  const kept = (that: object) => waitFor(async () => {
    const { paused, pausedUntil } = (await record()).claude;
    return JSON.stringify({ paused, pausedUntil }) === JSON.stringify(that);
  });
  await pause(null);
  await kept({ paused: true, pausedUntil: null });
  await says('POST', '/api/agents/claude/resume');
  await kept({ paused: false, pausedUntil: null });
  const { pausedUntil } = await pause(2);
  await kept({ paused: true, pausedUntil });
});
