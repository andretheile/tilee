// Proposing a tile to the product's gallery: nothing leaves the server until the administrator sends it, and
// then the gallery gets one pull request with exactly the files that were shown. The next version replaces
// the one before; a proposal can be taken back while it waits, and declined with a sentence; and what was
// sent stays noted without the person when they have gone.

import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { DELETES_AT_ONCE, gone } from '../support/deletions.ts';
import { ForEveryone, galleryApp, TYPED, TYPED_WORDS } from '../support/gallery-account.ts';
import { STAND_IN_LOGIN } from '../support/github-stand-in.ts';
import { counts, Library, tally } from '../support/library.ts';
import { GALLERY_PROPOSAL_CONSENT_VERSION } from '../support/types.ts';
import { closeWorlds, createWorld, idFor } from '../support/world.ts';

const GALLERY = 'https://github.com/andretheile/tilee-gallery';
const TWO = { name: 'tap-tally-two' };

let here: ForEveryone;
beforeEach(async () => {
  here = await ForEveryone.start();
});
afterEach(() => here.close());

const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error.code];

describe('a person proposes, the administrator sends', () => {
  it('nothing until then; then exactly the files that were shown, in one pull request that names the person by their handle alone', async () => {
    const { host } = here;
    const [admin, person] = [await here.world.shell('ruth'), await here.world.shell('alice')];
    const entry = await here.offers();
    const proposal = await here.proposes(entry);
    expect(proposal).toMatchObject({ state: 'waiting', name: 'tap-tally', version: 1, link: null });
    for (const page of [admin, person]) await page.waitFor(({ event }) => event === 'library');
    expect((await here.own(entry)).proposal).toMatchObject({ id: proposal.id, state: 'waiting' });
    expect(await here.listed(proposal)).toMatchObject({ handle: 'alice', title: TYPED.en.title, state: 'waiting', entry: entry.id, consent: GALLERY_PROPOSAL_CONSENT_VERSION });
    const { files, preview, example, hash } = await here.opened(proposal);
    expect([files.map(({ path }) => path), example]).toEqual([['idea.json', 'index.html', 'widget.json', 'example.json'], { count: 3 }]);
    expect(await (await here.world.widget(preview!, { headers: { 'sec-fetch-dest': 'iframe' } })).text()).toContain('board.onData');
    expect(host.writes()).toEqual([]);

    expect(await here.sends(proposal)).toMatchObject({ state: 'sent', link: `${GALLERY}/pull/1`, replaces: null });
    const at = `/repos/${host.owner}/${host.repo}`;
    expect(host.writes().map((request) => `${request.method} ${request.path}`)).toEqual([`POST ${at}/git/trees`, `POST ${at}/git/commits`, `POST ${at}/git/refs`, `POST ${at}/pulls`]);
    const [pull] = host.pulls;
    expect([host.pulls.length, pull]).toEqual([1, expect.objectContaining({ head: `tile-tap-tally-v1-${hash.slice(0, 12)}`, base: 'main', title: 'tiles/tap-tally: version 1' })]);
    expect(host.files(pull!.head)).toEqual({ ...host.files('main'), ...Object.fromEntries(files.map((file) => [`tiles/tap-tally/${file.path}`, file.content])) });
    // The App is who made it, and nobody else is named in it but the handle, as text that addresses nobody.
    const commit = host.commits.get(host.refs.get(pull!.head)!)!;
    expect([commit.author, commit.parents]).toEqual([STAND_IN_LOGIN, [host.refs.get('main')]]);
    const { host: address } = new URL(here.world.origin);
    expect(pull!.body).toContain(`Proposed by \`alice\` on \`${address}\``);
    expect(commit.message).toContain(`Proposed by alice on ${address}.`);
    for (const text of [pull!.title, pull!.body, commit.message]) for (const word of ['@', 'Alice Example', ...TYPED_WORDS]) expect(text, word).not.toContain(word);

    for (const seen of [(await here.own(entry)).proposal, await here.listed(proposal)]) expect(seen).toMatchObject({ state: 'sent', link: `${GALLERY}/pull/1` });
    expect(here.world.logged('gallery.proposal-sent')).toHaveLength(1);
    expect(refusal(await here.trySend(proposal))).toEqual([409, 'not_waiting']);
  });

  it('with instructions for the assistant, which the pull request asks to be read', async () => {
    const playbook = '# Tally\n\nThe tile counts taps. Answer with the count.\n';
    await here.sends(await here.proposes(await here.offers('tally', tally({ 'playbook.md': playbook }))));
    await here.sends(await here.proposes(await here.offers('plain'), { name: 'plain-tally' }));
    const [first, second] = here.host.pulls;
    expect(here.host.files(first!.head)['tiles/tap-tally/playbook.md']).toBe(playbook);
    expect(first!.body).toContain(`- It brings instructions for the assistant: \`tiles/tap-tally/playbook.md\`, ${Buffer.byteLength(playbook)} bytes. The assistant of everyone who takes the tile follows them: read them as instructions.`);
    expect(second!.body).not.toContain('instructions for the assistant');
  });

  it('is judged once more when it is sent: what does not pass by then is refused, and the person sees why', async () => {
    const entry = await here.offers();
    const proposal = await here.proposes(entry);
    await here.world.settled();
    const asked = here.host.seen.length;
    // As if the gallery had taken such a page when it was proposed.
    here.world.db.prepare('UPDATE gallery_proposals SET files = replace(files, ?, ?)').run('<p id=', '<script src=https://scripts.example.net/x.js></script><p id=');
    expect(await here.sends(proposal)).toMatchObject({ state: 'refused', problems: [{ file: 'index.html' }] });
    expect(here.host.seen).toHaveLength(asked);
    expect((await here.own(entry)).proposal).toMatchObject({ state: 'refused', problems: [{ file: 'index.html' }] });
    // Proposed again, the refused one goes.
    const again = await here.proposes(entry);
    expect((await here.list()).proposals).toMatchObject([{ id: again.id, state: 'waiting' }]);
  });
});

