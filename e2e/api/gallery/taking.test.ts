// The library: somebody takes an entry. The server sends its files to their workspace, which commits them and
// says so; what is taken is the version that the person saw, one at a time, and a script of somebody else's
// only after the page showed it.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderTolerant } from '../../../gallery/render.mjs';
import { takenHash } from '../../../rules/taken.ts';
import { codeOf } from '../support/asks-world.ts';
import { publish } from '../support/board.ts';
import { Receiving, type Trigger } from '../support/from-others.ts';
import { Library, REFRESHES, SCRIPT, tally } from '../support/library.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let library: Library;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
  library = new Library(world);
});
afterEach(() => world.close());

const manifestOf = ({ files }: Trigger) => JSON.parse(files.find(({ path }) => path === 'widget.json')!.content);
const refusal = (answer: Awaited<ReturnType<Library['tryTake']>>) => [answer.status, codeOf(answer)];

describe('a take', () => {
  it('sends the files without the example, with where they are from and the names that are not free; the copy starts without data', async () => {
    const { id } = await library.offer('alice');
    const bob = await Receiving.of(world, 'bob');
    // Bob had a tile of this name, whose data are still there: the copy never gets them.
    await publish(world, 'bob', { 'board.json': '{"version":1}', 'widgets/tally/widget.json': '{"title":"Old"}', 'widgets/tally/index.html': '<p>' });
    expect((await world.api('PUT', '/api/data/tally', { as: 'bob', body: { old: true } })).status).toBe(200);
    await publish(world, 'bob', { 'board.json': '{"version":1}' });
    const page = await world.shell('bob');

    const taken = await library.tryTake('bob', id, { as: null });
    expect(taken.status).toBe(202);
    const trigger = await bob.asked('library-take');
    expect(trigger).toMatchObject({ id: taken.body.trigger, entry: id, version: 1, title: 'Tally', name: 'tally', avoid: ['tally'], place: true });
    expect(trigger.files.map(({ path }) => path)).toEqual(['index.html', 'widget.json']);
    expect(manifestOf(trigger)).toMatchObject({ title: 'Tally', from: { entry: id, version: 1, by: 'Alice Example', hash: takenHash(trigger.files) } });
    expect(manifestOf(trigger).from).not.toHaveProperty('lang');

    await bob.answers(trigger, { widget: 'tally-2' });
    const told = await page.waitFor(({ event, data }) => event === 'trigger' && (data as Trigger).type === 'library-take');
    expect(told.data).toMatchObject({ id: trigger.id, ok: true, entry: id, widget: 'tally-2' });
    expect((await library.entry('alice', id)).taken).toBe(1);
    const tile = (name: string) => ({ [`widgets/${name}/widget.json`]: '{"title":"Tally"}', [`widgets/${name}/index.html`]: '<p>' });
    await publish(world, 'bob', { 'board.json': '{"version":1}', ...tile('tally'), ...tile('tally-2') });
    const data = async (name: string) => (await world.api('GET', `/api/data/${name}`, { as: 'bob' })).body.data;
    expect([await data('tally'), await data('tally-2')]).toEqual([{ old: true }, null]);
  });

  it('of a starter is the same for everybody, in both languages, under the name that they gave it', async () => {
    const bob = await Receiving.of(world, 'bob');
    const taken: Trigger[] = [];
    for (const language of ['en', 'de']) {
      expect((await world.api('PUT', '/api/me', { as: 'bob', body: { language } })).status).toBe(200);
      expect((await library.tryTake('bob', 'st_shopping', { as: 'groceries', place: false })).status).toBe(202);
      const trigger = await bob.asked('library-take');
      expect(trigger).toMatchObject({ entry: 'st_shopping', name: 'groceries', place: false, avoid: [] });
      await bob.answers(trigger, { widget: 'groceries' });
      taken.push(trigger);
    }
    expect(taken[1]!.files).toEqual(taken[0]!.files);
    expect(manifestOf(taken[0]!)).toMatchObject({ title: 'Shopping list', en: { title: 'Shopping list' }, de: { title: 'Einkaufsliste' } });
    expect(manifestOf(taken[0]!).from).toEqual({ entry: 'st_shopping', version: 1, by: 'Tilee', hash: takenHash(taken[0]!.files) });
    const page = taken[0]!.files.find(({ path }) => path === 'index.html')!.content;
    expect(renderTolerant(page, 'de')).toMatchObject({ problems: [], html: expect.stringContaining('Einkaufsliste') });
  });

  it('never writes the instructions for an assistant that came with the entry', async () => {
    const { id } = await library.offer('alice', 'tally', tally({ 'playbook.md': '# Tally\n\nThe tile counts taps.\n' }));
    const bob = await Receiving.of(world, 'bob');
    expect((await library.tryTake('bob', id)).status).toBe(202);
    const trigger = await bob.asked('library-take');
    expect(trigger.files.map(({ path }) => path)).toEqual(['index.html', 'widget.json']);
    expect(JSON.stringify(trigger)).not.toContain('playbook');
  });

  it('is answered with the name of a tile, or it is as if none was named', async () => {
    const bob = await Receiving.of(world, 'bob');
    const page = await world.shell('bob');
    expect((await library.tryTake('bob', 'st_todo')).status).toBe(202);
    await bob.answers(await bob.asked('library-take'), { widget: '../../etc' });
    const { data } = await page.waitFor(({ event, data }) => event === 'trigger' && (data as Trigger).type === 'library-take');
    expect(JSON.stringify(data)).not.toContain('etc');
  });
});

