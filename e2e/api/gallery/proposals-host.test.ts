// The gallery's host, as the server uses it for proposals: when it fails or answers what it should not, the
// proposal waits again with the reason, and the next send finds what the last one made already. The server
// merges there, reads there at most once a minute how a pull request stands, and never says its key or a
// token of the host to anybody.

import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { setTimeout as later } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { ForEveryone } from '../support/gallery-account.ts';
import { STAND_IN_APP_ID, type GitHubStandIn } from '../support/github-stand-in.ts';
import type { AdminProposal, ProposalView } from '../support/types.ts';

const TWO = { name: 'tap-tally-two' };
const MINUTE = 60_000;

let here: ForEveryone;
let host: GitHubStandIn;
beforeEach(async () => {
  here = await ForEveryone.start({ waits: { 'gallery-host': 400, patience: 400 }, most: { 'gallery-host-answer-bytes': 64 * 1024 } });
  ({ host } = here);
});
afterEach(() => here.close());

/** Alice proposed a tile of hers. */
const proposed = async (tile = 'tally', typed = {}): Promise<ProposalView> => here.proposes(await here.offers(tile), typed);
/** The administrator sent it, too. */
async function sent(tile?: string, typed?: object): Promise<AdminProposal> {
  return here.sends(await proposed(tile, typed));
}
const written = (end: string) => host.writes().filter((request) => request.path.endsWith(end));
const says = (status: number, body: unknown = {}, headers = {}) => (_: unknown, response: ServerResponse) => void response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body));
const never = () => {};

