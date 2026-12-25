// Refreshing a tile in the workspace: its person or an agent asks for it, the runner says how it went, and
// what it said of the last runs is kept. Tiles that run at a connector are in connector-refresh.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World, type WorldOptions } from '../support/world.ts';

const AT = '2026-11-26T08:00:00.000Z';
const FILES = boardFiles({
  'widgets/weather/index.html': '<!doctype html><p>weather</p>',
  'widgets/weather/widget.json': JSON.stringify({ version: 1, title: 'Weather', refresh: { command: './refresh.mjs', every: '30m', secrets: ['WEATHER_API_KEY'] } }),
});

let world: World;
let runner: EventStream;
async function setUp(options: WorldOptions = {}): Promise<void> {
  world = await createWorld(options);
  await world.addUser('alice');
  for (const view of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files: FILES } })).status).toBe(200);
  runner = await world.runner('alice');
}
beforeEach(() => setUp());
afterEach(closeWorlds);

const refresh = (tile: string, who: { as?: string; token?: string } = { token: 'alice' }) => world.api('POST', `/api/workspace/refresh/${tile}`, who);
const report = (widgets: unknown) => world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets } });
const known = async () => (await world.api('GET', '/api/workspace/refresh-status', { token: 'alice' })).body;

describe('asking for one', () => {
  test('sends it to the runner, for the person and for the workspace, and the pages hear how it went', async () => {
    const page = await world.shell('alice');
    for (const who of [{ as: 'alice' }, { token: 'alice' }]) {
      const { status, body } = await refresh('weather', who);
      expect(status).toBe(202);
      expect(triggers(runner, 'refresh').at(-1)).toEqual({ id: body.trigger, type: 'refresh', widget: 'weather' });
      expect(await world.answer('alice', body.trigger, true)).toBe(200);
      const told = await page.waitFor((event) => event.event === 'trigger' && (event.data as { id: string }).id === body.trigger);
      expect(told.data).toEqual({ id: body.trigger, type: 'refresh', ok: true, message: '', widget: 'weather' });
    }
  });

  test('with wait=1 answers when the script is over, with what it said', async () => {
    for (const [ok, message] of [[true, 'It ran without WEATHER_API_KEY, which is not set.'], [false, 'API answered 401 ([secret WEATHER_API_KEY] was refused)']] as const) {
      const waiting = refresh('weather?wait=1');
      let isOver = false;
      void waiting.then(() => (isOver = true));
      const trigger = await waitFor(() => triggers(runner, 'refresh')[ok ? 0 : 1]);
      expect(isOver).toBe(false);
      await world.answer('alice', trigger.id, ok, message);
      const { status, body } = await waiting;
      expect([status, body]).toEqual([200, { trigger: trigger.id, ok, message }]);
    }
  });

  test('with wait=1 says when the workspace did not answer in time', async () => {
    await world.close();
    await setUp({ waits: { trigger: 150 } });
    const { status, body } = await refresh('weather?wait=1');
    expect([status, body.error.code]).toEqual([504, 'refresh_timeout']);
  });

  test('is refused for a tile that is not there or has no script, and while the workspace is away', async () => {
    const refused = async (tile: string) => {
      const { status, body } = await refresh(tile);
      return [status, body.error.code];
    };
    expect(await refused('nothing')).toEqual([404, 'unknown_widget']);
    expect(await refused('No%20name')).toEqual([400, 'invalid_widget_name']);
    expect(await refused('notes')).toEqual([409, 'no_refresh_script']);
    runner.close();
    await expect.poll(() => refused('weather')).toEqual([409, 'workspace_offline']);
    expect((await refresh('weather', {})).status).toBe(401);
  });
});

describe("the runner's report", () => {
  test('is kept for a runner that starts again, and told to the pages once', async () => {
    const page = await world.shell('alice');
    const run = { ok: true, lastRun: AT, lastSuccess: AT, nextRun: null, message: '' };
    const answer = await report({ weather: run, gone: run });
    expect(answer.body).toEqual({ ok: true, timezone: expect.any(String), language: 'en' });
    // Of a tile that is not there nothing is kept.
    expect((await known()).widgets).toEqual({ weather: run });
    const told = () => page.events.filter((event) => event.event === 'refresh').map((event) => event.data);
    expect(told()).toEqual([{ widgets: { weather: run } }]);
    await report({ weather: run });
    expect(told()).toHaveLength(1);
    // What it does not say this time is as it was.
    await report({ todo: { ...run, ok: false, message: 'exited with 1' } });
    expect((await known()).widgets).toEqual({ weather: run, todo: { ...run, ok: false, message: 'exited with 1' } });
  });

  test('changes the notices when a script begins to fail and when it runs again, and not between', async () => {
    const page = await world.shell('alice');
    const notices = () => page.events.filter((event) => event.event === 'notices').length;
    const run = (ok: boolean, minute: number) => report({ weather: { ok, lastRun: `2026-11-26T08:0${minute}:00.000Z`, message: ok ? '' : 'exited with 1' } });
    const seen: number[] = [];
    for (const [minute, ok] of [true, false, false, true, true].entries()) {
      expect((await run(ok, minute)).status).toBe(200);
      seen.push(notices());
    }
    expect(seen).toEqual([0, 1, 1, 2, 2]);
  });

  test('says which declared secrets were missing, and that a script runs again for one just entered', async () => {
    const run = { ok: true, lastRun: AT, lastSuccess: AT, nextRun: AT, message: '' };
    const after = async (more: object) => {
      expect((await report({ weather: { ...run, ...more } })).status).toBe(200);
      return (await known()).widgets.weather;
    };
    expect(await after({ missingSecrets: ['WEATHER_API_KEY', 'WEATHER_API_KEY'], retrying: true })).toEqual({ ...run, missingSecrets: ['WEATHER_API_KEY'], retrying: true });
    expect(await after({ missingSecrets: [] })).toEqual(run);
    for (const wrong of [{ missingSecrets: ['PATH'] }, { missingSecrets: 'WEATHER_API_KEY' }, { retrying: 'yes' }]) expect((await report({ weather: { ...run, ...wrong } })).status, JSON.stringify(wrong)).toBe(400);
    expect((await known()).widgets.weather).toEqual(run);
  });

  test('has how often a script failed in a row, and the end of a long message', async () => {
    const run = { ok: false, lastRun: AT, lastSuccess: null, nextRun: null, message: `x${'e'.repeat(600)}` };
    const failing = { times: 4, since: '2026-11-26T07:15:00.000Z' };
    await report({ weather: { ...run, failing } });
    expect((await known()).widgets.weather).toEqual({ ...run, message: 'e'.repeat(500), failing });
    // One that ran has none; and what has no script shows nothing on the board.
    await report({ weather: { ...run, ok: true, failing }, notes: run });
    expect((await known()).widgets.weather).not.toHaveProperty('failing');
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.notes).not.toHaveProperty('refresh');
    expect((await report({ 'Bad Name': {} })).status).toBe(400);
  });

  test("is the workspace's alone", async () => {
    expect((await world.api('PUT', '/api/workspace/refresh-status', { as: 'alice', body: { widgets: {} } })).status).toBe(403);
    expect((await world.api('PUT', '/api/workspace/refresh-status', { body: { widgets: {} } })).status).toBe(401);
  });
});