describe('an idea that the gallery has already', () => {
  it('is replaced by a higher version alone, with nothing left of the one before', async () => {
    const { host } = here;
    const others = { 'README.md': '# Ideas\n', 'tiles/other/idea.json': '{ "version": 4 }\n' };
    const entry = await here.offers();
    const proposed = await here.proposes(entry);
    // It got there by another way while this one waits.
    host.seed({ ...others, 'tiles/tap-tally/idea.json': '{ "version": 1 }\n', 'tiles/tap-tally/old.css': 'old', 'tiles/tap-tally/parts/a.js': 'old' });
    const first = await here.trySend(proposed);
    expect([...refusal(first), first.body.failure, first.body.proposal.state]).toEqual([409, 'send_failed', expect.objectContaining({ code: 'version', detail: '1' }), 'waiting']);
    expect(host.writes()).toEqual([]);
    // The person is told which one the gallery has, and starts from the one after it.
    expect(await here.own(entry)).toMatchObject({ proposal: { state: 'waiting', galleryHas: 1 }, proposalCard: { name: 'tap-tally', nameFixed: false, version: 2 } });
    expect(refusal(await here.tryPropose(entry))).toEqual([409, 'version']);
    const second = await here.proposes(entry, { version: 2 });
    expect((await here.list()).proposals.map(({ id }) => id)).toEqual([second.id]);
    expect((await here.sends(second)).replaces).toBe(1);
    const { head, title, body } = host.pulls[0]!;
    expect(title).toBe('tiles/tap-tally: version 2');
    expect(body).toContain('version 2, replacing version 1');
    const files = host.files(head);
    expect(Object.keys(files)).toEqual(['README.md', 'tiles/other/idea.json', ...['example.json', 'idea.json', 'index.html', 'widget.json'].map((name) => `tiles/tap-tally/${name}`)]);
    expect(files).toMatchObject(others);

    // Another entry under the same name, once the gallery has version 2.
    host.mergePull(1);
    const another = await here.offers('another');
    const refused = await here.tryPropose(another);
    expect([...refusal(refused), refused.body.version]).toEqual([409, 'version', 3]);
    await here.proposes(another, { version: 3 });
    expect((await here.own(another)).proposalCard!.version).toBe(3);
  });

  it('keeps its name, and its card is there for the next version; one that is sent while the last is open replaces that', async () => {
    const { host } = here;
    const next = (count: number) => here.offers('tally', tally(counts(count)));
    const first = await next(1);
    expect((await here.own(first)).proposalCard).toBeNull();
    const one = await here.proposes(first);
    await here.sends(one);
    expect((await here.merges(one)).state).toBe('merged');

    const second = await next(2);
    expect((await here.own(second)).proposalCard).toEqual({ name: 'tap-tally', nameFixed: true, version: 2, credit: TYPED.credit, en: TYPED.en, de: TYPED.de });
    const renamed = await here.tryPropose(second, { ...TWO, version: 2 });
    expect([...refusal(renamed), renamed.body.card]).toEqual([409, 'name_fixed', expect.objectContaining({ name: 'tap-tally', version: 2 })]);
    expect(refusal(await here.tryPropose(second, { version: 3 }))).toEqual([409, 'version']);
    const two = await here.proposes(second, { version: 2 });
    await here.sends(two);

    const third = await next(3);
    expect((await here.own(third)).proposalCard!.version).toBe(2);
    const instead = await here.proposes(third, { version: 2 });
    expect((await here.own(third)).proposal).toMatchObject({ id: instead.id, state: 'waiting', entryVersion: 3 });
    expect((await here.listed(two)).state).toBe('sent');
    await here.sends(instead);
    expect(host.pulls.map(({ number, state }) => [number, state])).toEqual([[1, 'closed'], [2, 'closed'], [3, 'open']]);
    expect(host.refs.has(host.pulls[1]!.head)).toBe(false);
    expect((await here.listed(two))?.state ?? 'closed').toBe('closed');
    // The person hears of what the gallery took, and not of what they replaced themselves.
    const notices = async (kind: string) => (await here.notices('alice')).filter((notice) => notice.kind === kind);
    expect(await notices('proposal')).toMatchObject([{ key: `proposal:${one.id}:merged` }]);

    // The gallery takes version 2 while another version 2 waits, which is the person's problem.
    const fourth = await next(4);
    const late = await here.proposes(fourth, { version: 2 });
    host.mergePull(3);
    expect((await here.trySend(late)).body.failure).toMatchObject({ code: 'version', detail: '2' });
    expect(await notices('proposal-failed')).toMatchObject([{ group: 'problems', proposal: late.id, title: TYPED.en.title, has: 2, tile: null, dismissable: true }]);
    expect((await here.own(fourth)).proposalCard!.version).toBe(3);
  });
});