describe('a send that fails', () => {
  const main = (_: string, path: string) => path.endsWith('/git/ref/heads/main');
  it.each<[string, (host: GitHubStandIn) => void, string, (number | null)?]>([
    ['the key is of another App', (host) => (host.appId = '9999'), 'token', 401],
    ['the App may not write', (host) => (host.permissions = { contents: 'read', pull_requests: 'read', metadata: 'read' }), 'token', 403],
    ['the repository is not there', (host) => (host.repositoryThere = false), 'repository', 404],
    ['the App is not installed', (host) => (host.installed = false), 'repository', 404],
    ['the host sends it elsewhere', (host) => host.hostile((_, path) => path.endsWith('/installation'), says(302, {}, { location: `${host.url}/elsewhere` })), 'redirect', 302],
    ['the host does not answer', (host) => host.hostile((method, path) => method === 'POST' && path.endsWith('/git/commits'), never), 'timeout'],
    ['the answer is too large', (host) => host.hostile(main, says(200, { object: { sha: 'a'.repeat(40) }, more: 'x'.repeat(1200 * 1024) })), 'too_large', 200],
    ['the answer is a page', (host) => host.hostile(main, says(200, '<html>')), 'invalid'],
  ])('waits again, as %s, and goes through the next time', async (_, fails, code, status) => {
    const proposal = await proposed();
    // The server has no token yet, whatever it asked the host by itself.
    await here.world.settled();
    host.revokeTokens();
    fails(host);
    const failed = await here.trySend(proposal);
    expect([failed.status, codeOf(failed), failed.body.failure.code, failed.body.proposal.state]).toEqual([409, 'send_failed', code, 'waiting']);
    if (status !== undefined) expect(failed.body.failure.status).toBe(status);
    expect(host.pulls).toEqual([]);
    expect(host.seen.map((request) => request.path)).not.toContain('/elsewhere');
    // What is wrong with the account itself, the administrators are told apart from this proposal.
    const account = code === 'token' || code === 'repository';
    expect((await here.list()).account.failure).toEqual(account ? expect.objectContaining({ code, status }) : null);
    const told = async (as: string) => (await here.notices(as)).filter(({ kind }) => kind === 'admin-gallery-account');
    expect(await told('ruth')).toEqual(account ? [expect.objectContaining({ key: `admin-gallery-account:${code}`, group: 'admin', failure: expect.objectContaining({ code, status }) })] : []);
    expect(await told('bob')).toEqual([]);

    Object.assign(host, { appId: STAND_IN_APP_ID, permissions: { contents: 'write', pull_requests: 'write', metadata: 'read' }, repositoryThere: true, installed: true });
    host.clearHostile();
    expect((await here.sends(proposal)).state).toBe('sent');
    expect([host.pulls.length, written('/git/refs').length]).toEqual([1, 1]);
  });

  it('uses no branch of that name which is not its own', async () => {
    const proposal = await proposed();
    const branch = `tile-tap-tally-v1-${(await here.listed(proposal)).hash.slice(0, 12)}`;
    const head = host.refs.get('main')!;
    host.refs.set(branch, head);
    expect((await here.trySend(proposal)).body.failure).toMatchObject({ code: 'branch', detail: branch });
    expect([host.pulls, host.refs.get(branch)]).toEqual([[], head]);
  });

  it('goes on the next time where it stopped, with the commit that it made', async () => {
    const proposal = await proposed();
    host.hostile((method, path) => method === 'POST' && path.endsWith('/pulls'), never);
    expect((await here.trySend(proposal)).body.failure.code).toBe('timeout');
    const head = host.refs.get([...host.refs.keys()].find((name) => name !== 'main')!);
    await here.sends(proposal);
    expect([host.pulls.length, host.refs.get(host.pulls[0]!.head), written('/git/commits').length]).toEqual([1, head, 1]);
  });

  it('finds the pull request whose answer was lost, and makes no second', async () => {
    const proposal = await proposed();
    host.hostile((method, path) => method === 'POST' && path.endsWith('/pulls'), (_, response) => {
      const head = [...host.refs.keys()].find((name) => name !== 'main')!;
      host.pulls.push({ number: 1, head, base: 'main', title: 't', body: 'b', state: 'open', merged: false });
      response.destroy();
    });
    expect((await here.trySend(proposal)).body.failure.code).toBe('network');
    expect((await here.sends(proposal)).link).toMatch(/\/pull\/1$/);
    expect(host.pulls).toHaveLength(1);
  });

  it('is not made twice by two who send at once', async () => {
    const proposal = await proposed();
    const both = await Promise.all([here.trySend(proposal), here.trySend(proposal)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(codeOf(both.find(({ status }) => status === 409)!)).toBe('sending');
    expect([written('/git/refs').length, written('/git/commits').length, host.pulls.length]).toEqual([1, 1, 1]);
  });

  it('that takes longer than three minutes in all stops, and nothing more is written', async () => {
    await here.close();
    here = await ForEveryone.start({ waits: { 'gallery-send': 500 } });
    ({ host } = here);
    const proposal = await proposed();
    host.hostile(main, (_, response) => void Promise.all([here.passes(3 * MINUTE + 1000), later(1000)]).then(() => says(200, { object: { sha: host.refs.get('main') } })(_, response)));
    expect((await here.trySend(proposal)).body).toMatchObject({ failure: { code: 'send_time' }, proposal: { state: 'waiting' } });
    expect(host.writes()).toEqual([]);
  });
});

describe('merging', () => {
  it('is done at the host, and the branch goes; when the host will not, its sentence is there', async () => {
    const entry = await here.offers();
    const proposal = await here.proposes(entry);
    expect(codeOf(await here.tryMerge(proposal))).toBe('not_sent');
    await here.sends(proposal);
    host.mergeRefusal = { status: 405, message: 'Pull Request is not mergeable' };
    const refused = await here.tryMerge(proposal);
    expect([refused.status, codeOf(refused), refused.body.proposal.state]).toEqual([409, 'merge_failed', 'sent']);
    expect(refused.body.failure).toMatchObject({ code: 'merge', status: 405, detail: 'Pull Request is not mergeable' });
    host.mergeRefusal = null;
    expect((await here.merges(proposal)).state).toBe('merged');
    expect(host.files()).toHaveProperty(['tiles/tap-tally/idea.json']);
    expect([...host.refs.keys()]).toEqual(['main']);
    for (const seen of [(await here.own(entry)).proposal, await here.listed(proposal)]) expect(seen).toMatchObject({ state: 'merged', link: expect.stringMatching(/\/pull\/1$/) });
    expect(here.world.logged('gallery.branch-removed')).toEqual([expect.stringContaining(proposal.id)]);
  });

  it('stands whatever becomes of the branch: gone already, kept by the host, or not the one that was made for it', async () => {
    const removing = (method: string, path: string) => method === 'DELETE' && path.includes('/git/refs/heads/');
    const [gone, kept, other] = [await sent('one', { name: 'one' }), await sent('two', { name: 'two' }), await sent('three', { name: 'three' })];
    host.hostile(removing, says(422, { message: 'Reference does not exist' }));
    host.hostile(removing, says(403, { message: 'Protected branch: a secret-ish text' }));
    here.world.db.prepare("UPDATE gallery_proposals SET branch = 'main' WHERE id = ?").run(other.id);
    for (const proposal of [gone, kept, other]) expect((await here.merges(proposal)).state).toBe('merged');
    expect(host.writes().filter(({ method }) => method === 'DELETE')).toHaveLength(2);
    expect(host.refs.has('main')).toBe(true);
    expect(here.world.logged('gallery.branch-gone')).toEqual([expect.stringContaining(gone.id)]);
    expect(here.world.logged('gallery.branch-not-removed')).toEqual([expect.stringMatching(new RegExp(`${kept.id}.*403`)), expect.stringContaining(other.id)]);
    expect(here.world.log.join('\n')).not.toContain('secret-ish');
  });
});

describe('how it stands at the gallery', () => {
  /**
   * Somebody looks at the list, and what the server asks the host for that has come. It asks nothing while it
   * still asks for a look before, so that one is over first.
   */
  const looks = async () => {
    await here.world.settled();
    await here.list();
    await here.world.settled();
  };

  it('is asked at most once a minute, by nobody but who looks', async () => {
    const entry = await here.offers();
    const proposal = await here.proposes(entry);
    await here.sends(proposal);
    const asked = () => host.seen.filter(({ method, path }) => method === 'GET' && path.endsWith('/pulls/1')).length;
    host.closePull(1);
    await looks();
    expect(asked()).toBe(0);
    await here.passes(MINUTE + 1000);
    await looks();
    await here.own(entry);
    await looks();
    expect(asked()).toBe(1);
    for (const seen of [(await here.own(entry)).proposal, await here.listed(proposal)]) expect(seen!.state).toBe('closed');
    // Closed without being taken, its branch is left to the gallery.
    expect(host.refs.has(host.pulls[0]!.head)).toBe(true);
  });

  it('stays as it was while the host does not say, with since when; found merged, its branch goes', async () => {
    const proposal = await sent();
    host.hostile((_, path) => path.endsWith('/pulls/1'), says(502));
    await here.passes(MINUTE + 1000);
    await looks();
    expect(await here.listed(proposal)).toMatchObject({ state: 'sent', checkFailedAt: expect.stringMatching(/Z$/) });
    host.mergePull(1);
    await here.passes(MINUTE + 1000);
    await looks();
    expect(await here.listed(proposal)).toMatchObject({ state: 'merged', checkFailedAt: null });
    expect([...host.refs.keys()]).toEqual(['main']);
  });
});

describe('the key and the tokens', () => {
  it('are asked for the one repository and what a proposal needs, renewed before they end or when the host refuses them', async () => {
    const [first, second] = [await sent(), await proposed('two', TWO)];
    expect(host.tokenRequests().map(({ body }) => body)).toEqual([{ repositories: ['tilee-gallery'], permissions: { contents: 'write', pull_requests: 'write' } }]);
    // One is good for an hour, and used until a few minutes before.
    await here.passes(50 * MINUTE);
    await here.sends(second);
    expect(host.tokenRequests()).toHaveLength(1);
    await here.passes(6 * MINUTE);
    const third = await sent('three', { name: 'three' });
    expect(host.tokenRequests()).toHaveLength(2);
    expect(host.jwts.every(({ valid }) => valid)).toBe(true);
    // Refused, a new one is asked for, once.
    host.revokeTokens();
    expect((await here.merges(first)).state).toBe('merged');
    expect(host.tokenRequests()).toHaveLength(3);
    host.revokeTokens();
    host.tokenLifeMs = 0;
    expect((await here.tryMerge(third)).body.failure).toMatchObject({ code: 'token', status: 401 });
  });

  it('are in no answer, event, line of the log and file, not even when the host sends them back', async () => {
    const pages = [await here.world.shell('ruth'), await here.world.shell('alice')];
    const entry = await here.offers();
    const proposal = await here.proposes(entry);
    host.hostile((method, path) => method === 'POST' && path.endsWith('/git/trees'), (request, response) => {
      const token = (request as { headers: Record<string, string> }).headers.authorization!.slice('Bearer '.length);
      const jwt = host.seen.findLast((seen) => seen.path === '/app')!.headers.authorization!.slice('Bearer '.length);
      says(422, { message: `Refused ${token} ${jwt} ${here.pem} ghp_${'z'.repeat(36)}` })(request, response);
    });
    const failed = await here.trySend(proposal);
    expect(failed.body.failure).toMatchObject({ code: 'status', status: 422, detail: expect.stringMatching(/^Refused \[token\] \[token\] \[key\] +\[token\]$/) });
    const said: unknown[] = [failed.text, await here.list(), await here.sends(proposal)];
    host.revokeTokens();
    said.push(await here.merges(proposal), await here.opened(proposal), await here.own(entry), await here.world.admin('galleries'));
    await here.world.settled();

    const bearers = host.seen.map(({ headers }) => headers.authorization!.slice('Bearer '.length));
    const secrets = new Set([...here.pem.split('\n').slice(2, -3), ...bearers, ...host.issued.keys()]);
    expect([host.issued.size, secrets.size > 10]).toEqual([2, true]);
    const files = fs.readdirSync(here.world.dataDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    const places: [string, string][] = [
      ['an answer', JSON.stringify(said)],
      ['an event', JSON.stringify(pages.map(({ events }) => events))],
      ['the log', here.world.log.join('\n')],
      ...files.map(({ parentPath, name }): [string, string] => [name, fs.readFileSync(path.join(parentPath, name), 'latin1')]),
    ];
    for (const [where, text] of places) for (const secret of secrets) expect(text.includes(secret), where).toBe(false);
  });
});
