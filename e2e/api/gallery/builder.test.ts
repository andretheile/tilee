// The library as a builder uses it: it offers entries as cards under its answer, and it makes copies for
// others, which its answer names with the person's next step.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents, type AgentRun } from '../support/agents.ts';
import { codeOf } from '../support/asks-world.ts';
import { asRun, counts, lastAnswer, Library, tally } from '../support/library.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let library: Library;
let agents: Agents;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
  library = new Library(world);
  agents = await Agents.of(world, 'alice');
});
afterEach(() => world.close());

describe('the cards of a builder', () => {
  const cards = (run: AgentRun, offers: { entry: string; sentence: string }[], of = run.run) => asRun(world, run)('POST', `/api/workspace/runs/${of}/offers`, { body: { offers } });

  it('are up to three entries that exist, each with a sentence, which is cut to one line of 300 characters', async () => {
    const { id } = await library.offer('bob');
    const run = await agents.chat('alice', 'builder');
    const todo = { entry: 'st_todo', sentence: 'x' };
    expect((await cards(run, [{ entry: 'st_nothing', sentence: 'x' }])).status).toBe(404);
    expect((await cards(run, [{ entry: 'st_todo', sentence: '   ' }])).status).toBe(400);
    expect((await cards(run, [todo, todo, todo, todo])).status).toBe(400);
    expect((await cards(run, [todo], 'run_other')).status).toBe(404);

    const { status, body } = await cards(run, [{ entry: id, sentence: `<b>Fits</b> ${'very '.repeat(100)}well.` }, { entry: 'st_todo', sentence: 'A plain list.\nWith a line.' }]);
    expect([status, body.offers[0].sentence.length, body.offers[1].sentence]).toEqual([200, 300, 'A plain list. With a line.']);
    // A run that says nothing itself: the answer is the server's sentence, with the cards.
    const page = await world.shell('alice');
    await agents.end('alice', run, '');
    const { data } = await page.waitFor(({ data }) => (data as any)?.message?.role === 'agent');
    const said = { text: 'I found something in the gallery that may help.', textSaid: { code: 'chat.offers_only' }, offers: [{ entry: id }, { entry: 'st_todo', sentence: 'A plain list. With a line.' }] };
    expect((data as any).message).toMatchObject(said);
    expect(await lastAnswer(world, 'alice')).toMatchObject(said);
    // A run that has ended offers no more.
    expect((await cards(run, [todo])).status).toBe(401);
  });
});

describe('a copy for others', () => {
  it('is named by the answer of the run that made it; one that only changed a tile in the gallery names that tile', async () => {
    const { id, offeredAt } = await library.offer('alice');
    const names = async () => {
      const { text, textSaid, prepared, changedOffered } = await lastAnswer(world, 'alice');
      return { text, code: textSaid?.code, prepared, changedOffered };
    };
    await agents.end('alice', await agents.chat('alice', 'builder'), 'Done.', { widgets: ['clock', 'tally'] });
    expect(await names()).toEqual({ text: 'Done.', changedOffered: ['tally'] });
    await agents.end('alice', await agents.chat('alice', 'builder'), '', { widgets: ['tally'], offers: ['tally'] });
    expect(await names()).toEqual({ text: 'The copy for others is ready.', code: 'chat.copy_only', prepared: ['tally'] });
    // Nor does one that made one of a tile and its newer version.
    await agents.end('alice', await agents.chat('alice', 'builder'), '', { updates: ['clock'] });
    expect(await lastAnswer(world, 'alice')).toMatchObject({ textSaid: { code: 'chat.merged_only' }, merged: ['clock'] });

    // The page asks where a tile stands.
    const standing = (tile: string) => world.api('GET', `/api/library/standing/${tile}`, { as: 'alice' });
    expect((await standing('tally')).body).toEqual({ entry: { id, version: 1, offeredAt, same: true, removed: false }, preparedAt: expect.any(String) });
    expect((await standing('clock')).body).toEqual({ entry: null, preparedAt: null });
    expect((await standing('Not_A_Name')).status).toBe(400);
  });

  it('is named neither by a run that failed nor by one of the assistant, and only by the name of a tile', async () => {
    await library.offer('alice');
    const failed = await agents.chat('alice', 'builder');
    expect((await agents.tryEnd('alice', failed, { ok: true, text: '', offers: ['../x'] })).status).toBe(400);
    expect((await agents.tryEnd('alice', failed, { ok: false, text: 'Stopped.', error: { kind: 'crash', message: 'x' }, widgets: ['tally'], offers: ['tally'] })).status).toBe(200);
    await agents.end('alice', await agents.chat('alice'), 'Done.', { widgets: ['tally'], offers: ['tally'] });
    for (const [conversation, text] of [['builder', 'Stopped.'], ['assistant', 'Done.']] as const) {
      const answer = await lastAnswer(world, 'alice', conversation);
      expect(answer.text).toBe(text);
      expect(answer).not.toHaveProperty('prepared');
      expect(answer).not.toHaveProperty('changedOffered');
    }
  });

  it('is checked before the builder uploads it, against the version that is in the gallery', async () => {
    await library.offer('alice');
    const check = asRun(world, await agents.chat('alice', 'builder'));
    const { offered } = (await check('POST', '/api/library/check', { body: { widget: 'tally', files: tally(counts(9)) } })).body;
    expect(offered).toMatchObject({ version: 1, changes: { since: 1, page: false, example: true, card: false } });
    const many = Array.from({ length: 9 }, (_, i) => ({ path: `refresh.x${i}`, content: 'x' }));
    expect((await check('POST', '/api/library/check', { body: { widget: 'tally', files: many } })).status).toBe(400);
  });

  it('is judged twenty times a minute, with those the person looks at; the same copy again costs nothing', async () => {
    const check = asRun(world, await agents.chat('alice', 'builder'));
    const judged = (files = tally()) => check('POST', '/api/library/check', { body: { widget: 'tally', files } });
    for (let i = 0; i < 25; i++) expect((await judged()).status, `the same copy, ${i}`).toBe(200);
    for (let i = 0; i < 19; i++) expect((await judged(tally(counts(100 + i)))).status, `another copy, ${i}`).toBe(200);
    const refused = await judged(tally(counts(99)));
    expect([refused.status, codeOf(refused)]).toEqual([429, 'rate_limited']);
    await library.upload('alice', 'other', tally(counts(98)));
    expect((await library.tryPrepared('alice', 'other')).status).toBe(429);
    // Everybody has their own.
    await library.upload('bob', 'other');
    expect((await library.tryPrepared('bob', 'other')).status).toBe(200);
  });
});
