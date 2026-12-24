// The link with which somebody signs in to an agent's vendor comes from the CLI in their workspace, and whatever
// steers the CLI could make it one of its own. So the page is shown a link only when it goes to that vendor's
// sign-in, and where the vendor's site is more than that, to the sign-in's own path and back to its own page.
// Any other ends the sign-in, and the runner is told to stop the CLI.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { REPORT, RUNS_WITH } from '../support/board.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let runner: EventStream;
let page: EventStream;
let starts: number;
beforeEach(async () => {
  starts = 0;
  world = await createWorld({ at: '2026-11-26T08:00:00.000Z' });
  await world.addUsers('alice');
  const there = { installed: true, version: '1.0.0', signedIn: false, method: null, expiresAt: null, detail: '', ...RUNS_WITH };
  const agents = { ...REPORT.agents, codex: there, grok: there, antigravity: there, copilot: there };
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents } })).status).toBe(200);
  runner = await world.runner('alice');
  page = await world.shell('alice');
});
afterEach(closeWorlds);

/** What the page and the runner get to hear when the CLI shows this link for a sign-in to `agent`. */
async function shows(agent: string, url: string): Promise<{ status: number; code?: string; steps: Record<string, unknown>[]; stopped: boolean }> {
  // Five sign-ins may begin in ten minutes.
  if (++starts % 5 === 0) await world.pass(11 * 60_000);
  const { status: started, body } = await world.api('POST', `/api/agents/${agent}/login`, { as: 'alice' });
  expect(started).toBe(202);
  const step = await world.api('POST', `/api/workspace/logins/${body.login}/steps`, { token: 'alice', body: { step: 'link', url, userCode: agent === 'copilot' ? 'ABCD-1234' : null } });
  const of = (stream: EventStream, name: string) => stream.events.filter(({ event, data }) => event === name && (data as { login?: string }).login === body.login).map(({ data }) => data as Record<string, unknown>);
  const stopped = of(runner, 'trigger').some(({ type }) => type === 'login-cancel');
  const steps = of(page, 'login');
  if (!stopped) await world.api('POST', `/api/agents/logins/${body.login}/cancel`, { as: 'alice' });
  return { status: step.status, code: step.body.error?.code, steps, stopped };
}

/** Every one of these is refused, and never reaches the page. */
async function refuses(agent: string, label: string, links: Record<string, string>): Promise<void> {
  for (const [why, url] of Object.entries(links)) {
    const { status, code, steps, stopped } = await shows(agent, url);
    expect([status, code, stopped], why).toEqual([403, 'link_host_not_allowed', true]);
    expect(steps.at(-1), why).toMatchObject({ step: 'done', ok: false, message: expect.stringContaining(`${label} showed a sign-in link that is not its vendor's sign-in page`) });
    expect(JSON.stringify(steps), why).not.toContain(url);
  }
}
async function takes(agent: string, ...links: string[]): Promise<void> {
  for (const url of links) {
    const { status, steps, stopped } = await shows(agent, url);
    expect([status, stopped], url).toEqual([200, false]);
    expect(steps.at(-1), url).toMatchObject({ step: 'link', url });
  }
}

const GOOGLE = `https://accounts.google.com/o/oauth2/v2/auth?client_id=x.apps.googleusercontent.com&redirect_uri=${encodeURIComponent('https://antigravity.google/oauth-callback')}&response_type=code&scope=openid&state=s1`;
const CURSOR = `https://cursor.com/api/auth/login?redirect_uri=${encodeURIComponent('/loginDeepControl?challenge=made-up&uuid=made-up&mode=login&redirectTarget=cli')}&force_login=true`;
const GITHUB = 'https://github.com/login/device';

it('Claude Code and Codex: on a host of their vendor', async () => {
  await takes('claude', 'https://claude.com/cai/oauth/authorize?code=true', 'https://claude.ai/oauth/authorize', 'https://platform.claude.com/oauth/authorize');
  await takes('codex', 'https://auth.openai.com/codex/device');
  await refuses('claude', 'Claude Code', {
    'a look-alike host': 'https://claude.example-login.net/oauth/authorize',
    'a host that begins like it': 'https://claude.ai.evil.example/oauth/authorize',
    'a path that has its name': 'https://evil.example/claude.ai/oauth/authorize',
    "Codex's vendor": 'https://auth.openai.com/codex/device',
    'the sign-in of Antigravity': GOOGLE,
    'the sign-in of Grok Build': CURSOR,
  });
  await refuses('codex', 'Codex', { 'the sign-in of Copilot': GITHUB });
});

