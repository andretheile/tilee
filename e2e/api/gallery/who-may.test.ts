// The library: who may do what in it. Nobody without a session sees anything of it; a workspace uploads the
// copies it prepared and no more; a builder's run reads, searches, checks and offers cards; and what is
// offered, taken and withdrawn is a person's, for themselves or for the page account that they act for.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents, type AgentRun } from '../support/agents.ts';
import { asRun, Library, tally } from '../support/library.ts';
import { idFor } from '../support/numbers.ts';
import { LIBRARY_CONSENT_VERSION } from '../support/types.ts';
import { createWorld, type RequestInit, type World } from '../support/world.ts';

const HASH = 'a'.repeat(64);
/** Every way into the library and the gallery, with a body that would pass its checks. */
const WAYS: [method: string, path: string, body?: unknown][] = [
  ['GET', '/api/library'],
  ['GET', '/api/library?q=weather'],
  ['GET', '/api/library/st_todo'],
  ['GET', '/api/library/prepared/tally'],
  ['GET', '/api/library/standing/tally'],
  ['GET', '/api/library/updates/tally'],
  ['POST', '/api/library', { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: HASH }],
  ['DELETE', '/api/library/le_aaaaaaaaaaaa'],
  ['POST', '/api/library/st_todo/take', { as: null, version: 1 }],
  ['POST', '/api/library/updates/tally', { hash: HASH, base: HASH }],
  ['POST', '/api/library/updates/tally/merge', { hash: HASH, base: HASH }],
  ['POST', '/api/library/check', { widget: 'tally', files: [] }],
  ['GET', '/api/gallery/ideas'],
  ['GET', '/api/workspace/offers'],
  ['PUT', '/api/workspace/offers/tally', { commit: 'abc1234', files: [], hash: HASH }],
  ['DELETE', '/api/workspace/offers/tally'],
  ['POST', '/api/workspace/runs/run_x/offers', { offers: [{ entry: 'st_todo', sentence: 'Fits.' }] }],
];

let world: World;
let library: Library;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
  library = new Library(world);
});
afterEach(() => world.close());

/** Every one of these ways is refused so. */
async function refuses(ways: typeof WAYS, init: RequestInit, status: number, code: string | ((path: string) => string)): Promise<void> {
  for (const [method, path, body] of ways) {
    const answer = await world.api(method, path, { ...init, body });
    expect([answer.status, answer.body.error.code], `${method} ${path}`).toEqual([status, typeof code === 'string' ? code : code(path)]);
    expect(answer.text, `${method} ${path}`).not.toMatch(/st_todo|Tally|starter/);
  }
}

describe('of the library and the gallery', () => {
  it('nobody without a session sees anything, nor with one that has ended', async () => {
    const code = (path: string) => (path.startsWith('/api/workspace/') ? 'token_required' : 'not_signed_in');
    await refuses(WAYS, {}, 401, code);
    expect((await world.api('GET', '/api/library', { as: 'alice' })).status).toBe(200);
    expect((await world.api('DELETE', '/api/session', { as: 'alice' })).status).toBe(200);
    await refuses(WAYS, { as: 'alice' }, 401, code);
  });

  it('a workspace uploads and lists the copies that it prepared, and no more', async () => {
    const copies = ([, path]: (typeof WAYS)[number]) => path.startsWith('/api/workspace/offers');
    for (const [method, path, body] of WAYS.filter(copies)) expect((await world.api(method, path, { token: 'alice', body })).status, `${method} ${path}`).toBe(200);
    await refuses(WAYS.filter((way) => !copies(way)), { token: 'alice' }, 403, 'token_not_allowed');
  });

  it('a run of the assistant and of a routine has nothing', async () => {
    const agents = await Agents.of(world, 'alice');
    for (const begin of [() => agents.routine('alice'), () => agents.chat('alice')]) {
      const run: AgentRun = await begin();
      await refuses(WAYS, { token: run.token }, 403, 'token_not_allowed');
      await agents.end('alice', run);
    }
  });

  it('a run of the builder reads, searches, checks and offers cards, and never offers, takes, updates or withdraws', async () => {
    const run = await (await Agents.of(world, 'alice')).chat('alice', 'builder');
    const asks = asRun(world, run);
    const allowed = ['GET /api/library', 'GET /api/library?q=weather', 'GET /api/library/st_todo', 'POST /api/library/check'];
    for (const way of allowed.slice(0, 3)) expect((await asks('GET', way.split(' ')[1]!)).status, way).toBe(200);
    const entry = await asks('GET', '/api/library/st_weather');
    expect(entry.body.files.map(({ path }: { path: string }) => path)).toEqual(['index.html', 'widget.json', 'refresh.mjs']);
    // The preview's address is for somebody who looks.
    expect(entry.body).not.toHaveProperty('preview');
    expect((await asks('POST', '/api/library/check', { body: { widget: 'tally', files: tally() } })).body).toEqual({ problems: [], warnings: [], project: null, offered: null });
    expect((await asks('POST', `/api/workspace/runs/${run.run}/offers`, { body: { offers: [{ entry: 'st_weather', sentence: 'It shows the weather.' }] } })).status).toBe(200);
    // The cards of another run are not its own.
    await refuses(WAYS.filter(([method, path]) => !allowed.includes(`${method} ${path}`) && !path.startsWith('/api/workspace/runs/')), { token: run.token }, 403, 'token_not_allowed');
  });

  it('a person who acts for a page account offers and withdraws under its name, and the consent is recorded as theirs', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'clubhouse', name: 'The Clubhouse' } })).status).toBe(201);
    expect((await world.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'clubhouse' } })).status).toBe(200);
    const made = await library.offer('clubhouse', 'tally', tally(), 'alice');
    expect(made).toMatchObject({ by: { name: 'The Clubhouse' }, mine: true });
    expect(world.db.prepare('SELECT offered_by, consent FROM library_versions').all()).toEqual([{ offered_by: idFor('alice'), consent: LIBRARY_CONSENT_VERSION }]);
    await library.withdraw('alice', made.id);
  });
});
