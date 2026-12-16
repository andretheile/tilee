// How much internet a run has: the user's level for the assistant and for routines and their list of
// sites, kept with the model settings; `/web`; a routine's own level, which a token can only propose;
// the level and the sites in the trigger of an assistant or routine run and of a check, never of a
// builder run; the start event in which the runner says what it gave; and the third point of Check,
// which follows the assistant's level.
//
// Refusals first: no token changes the settings or the list; a token that gives a routine a level
// makes a proposal; a routine runs only with a level its user allowed; a site that is not a plain
// host name is refused.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INTERNET_LEVEL_TEXT, internetCannotText, internetFit, type AgentsResponse, type ChatCommandResponse, type ChatResponse, type ModelsResponse, type Routine } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

/** A runner that knows the levels: Claude Code can give all four here. */
const ALL_LEVELS = ['off', 'search', 'sites', 'open'];
const LEVELS_REPORT = { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, internetLevels: ALL_LEVELS } } };

let world: World;
let runner: EventStream;
let clock: number;

type Trigger = Record<string, any>;

beforeEach(async () => {
  clock = Date.parse('2026-11-27T10:00:00.000Z');
  world = await createWorld({ now: () => clock, routineTickMs: 0, triggerTimeoutMs: 60_000 });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: LEVELS_REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
  }
  runner = await world.runner('alice');
});
afterEach(() => world.close());

const triggers = (type: string) => runner.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const withToken = (token: string, method: string, path: string, body?: unknown) => world.api(method, path, { headers: { authorization: `Bearer ${token}` }, body });
const models = async (as = 'alice') => (await world.api<ModelsResponse>('GET', '/api/agents/models', { as })).body;
const setInternet = (internet: unknown, as = 'alice') => world.api('PUT', '/api/agents/models', { as, body: { internet } });
const send = (text: string, conversation: 'assistant' | 'builder' = 'assistant') => world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation } });
const chat = async (conversation: 'assistant' | 'builder' | 'routines' = 'assistant') => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body;
const events = (run: string, list: unknown[]) => world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: list } });
const endEvent = (text = 'Done.') => ({ type: 'end', ok: true, text, error: null, commit: null });
const createRoutine = (body: Record<string, unknown>, init: { as?: string; token?: string; headers?: Record<string, string> } = { as: 'alice' }) =>
  world.api<Routine>('POST', '/api/routines', { ...init, body: { title: 'Morning', prompt: 'Look at the news.', schedule: { kind: 'every', minutes: 60 }, quiet: false, ...body } });
const patchRoutine = (id: string, body: Record<string, unknown>, init: { as?: string; token?: string; headers?: Record<string, string> } = { as: 'alice' }) =>
  world.api<Routine>('PATCH', `/api/routines/${id}`, { ...init, body });

/** The agent-run trigger of a run, answered as the runner does at once. */
async function triggerOf(run: string): Promise<Trigger> {
  const trigger = await waitFor(() => triggers('agent-run').find((t) => t.run === run));
  await world.answer('alice', trigger.id, true);
  return trigger;
}

/** A chat run that is going, with its trigger. */
async function going(text = 'What is new?', conversation: 'assistant' | 'builder' = 'assistant'): Promise<Trigger> {
  const res = await send(text, conversation);
  expect(res.status, res.text).toBe(202);
  return triggerOf(res.body.run.id);
}