describe('who sees it and decides', () => {
  it('the person sees their own; the list is the administrators’ alone', async () => {
    const entry = await here.offers();
    const { id } = await here.proposes(entry);
    expect((await here.library.entry('alice', entry.id)).proposal).toMatchObject({ id, state: 'waiting' });
    expect((await here.library.entry('bob', entry.id)).proposal).toBeUndefined();
    expect((await here.library.entries('bob')).find((one) => one.id === entry.id)!.proposal).toBeUndefined();
    const list = '/api/admin/proposals';
    for (const [method, path] of [['GET', list], ['GET', `${list}/${id}`], ['POST', `${list}/${id}/send`], ['POST', `${list}/${id}/decline`], ['POST', `${list}/${id}/merge`]] as const) {
      expect([(await here.world.api(method, path, { as: 'alice' })).status, (await here.world.api(method, path)).status], `${method} ${path}`).toEqual([403, 401]);
    }
    const hash = 'a'.repeat(64);
    expect((await here.tryPropose(entry, {}, hash, { token: 'alice' })).status).toBe(403);
    expect([await here.takesBack(entry, { as: 'bob' }), await here.takesBack(entry, {}), await here.takesBack(entry, { token: 'alice' })].map(({ status }) => status)).toEqual([404, 401, 403]);
    expect((await here.world.api('GET', `${list}/gp_nothing-here`, { as: 'ruth' })).status).toBe(404);
    expect((await here.list()).account).toMatchObject({ repository: 'andretheile/tilee-gallery', url: GALLERY });
    expect((await here.world.api('GET', '/api/board', { as: 'ruth' })).body.galleryProposals).toBe(true);
    expect((await here.world.api('GET', '/api/signin/options')).body.galleryProposals).toBe(true);
  });

  it('one that waits can be taken back, one that was sent cannot', async () => {
    const entry = await here.offers();
    const first = await here.proposes(entry);
    expect((await here.takesBack(entry)).status).toBe(204);
    expect([(await here.own(entry)).proposal, (await here.list()).proposals]).toEqual([null, []]);
    expect(codeOf(await here.takesBack(entry))).toBe('no_proposal');
    expect((await here.trySend(first)).status).toBe(404);
    const second = await here.proposes(entry);
    await here.sends(second);
    expect(refusal(await here.takesBack(entry))).toEqual([409, 'not_waiting']);
    expect((await here.declines(second)).status).toBe(409);
  });

  it('one that is declined is, with a sentence or without, and may be proposed again', async () => {
    const entry = await here.offers();
    const proposal = await here.proposes(entry);
    const admins = async () => (await here.notices('ruth')).filter(({ group }) => group === 'admin');
    expect(await admins()).toMatchObject([{ key: `admin-proposal:${proposal.id}`, kind: 'admin-proposal', proposal: proposal.id, handle: 'alice', dismissable: false }]);
    expect((await here.notices('alice')).filter(({ group }) => group === 'admin')).toEqual([]);
    for (const reason of ['x'.repeat(301), 'two\nlines', 'turned \u202e around']) expect(refusal(await here.declines(proposal, reason)), reason).toEqual([400, 'invalid_reason']);
    const reason = 'It is like the reading list already.';
    expect((await here.declines(proposal, reason)).status).toBe(200);
    expect((await here.own(entry)).proposal).toMatchObject({ state: 'declined', reason });
    expect(await admins()).toEqual([]);
    expect((await here.notices('alice')).filter(({ kind }) => kind === 'proposal')).toMatchObject([{ key: `proposal:${proposal.id}:declined`, group: 'new', unread: true, dismissable: true, proposal: proposal.id, state: 'declined', reason }]);
    expect(codeOf(await here.declines(proposal))).toBe('not_waiting');
    expect((await here.declines(await here.proposes(entry))).body.proposal).toMatchObject({ state: 'declined', reason: null });
  });
});

