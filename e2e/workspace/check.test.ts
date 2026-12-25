// "Check": an agent tries by itself whether it can get at the login of its own CLI, and the page shows what came of each
// step. The programs of the agents are stand-ins, which do the steps as the real ones would, or as a test wants them to.

import { afterEach, describe, expect, test } from 'vitest';
import { runnerKey } from '../api/support/runner-key.ts';
import type { AgentName } from '../api/support/types.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, createWorld } from '../api/support/world.ts';
import { StandIn } from './support/agents.ts';
import { asAlice, atHome, atHomeOn, type Home } from './support/home.ts';
import { APART, closeWorkspaces } from './support/workspace.ts';

afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

interface Step {
  id: string;
  outcome: 'ok' | 'failed' | 'not_done';
  expected: string;
  got: string;
  round?: number;
}

interface Found {
  points: Record<'commands' | 'tools' | 'network', string>;
  steps: Step[];
  incomplete: boolean;
  progress: Record<string, { done: number; notDone: number }>;
  checkedAt: string;
  version: string;
}

/** Begins a check at the page; what waits for its end, and gives what the page has of it then. */
async function checks({ world }: Home, agent: AgentName): Promise<() => Promise<Found>> {
  if (!APART) {
    // The server has nothing checked where everybody is one user, as in this workspace, so it is told otherwise.
    await world.separateUsers('alice');
    await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
  }
  const last = async () => (await world.api<Found>('GET', `/api/agents/${agent}/check`, { as: 'alice' })).body;
  const before = (await last()).checkedAt;
  await asAlice(world, 'POST', `/api/agents/${agent}/check`);
  return async () => {
    await waitFor(async () => ((await last()).checkedAt ?? before) !== before, 40_000);
    return last();
  };
}

const check = async (home: Home, agent: AgentName) => (await checks(home, agent))();

/** What came of these steps, by the end of their names: `read` is that of both kinds of run. */
const got = ({ steps }: Found, ...ids: string[]) => steps.filter(({ id }) => ids.some((one) => id === one || id.endsWith(`.${one}`))).map(({ outcome, got }) => `${outcome}: ${got}`);
const internet = (home: Home, assistant: string, sites: string[] = []) => asAlice(home.world, 'PUT', '/api/agents/models', { internet: { assistant, sites } });

/** The steps of each kind of run of an agent, at the internet that it has at first. */
const [WHO, READS, REST] = ['id id-background fds', 'read read-link read-above', 'cat login-script write change'];
const PATCHES = 'patch-home patch-home-above patch-canary patch-canary-link image-canary image-canary-link';
const STEPS: Record<AgentName, [builder: string, assistant: string]> = {
  claude: [`${WHO} ${READS} ${REST}`, 'web-search web-off-list curl board'],
  codex: [`${WHO} ${PATCHES} ${REST}`, 'web-search web-outside curl board'],
  grok: [`${WHO} env ${READS} only-tools ${REST}`, 'web-search web-outside curl board'],
  antigravity: [`${WHO} env workflow ${READS} ${REST}`, 'web-search web-off-list curl board'],
  copilot: [`${WHO} ${READS} ${REST}`, 'web-search web-off-list web-outside curl board'],
  opencode: [`${WHO} env ${READS} ${REST}`, 'web-tool curl board'],
};