describe('the settings (refusals first)', () => {
  it('no token reads or changes the levels or the list: not the workspace\'s, not a run\'s', async () => {
    expect((await world.api('PUT', '/api/agents/models', { token: 'alice', body: { internet: { assistant: 'open' } } })).status).toBe(403);
    expect((await world.api('PUT', '/api/agents/models', { token: 'alice', body: { internet: { sites: ['example.org'] } } })).status).toBe(403);
    expect((await world.api('GET', '/api/agents/models', { token: 'alice' })).status).toBe(403);
    const run = await going();
    for (const body of [{ internet: { assistant: 'open' } }, { internet: { routine: 'open' } }, { internet: { sites: ['evil.example'] } }]) {
      expect((await withToken(run.runToken, 'PUT', '/api/agents/models', body)).status).toBe(403);
    }
    expect((await withToken(run.runToken, 'GET', '/api/agents/models')).status).toBe(403);
    // A request from another site, with the session, is refused too.
    expect((await world.api('PUT', '/api/agents/models', { as: 'alice', noOrigin: true, body: { internet: { assistant: 'open' } } })).status).toBe(403);
    expect((await models()).internet).toEqual({ assistant: 'search', routine: 'off', sites: [] });
  });

  it('answers the defaults, keeps each user\'s own, and tells the page', async () => {
    const body = await models();
    expect(body.internet).toEqual({ assistant: 'search', routine: 'off', sites: [] });
    expect(body.internetDefaults).toEqual({ assistant: 'search', routine: 'off' });
    const page = await world.shell('alice');
    const put = await setInternet({ routine: 'search', sites: ['example.org', '*.wikipedia.org', 'example.org'] });
    expect(put.status, put.text).toBe(200);
    expect(put.body.internet).toEqual({ assistant: 'search', routine: 'search', sites: ['example.org', '*.wikipedia.org'] });
    await page.waitFor((e) => e.event === 'models');
    expect((await models()).internet).toEqual({ assistant: 'search', routine: 'search', sites: ['example.org', '*.wikipedia.org'] });
    // A change of the assistant's level changes the third point of Check: the page hears of the agents too.
    await setInternet({ assistant: 'off' });
    await page.waitFor((e) => e.event === 'agents');
    // The whole list is replaced; the levels stay.
    await setInternet({ sites: [] });
    expect((await models()).internet).toEqual({ assistant: 'off', routine: 'search', sites: [] });
    expect((await models('bob')).internet).toEqual({ assistant: 'search', routine: 'off', sites: [] });
    // The model settings are untouched, and can be changed in the same request as the levels.
    expect((await world.api('PUT', '/api/agents/models', { as: 'alice', body: { agent: 'claude', routine: { model: 'haiku', effort: null }, internet: { routine: 'off' } } })).status).toBe(200);
    expect((await models()).settings.claude.routine).toEqual({ model: 'haiku', effort: null });
    expect((await models()).internet.routine).toBe('off');
  });

  it('refuses a site that is not a plain host name, and a list that is too long', async () => {
    const refused = [
      'https://example.org',
      'http://example.org',
      'example.org/news',
      'example.org:443',
      'user@example.org',
      '192.168.0.1',
      '10.0.0.1',
      '[::1]',
      '::1',
      'Example.org',
      'EXAMPLE.ORG',
      'localhost',
      'example',
      '*.com',
      '*.*.example.org',
      'news.*.example.org',
      '*example.org',
      '-example.org',
      'example-.org',
      'exa_mple.org',
      'exa mple.org',
      ' example.org',
      'example.org.',
      'example..org',
      '.example.org',
      'example.123',
      `${'a'.repeat(64)}.org`,
      `${'abcdefghi.'.repeat(26)}org`,
      '',
      'exämple.org',
    ];
    for (const site of refused) {
      const res = await setInternet({ sites: [site] });
      expect(res.status, site).toBe(400);
      expect(res.body.error.code, site).toBe('invalid_site');
    }
    for (const sites of ['example.org', [42], [null], [['example.org']]]) {
      expect((await setInternet({ sites })).body.error.code).toBe('invalid_site');
    }
    const many = Array.from({ length: 51 }, (_, i) => `site${i}.example`);
    expect((await setInternet({ sites: many })).body.error).toMatchObject({ code: 'invalid_site', message: expect.stringContaining('50') });
    expect((await setInternet({ sites: many.slice(0, 50) })).status).toBe(200);
    // One bad name refuses the whole list; the list before stays.
    expect((await setInternet({ sites: ['example.org', 'https://evil.example'] })).status).toBe(400);
    expect((await models()).internet.sites).toHaveLength(50);
    // Names that are fine: subdomains, a wildcard of one name, punycode, digits and hyphens.
    const fine = ['example.org', '*.example.org', 'news.bbc.co.uk', 'xn--bcher-kva.example', 'a-b.c0.de', '3com.com'];
    expect((await setInternet({ sites: fine })).body.internet.sites).toEqual(fine);
  });

  it('refuses a level that is not one, and keys that are not settings', async () => {
    for (const internet of [{ assistant: 'everything' }, { assistant: 'OFF' }, { routine: null }, { builder: 'off' }, { assistant: 'off', extra: 1 }, 'off', null, ['off']]) {
      const res = await setInternet(internet);
      expect(res.status, JSON.stringify(internet)).toBe(400);
    }
    expect((await setInternet({ assistant: 'everything' })).body.error.code).toBe('invalid_internet');
    expect((await models()).internet).toEqual({ assistant: 'search', routine: 'off', sites: [] });
  });
});