describe('how many there may be', () => {
  it('one of an entry, which a new one replaces unless it is being sent', async () => {
    const entry = await here.offers();
    await here.proposes(entry);
    const proposal = await here.proposes(entry);
    expect((await here.list()).proposals.map(({ id }) => id)).toEqual([proposal.id]);
    let answer = () => {};
    const asked = new Promise<void>((resolve) => {
      here.host.hostile((method, path) => method === 'POST' && path.endsWith('/git/trees'), (_, response) => {
        answer = () => response.writeHead(500).end('{}');
        resolve();
      });
    });
    const sending = here.trySend(proposal);
    await asked;
    expect(refusal(await here.tryPropose(entry))).toEqual([409, 'proposal_sending']);
    answer();
    expect((await sending).body.proposal.state).toBe('waiting');
  });

  it('five that wait of an account, and two hundred on the server', async () => {
    const entries = [];
    for (let i = 0; i < 6; i++) entries.push(await here.offers(`tally${i}`));
    for (const [i, entry] of entries.slice(0, 5).entries()) await here.proposes(entry, { name: `tap-tally-${i}` });
    const last = entries[5]!;
    expect(refusal(await here.tryPropose(last))).toEqual([429, 'too_many_proposals']);
    expect((await here.takesBack(entries[0]!)).status).toBe(204);
    // Those of others.
    const waits = here.world.db.prepare("INSERT INTO gallery_proposals (id, user_id, handle, entry_id, entry_version, name, idea_version, title, files, hash, consent, made_by, made_at, state) VALUES (?, ?, 'bob', ?, 1, 'x', 1, 'x', '[]', ?, '2', ?, ?, 'waiting')");
    for (let i = 0; i < 196; i++) waits.run(`gp_filler${String(i).padStart(6, '0')}`, idFor('bob'), `le_filler${i}`, 'b'.repeat(64), idFor('bob'), new Date().toISOString());
    expect(refusal(await here.tryPropose(last))).toEqual([429, 'proposals_full']);
  });

  it('and only of what was shown, with the consent of today', async () => {
    const entry = await here.offers();
    expect(refusal(await here.tryPropose(entry, {}, 'c'.repeat(64)))).toEqual([409, 'changed']);
    expect(refusal(await here.tryPropose(entry, { consent: '5' }, 'c'.repeat(64)))).toEqual([409, 'consent_outdated']);
  });
});