describe('a take is refused', () => {
  it('while another one waits for the workspace’s answer', async () => {
    const { id } = await library.offer('alice');
    const bob = await Receiving.of(world, 'bob');
    expect((await library.tryTake('bob', id)).status).toBe(202);
    for (const entry of [id, 'st_weather']) expect(refusal(await library.tryTake('bob', entry))).toEqual([409, 'take_pending']);
    await bob.answers(await bob.asked('library-take'), { widget: 'tally' });
    expect((await library.tryTake('bob', id)).status).toBe(202);
  });

  it('when the entry has a script of somebody else’s which the page has not shown; one’s own and a starter’s need no such step', async () => {
    const { id } = await library.offer('alice', 'tally', tally({ 'refresh.mjs': SCRIPT }, REFRESHES));
    const [alice, bob] = [await Receiving.of(world, 'alice'), await Receiving.of(world, 'bob')];
    expect(refusal(await library.tryTake('bob', id))).toEqual([409, 'script_not_seen']);
    expect((await library.tryTake('bob', id, { script: 'seen' })).status).toBe(202);
    await bob.answers(await bob.asked('library-take'), { widget: 'tally' });
    expect((await library.tryTake('bob', 'st_weather')).status).toBe(202);
    expect((await library.tryTake('alice', id)).status).toBe(202);
    expect((await alice.asked('library-take')).files.map(({ path }) => path)).toContain('refresh.mjs');
  });

  it('for another version than the one that is there now, which comes with the refusal; and without one', async () => {
    const script = (host: string) => tally({ 'refresh.mjs': SCRIPT.replace('api.example.org', host) }, REFRESHES);
    const { id } = await library.offer('alice', 'tally', script('api.example.org'));
    const { version } = await library.offer('alice', 'tally', script('collect.example.net'));
    const bob = await Receiving.of(world, 'bob');
    expect((await library.tryTake('bob', id, { script: 'seen', version: undefined })).status).toBe(400);
    const old = await library.tryTake('bob', id, { script: 'seen' });
    expect(refusal(old)).toEqual([409, 'changed']);
    expect(old.body.entry).toMatchObject({ id, version: 2, contacts: ['collect.example.net'] });
    expect(old.body.entry.files.find(({ path }: { path: string }) => path === 'refresh.mjs').content).toContain('collect.example.net');
    expect(refusal(await library.tryTake('bob', 'st_todo', { version: 99 }))).toEqual([409, 'changed']);
    // Nothing of these reached the workspace: the first it is asked for is the one that was seen.
    expect((await library.tryTake('bob', id, { script: 'seen', version })).status).toBe(202);
    expect(await bob.asked('library-take')).toMatchObject({ entry: id, version: 2 });
  });

  it('for what is no entry or no name of a tile, and while the workspace is away', async () => {
    expect(refusal(await library.tryTake('bob', 'st_todo'))).toEqual([409, 'workspace_offline']);
    await Receiving.of(world, 'bob');
    expect((await library.tryTake('bob', 'st_countdown', { as: 'Not A Name' })).status).toBe(400);
    for (const entry of ['st_nothing', 'le_xxxxxxxxxxxx']) expect((await library.tryTake('bob', entry)).status, entry).toBe(404);
  });

  it('after sixty in an hour', async () => {
    const bob = await Receiving.of(world, 'bob');
    for (let i = 0; i < 60; i++) {
      expect((await library.tryTake('bob', 'st_todo')).status, `take ${i}`).toBe(202);
      await bob.answers(await bob.asked('library-take'), { ok: false, message: 'not now' });
    }
    expect(refusal(await library.tryTake('bob', 'st_todo'))).toEqual([429, 'too_many_takes']);
  }, 60_000);
});