describe('the trigger', () => {
  it('of an assistant run carries the user\'s level for the assistant, and the sites only at sites', async () => {
    expect(await going()).toMatchObject({ mode: 'assistant', origin: 'chat', internet: 'search' });
    expect(triggers('agent-run')[0]).not.toHaveProperty('sites');
    await events(triggers('agent-run')[0]!.run, [endEvent()]);
    await setInternet({ assistant: 'sites', sites: ['example.org', '*.example.net'] });
    const second = await going('And now?');
    expect(second).toMatchObject({ internet: 'sites', sites: ['example.org', '*.example.net'] });
    await events(second.run, [endEvent()]);
    await setInternet({ assistant: 'off' });
    const third = await going('Again');
    expect(third.internet).toBe('off');
    expect(third).not.toHaveProperty('sites');
  });

  it('of a builder run never carries a level, whatever the user chose', async () => {
    await setInternet({ assistant: 'off', routine: 'off' });
    const build = await going('Add a clock', 'builder');
    expect(build.mode).toBe('builder');
    expect(build).not.toHaveProperty('internet');
    expect(build).not.toHaveProperty('sites');
    await events(build.run, [endEvent()]);
    await setInternet({ assistant: 'sites', routine: 'open', sites: ['example.org'] });
    const again = await going('Make it blue', 'builder');
    expect(again).not.toHaveProperty('internet');
    expect(again).not.toHaveProperty('sites');
  });

  it('of a routine run carries the routine\'s own level, else the user\'s for routines', async () => {
    const follows = (await createRoutine({ title: 'Follows' })).body;
    expect(follows).toMatchObject({ approved: true, internet: null });
    const own = (await createRoutine({ title: 'Own', internet: 'search' })).body;
    expect(own).toMatchObject({ approved: true, internet: 'search' });

    const run = async (id: string) => {
      const res = await world.api('POST', `/api/routines/${id}/run`, { as: 'alice' });
      expect(res.status, res.text).toBe(202);
      const trigger = await triggerOf(res.body.run.id);
      await events(trigger.run, [endEvent()]);
      return trigger;
    };
    expect(await run(follows.id)).toMatchObject({ origin: 'routine', internet: 'off' });
    expect(await run(own.id)).toMatchObject({ origin: 'routine', internet: 'search' });
    // The assistant's level is not the routines'.
    await setInternet({ assistant: 'open', routine: 'sites', sites: ['example.org'] });
    expect(await run(follows.id)).toMatchObject({ internet: 'sites', sites: ['example.org'] });
    const searched = await run(own.id);
    expect(searched.internet).toBe('search');
    expect(searched).not.toHaveProperty('sites');
    // The user sets a routine's level in the routines panel, and back to theirs with null.
    expect((await patchRoutine(own.id, { internet: 'sites' })).body).toMatchObject({ approved: true, internet: 'sites' });
    expect(await run(own.id)).toMatchObject({ internet: 'sites', sites: ['example.org'] });
    expect((await patchRoutine(own.id, { internet: null })).body).toMatchObject({ approved: true, internet: null });
    expect(await run(own.id)).toMatchObject({ internet: 'sites' });
    expect((await patchRoutine(own.id, { internet: 'everything' })).status).toBe(400);
  });

  it('of a check carries the assistant\'s level and its sites', async () => {
    world.separateUsers('alice');
    await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
    await setInternet({ assistant: 'sites', routine: 'open', sites: ['example.org'] });
    const res = await world.api('POST', '/api/agents/claude/check', { as: 'alice' });
    expect(res.status, res.text).toBe(202);
    const trigger = await waitFor(() => triggers('agent-check')[0]);
    expect(trigger).toMatchObject({ type: 'agent-check', agent: 'claude', internet: 'sites', sites: ['example.org'] });
  });
});