describe('when the entry or the person goes', () => {
  it('the entry takes a proposal with it that waits, and leaves one that was sent', async () => {
    const [first, second] = [await here.offers(), await here.offers('tally2')];
    await here.proposes(first);
    const sent = await here.proposes(second, TWO);
    await here.sends(sent);
    for (const entry of [first, second]) await here.library.withdraw('alice', entry.id);
    expect((await here.list()).proposals).toMatchObject([{ id: sent.id, state: 'sent' }]);
  });

  it('while it is being sent, nothing is sent', async () => {
    const entry = await here.offers();
    const proposal = await here.proposes(entry);
    await here.world.settled();
    let answer = () => {};
    const asked = new Promise<void>((resolve) => {
      here.host.hostile((_, path) => path.endsWith('/git/ref/heads/main'), (_, response) => {
        answer = () => response.writeHead(500).end('{}');
        resolve();
      });
    });
    const sending = here.trySend(proposal);
    await asked;
    await here.library.withdraw('alice', entry.id);
    answer();
    expect((await sending).status).toBe(409);
    expect([(await here.list()).proposals, here.host.pulls]).toEqual([[], []]);
  });

  it('a deleted account leaves the note of what the gallery got, without its handle and its files', async () => {
    await here.close();
    here = await ForEveryone.start(DELETES_AT_ONCE);
    const { world } = here;
    await here.proposes(await here.offers());
    const sent = await here.proposes(await here.offers('tally2'), TWO);
    await here.sends(sent);
    expect((await world.adminReading('alice\n', 'delete-account', 'alice')).code).toBe(0);
    await gone(world, 'alice');
    const rows = world.db.prepare('SELECT * FROM gallery_proposals').all();
    expect(rows).toMatchObject([{ id: sent.id, user_id: null, handle: '', entry_id: null, made_by: '', files: '[]', state: 'sent', name: TWO.name, idea_version: 1, pull: 1 }]);
    expect(JSON.stringify(rows)).not.toContain('alice');
    expect(await here.listed(sent)).toMatchObject({ handle: '', entry: null, state: 'sent', link: `${GALLERY}/pull/1` });
  });
});

