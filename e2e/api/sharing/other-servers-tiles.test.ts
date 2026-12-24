// A tile of somebody on another Tilee server, on the board of whoever took it: its page and its contents, what
// changes arriving there while somebody looks, the lines of it in Today, and every way in which it ends.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DELETES_AT_ONCE } from '../support/deletions.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { publish } from '../support/servers-world.ts';
import { BUDGET, PLANS, TwoServers } from '../support/two-servers.ts';
import type { SharedResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';

let two: TwoServers;
beforeEach(async () => {
  two = await TwoServers.start();
});
afterEach(() => two.close());

const andi = () => ({ handle: two.at('andi', 'tilee'), name: 'Andi' });
const tile = async (name = 'budget') => (await two.board()).widgets[two.ref(name)];
const leaves = (left: number) => two.tilee.api('PUT', '/api/data/budget', { as: 'andi', body: { left } });
/** The tiles of Andi's board, some of them changed. */
const andisBoard = (changed: Partial<Record<'budget' | 'plans', typeof BUDGET | typeof PLANS>>) => publish(two.tilee, 'andi', { budget: BUDGET, plans: PLANS, ...changed });

describe('a tile from another server', () => {
  it('is on the board with its page and its contents, to look at', async () => {
    await two.taken();
    const { manifest, shared, url } = (await tile())!;
    expect(manifest).toEqual({ version: 1, title: 'Budget', de: { title: 'Haushalt' }, description: 'What is left this month', size: { w: 4, h: 3 }, dataVersion: 1 });
    expect(shared).toEqual({ owner: andi(), via: ['server'], access: 'view', server: { name: two.servers.name('tilee'), standing: 'unproven' } });
    const page = await two.mira.widget(url);
    expect([page.status, await page.text()]).toEqual([200, expect.stringContaining('budget v1')]);
    expect((await two.contents()).body).toMatchObject({ data: { left: 240 }, by: null });
    expect((await two.mira.api<SharedResponse>('GET', '/api/shared', { as: 'mira' })).body.widgets).toMatchObject([{ ref: two.ref(), access: 'view', server: { name: two.servers.name('tilee') } }]);
    expect(await two.given()).toMatchObject([{ state: 'accepted', name: 'Mira' }]);
    // Nobody changes it from there, nobody else there sees it, and nothing else of his is seen.
    expect((await two.mira.api('PUT', `/api/shared/${andi().handle}/budget/data`, { as: 'mira', body: { left: 0 } })).status).toBe(404);
    expect([(await two.contents('budget', 'noah')).status, (await two.contents('plans')).status]).toEqual([404, 404]);
  });

  it('is put on a board that the server keeps once it is taken, by whoever took it', async () => {
    await two.mira.addUser('zoe', 'Zoe');
    await two.mira.workspace('zoe', 'hub');
    const places = () => two.mira.api('PUT', '/api/layout', { as: 'zoe', body: { pinned: [{ widget: two.ref(), x: 0, y: 0, w: 4, h: 3 }] } });
    const share = await two.offer('budget', 'zoe');
    expect(await places()).toMatchObject({ status: 400, body: { error: { code: 'invalid_layout' } } });
    expect((await two.accept(share, 'zoe')).status).toBe(200);
    await waitFor(async () => (await places()).status === 202);
    expect((await two.board('zoe')).widgets[two.ref()]?.manifest.title).toBe('Budget');
  });

  it('may have its lines in Today, which stay on that server, and is one of those that the assistant hears of', async () => {
    const line = { widget: two.ref(), lines: [{ text: '240 left', until: new Date(Date.now() + 3_600_000).toISOString() }] };
    const says = () => two.mira.api('PUT', '/api/now-lines', { as: 'mira', body: line });
    const today = async () => (await two.mira.api('GET', '/api/now', { as: 'mira' })).body.lines;
    expect((await says()).status).toBe(404);
    await two.taken();
    expect([(await says()).status, await today()]).toEqual([200, [expect.objectContaining({ widget: two.ref(), text: '240 left' })]]);
    expect((await two.mira.api('POST', '/api/now-lines/dismiss', { as: 'mira', body: { widget: two.ref(), text: '240 left' } })).status).toBe(200);
    expect(await today()).toMatchObject([{ widget: two.ref(), dismissed: true }]);
    const { widgets } = (await two.mira.api('GET', '/api/workspace/shared-with-me', { token: 'mira' })).body;
    expect(widgets).toMatchObject([{ ref: two.ref(), owner: andi(), name: 'budget', via: ['server'], access: 'view' }]);
    expect(two.servers.requests.filter(({ body }) => body.includes('240 left'))).toEqual([]);
  });

  it('follows what its owner changes while somebody looks', async () => {
    await two.taken();
    const page = await two.mira.shell('mira');
    await leaves(180);
    expect((await page.waitFor(({ event }) => event === 'shared-data')).data).toMatchObject({ ref: two.ref(), data: { left: 180 }, by: null });
    const { revision } = (await tile())!;
    await andisBoard({ budget: { ...BUDGET, html: '<!doctype html><p>budget v2</p>' } });
    const { data } = await page.waitFor(({ event }) => event === 'shared-widget');
    expect(data).toMatchObject({ ref: two.ref() });
    expect((data as { revision: string }).revision).not.toBe(revision);
    await andisBoard({ budget: { ...BUDGET, manifest: { ...BUDGET.manifest, title: 'Money' } } });
    await page.waitFor(({ event }) => event === 'shared');
    await waitFor(async () => (await tile())?.manifest.title === 'Money');
  });

  it('is not fetched while nobody looks: the other server is told once that something changed', async () => {
    await two.taken();
    const { requests } = two.servers;
    await waitFor(() => requests.every(({ status }) => status !== null));
    const said = (what: string) => requests.filter(({ body }) => body.includes(`"${what}"`)).length;
    const before = said('read');
    for (const left of [1, 2, 3]) await leaves(left);
    await waitFor(() => said('changed') > 0);
    for (const world of [two.tilee, two.mira]) await world.settled();
    expect([said('read'), said('changed')]).toEqual([before, 1]);
    // Looking brings what there is now.
    await two.board();
    await waitFor(async () => (await two.contents()).body.data.left === 3);
  });
});

describe('it goes', () => {
  it('at once when its owner stops, and the board says whose it was', async () => {
    const share = await two.taken();
    const { url } = (await tile())!;
    const page = await two.mira.shell('mira');
    expect((await two.stop(share)).status).toBe(200);
    await page.waitFor(({ event }) => event === 'shared');
    const { widgets, ended } = await two.board();
    expect([widgets, ended]).toEqual([{}, { [two.ref()]: { owner: andi(), title: { title: 'Budget', de: { title: 'Haushalt' } } } }]);
    expect([(await two.mira.widget(url)).status, (await two.contents()).status]).toEqual([404, 404]);
  });

  it('when it leaves its owner’s board, and when it is given back', async () => {
    const [budget, plans] = [await two.taken(), await two.offer('plans')];
    await two.accept(plans);
    await publish(two.tilee, 'andi', { plans: PLANS });
    expect([await two.ended('received', budget.share), await two.ended('given', budget.share)]).toMatchObject([{ why: 'stopped' }, { why: 'tile' }]);
    expect((await two.leave(plans)).status).toBe(200);
    expect(await two.ended('given', plans.share)).toMatchObject({ why: 'left' });
    // Whoever gave it back is not told that somebody stopped.
    await two.places('plans');
    expect((await two.board()).ended ?? {}).toEqual({});
  });

  it('with the account of either side', async () => {
    await two.close();
    two = await TwoServers.start({ ...DELETES_AT_ONCE, password: PASSWORD });
    const goes = async (world: typeof two.mira, handle: string) => expect((await world.api('DELETE', '/api/me', { as: handle, body: { handle, password: PASSWORD } })).status).toBe(202);
    const { share } = await two.taken();
    await goes(two.mira, 'mira');
    expect(await two.ended('given', share)).toMatchObject({ why: 'left' });
    await two.accept(await two.offer('plans', 'noah'), 'noah');
    await goes(two.tilee, 'andi');
    expect(await two.ended('received', undefined, 'noah')).toMatchObject({ why: 'stopped' });
  });

  it('later while the other server hears nothing: it stays there as it was, and is told of as soon as that one says something', async () => {
    const [share, plans] = [await two.taken(), await two.offer('plans')];
    const stood = two.servers.at('mira', null);
    expect((await two.stop(share)).body).toMatchObject({ state: 'ended', onItsWay: true });
    expect(await tile()).toBeDefined();
    two.servers.at('mira', stood);
    await two.accept(plans);
    expect(await two.ended('received', share.share)).toMatchObject({ why: 'stopped' });
    await two.said();
  });
});