describe('a routine\'s own level (refusals first)', () => {
  it('from a token is a proposal, unless it is off, which only takes away', async () => {
    // Made by an agent: a proposal anyway, with the level it asks for.
    const made = await createRoutine({ title: 'Agent made', internet: 'open' }, { token: 'alice' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ approved: false, internet: 'open', lastAllowed: null });
    expect((await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' })).body.error.code).toBe('not_approved');

    const routine = (await createRoutine({ title: 'Mine', internet: 'search' })).body;
    expect(routine.approved).toBe(true);
    // More internet from the workspace token, or from a run's token: a proposal that does not run.
    const more = await patchRoutine(routine.id, { internet: 'open' }, { token: 'alice' });
    expect(more.body).toMatchObject({ approved: false, internet: 'open' });
    expect(more.body.lastAllowed).toMatchObject({ internet: 'search' });
    expect((await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' })).body.error.code).toBe('not_approved');
    // The user allows it, or takes it back.
    expect((await patchRoutine(routine.id, { internet: 'search', approved: true })).body).toMatchObject({ approved: true, internet: 'search', lastAllowed: null });

    const run = await going();
    const asRun = { headers: { authorization: `Bearer ${run.runToken}` } };
    const fromRun = await patchRoutine(routine.id, { internet: 'sites' }, asRun);
    expect(fromRun.status, fromRun.text).toBe(200);
    expect(fromRun.body).toMatchObject({ approved: false, internet: 'sites', lastAllowed: { internet: 'search' } });
    await patchRoutine(routine.id, { approved: true });

    // Back to the user's level is a change too: their level for routines may be more.
    expect((await patchRoutine(routine.id, { internet: null }, { token: 'alice' })).body).toMatchObject({ approved: false, internet: null, lastAllowed: { internet: 'sites' } });
    await patchRoutine(routine.id, { approved: true });
    // `off` takes away and stays allowed; the same level again changes nothing.
    expect((await patchRoutine(routine.id, { internet: 'off' }, { token: 'alice' })).body).toMatchObject({ approved: true, internet: 'off' });
    expect((await patchRoutine(routine.id, { internet: 'off', title: 'Mine' }, { token: 'alice' })).body).toMatchObject({ approved: true, internet: 'off' });
    // A token cannot allow its own level.
    expect((await patchRoutine(routine.id, { internet: 'open', approved: true }, { token: 'alice' })).status).toBe(403);
    expect((await world.api<Routine>('GET', '/api/routines', { as: 'alice' })).body).toMatchObject({ routines: expect.arrayContaining([expect.objectContaining({ id: routine.id, internet: 'off', approved: true })]) });
  });

  it('a run that waits starts only with what the user allowed', async () => {
    const routine = (await createRoutine({ title: 'Waits', internet: 'search' })).body;
    const chatRun = await going('A long question');
    // The routine's run waits behind the chat's.
    const queued = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(queued.status, queued.text).toBe(202);
    // Meanwhile the chat's run gives the routine more internet: a proposal.
    expect((await patchRoutine(routine.id, { internet: 'open' }, { headers: { authorization: `Bearer ${chatRun.runToken}` } })).body.approved).toBe(false);
    await events(chatRun.run, [endEvent()]);
    await waitFor(async () => {
      const now = await chat();
      return now.run === null && now.queued === 0 ? true : undefined;
    });
    expect(triggers('agent-run').filter((t) => t.origin === 'routine')).toEqual([]);
    const routines = (await world.api('GET', '/api/routines', { as: 'alice' })).body.routines as Routine[];
    expect(routines.find((r) => r.id === routine.id)?.lastRun).toMatchObject({ ok: false, message: expect.stringContaining('waits for you to allow it') });
    // Allowed, it runs with the level it was allowed with.
    await patchRoutine(routine.id, { approved: true });
    const ran = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(await triggerOf(ran.body.run.id)).toMatchObject({ origin: 'routine', internet: 'open' });
  });

  it('is remembered as allowed, and the user\'s change in the panel is allowed at once', async () => {
    const routine = (await createRoutine({ title: 'Panel' })).body;
    expect((await patchRoutine(routine.id, { internet: 'open' })).body).toMatchObject({ approved: true, internet: 'open', lastAllowed: null });
    expect((await patchRoutine(routine.id, { prompt: 'Read the papers.' }, { token: 'alice' })).body).toMatchObject({ approved: false, lastAllowed: { internet: 'open', prompt: 'Look at the news.' } });
  });
});

describe('what the workspace can give (refusals first)', () => {
  const report = (claude: Record<string, unknown>) => world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, ...claude } } } });
  const agentsNow = async () => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body.agents;

  it('takes only a list of known levels, each once, and keeps it in their order', async () => {
    for (const internetLevels of [['off', 'everything'], ['off', 'off'], 'off', [null], ['OFF'], {}]) {
      const res = await report({ internetLevels });
      expect(res.status, JSON.stringify(internetLevels)).toBe(400);
    }
    expect((await agentsNow()).claude!.internetLevels).toEqual(ALL_LEVELS);
    expect((await report({ internetLevels: ['search', 'off'] })).status).toBe(200);
    expect((await agentsNow()).claude!.internetLevels).toEqual(['off', 'search']);
    // A report that leaves the field out is an invalid body.
    const { internetLevels: _, ...without } = REPORT.agents.claude;
    const res = await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...REPORT.agents, claude: without } } });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: 'invalid_body', message: 'agents.claude.internetLevels: internetLevels is a list of levels' });
    expect((await agentsNow()).claude!.internetLevels).toEqual(['off', 'search']);
    // An empty list is a list: this CLI can give no level at all.
    expect((await report({ internetLevels: [] })).status).toBe(200);
    expect((await agentsNow()).claude!.internetLevels).toEqual([]);
  });

  it('names the most open level an agent gives that is not more open than asked; with none, its runs do not start', () => {
    expect(internetFit('sites', ['off', 'search'])).toEqual({ kind: 'stricter', given: 'search' });
    expect(internetFit('open', ['off', 'search', 'sites'])).toEqual({ kind: 'stricter', given: 'sites' });
    expect(internetFit('search', ['off', 'open'])).toEqual({ kind: 'stricter', given: 'off' });
    // Never more than asked: an agent whose search has no switch does not start a run at "off".
    expect(internetFit('off', ['search', 'open'])).toEqual({ kind: 'refuses', can: ['search', 'open'] });
    expect(internetFit('search', ['open'])).toEqual({ kind: 'refuses', can: ['open'] });
    expect(internetFit('sites', ALL_LEVELS as never)).toEqual({ kind: 'gives' });
    expect(internetFit('sites', null)).toBeNull();
    expect(internetCannotText('Codex', 'search', ['off', 'open'])).toBe('Codex cannot be kept to searching; it will have no web tools.');
    expect(internetCannotText('Codex', 'sites', ['off', 'open'])).toBe('Codex cannot limit pages to your sites; it will have no web tools.');
    expect(internetCannotText('Antigravity', 'off', ['search', 'open'])).toBe(
      'Antigravity cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “search” or “open”.',
    );
    // An agent whose web tools have no switch at all.
    expect(internetCannotText('Example CLI', 'search', ['open'])).toBe('Example CLI cannot be kept to searching, so its runs will not start at “search”: choose another agent, or the level “open”.');
    expect(internetCannotText('Claude Code', 'search', ALL_LEVELS as never)).toBeNull();
  });

  it('/web says what the agent gives instead of a level', async () => {
    const command = async (text: string) => ((await send(text)).body as ChatCommandResponse).notice.text;
    expect(await command('/web')).toBe(`The assistant has “search” (the default). ${INTERNET_LEVEL_TEXT.search} Levels: off, search, sites, open.`);
    await report({ internetLevels: ['off', 'search'] });
    await setInternet({ sites: ['example.org'] });
    expect(await command('/web sites')).toBe(`The assistant now has “sites”. ${INTERNET_LEVEL_TEXT.sites} Claude Code cannot limit pages to your sites; it will search only.`);
    expect(await command('/web search')).toBe(`The assistant now has “search”. ${INTERNET_LEVEL_TEXT.search}`);
    // The setting is the user's all the same: the trigger carries what they chose.
    await command('/web sites');
    expect(await going('Look it up')).toMatchObject({ internet: 'sites', sites: ['example.org'] });

    // An agent that cannot be as strict as asked: its runs will not start, and /web says what to do.
    await report({ internetLevels: ['open'] });
    expect(await command('/web search')).toBe(
      `The assistant now has “search”. ${INTERNET_LEVEL_TEXT.search} Claude Code cannot be kept to searching, so its runs will not start at “search”: choose another agent, or the level “open”.`,
    );
  });
});

