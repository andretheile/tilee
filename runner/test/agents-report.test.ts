// The agents report and sign-out, with fake CLIs and the mock hub.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADAPTERS } from '../src/agents/index.ts';
import { agentWorkspace, agyLoginFile, call, fakeState, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, until } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

async function setup(opts: Parameters<typeof startAgentRunner>[4] = {}, before?: (home: string) => void) {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  before?.(ws.home);
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups, opts);
  const user = hub.user('ann');
  await hub.waitFor(() => user.agents, 10_000, 'agents report');
  return { hub, ws, runner, log, user, cookie: hub.createSession('ann') };
}

describe('agents report', () => {
  it('on start: every CLI with its version and login state, and nothing about the account', async () => {
    const s = await setup({}, (home) => signIn(home, 'grok'));
    expect(s.user.agents).toEqual({
      // The internet levels each CLI can give an assistant or routine run; separationRev:
      // the number of the way the runner runs it.
      claude: { installed: true, version: '2.1.326', signedIn: false, method: null, expiresAt: null, detail: 'Not signed in.', internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] },
      codex: { installed: true, version: '0.172.0', signedIn: false, method: null, expiresAt: null, detail: 'Not signed in.', internetLevels: ['off', 'search', 'open'], separationRev: 2, models: [] },
      // From `grok whoami --format json`; its own tools search at most.
      grok: { installed: true, version: '2.0.15', signedIn: true, method: 'subscription', expiresAt: null, detail: '', internetLevels: ['off', 'search', 'open'], separationRev: 1, models: [] },
      // From its login file, through the image's program.
      antigravity: { installed: true, version: '1.5.17', signedIn: false, method: null, expiresAt: null, detail: 'Not signed in.', internetLevels: ['off', 'search', 'open'], separationRev: 3, models: [] },
      copilot: { installed: true, version: '1.0.116', signedIn: false, method: null, expiresAt: null, detail: 'Not signed in.', internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] },
      // The stand-in OpenCode, without a key (its status reads `opencode auth list`), run with its
      // tools as an allow list per kind of run.
      opencode: { installed: true, version: '1.19.6', signedIn: false, method: null, expiresAt: null, detail: 'OpenCode has no API key yet. Put one in from a terminal of the workspace: opencode auth login, as the user opencode.', internetLevels: ['off', 'open'], separationRev: 2, models: [] },
    });
    expect(JSON.stringify(s.user.agents)).not.toContain('example.invalid');
    expect(s.user.events.filter((e) => e.type === 'agents')).toHaveLength(1);
    const res = await call(s.hub, s.cookie, 'GET', '/api/agents');
    expect(res.json).toMatchObject({ agents: s.user.agents, active: null, workspace: { online: true } });
  });

  it('a CLI that is missing from the image is reported as not installed', async () => {
    const s = await setup({ adapters: { codex: { ...ADAPTERS.codex, binary: 'board-test-no-such-cli' } } });
    expect(s.user.agents!.codex).toEqual({ installed: false, version: null, signedIn: false, method: null, expiresAt: null, detail: 'Codex is not installed in this workspace.', internetLevels: ['off', 'search', 'open'], separationRev: 2, models: [] });
  });

  it('is checked again on its interval and sent when something changed', async () => {
    const s = await setup({ timings: { agentsReportMs: 300 } });
    const reports = s.user.agentReports;
    signIn(s.ws.home, 'claude');
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === true, 10_000, 'the new login state');
    expect(s.user.agentReports).toBe(reports + 1);
    expect(s.user.events.filter((e) => e.type === 'agents')).toHaveLength(2);
    // Two more checks on the interval find nothing new, and send nothing.
    const checks = () => s.log.events.filter((e) => e.event === 'agents.checked').length;
    const seen = checks();
    await until(() => checks() >= seen + 2, 10_000, 'two more checks');
    expect(s.user.agentReports).toBe(reports + 1);
  });

  it('goes up again, unchanged, when the hub asks for a sync', async () => {
    const s = await setup();
    const reports = s.user.agentReports;
    const outcome = await s.hub.sendTrigger('ann', { type: 'sync' }).outcome;
    expect(outcome).toMatchObject({ ok: true });
    expect(s.user.agentReports).toBe(reports + 1);
  });

  it('logout runs the CLI\'s own sign-out and sends a fresh report', async () => {
    const s = await setup({}, (home) => {
      signIn(home, 'claude');
      signIn(home, 'codex');
    });
    expect(s.user.agents!.claude!.signedIn).toBe(true);
    const res = await call(s.hub, s.cookie, 'POST', '/api/agents/claude/logout');
    expect(res.status).toBe(202);
    const outcome = await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === res.json.trigger), 10_000, 'logout result');
    expect(outcome).toMatchObject({ ok: true, message: '' });
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === false, 10_000, 'report after sign-out');
    expect(fs.existsSync(path.join(fakeState(s.ws.home), 'claude.json'))).toBe(false);
    expect(s.user.agents!.codex!.signedIn).toBe(true);

    // Antigravity: the image's program removes its login file.
    signIn(s.ws.home, 'agy');
    const agy = await call(s.hub, s.cookie, 'POST', '/api/agents/antigravity/logout');
    const agyOutcome = await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === agy.json.trigger), 10_000, 'result');
    expect(agyOutcome).toMatchObject({ ok: true, message: '' });
    expect(fs.existsSync(agyLoginFile(s.ws.home))).toBe(false);
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === false, 10_000, 'report after its sign-out');
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/nobody/logout')).status).toBe(400);
  });
});