describe('the settings', () => {
  afterEach(closeWorlds);

  it('without an account at the host nothing is shared with everyone, and there is no route for it', async () => {
    const world = await createWorld({ env: { ADMINS: 'ruth' } });
    await world.addUsers('alice', 'ruth');
    const library = new Library(world);
    const { id } = await library.offer('alice');
    const at = `/api/library/${id}`;
    for (const [method, path, as] of [['POST', `${at}/contribution`, 'alice'], ['GET', `${at}/contribution`, 'alice'], ['POST', `${at}/proposal`, 'alice'], ['DELETE', `${at}/proposal`, 'alice'], ['GET', '/api/admin/proposals', 'ruth'], ['GET', '/api/admin/proposals/gp_abcdefghijkl', 'ruth'], ['POST', '/api/admin/proposals/gp_abcdefghijkl/send', 'ruth']] as const) {
      expect((await world.api(method, path, { as, ...(method === 'POST' ? { body: TYPED } : {}) })).status, `${method} ${path}`).toBe(404);
    }
    expect((await world.api('GET', '/api/board', { as: 'ruth' })).body.galleryProposals).toBeUndefined();
    expect((await library.entry('alice', id)).proposal).toBeUndefined();
    expect(await world.admin('galleries')).toContain("No App at the gallery's host (compose/gallery.yaml): people share a tile with everyone by a download.");
  });

  it('the administrator’s command names the repository, the App and what was proposed, never a key', async () => {
    await here.sends(await here.proposes(await here.offers()));
    await here.list();
    await here.world.settled();
    const report = (await here.world.admin('galleries')).split('\n');
    expect(report[0]).toContain(`Proposing tiles to andretheile/tilee-gallery through the gallery's GitHub App 4242 (GALLERY_APP_ID): it acts as ${STAND_IN_LOGIN}, as the host said `);
    expect(report[1]).toBe('  proposals: 1 sent');
    expect(report.join('\n')).not.toMatch(/ghs_|eyJ|PRIVATE KEY/);
  });

  it('the App’s key comes from a file alone, with its id; the host is GitHub, or a stand-in on this machine', async () => {
    const { host, pem, env: app } = await galleryApp();
    await host.close();
    const folder = path.dirname(app.GALLERY_APP_KEY_FILE!);
    const file = (name: string, text: string) => {
      fs.writeFileSync(path.join(folder, name), text);
      return path.join(folder, name);
    };
    const noKey = file('no-key.pem', 'hunter2-secret-words\n');
    const other = file('other.pem', generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
    const refused: [Record<string, string | undefined>, RegExp][] = [
      [{ GALLERY_APP_KEY: pem }, /GALLERY_APP_KEY is set/],
      [{ GALLERY_TOKEN: 'ghs_x' }, /GALLERY_TOKEN is set/],
      [{ GITHUB_TOKEN: 'ghs_x' }, /GITHUB_TOKEN is set/],
      [{ GALLERY_APP_ID: undefined, GALLERY_APP_KEY_FILE: undefined, GALLERY_PROPOSE_REPOSITORY: 'someone/ideas' }, /without the gallery App/],
      [{ GALLERY_APP_ID: undefined }, /GALLERY_APP_ID is not/],
      [{ GALLERY_APP_ID: '' }, /GALLERY_APP_ID is not/],
      [{ GALLERY_APP_KEY_FILE: undefined }, /GALLERY_APP_KEY_FILE is not/],
      [{ GALLERY_APP_ID: 'Iv1.abc' }, /must be the App's id, a number/],
      [{ GALLERY_APP_KEY_FILE: path.join(folder, 'missing.pem') }, /cannot be read/],
      [{ GALLERY_APP_KEY_FILE: noKey }, /holds no RSA private key/],
      [{ GALLERY_APP_KEY_FILE: other }, /holds no RSA private key/],
      [{ GALLERY_PROPOSE_REPOSITORY: 'a/b/c' }, /owner>\/<name>/],
      ...['https://example.org', 'http://192.0.2.1:80', 'http://127.0.0.1:5999/elsewhere', 'https://api.github.com.example.org'].map((GALLERY_API_URL): [Record<string, string>, RegExp] => [{ GALLERY_API_URL }, /GALLERY_API_URL must be/]),
    ];
    for (const [env, why] of refused) {
      const said = await createWorld({ env: { ...app, ...env } }).then(() => 'started', (error: Error) => error.message);
      expect(said, JSON.stringify(Object.keys(env))).toMatch(why);
      for (const secret of ['hunter2', pem.split('\n')[2]!]) expect(said).not.toContain(secret);
    }
    const world = await createWorld({ env: { ...app, GALLERY_API_URL: undefined, GALLERY_PROPOSE_REPOSITORY: 'someone/ideas.test' } });
    expect(await world.admin('galleries')).toContain('Proposing tiles to someone/ideas.test ');
  });
});