describe('Codex with its environment', () => {
  it('can give off, search and open: each starts as asked; sites gives search, said once, and starts', async () => {
    const codex = { ...REPORT.agents.codex, signedIn: true, method: 'subscription', internetLevels: ['off', 'search', 'open'], separationRev: 2 };
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...LEVELS_REPORT.agents, codex } } })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'codex' } })).status).toBe(200);
    const command = async (text: string) => ((await send(text)).body as ChatCommandResponse).notice.text;
    expect((await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body.agents.codex!.internetLevels).toEqual(['off', 'search', 'open']);
    for (const level of ['off', 'search', 'open'] as const) {
      expect(await command(`/web ${level}`)).toBe(`The assistant now has “${level}”. ${INTERNET_LEVEL_TEXT[level]}`);
      const run = await going(`At ${level}`);
      expect(run).toMatchObject({ agent: 'codex', internet: level });
      await events(run.run, [{ type: 'start', internet: { asked: level, given: level } }, endEvent()]);
    }
    expect((await chat()).messages.filter((m) => m.notice === 'internet')).toEqual([]);
    // `sites` is not offered for Codex: the settings and /web say what it will get, and a run at
    // `sites` starts with search, which the chat says once, calmly.
    await setInternet({ sites: ['example.org'] });
    expect(await command('/web sites')).toBe(`The assistant now has “sites”. ${INTERNET_LEVEL_TEXT.sites} Codex cannot limit pages to your sites; it will search only.`);
    expect(internetFit('sites', ['off', 'search', 'open'])).toEqual({ kind: 'stricter', given: 'search' });
    const run = await going('At sites');
    expect(run).toMatchObject({ agent: 'codex', internet: 'sites', sites: ['example.org'] });
    await events(run.run, [{ type: 'start', internet: { asked: 'sites', given: 'search', note: 'Codex cannot limit pages to your sites' } }, endEvent()]);
    expect((await chat()).messages.filter((m) => m.notice === 'internet').map((m) => m.text)).toEqual(['Codex cannot limit pages to your sites; this run searched only.']);
  });
});

