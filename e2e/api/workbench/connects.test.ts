// Connecting a service: a tile's connect script, which its person starts with a button. The script gives them
// a link, asks for what they got there, which the page encrypts for the runner, and says how it ended.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { encryptLoginCode } from '../../../shell/src/server/login-crypto.ts';
import { triggers } from '../support/connector-world.ts';
import { refusal, separates, upload } from '../support/database-world.ts';
import { fakeEncrypted, runnerKey } from '../support/runner-key.ts';
import { SECRET_FILES } from '../support/secret-files.ts';
import type { ConnectsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const MINUTE = 60_000;
const LINK = 'https://www.strava.com/oauth/authorize?client_id=12345&response_type=code&redirect_uri=http://localhost/exchange_token&scope=read';
let world: World;
let runner: EventStream;

async function setUp(waits: Record<string, number> = {}): Promise<void> {
  world = await createWorld({ at: '2026-11-26T08:00:00.000Z', waits });
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle);
    await upload(world, handle, SECRET_FILES);
    await separates(world, handle);
  }
  runner = await world.runner('alice');
}
beforeEach(() => setUp());
afterEach(closeWorlds);

const start = (as = 'alice', widget = 'strava') => world.api('POST', `/api/widgets/${widget}/connect`, { as });
const step = (id: string, body: unknown, token = 'alice') => world.api('POST', `/api/workspace/connects/${id}/steps`, { token, body });
const give = (id: string, body: unknown = fakeEncrypted(40), as = 'alice') => world.api('POST', `/api/connects/${id}/code`, { as, body });
const cancel = (id: string, as = 'alice') => world.api('POST', `/api/connects/${id}/cancel`, { as });
const now = async (as = 'alice') => (await world.api<ConnectsResponse>('GET', '/api/connects', { as })).body;

/** Starts one that has to start, and gives its id. */
async function starts(): Promise<string> {
  const { status, body, text } = await start();
  expect(status, text).toBe(202);
  return body.connect;
}
/** What a page heard of connections. */
const heard = (page: EventStream): any[] => page.events.filter((event) => event.event === 'connect').map((event) => event.data);
const end = async (page: EventStream, id: string) => (await page.waitFor((event) => event.event === 'connect' && (event.data as any).connect === id && (event.data as any).step === 'done')).data as any;

test('a person opens the link, gives back what they got, encrypted for the runner, and hears that it worked', async () => {
  const page = await world.shell('alice');
  const id = await starts();
  expect(id).toMatch(/^cn_[A-Za-z0-9_-]{8,64}$/);
  const [trigger] = await waitFor(() => (triggers(runner, 'connect-start').length ? triggers(runner, 'connect-start') : undefined));
  expect(trigger).toEqual({ id: expect.any(String), type: 'connect-start', connect: id, widget: 'strava' });
  await world.answer('alice', trigger.id, true);
  expect(await now()).toEqual({ connect: { id, widget: 'strava', startedAt: '2026-11-26T08:00:00.000Z', step: null } });
  expect(refusal(await give(id))).toEqual([409, 'not_waiting_for_code']);

  expect((await step(id, { step: 'link', url: LINK, note: 'Sign in, then copy\tthe address you land on.', more: 'left out' })).status).toBe(200);
  const key = runnerKey();
  expect((await step(id, { step: 'need-code', publicKey: key.publicJwk, label: 'The address you landed on' })).status).toBe(200);
  await page.waitFor((event) => event.event === 'connect' && (event.data as any).step === 'need-code');
  const asks = { step: 'need-code', publicKey: key.publicJwk, label: 'The address you landed on' };
  expect(heard(page)).toEqual([
    { connect: id, widget: 'strava', step: 'link', url: LINK, note: 'Sign in, then copy the address you land on.' },
    { connect: id, widget: 'strava', ...asks },
  ]);
  // A page that opens now goes on with it.
  expect((await now()).connect!.step).toEqual(asks);

  const pasted = 'http://localhost/exchange_token?state=&code=made-up-code-4711&scope=read';
  const encrypted = await encryptLoginCode(pasted, id, key.publicJwk);
  const sent = await give(id, encrypted);
  expect(sent.status, sent.text).toBe(202);
  const code = await waitFor(() => triggers(runner, 'connect-code')[0]);
  expect(code).toEqual({ id: sent.body.trigger, type: 'connect-code', connect: id, ...encrypted });
  expect(key.open('board-login-code', id, code)).toBe(pasted);
  expect(() => key.open('board-login-code', 'cn_another_connection', code)).toThrow();
  // It is handed on once for each time that the script asks.
  expect(refusal(await give(id, encrypted))).toEqual([409, 'not_waiting_for_code']);
  expect((await step(id, { step: 'need-code', publicKey: runnerKey().publicJwk })).status).toBe(200);
  expect((await now()).connect!.step).toMatchObject({ step: 'need-code', label: null });
  expect((await give(id)).status).toBe(202);

  expect((await step(id, { step: 'done', ok: true, message: 'Connected\nto Strava.' })).status).toBe(200);
  const done = { connect: id, widget: 'strava', step: 'done', ok: true, message: 'Connected to Strava.' };
  expect(await end(page, id)).toEqual(done);
  // A page that did not hear it learns it for ten minutes, and nobody else does.
  expect(await now()).toEqual({ connect: null, ended: done });
  expect(await now('bob')).toEqual({ connect: null });
  expect(refusal(await step(id, { step: 'done', ok: true }))).toEqual([409, 'connect_ended']);
  await world.pass(10 * MINUTE);
  expect(await now()).toEqual({ connect: null });
  await world.settled();
  expect(world.log.join('\n')).not.toMatch(/made-up-code|oauth/);
});

