// A request whose body comes slowly: what its sender may do is looked at when the body is there, and a body
// that does not come is not waited for.

import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { boardFiles, publish } from '../support/board.ts';
import { ENCODED } from '../support/pictures.ts';
import { Sharing } from '../support/shares.ts';
import { heldBody } from '../support/wire.ts';
import { closeWorlds, createWorld, type RequestInit, type World } from '../support/world.ts';

let world: World;
let sharing: Sharing;
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice', 'bob');
  await publish(world, 'alice');
});
afterEach(closeWorlds);

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const JSON_BODY = { 'content-type': 'application/json' };
const written = async (tile: string, as = 'alice') => (await world.api('GET', `/api/data/${tile}`, { as })).body.data;

describe('who writes a tile may do so when the body has come, not only when it began', () => {
  /** A write that is on its way while `meanwhile` happens: its status and why it was refused. */
  async function during(meanwhile: () => Promise<unknown>, method: string, path: string, init: RequestInit): Promise<[number, string]> {
    const { body, end } = heldBody(JSON.stringify({ text: 'written after my right had ended' }));
    const answer = world.api(method, path, { ...init, headers: JSON_BODY, raw: body });
    // By then the server has its head and the beginning of its body.
    await later(200);
    await meanwhile();
    end();
    const { status, body: said } = await answer;
    return [status, said.error.code];
  }

  it('somebody whom the owner now lets only look', async () => {
    await sharing.give('alice', 'bob', 'edit', 'notes');
    expect((await sharing.write('bob', 'alice/notes', { text: 'mine' })).status).toBe(200);
    expect(await during(() => sharing.give('alice', 'bob', 'view', 'notes'), 'PUT', '/api/shared/alice/notes/data', { as: 'bob' })).toEqual([403, 'read_only']);
    expect(await written('notes')).toEqual({ text: 'mine' });
  });

  it('a service whose address was taken back', async () => {
    const address = (await world.api('POST', '/api/widgets/notes/push-address', { as: 'alice' })).body.url as string;
    const takenBack = () => world.api('DELETE', '/api/widgets/notes/push-address', { as: 'alice' });
    expect(await during(takenBack, 'POST', new URL(address).pathname, { noOrigin: true })).toEqual([404, 'not_found']);
    expect(await written('notes')).toBeNull();
  });

  it('an agent whose run is over', async () => {
    const agents = await Agents.of(world, 'alice');
    const run = await agents.chat('alice');
    expect(await during(() => agents.end('alice', run), 'PUT', '/api/data/todo', { token: run.token })).toEqual([401, 'invalid_token']);
    expect(await written('todo')).toBeNull();
  });

  it('a manager who was taken off the page account: they are still signed in, as themselves', async () => {
    await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } });
    await world.api('PUT', '/api/page-accounts/club/managers/bob', { as: 'alice' });
    await publish(world, 'club', boardFiles());
    expect((await world.api('POST', '/api/session/act-as', { as: 'bob', body: { handle: 'club' } })).status).toBe(200);
    const takenOff = () => world.api('DELETE', '/api/page-accounts/club/managers/bob', { as: 'alice' });
    expect(await during(takenOff, 'PUT', '/api/data/notes', { as: 'bob' })).toEqual([403, 'not_acting']);
    expect((await world.api('GET', '/api/data/notes', { token: 'club' })).body.data).toBeNull();
    expect((await world.api('GET', '/api/me', { as: 'bob' })).body.user.handle).toBe('bob');
  });
});

/** The hub in TypeScript had a word of its own for a body that no handler waited for any more. */
const TOO_LATE = expect.stringMatching(/^(too_slow|request_timeout)$/);

it('a body has its time to come, a picture a longer one, and a stream is no body', async () => {
  await world.close();
  world = await createWorld({ waits: { body: 600, upload: 3000 } });
  await world.addUsers('alice');
  await publish(world, 'alice');
  const page = await world.shell('alice');
  const stuck = await world.api('PUT', '/api/data/notes', { token: 'alice', headers: JSON_BODY, raw: heldBody(JSON.stringify({ text: 'never whole' })).body });
  expect([stuck.status, stuck.body.error.code]).toEqual([408, TOO_LATE]);
  const picture = (raw: ReadableStream<Uint8Array>) => world.api('PUT', '/api/assets/background', { as: 'alice', headers: { 'content-type': 'image/png' }, raw });
  // One in seven pieces, which take longer together than other bodies may, and one that stops after the first.
  const size = ENCODED.png.length / 7;
  const steady = picture(Readable.toWeb(Readable.from((async function* () {
    for (let i = 0; i < 7; i++) {
      yield new Uint8Array(ENCODED.png.subarray(i * size, (i + 1) * size));
      await later(200);
    }
  })())) as ReadableStream<Uint8Array>);
  const stopped = picture(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(ENCODED.png.subarray(0, 20))) }));
  expect((await steady).status).toBe(200);
  const { status, body } = await stopped;
  expect([status, body.error.code]).toEqual([408, TOO_LATE]);
  // The page has been open for longer than any of them.
  await world.api('PUT', '/api/data/notes', { token: 'alice', body: { text: 'whole' } });
  expect(page.events.filter(({ event }) => event === 'data')).toHaveLength(1);
});