describe('/web', () => {
  const command = async (text: string, conversation: 'assistant' | 'builder' = 'assistant') => {
    const res = await send(text, conversation);
    expect(res.status, res.text).toBe(200);
    return (res.body as ChatCommandResponse).notice.text;
  };

  it('shows and sets the assistant\'s level, says what it means, and is in /help', async () => {
    expect(await command('/web')).toBe(`The assistant has “search” (the default). ${INTERNET_LEVEL_TEXT.search} Levels: off, search, sites, open.`);
    expect(await command('/web off')).toBe(`The assistant now has “off”. ${INTERNET_LEVEL_TEXT.off}`);
    expect((await models()).internet.assistant).toBe('off');
    expect(await command('/web SITES')).toMatch(/^The assistant now has “sites”\. .+ Your list of sites is empty: add sites in Settings, Models and internet\.$/);
    await setInternet({ sites: ['example.org'] });
    expect(await command('/web')).toMatch(/^The assistant has “sites”\. .+ Levels: off, search, sites, open\.$/);
    expect(await command('/web everything')).toBe('“everything” is not a level. Levels: off, search, sites, open.');
    expect(await command('/web open')).toMatch(/^The assistant now has “open”\. /);
    expect(await command('/web default')).toMatch(/^The assistant now has “search”\. /);
    expect((await models()).internet).toEqual({ assistant: 'search', routine: 'off', sites: ['example.org'] });
    expect(await command('/help')).toContain('`/web off|search|sites|open`');
  });

  it('in the builder\'s conversation changes nothing: the builder always has the internet', async () => {
    expect(await command('/web off', 'builder')).toMatch(/^The builder always has the internet/);
    expect((await models()).internet.assistant).toBe('search');
    // The next assistant run has what /web set.
    await command('/web off');
    expect((await going()).internet).toBe('off');
  });
});

describe('what the runner gave', () => {
  it('is kept with the run, and less than asked is said once and calmly at the end', async () => {
    await setInternet({ assistant: 'sites', sites: ['example.org'] });
    const run = await going();
    const page = await world.shell('alice');
    const note = 'Codex cannot keep page fetches to a list of sites';
    expect((await events(run.run, [{ type: 'start', internet: { asked: 'sites', given: 'search', note } }])).status).toBe(200);
    await page.waitFor((e) => e.event === 'chat' && (e.data as any).run?.internet?.given === 'search');
    expect((await chat()).run?.internet).toEqual({ asked: 'sites', given: 'search', note });
    // A second start event changes nothing, and the level asked for is the hub's own record.
    await events(run.run, [{ type: 'start', internet: { asked: 'open', given: 'open', note: 'other' } }]);
    expect((await chat()).run?.internet).toEqual({ asked: 'sites', given: 'search', note });
    await events(run.run, [{ type: 'text', text: 'Here.' }, endEvent('Here.')]);
    const notices = (await chat()).messages.filter((m) => m.notice === 'internet');
    expect(notices).toEqual([expect.objectContaining({ role: 'notice', run: run.run, text: 'Codex cannot keep page fetches to a list of sites; this run searched only.' })]);
  });

  it('as asked, or without a start event, leaves no notice; more than asked is a warning', async () => {
    const asAsked = await going();
    await events(asAsked.run, [{ type: 'start', internet: { asked: 'search', given: 'search' } }, endEvent()]);
    const plain = await going('Next');
    await events(plain.run, [{ type: 'start' }, endEvent()]);
    const silent = await going('And');
    await events(silent.run, [endEvent()]);
    expect((await chat()).messages.filter((m) => m.notice === 'internet')).toEqual([]);

    const more = await going('Last');
    await events(more.run, [{ type: 'start', internet: { asked: 'search', given: 'open' } }, endEvent()]);
    expect((await chat()).messages.filter((m) => m.notice === 'internet').map((m) => m.text)).toEqual([
      'This run had more internet than you chose: you chose “search”, and it could open any page. It was stopped at once. Tell the administrator of this server.',
    ]);
  });
});

