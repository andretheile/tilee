// The first visit of somebody who came with an invitation: they choose an agent and sign in to it, or skip
// that, and are greeted once. Until their first message, the page knows that everything is new to them.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { createInviting, type Inviting } from '../support/new-accounts.ts';
import { accept, codeOf } from '../support/sign-up.ts';
import type { ChatResponse, OnboardingResponse } from '../support/types.ts';
import type { EventStream } from '../support/wire.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

let world: Inviting;
beforeEach(async () => void (world = await createInviting()));
afterEach(closeWorlds);

/** Somebody comes with an administrator's invitation. */
async function comes(handle = 'pia'): Promise<void> {
  const { link } = (await world.invites()).body;
  expect((await accept(world, codeOf(link), { handle, name: 'Pia Example' })).status).toBe(201);
  await world.session(handle);
}
const visit = async (as = 'pia') => (await world.api<OnboardingResponse>('GET', '/api/onboarding', { as })).body;
const says = (body: unknown, as = 'pia') => world.api('PUT', '/api/onboarding', { as, body });
const refusal = async (body: unknown, as = 'pia') => {
  const { status, body: answered } = await says(body, as);
  return `${status} ${answered.error?.code}`;
};
const messages = async (conversation: string, as = 'pia') => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as })).body.messages;

/** They sign in to an agent in their workspace, whose runner says how that ended. */
async function signsIn(runner: EventStream, agent: string, { ok = true, as = 'pia' } = {}): Promise<void> {
  const { status, body } = await world.api('POST', `/api/agents/${agent}/login`, { as });
  expect(status).toBe(202);
  await runner.waitFor(({ event, data }) => event === 'trigger' && (data as { login?: string }).login === body.login);
  expect((await world.api('POST', `/api/workspace/logins/${body.login}/steps`, { token: as, body: { step: 'done', ok, message: ok ? 'Signed in.' : 'Not signed in.' } })).status).toBe(200);
}

const NO_WORKSPACE = { state: 'none', step: null, requestedAt: null, since: expect.any(String), message: null };
const READY = { state: 'ready', step: null, requestedAt: null, since: null, message: null };

describe('who has one', () => {
  it('somebody who came with an invitation', async () => {
    await comes();
    expect(await visit()).toEqual({ state: 'agent', agent: null, skipped: false, first: true, serverAi: [], workspace: NO_WORKSPACE });
    expect((await world.api('GET', '/api/me', { as: 'pia' })).body).toMatchObject({ onboarding: 'agent', admin: false });
  });

  it('nobody whose account was there before, and no page account', async () => {
    expect(await visit('alice')).toEqual({ state: 'done', agent: null, skipped: false, first: false, serverAi: [], workspace: expect.anything() });
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body.onboarding).toBe('done');
    for (const body of [{ agent: 'claude' }, { skip: true }]) expect(await refusal(body, 'alice')).toBe('409 onboarding_done');
    await comes();
    expect((await world.api('POST', '/api/page-accounts', { as: 'pia', body: { handle: 'piapage', name: 'Pia page' } })).status).toBe(201);
    expect((await world.api('POST', '/api/session/act-as', { as: 'pia', body: { handle: 'piapage' } })).status).toBe(200);
    expect(await visit()).toMatchObject({ state: 'done', first: false });
    expect((await world.api('GET', '/api/me', { as: 'pia' })).body).toMatchObject({ user: { handle: 'piapage' }, onboarding: 'done' });
  });

  it('only the person themselves sees and answers it', async () => {
    await comes();
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'pia', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'pia', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('pia');
    expect((await world.api('POST', '/api/chat/messages', { as: 'pia', body: { text: 'Hello', conversation: 'assistant' } })).status).toBe(202);
    const run = await runner.waitFor(({ data }) => typeof (data as { runToken?: string }).runToken === 'string');
    for (const [method, body] of [['GET'], ['PUT', { skip: true }]] as const) {
      expect((await world.api(method, '/api/onboarding', { body })).status).toBe(401);
      for (const token of ['pia', (run.data as { runToken: string }).runToken]) {
        const { status, body: answered } = await world.api(method, '/api/onboarding', { token, body });
        expect([method, status, answered.error.code]).toEqual([method, 403, 'token_not_allowed']);
      }
    }
    expect((await visit()).state).toBe('agent');
  });
});

