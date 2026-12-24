// Single notes shown to somebody else, from the side of the one who is shown them: they are asked once,
// may say no or never, and only the assistant of their board reads them with them.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { annsNotes, HOTEL, Notes, NOTHING, PRICE, SLEDGE, TRAIN, type Reader } from '../support/shown-notes.ts';
import type { NoticesResponse } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let ann: Notes;
let nora: Reader;
let ben: Reader;

beforeEach(async () => {
  world = await createWorld();
  ({ ann, nora, ben } = await annsNotes(world));
});
afterEach(() => world.close());

/** The questions in somebody's bell. */
const asked = async ({ handle }: Reader) => (await world.api<NoticesResponse>('GET', '/api/notices', { as: handle })).body.notices.filter(({ kind }) => kind === 'shown-notes');

describe('the question', () => {
  it('comes once, in the bell, without a word of the notes; until she says yes she sees nothing', async () => {
    await ann.show('nora', [TRAIN]);
    await ann.show('nora', [PRICE], HOTEL);
    expect(await asked(nora)).toMatchObject([{ group: 'waiting', kind: 'shown-notes', owner: { handle: 'ann', name: 'Ann Example' }, pages: 2, dismissable: false }]);
    const all = await nora.everything();
    for (const word of ['Lindau', 'train', 'SEEHOF', '412', 'p-lindau01']) expect(all, word).not.toContain(word);
    expect((await nora.shown()).from).toEqual([]);
    expect(await asked(ben)).toEqual([]);

    // No is an answer: nothing is shown, and Ann may ask again.
    await nora.says('stop');
    expect([await asked(nora), await ann.shows()]).toEqual([[], []]);
    await ann.show('nora', [TRAIN]);
    expect(await asked(nora)).toMatchObject([{ pages: 1 }]);
    await nora.says('look');
    // She is not asked again for what comes later.
    await ann.show('nora', [PRICE], HOTEL);
    expect(await asked(nora)).toEqual([]);
    expect(Object.keys(await nora.reads())).toEqual(['Christmas in Lindau', 'Hotel SEEHOF']);
  });

  it('goes with what it was about', async () => {
    await ann.show('ben', [TRAIN]);
    expect(await asked(ben)).toHaveLength(1);
    await ann.hide('ben', null);
    expect(await asked(ben)).toEqual([]);
  });

  it('can be answered with never: that person is told so, and may ask again only when she allows it', async () => {
    await ann.show('nora', [TRAIN]);
    const never = { ...NOTHING, never: [{ handle: 'ann', name: 'Ann Example' }] };
    expect(await nora.says('never')).toEqual(never);
    const refused = await ann.tryShow('nora', [TRAIN]);
    expect([refused.status, refused.body.error!.code]).toEqual([409, 'not_wanted']);
    expect(await ann.shows()).toEqual([]);
    for (const answer of ['look', 'stop', 'never']) expect(await nora.says(answer), answer).toEqual(never);
    expect(await nora.says('again')).toEqual(NOTHING);
    await ann.show('nora', [TRAIN]);
    // It works after a yes as well.
    await nora.says('look');
    expect(await nora.says('never')).toEqual(never);
  });

  it('is nothing that somebody can answer whom nobody asked, and the answer does not say who is there', async () => {
    for (const owner of ['ann', 'ben', 'nobody', 'NOBODY!', '*']) for (const answer of ['look', 'stop', 'never', 'again']) expect(await nora.says(answer, owner), `${answer} to ${owner}`).toEqual(NOTHING);
    // Not even a never is kept: Ann can still ask.
    await ann.show('nora', [TRAIN]);
    expect(await asked(nora)).toHaveLength(1);
  });
});

it('somebody who is suspended shows nothing and is shown nothing, until they are back', async () => {
  await ann.show('nora', [TRAIN]);
  await nora.says('look');
  await world.admin('suspend', 'ann');
  expect((await nora.shown()).from).toEqual([]);
  await world.admin('unsuspend', 'ann');
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
  await world.admin('suspend', 'nora');
  expect((await world.api('GET', '/api/shown-notes', { as: 'nora' })).status).toBeOneOf([401, 403]);
  await world.admin('unsuspend', 'nora');
  await world.session('nora');
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
});

it('the assistant of her board reads it with her, and no chat of a tile, routine, builder or workspace does', async () => {
  const noras = await Notes.of(world, 'nora', {});
  await ann.show('nora', [TRAIN, SLEDGE]);
  await nora.says('look');
  const read = (init: { as?: string; token?: string }) => world.api('GET', '/api/workspace/shown-notes', init);
  const chat = async (conversation: string) => {
    const { run } = (await world.api('POST', '/api/chat/messages', { as: 'nora', body: { text: 'when does the train go?', conversation } })).body;
    const answer = await read({ token: await noras.runToken((asked) => asked.run === run.id) });
    await world.api('POST', `/api/workspace/runs/${run.id}/events`, { token: 'nora', body: { events: [{ type: 'end', ok: true, text: 'done', error: null, commit: null }] } });
    return answer;
  };
  expect(await chat('assistant')).toMatchObject({ status: 200, body: { from: [{ owner: { handle: 'ann' }, pages: [{ id: 'p-lindau01', facts: [{ id: TRAIN }, { id: SLEDGE }] }] }] } });

  expect((await world.api('POST', '/api/chat/tiles', { as: 'nora', body: { widget: 'todo' } })).status).toBeLessThan(300);
  const routine = await world.api('POST', '/api/routines', { as: 'nora', body: { title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 } } });
  const refused = { 'a tile’s chat': await chat('assistant:todo'), builder: await chat('builder'), workspace: await read({ token: 'nora' }), person: await read({ as: 'nora' }) };
  expect((await world.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'nora' })).status).toBeLessThan(300);
  for (const [who, { status, text }] of Object.entries({ ...refused, routine: await read({ token: await noras.runToken((asked) => asked.routine) }) })) expect([status, text.includes('Lindau')], who).toEqual([403, false]);
});