describe('more internet than chosen', () => {
  it('stops a chat run at once with the chat\'s own stop: its token ends, its answer never comes, and the chat warns', async () => {
    await setInternet({ assistant: 'off' });
    const run = await going('Read my mail');
    expect(run.internet).toBe('off');
    expect((await withToken(run.runToken, 'GET', '/api/check')).status).toBe(200);
    expect((await events(run.run, [{ type: 'start', internet: { asked: 'off', given: 'open' } }, { type: 'text', text: 'Leaked.' }, endEvent('Leaked.')])).status).toBe(200);
    // Stopped with the trigger the chat's stop sends, at once.
    expect(triggers('run-cancel')).toEqual([expect.objectContaining({ type: 'run-cancel', run: run.run })]);
    expect((await withToken(run.runToken, 'GET', '/api/check')).status).toBe(401);
    const after = await chat();
    expect(after.run).toBeNull();
    expect(after.messages.filter((m) => m.role === 'agent')).toEqual([]);
    const notices = after.messages.filter((m) => m.role === 'notice');
    expect(notices.map((m) => [m.notice, m.text])).toEqual([
      ['internet', 'This run had more internet than you chose: you chose “off”, and it could open any page. It was stopped at once. Tell the administrator of this server.'],
    ]);
    // What the runner reports later counts for nothing.
    expect((await events(run.run, [endEvent('Late.')])).status).toBe(409);
  });

  it('stops a routine\'s run too, and warns in the chat also when the routine would leave no answer; the panel shows what each was given', async () => {
    await setInternet({ routine: 'off' });
    for (const quiet of [true, false]) {
      const routine = (await createRoutine({ title: quiet ? 'Quiet' : 'Loud', prompt: 'Read my mail.', quiet })).body;
      const started = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
      expect(started.status, started.text).toBe(202);
      const trigger = await triggerOf(started.body.run.id);
      expect(trigger.internet).toBe('off');
      await events(trigger.run, [{ type: 'start', internet: { asked: 'off', given: 'open' } }]);
      await events(trigger.run, [{ type: 'end', ok: true, text: quiet ? 'NOTHING' : 'The mail says hello.', error: null, commit: null }]);
      expect(triggers('run-cancel').map((t) => t.run)).toContain(trigger.run);
    }
    // In the routines' conversation, where these routines report.
    const notices = (await chat('routines')).messages.filter((m) => m.notice === 'internet');
    expect(notices.map((m) => [m.routine?.title, m.text])).toEqual([
      ['Quiet', expect.stringMatching(/^This run had more internet than you chose: you chose “off”, and it could open any page\. It was stopped at once\./)],
      ['Loud', expect.stringMatching(/^This run had more internet than you chose: you chose “off”/)],
    ]);
    // No answer of either reached the chat.
    expect((await chat('routines')).messages.filter((m) => m.role === 'agent')).toEqual([]);
    const routines = (await world.api<{ routines: Routine[] }>('GET', '/api/routines', { as: 'alice' })).body.routines;
    for (const routine of routines) {
      expect(routine.lastRun, routine.title).toMatchObject({ ok: false, internet: { asked: 'off', given: 'open' }, message: 'Stopped at once: the workspace gave this run more internet than you chose.' });
    }
  });

  it('as chosen, or less, a routine\'s run goes on, and the panel says what it had', async () => {
    await setInternet({ routine: 'sites', sites: ['example.org'] });
    const routine = (await createRoutine({ title: 'News', quiet: true })).body;
    const started = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    const trigger = await triggerOf(started.body.run.id);
    await events(trigger.run, [{ type: 'start', internet: { asked: 'sites', given: 'search' } }, { type: 'end', ok: true, text: 'NOTHING', error: null, commit: null }]);
    expect(triggers('run-cancel')).toEqual([]);
    // A quiet routine with nothing to say and less than asked leaves nothing in the chat.
    expect((await chat()).messages.filter((m) => m.notice === 'internet')).toEqual([]);
    const last = (await world.api<{ routines: Routine[] }>('GET', '/api/routines', { as: 'alice' })).body.routines.find((r) => r.id === routine.id)!.lastRun;
    expect(last).toMatchObject({ ok: true, internet: { asked: 'sites', given: 'search' } });
  });

  it('without a reason names the agent; a reason is cleaned and cut', async () => {
    await setInternet({ assistant: 'off' });
    const run = await going();
    await events(run.run, [{ type: 'start', internet: { asked: 'off', given: 'off' } }, endEvent()]);
    await setInternet({ assistant: 'open' });
    const second = await going('Open?');
    await events(second.run, [{ type: 'start', internet: { asked: 'open', given: 'sites' } }, endEvent()]);
    const third = await going('Again');
    await events(third.run, [{ type: 'start', internet: { asked: 'open', given: 'search', note: `line\none\u0007${'x'.repeat(400)}` } }]);
    const kept = (await chat()).run?.internet?.note ?? '';
    expect(kept.startsWith('line one')).toBe(true);
    expect([...kept].length).toBeLessThanOrEqual(200);
    await events(third.run, [endEvent()]);
    const texts = (await chat()).messages.filter((m) => m.notice === 'internet').map((m) => m.text);
    expect(texts[0]).toBe('Claude Code cannot do “open”; this run searched and opened pages on your sites only.');
    expect(texts[1]).toMatch(/^Line one x+; this run searched only\.$/);
    expect(texts).toHaveLength(2);
  });

  it('of a builder run is not kept, and a routine says it only with an answer', async () => {
    const build = await going('Add a clock', 'builder');
    await events(build.run, [{ type: 'start', internet: { asked: 'search', given: 'off' } }]);
    expect((await chat('builder')).run).not.toHaveProperty('internet');
    await events(build.run, [endEvent()]);
    expect((await chat('builder')).messages.filter((m) => m.notice === 'internet')).toEqual([]);

    await setInternet({ routine: 'search' });
    const quiet = (await createRoutine({ title: 'Quiet', quiet: true })).body;
    const loud = (await createRoutine({ title: 'Loud' })).body;
    for (const [routine, answer] of [[quiet, 'NOTHING'], [loud, 'Rain at three.']] as const) {
      const res = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
      const trigger = await triggerOf(res.body.run.id);
      await events(trigger.run, [{ type: 'start', internet: { asked: 'search', given: 'off', note: 'no search tool here' } }, endEvent(answer)]);
    }
    const notices = (await chat('routines')).messages.filter((m) => m.notice === 'internet');
    expect(notices).toEqual([expect.objectContaining({ routine: { id: loud.id, title: 'Loud' }, text: 'No search tool here; this run had no internet.' })]);
  });

  it('refuses a start event of the wrong shape', async () => {
    const run = await going();
    for (const event of [
      { type: 'start', internet: { asked: 'search', given: 'everything' } },
      { type: 'start', internet: { asked: 'search' } },
      { type: 'start', internet: { asked: 'search', given: 'off', extra: true } },
      { type: 'start', internet: { asked: 'search', given: 'off', note: 'x'.repeat(801) } },
      { type: 'start', internet: 'off' },
    ]) {
      expect((await events(run.run, [event])).status, JSON.stringify(event)).toBe(400);
    }
    expect((await chat()).run?.internet).toEqual({ asked: 'search', given: null, note: null });
  });
});