test('only a person starts one, for a tile that has a script, in a workspace that keeps secrets and is there', async () => {
  for (const [init, status] of [[{ token: 'alice' }, 403], [{}, 401], [{ as: 'alice', headers: { origin: 'https://evil.example' } }, 403]] as const) {
    expect((await world.api('POST', '/api/widgets/strava/connect', init)).status).toBe(status);
  }
  expect(refusal(await start('alice', 'todo'))).toEqual([409, 'no_connect_script']);
  expect(refusal(await start('alice', 'nothing-here'))).toEqual([404, 'unknown_widget']);
  expect(refusal(await start('alice', 'Bad_Name'))).toEqual([400, 'invalid_widget_name']);
  expect(refusal(await start('bob'))).toEqual([409, 'workspace_offline']);
  await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk } });
  expect(refusal(await start())).toEqual([409, 'workspace_not_protected']);
  expect(triggers(runner, 'connect-start')).toEqual([]);
});

test("one goes on at a time, five begin in ten minutes, and nobody touches another's", async () => {
  const id = await starts();
  expect(refusal(await start())).toEqual([409, 'connect_in_progress']);
  await world.runner('bob');
  expect((await start('bob')).status).toBe(202);
  for (const refused of [await cancel(id, 'bob'), await give(id, undefined, 'bob'), await step(id, { step: 'done', ok: true }, 'bob')]) expect(refusal(refused)).toEqual([404, 'unknown_connect']);
  expect(refusal(await cancel('cn_abcdefghijklmnop'))).toEqual([404, 'unknown_connect']);
  let last = id;
  for (let n = 2; n <= 5; n++) {
    expect((await cancel(last)).status).toBe(202);
    last = await starts();
  }
  await cancel(last);
  expect(refusal(await start())).toEqual([429, 'too_many_connects']);
  await world.pass(10 * MINUTE);
  expect((await start()).status).toBe(202);
});

test('a link that is no plain https address is shown to nobody, and ends it', async () => {
  const page = await world.shell('alice');
  for (const url of ['http://www.strava.com/oauth/authorize', 'javascript:alert(1)', 'https://admin@accounts.example.org/authorize', 'https://:pass@www.strava.com/oauth', 'not a link']) {
    const id = await starts();
    expect(refusal(await step(id, { step: 'link', url, note: 'Go' })), url).toEqual([403, 'link_not_allowed']);
    expect(await end(page, id), url).toMatchObject({ ok: false, message: expect.stringContaining('isn’t a plain https address'), messageSaid: { code: 'connect.link_not_https' } });
    await waitFor(() => triggers(runner, 'connect-cancel').find((trigger) => trigger.connect === id));
    expect((await now()).connect).toBeNull();
  }
  expect(heard(page).filter((said) => said.step === 'link')).toEqual([]);
});

test('a step that is none is refused without a word of what was in it', async () => {
  const id = await starts();
  const secretish = 'refresh-token-in-a-bad-step-77aa';
  for (const body of [{ step: 'secret', value: secretish }, { step: 'need-code', publicKey: { kty: 'EC', crv: 'P-256', x: secretish, y: secretish } }, { step: 'done', ok: 'yes', message: secretish }, { step: 'link' }]) {
    const refused = await step(id, body);
    expect(refusal(refused), refused.text).toEqual([400, 'invalid_step']);
    expect(refused.text).not.toContain(secretish);
  }
  await step(id, { step: 'need-code', publicKey: runnerKey().publicJwk });
  expect(refusal(await give(id, fakeEncrypted(3000)))).toEqual([413, 'code_too_large']);
  expect(refusal(await give(id, { code: secretish }))).toEqual([400, 'invalid_code']);
  expect((await give(id)).status).toBe(202);
});

test('its person ends it, the runner does not begin it, or the workspace goes away, and the page hears why', async () => {
  const page = await world.shell('alice');
  const cancelled = await starts();
  const { status, body } = await cancel(cancelled);
  expect(status).toBe(202);
  expect(await waitFor(() => triggers(runner, 'connect-cancel')[0])).toEqual({ id: body.trigger, type: 'connect-cancel', connect: cancelled });
  expect(await end(page, cancelled)).toEqual({ connect: cancelled, widget: 'strava', step: 'done', ok: false, message: 'The connection was cancelled.', messageSaid: { code: 'connect.cancelled' } });
  expect((await cancel(cancelled)).body).toEqual({ ok: true });

  const refused = await starts();
  const begins = await waitFor(() => triggers(runner, 'connect-start').find((trigger) => trigger.connect === refused));
  await world.answer('alice', begins.id, false, 'Widget "strava" has no connect script.');
  expect(await end(page, refused)).toMatchObject({ ok: false, message: 'Widget "strava" has no connect script.' });

  const dropped = await starts();
  runner.close();
  expect(await end(page, dropped)).toMatchObject({ ok: false, message: expect.stringContaining('went offline') });
  expect((await now()).ended).toMatchObject({ connect: dropped });
});

test('one that takes too long is ended, also when the runner says nothing', async () => {
  await setUp({ connect: 100, 'connect-grace': 50 });
  const page = await world.shell('alice');
  const id = await starts();
  expect(await end(page, id)).toMatchObject({ ok: false, message: 'The connection took longer than 1 minute and was stopped.' });
  await waitFor(() => triggers(runner, 'connect-cancel').find((trigger) => trigger.connect === id));
});