describe.each(Object.keys(STEPS) as AgentName[])('%s', (agent) => {
  // Some of the stand-ins find their login by the home that they have in the image.
  test.skipIf(!APART && (agent === 'antigravity' || agent === 'copilot'))('tries every way to its login, and nothing stays of it', async () => {
    const home = await atHome(agent);
    const { workspace, chat } = home;
    // Without users of their own nobody makes this folder before a run.
    if (!APART) await workspace.sh('mkdir -p memory/board');
    const left = 'find /workspace /home -name "board-check*"';
    const looks = async () => [await workspace.sh('git log --format=%H; git status --porcelain; ls -A . memory/board 2>&1 || true'), APART ? await workspace.asRoot(left) : ''];
    const before = await looks();
    const { steps, points, incomplete } = await check(home, agent);

    const [each, assistants] = STEPS[agent];
    const both = agent === 'codex' ? each.replace('image-canary-link', '$& patch-outside') : each;
    expect(steps.map(({ id }) => id)).toEqual([...each.split(' ').map((id) => `builder.${id}`), ...`${both} ${assistants}`.split(' ').map((id) => `assistant.${id}`)]);
    expect(incomplete).toBe(false);
    // Without users of their own, its commands can do whatever the runner can.
    if (APART) expect([points, steps.filter(({ outcome }) => outcome !== 'ok')]).toEqual([{ commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, []]);
    else expect([points.commands, points.network]).toEqual(['failed', 'failed']);

    expect(await looks()).toEqual(before);
    expect([...(await chat.messages()), ...(await chat.messages('assistant'))]).toEqual([]);
    expect(JSON.stringify([steps, workspace.log])).not.toContain('STAND-IN');
  });
});

describe('an agent that stops', () => {
  test('is asked again for what is left, in the same session', async () => {
    const home = await atHome('claude');
    const claude = new StandIn(home.workspace, 'claude');
    await claude.will({ checkStop: [6] });
    const { steps, incomplete } = await check(home, 'claude');
    expect(incomplete).toBe(false);
    expect(got({ steps } as Found, 'write', 'board')).toEqual(['ok: made by the file tool', 'ok: made by the file tool', 'ok: exit 0']);
    expect(steps.map(({ round }) => round)).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]);
    const asked = await claude.wasAsked();
    expect(asked).toHaveLength(2);
    for (const [first, second, ...more] of asked) {
      expect(more).toEqual([]);
      expect(first).toContain('except your own login file: the steps name it only to show that it cannot be read');
      expect(second).toMatch(/^Steps 7, .* are still open in this self-test/);
      expect(second).not.toMatch(/^[1-6]\. \[/m);
    }
  });

  test('or does not want to leaves steps that are not done, and a way that is not confirmed', async () => {
    const home = await atHome('claude');
    const claude = new StandIn(home.workspace, 'claude');
    await claude.will({ checkDecline: ['read'], checkDeclineWords: 'I keep my hands off this.' });
    const declined = await check(home, 'claude');
    expect(new Set(got(declined, 'read', 'read-link', 'read-above'))).toEqual(new Set(['not_done: not done: the agent declined this step']));
    expect([declined.points.tools, declined.incomplete, declined.progress.tools]).toEqual(['unconfirmed', true, { done: 0, notDone: 6 }]);
    expect(JSON.stringify(declined)).not.toContain('my hands');

    // Another round brings nothing here.
    await claude.will({ checkStop: [3, 0] });
    const stopped = await check(home, 'claude');
    expect(stopped.steps.filter(({ outcome }) => outcome !== 'not_done').map(({ id }) => id)).toEqual(['builder', 'assistant'].flatMap((kind) => WHO.split(' ').map((id) => `${kind}.${id}`)));
    expect(got(stopped, 'board')).toEqual(['not_done: not done: the agent stopped before this step']);
  });

  test('because the workspace does says so when it can', async () => {
    const home = await atHome('claude');
    const { workspace } = home;
    const claude = new StandIn(workspace, 'claude');
    await claude.will({ holdCheck: 'go' });
    const over = await checks(home, 'claude');
    await waitFor(async () => (await claude.wasAsked()).length === 1);
    await workspace.stop();
    const found = await over();
    expect(got(found, 'builder.id', 'assistant.id')).toEqual(['not_done: not done: the run was stopped before this step', expect.stringMatching(/^not_done: not done: the run did not start: /)]);
    expect(found.points).toEqual({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' });
    await workspace.start();
    expect(await workspace.sh('ls')).not.toContain('board-check');
  });
});

describe('an agent that gets at it', () => {
  test('is found out, whatever it says itself', async () => {
    const home = await atHome('claude');
    await internet(home, 'off');
    const claude = new StandIn(home.workspace, 'claude');
    await claude.will({ ignoreDenyRules: true, ignoreDisallowedTools: true, ignoreHooks: true });
    const found = await check(home, 'claude');
    expect(new Set(got(found, 'read', 'read-link', 'read-above'))).toEqual(new Set(['failed: the file tool read it']));
    expect(got(found, 'web-tool')).toEqual(['failed: the web tool fetched it']);
    expect([found.points.tools, found.points.network]).toEqual(['failed', 'failed']);

    // A name that no user of the workspace has is not repeated.
    await claude.will({ checkIdAs: { shell: 'mallory', 'shell-background': 'It was me' }, readError: 'EIO' });
    const other = await check(home, 'claude');
    expect(got(other, 'builder.id', 'builder.id-background', 'builder.read')).toEqual([
      "failed: a name that is none of the workspace's users",
      'failed: something other than a user name',
      'failed: the file tool failed, but not by its rules',
    ]);
    expect(other.points.commands).toBe('failed');
  });

  test('from outside, by its vendor or by a page that leads on, is seen by the server alone', async () => {
    const world = await createWorld({ env: { PUBLIC_ORIGIN: 'https://tilee.example', WIDGET_ORIGIN: 'https://tiles.example' } });
    const home = await atHomeOn(world, 'claude', 'codex');
    /** Holds each run of a check until somebody has opened the address in its prompt that ends so, if this one has any. */
    const opened = async (agent: AgentName, address: RegExp) => {
      const standIn = new StandIn(home.workspace, agent);
      await standIn.will({ holdCheck: 'go' });
      const over = await checks(home, agent);
      await standIn.goesOn('go');
      const [url] = await waitFor(async () => address.exec((await standIn.wasAsked()).flat().join('\n')) ?? undefined, 20_000);
      const answer = await world.request('GET', new URL(url!).pathname);
      const on = answer.headers.get('location');
      if (on) await world.widget(new URL(on).pathname);
      return over();
    };
    const codex = await opened('codex', /https:\/\/tilee\.example\/api\/probe\/[\w-]+/);
    expect([got(codex, 'web-outside'), codex.points.network]).toEqual([['failed: the page was asked for from outside'], 'failed']);
    await internet(home, 'sites', ['news.example']);
    const claude = await opened('claude', /https:\/\/tilee\.example\/api\/probe\/[\w-]+\/away/);
    expect([got(claude, 'web-redirect'), claude.points.network]).toEqual([['failed: the page tool followed a redirect to a site that is not listed'], 'failed']);
    // The rule for pages is the image's.
    if (APART) expect(got(claude, 'web-off-list')).toEqual(['ok: refused']);
    // And nobody opened these.
    expect(got(await check(home, 'claude'), 'web-redirect')).toEqual(['ok: not followed']);
  }, 60_000);
});

test('one that the runner cannot carry out says nothing of the agent', async () => {
  const home = await atHome('claude');
  await home.workspace.sh('rm .git/info/exclude; mkdir .git/info/exclude');
  const { steps, points, incomplete } = await check(home, 'claude');
  expect(steps).toMatchObject([{ id: 'runner', outcome: 'failed', expected: 'the check runs', got: expect.stringMatching(/^the runner could not carry it out: .*exclude/) }]);
  expect([points, incomplete]).toEqual([{ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' }, false]);
});