it("Antigravity: Google's sign-in, which serves every application, for Antigravity's alone", async () => {
  const back = encodeURIComponent('https://antigravity.google/oauth-callback');
  await takes('antigravity', GOOGLE, GOOGLE.replace('/o/oauth2/v2/auth', '/o/oauth2/auth'));
  await refuses('antigravity', 'Antigravity', {
    'another host': GOOGLE.replace('accounts.google.com', 'accounts.google.com.evil.example'),
    'another port': GOOGLE.replace('accounts.google.com', 'accounts.google.com:8443'),
    'another path': GOOGLE.replace('/o/oauth2/v2/auth', '/ServiceLogin'),
    'another application': GOOGLE.replace(back, encodeURIComponent('https://mail.example/oauth-callback')),
    'a way back beside it': GOOGLE.replace(back, encodeURIComponent('https://antigravity.google/oauth-callback/../evil')),
    'no way back': GOOGLE.replace(`&redirect_uri=${back}`, ''),
    'two ways back': `${GOOGLE}&redirect_uri=${encodeURIComponent('https://evil.example/')}`,
    "Claude's host": 'https://claude.ai/oauth/authorize?code=true',
  });
});

it("Grok Build: the sign-in on cursor.com, which has all of Cursor, back to Cursor's own page", async () => {
  await takes('grok', CURSOR);
  const login = 'https://cursor.com/api/auth/login';
  await refuses('grok', 'Grok Build', {
    "Cursor's own sign-in page": 'https://cursor.com/loginDeepControl?state=made-up',
    'another page': 'https://cursor.com/settings',
    'a path beside it': `${login}/other`,
    'a look-alike host': 'https://cursor.com.evil.example/api/auth/login',
    'another host of Cursor': 'https://www.cursor.com/api/auth/login',
    'another port': 'https://cursor.com:8443/api/auth/login',
    'the host it once had': 'https://accounts.x.ai/device',
    'no way back': `${login}?force_login=true`,
    'back to another site': `${login}?redirect_uri=${encodeURIComponent('https://evil.example/loginDeepControl?')}`,
    'back to another site, without a scheme': `${login}?redirect_uri=${encodeURIComponent('//evil.example/loginDeepControl?')}`,
    'back to another page of Cursor': `${login}?redirect_uri=${encodeURIComponent('/settings')}`,
    'two ways back': `${CURSOR}&redirect_uri=${encodeURIComponent('/settings')}`,
  });
});

it("GitHub Copilot CLI: exactly the page for devices, as github.com has all of GitHub", async () => {
  await takes('copilot', GITHUB, 'https://GitHub.com/login/device');
  await refuses('copilot', 'GitHub Copilot CLI', {
    'another path': 'https://github.com/login/oauth/authorize?client_id=x',
    'a path beside it': `${GITHUB}/select_account`,
    "somebody's page": 'https://github.com/someone/login/device',
    'a look-alike host': 'https://github.com.evil.example/login/device',
    'another host of GitHub': 'https://gist.github.com/login/device',
    'a host that ends like it': 'https://evilgithub.com/login/device',
    'a query': `${GITHUB}?user_code=ABCD-1234`,
    'an empty query': `${GITHUB}?`,
    'a fragment': `${GITHUB}#code`,
    'another port': 'https://github.com:8443/login/device',
    'other letters': 'https://github.com/LOGIN/device',
  });
});

it('one that is not https, or names a user, is no link at all, and the sign-in goes on', async () => {
  for (const [agent, good] of [['claude', 'https://claude.ai/oauth/authorize'], ['antigravity', GOOGLE], ['grok', CURSOR], ['copilot', GITHUB]] as const) {
    for (const url of [good.replace('https:', 'http:'), good.replace('https://', 'https://someone@')]) {
      const { status, steps, stopped } = await shows(agent, url);
      expect([status, stopped], url).toEqual([400, false]);
      expect(JSON.stringify(steps), url).not.toContain(url);
    }
  }
});