describe('the choice', () => {
  beforeEach(() => comes());

  it('is one of the agents with a sign-in that the page guides, and may change', async () => {
    for (const agent of ['codex', 'grok', 'opencode', 'claude']) {
      const chosen = await says({ agent });
      expect([chosen.status, chosen.body.onboarding]).toEqual([200, { state: 'agent', agent, skipped: false, first: true, serverAi: [], workspace: NO_WORKSPACE }]);
      expect((await visit()).agent).toBe(agent);
    }
    for (const agent of ['cursor', 'gpt', 42, null, '']) expect([agent, await refusal({ agent })]).toEqual([agent, '400 invalid_agent']);
    for (const body of [{}, { skip: false }, { skip: 'yes' }, { agent: 'claude', skip: true }, [], '"claude"']) expect([body, await refusal(body)]).toEqual([body, '400 invalid_body']);
    expect((await visit()).agent).toBe('claude');
  });

  it('or none: skipped, it is over', async () => {
    await says({ agent: 'claude' });
    expect((await says({ skip: true })).body.onboarding).toMatchObject({ state: 'done', agent: null, skipped: true, first: true });
    expect((await world.api('GET', '/api/me', { as: 'pia' })).body.onboarding).toBe('done');
    for (const body of [{ agent: 'codex' }, { skip: true }]) expect(await refusal(body)).toBe('409 onboarding_done');
    // A sign-in after that greets nobody.
    await signsIn(await world.runner('pia'), 'claude');
    expect(await messages('builder')).toEqual([]);
  });
});

it('the workspace is there from the moment its runner connects first; the person and the administrators hear of it', async () => {
  await comes();
  const [page, administrators] = [await world.shell('pia'), await world.shell('ruth')];
  const runner = await world.runner('pia');
  expect((await page.waitFor(({ event }) => event === 'onboarding')).data).toEqual({ state: 'agent', agent: null, skipped: false, first: true, serverAi: [], workspace: READY });
  await administrators.waitFor(({ event }) => event === 'invitations');
  runner.close();
  await waitFor(async () => !(await world.online('pia')));
  expect((await visit()).workspace).toEqual(READY);
});

describe('the greeting', () => {
  it('comes with the first sign-in to an agent that ends well, once, with things to ask for', async () => {
    await comes();
    const [page, runner] = [await world.shell('pia'), await world.runner('pia')];
    await says({ agent: 'codex' });
    await signsIn(runner, 'claude', { ok: false });
    expect([(await visit()).state, await messages('builder')]).toEqual(['agent', []]);
    // It counts for whichever agent it was, also for another than the chosen one.
    await signsIn(runner, 'claude');
    const done = { state: 'done', agent: 'claude', skipped: false, first: true, serverAi: [], workspace: READY };
    expect((await page.waitFor(({ event, data }) => event === 'onboarding' && (data as OnboardingResponse).state === 'done')).data).toEqual(done);
    expect(await messages('builder')).toEqual([
      {
        id: expect.stringMatching(/^msg_/),
        conversation: 'builder',
        role: 'notice',
        notice: 'welcome',
        text: "Claude is connected and builds your board here. Tell it what you'd like to see, in your own words.",
        at: expect.any(String),
        run: null,
        suggestions: ['A list of what’s in the freezer', 'Whose turn it is to bring cake', 'Make the colours warmer'],
        // By these the page says it in its own language.
        textSaid: { code: 'welcome.greeting', values: { agent: 'Claude' } },
        suggestionsSaid: [{ code: 'welcome.freezer' }, { code: 'welcome.cake' }, { code: 'welcome.colours' }],
      },
    ]);
    await page.waitFor(({ event, data }) => event === 'chat' && (data as { message?: { notice?: string } }).message?.notice === 'welcome');
    expect(await messages('assistant')).toEqual([]);
    await signsIn(runner, 'codex');
    expect([(await messages('builder')).length, await visit()]).toEqual([1, done]);
  });

  it('is not for whoever was there before, nor for somebody who may not build: it says what to build', async () => {
    await signsIn(await world.runner('alice'), 'claude', { as: 'alice' });
    expect(await messages('builder', 'alice')).toEqual([]);
    expect((await world.api('PUT', '/api/admin/new-accounts', { as: 'ruth', body: { builder: false } })).status).toBe(200);
    await comes();
    expect((await world.api('GET', '/api/me', { as: 'pia' })).body).toMatchObject({ noBuilder: true, onboarding: 'agent' });
    await signsIn(await world.runner('pia'), 'claude');
    expect([await visit(), await messages('builder'), await messages('assistant')]).toEqual([expect.objectContaining({ state: 'done', agent: 'claude' }), [], []]);
  });
});

it('everything is new until the first message, if only a question for help', async () => {
  await comes();
  const page = await world.shell('pia');
  expect((await visit()).first).toBe(true);
  expect((await world.api('POST', '/api/chat/messages', { as: 'pia', body: { text: '/help', conversation: 'builder' } })).status).toBe(200);
  expect((await visit()).first).toBe(false);
  await page.waitFor(({ event, data }) => event === 'onboarding' && (data as OnboardingResponse).first === false);
});
