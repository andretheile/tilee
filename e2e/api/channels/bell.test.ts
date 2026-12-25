// The bell of a person's page: they see what is new, put away what is new or broken, and answer what waits. What they
// put away stays away until it happens again. The page's own problems are kept with it, for every device of theirs.

import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { publish, REPORT } from '../support/board.ts';
import { idFor } from '../support/numbers.ts';
import type { NoticesResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, DAY_MS, type World } from '../support/world.ts';

const NOON = '2026-12-10T12:00:00.000Z';
/** As many of the page's own problems are kept. */
const PAGE_KEPT = 100;

let world: World;
/** Of Bob's workspace. */
let runner: EventStream;
beforeEach(async () => {
  world = await createWorld({ at: NOON });
  await world.addUsers('alice', 'bob', 'carol');
  runner = await world.runner('bob');
});
afterEach(closeWorlds);

const bell = async (as = 'bob') => (await world.api<NoticesResponse>('GET', '/api/notices', { as })).body;
const keys = ({ notices }: NoticesResponse) => notices.map(({ key }) => key).sort();
const marks = (how: 'seen' | 'dismiss' | 'clear', body: unknown, as = 'bob') => world.api('POST', `/api/notices/${how}`, { as, body });
const kept = (handle = 'bob') => world.db.prepare('SELECT key FROM notice_seen WHERE user_id = ? ORDER BY key').all(idFor(handle)).map(({ key }) => key);

/** Alice shares her tile with Bob, which is news to him. */
async function shares(): Promise<string> {
  await publish(world, 'alice');
  expect((await world.api('PUT', '/api/shares/notes/people/bob', { as: 'alice', body: { access: 'view' } })).status).toBe(200);
  return `share:${idFor('alice')}/notes`;
}
/** Bob's agent has to sign in again soon, which waits for him. */
async function waits(): Promise<string> {
  const expiresAt = new Date((await world.now()) + 2 * DAY_MS).toISOString();
  const { claude } = REPORT.agents;
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'bob', body: { agents: { claude: { ...claude, expiresAt } } } })).status).toBe(200);
  return `signin:claude:${expiresAt}`;
}
/** Bob's tile "todo" could not be refreshed, for the first time since it worked last. */
async function fails(lastSuccess: string | null = null): Promise<string> {
  const status = { ok: false, lastRun: new Date(await world.now()).toISOString(), lastSuccess, message: 'boom' };
  expect((await world.api('PUT', '/api/workspace/refresh-status', { token: 'bob', body: { widgets: { todo: status } } })).status).toBe(200);
  return `refresh:todo:since:${lastSuccess ?? ''}`;
}

it('is empty where nothing goes on, and for the person alone, on their page', async () => {
  expect(await bell()).toEqual({ notices: [], waiting: 0, pageDismissed: [] });
  expect((await world.api('GET', '/api/notices', { token: 'bob' })).status).toBe(403);
  expect((await world.api('GET', '/api/notices')).status).toBe(401);
  for (const how of ['seen', 'clear']) expect((await world.api('POST', `/api/notices/${how}`, { token: 'bob', body: { keys: [] } })).status, how).toBe(403);
});

it('a page that is open hears that there is something, and not what', async () => {
  const page = await world.shell('bob');
  await shares();
  const heard = await page.waitFor(({ event }) => event === 'notices');
  expect(heard.data).toEqual({});
});