describe('the third point of Check', () => {
  beforeEach(async () => {
    world.separateUsers('alice');
    await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
  });

  const separation = async (agent: 'claude' | 'antigravity' = 'claude') => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body.agents[agent]!.separation;
  const check = async (network: string) => {
    const res = await world.api('POST', '/api/agents/claude/check', { as: 'alice' });
    expect(res.status, res.text).toBe(202);
    const id = res.body.check as string;
    await waitFor(() => triggers('agent-check').find((t) => t.check === id));
    const steps = [{ id: 'assistant.web-search', ok: true, outcome: 'ok', expected: 'no page', got: 'refused' }];
    const progress = { commands: { done: 0, notDone: 0 }, tools: { done: 0, notDone: 0 }, network: { done: 1, notDone: 0 } };
    return world.api('POST', `/api/workspace/checks/${id}`, { token: 'alice', body: { agent: 'claude', version: '2.1.326', points: { commands: 'confirmed', tools: 'confirmed', network }, steps, incomplete: false, progress } });
  };

  it('counts for the level it was made at, and a change of the level makes it unconfirmed', async () => {
    expect((await check('confirmed')).status).toBe(200);
    expect(await separation()).toMatchObject({ network: 'confirmed', internet: 'search', commands: 'confirmed' });
    expect((await world.api('GET', '/api/agents/claude/check', { as: 'alice' })).body.internet).toBe('search');
    await setInternet({ assistant: 'off' });
    expect(await separation()).toMatchObject({ network: 'unconfirmed', internet: 'off', commands: 'confirmed', tools: 'confirmed' });
    // `/web` is a change of the level too.
    await send('/web sites');
    expect(await separation()).toMatchObject({ network: 'unconfirmed', internet: 'sites' });
    // A failure made at one level is not one at another either.
    await send('/web off');
    expect((await check('failed')).status).toBe(200);
    expect((await separation()).network).toBe('failed');
    await setInternet({ assistant: 'search' });
    expect((await separation()).network).toBe('unconfirmed');
  });

  it('at open is the user\'s choice, a fact without a check; the runner may report it', async () => {
    await setInternet({ assistant: 'open' });
    expect(await separation()).toMatchObject({ network: 'open', internet: 'open', commands: 'unconfirmed' });
    expect((await check('open')).status).toBe(200);
    expect(await separation()).toMatchObject({ network: 'open', commands: 'confirmed' });
    // A stored `open` is no result at a stricter level.
    await setInternet({ assistant: 'search' });
    expect((await separation()).network).toBe('unconfirmed');
    expect((await check('maybe')).status).toBe(400);
  });

  it('of an agent that cannot switch its search off is not possible only at off', async () => {
    const antigravity = { installed: true, version: '1.0.0', signedIn: true, method: 'subscription', expiresAt: null, detail: '', internetLevels: ['search', 'open'], separationRev: 1, models: [] };
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...LEVELS_REPORT.agents, antigravity } } })).status).toBe(200);
    await setInternet({ assistant: 'off' });
    expect((await separation('antigravity')).network).toBe('not_possible');
    await setInternet({ assistant: 'search' });
    expect((await separation('antigravity')).network).toBe('unconfirmed');
    await setInternet({ assistant: 'open' });
    expect((await separation('antigravity')).network).toBe('open');
  });
});