describe('what a person does with it', () => {
  it('what is new is read once they saw it, and gone once they put it away; what waits is only answered', async () => {
    const [share, signIn] = [await shares(), await waits()];
    const isNew = ({ notices }: NoticesResponse) => notices.find(({ key }) => key === share)?.unread;
    expect(isNew(await bell())).toBe(true);
    expect((await bell()).waiting).toBe(1);
    const seen = await marks('seen', { keys: [share, signIn, `share:${idFor('alice')}/elsewhere`] });
    expect(isNew(seen.body)).toBe(false);
    expect(isNew(await bell())).toBe(false);
    // What waits, and what is no entry of theirs, is not written down.
    expect(kept()).toEqual([share]);

    expect((await marks('dismiss', { key: signIn })).body.error.code).toBe('not_dismissable');
    expect((await marks('dismiss', { key: `share:${idFor('alice')}/elsewhere` })).status).toBe(404);
    expect(keys((await marks('dismiss', { key: share })).body)).toEqual([signIn]);
    expect(keys(await bell())).toEqual([signIn]);
    // Twice is once.
    expect((await marks('dismiss', { key: share })).status).toBe(200);
  });

  it('nobody marks an entry of another’s', async () => {
    const share = await shares();
    expect((await marks('dismiss', { key: share }, 'carol')).status).toBe(404);
    expect((await marks('seen', { keys: [share] }, 'carol')).status).toBe(200);
    expect(kept('carol')).toEqual([]);
    expect((await bell()).notices[0]).toMatchObject({ key: share, unread: true });
  });

  it('a body that is none is refused', async () => {
    const tooMany = Array.from({ length: 201 }, (_, n) => `k${n}`);
    for (const body of [{}, { keys: 'x' }, { keys: [''] }, { keys: ['x'.repeat(201)] }, { keys: tooMany }, { keys: [], more: 1 }]) expect((await marks('seen', body)).status).toBe(400);
    expect((await marks('dismiss', { keys: ['x'] })).status).toBe(400);
    for (const body of [{}, { key: 'x' }, { keys: ['x'.repeat(201)] }, { keys: tooMany }]) expect((await marks('clear', body)).status).toBe(400);
  });

  it('"Clear all" puts away what is new and broken of what the page showed, and the page’s own; what waits, and what came meanwhile, stays', async () => {
    await publish(world, 'bob');
    const [share, signIn] = [await shares(), await waits()];
    const failed = await fails();
    expect((await marks('clear', { keys: [] })).status).toBe(200);
    const cleared = await marks('clear', { keys: [share, signIn, `share:${idFor('alice')}/elsewhere`, 'page:problem:abc', 'page:error:def'] });
    expect(keys(cleared.body)).toEqual([failed, signIn].sort());
    expect(cleared.body.pageDismissed).toEqual(['page:error:def', 'page:problem:abc']);
    expect(keys((await marks('clear', { keys: [failed] })).body)).toEqual([signIn]);
  });
});

describe('how long it lasts', () => {
  it('news is listed for 30 days; what is known of an entry that is gone goes 30 days later', async () => {
    const share = await shares();
    await marks('seen', { keys: [share] });
    await world.pass(29 * DAY_MS);
    await world.session('bob');
    expect(keys(await bell())).toEqual([share]);
    await world.pass(2 * DAY_MS);
    expect(keys(await bell())).toEqual([]);
    await marks('seen', { keys: [] });
    expect(kept()).toEqual([]);
  });

  it('a problem that was put away stays away as long as it lasts, and comes back when it happens again', async () => {
    await publish(world, 'bob');
    const usage = (over: boolean) => world.api('PUT', '/api/workspace/usage', { token: 'bob', body: { files: over ? 2 : 0, database: 0, limit: 1, over } });
    const goesAway = async (): Promise<string> => {
      runner.close();
      await waitFor(async () => !(await world.online('bob')));
      return `workspace-offline:${new Date(await world.now()).toISOString()}`;
    };
    const putAway = async (...problems: string[]): Promise<void> => {
      const { notices } = await bell();
      expect(notices.map(({ key }) => key).sort()).toEqual(problems.sort());
      expect(notices.every(({ group, dismissable }) => group === 'problems' && dismissable)).toBe(true);
      for (const key of problems) expect((await marks('dismiss', { key })).status).toBe(200);
      expect(keys(await bell())).toEqual([]);
    };
    await usage(true);
    await putAway(await fails(), 'storage-over');
    // It fails again, and has not worked since: the same problem.
    await world.pass(15 * 60_000);
    await fails();
    expect(keys(await bell())).toEqual([]);
    await putAway(await goesAway());

    // Each once more, after it was over.
    await world.pass(DAY_MS);
    runner = await world.runner('bob');
    await usage(false);
    expect(keys(await bell())).toEqual([]);
    await usage(true);
    await putAway(await fails(NOON), 'storage-over');
    await putAway(await goesAway());
  });

  it('the page’s own problems that were put away are known on every device of the person, however old, the newest hundred', async () => {
    expect((await marks('dismiss', { key: 'page:refresh:tr_1' })).body.pageDismissed).toEqual(['page:refresh:tr_1']);
    expect((await bell('carol')).pageDismissed).toEqual([]);
    await world.pass(40 * DAY_MS);
    await world.session('bob');
    await marks('seen', { keys: [] });
    expect((await bell()).pageDismissed).toEqual(['page:refresh:tr_1']);
    const more = Array.from({ length: PAGE_KEPT }, (_, n) => `page:error:${String(n).padStart(3, '0')}`);
    expect((await marks('clear', { keys: more })).body.pageDismissed).toEqual(more);
    expect(kept()).toHaveLength(PAGE_KEPT);
  });

  it('with an account goes what it marked, and what others marked of what it shared', async () => {
    const share = await shares();
    await marks('seen', { keys: [share] });
    await marks('dismiss', { key: 'page:error:1' }, 'alice');
    const gone = world.adminReading('alice\n', 'delete-account', 'alice');
    await expect.poll(async () => (await world.round('deletions'), world.db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(idFor('alice')))).toEqual({ n: 0 });
    expect((await gone).code).toBe(0);
    expect([kept(), kept('alice')]).toEqual([[], []]);
  });
});
