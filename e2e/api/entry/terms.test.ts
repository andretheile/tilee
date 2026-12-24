// The operator's terms of use: the text anybody may read, every way of making an account refused without
// its acceptance and taken with it, a text that came later or changed, and the administrators' list.
// An acceptance is the hash that GET /api/terms gives with the text, so that nobody accepts another one
// than they were shown. The page's side is e2e/tests/terms.spec.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { sha256 } from '../support/hash.ts';
import { createLocalWorld } from '../support/local-world.ts';
import { createMailWorld, type MailWorld } from '../support/mail-world.ts';
import { accept, hasAccount, invite, proven, signUp } from '../support/sign-up.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

// Markup, a line end of Windows and a letter outside ASCII: the hash is of the bytes as they are.
const TERMS = '# Terms of use\r\n\r\nEach person answers for what they do here. Größe zählt nicht.\n\n<script>alert(1)</script> **not bold**\n';
const CHANGED = '# Terms of use\n\nChanged: each person answers for what they and their agent do here.\n';
const [ACCEPT, ACCEPT_CHANGED] = [sha256(TERMS), sha256(CHANGED)];
const LARGEST = 256 * 1024;

async function fileOf(text: string): Promise<string> {
  const file = path.join(await tempDir('terms-'), 'terms.md');
  fs.writeFileSync(file, text);
  return file;
}
const withTerms = async (env: Record<string, string> = {}): Promise<World> => createWorld({ env: { TERMS_FILE: await fileOf(TERMS), ...env } });
const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
/** What is kept of an account's acceptance. */
const kept = (world: World, handle: string) => world.db.prepare('SELECT terms_hash AS hash, terms_accepted_at AS at FROM users WHERE handle = ?').get(handle);
const ACCEPTED = { hash: ACCEPT, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/) };
const NOTHING = { hash: null, at: null };
/** What the page of a person tells them of the terms. */
const told = async (world: World, handle: string) => (await world.api('GET', '/api/me', { as: handle })).body.terms;
const agree = (world: World, handle: string, terms: unknown = ACCEPT) => world.api('POST', '/api/me/terms', { as: handle, body: { terms } });

describe('TERMS_FILE', () => {
  it('a file that the server cannot read, or that is too large, stops the start with the reason', async () => {
    const start = (file: string) => createWorld({ env: { TERMS_FILE: file } });
    await expect(start('/nonexistent/terms.md')).rejects.toThrow(/TERMS_FILE.*\/nonexistent\/terms\.md.*ENOENT/);
    const folder = await tempDir('terms-');
    await expect(start(folder)).rejects.toThrow(/TERMS_FILE.*not a file/);
    await expect(start(await fileOf('a'.repeat(LARGEST + 1)))).rejects.toThrow(/TERMS_FILE.*256 KB/);
    const world = await start(` ${await fileOf('a'.repeat(LARGEST))} `);
    expect((await world.api('GET', '/api/terms')).body.text).toHaveLength(LARGEST);
    // A server without accounts has no operator: not even a wrong one is looked at.
    await createLocalWorld({ env: { TERMS_FILE: '/nonexistent/terms.md' } });
  });

  it('its text is for everybody, as it was written, and the page is told that there is one', async () => {
    const world = await withTerms();
    await world.addUser('anna');
    for (const who of [{}, { as: 'anna' }]) expect((await world.api('GET', '/api/terms', who)).body).toEqual({ text: TERMS, hash: ACCEPT });
    expect((await world.api('GET', '/api/signin/options')).body).toMatchObject({ terms: true, imprint: false, privacy: false });
    // A token of a workspace is refused, as on every path that needs no sign-in.
    expect(refusal(await world.api('GET', '/api/terms', { token: 'anna' }))[1]).toBe('token_not_allowed');
  });

  it('without one nothing speaks of terms, not even a key', async () => {
    const world = await createWorld({ env: { TERMS_FILE: '  ', ADMINS: 'anna' } });
    await world.addUser('anna');
    expect(refusal(await world.api('GET', '/api/terms'))).toEqual([404, 'no_terms']);
    expect(refusal(await world.api('POST', '/api/me/terms', { as: 'anna' }))).toEqual([404, 'no_terms']);
    for (const path of ['/api/signin/options', '/api/me', '/api/admin/accounts']) expect((await world.api('GET', path, { as: 'anna' })).body, path).not.toHaveProperty('terms');
  });

  it('the addresses of the text are no handles, also where there is none', async () => {
    for (const world of [await withTerms(), await createWorld()]) {
      const code = await invite(world);
      for (const handle of ['terms', 'nutzungsbedingungen']) {
        expect(refusal(await accept(world, code, { handle, terms: ACCEPT })), handle).toEqual([400, 'reserved_handle']);
        expect((await world.tryAdmin('invite', '--handle', handle, '--take-listed')).code).not.toBe(0);
      }
    }
  });
});

describe('an invitation on a server without mail', () => {
  it('needs the acceptance, stays open without it, and makes the account with it', async () => {
    const world = await withTerms();
    const code = await invite(world);
    // Only the hash is an acceptance, exactly as it was given.
    for (const terms of [undefined, false, true, 'true', 1, null, {}, ACCEPT.toUpperCase(), ACCEPT.slice(1), `${ACCEPT} `]) {
      expect(refusal(await accept(world, code, { terms })), JSON.stringify(terms)).toEqual([400, 'terms_required']);
    }
    // The text changed while the page was open.
    expect(refusal(await accept(world, code, { terms: ACCEPT_CHANGED }))).toEqual([409, 'terms_changed']);
    expect(hasAccount(world, 'anna')).toBe(false);
    expect((await accept(world, code, { terms: ACCEPT })).status).toBe(201);
    expect(kept(world, 'anna')).toEqual(ACCEPTED);
    await world.session('anna');
    expect(await told(world, 'anna')).toBeUndefined();
  });

  it('it is asked for after what is wrong in the body, and before what depends on the server', async () => {
    const world = await withTerms({ MAX_WORKSPACES: '1' });
    const code = await invite(world);
    expect(refusal(await accept(world, 'x'.repeat(43)))).toEqual([404, 'invalid_invite']);
    for (const [body, why] of [[{ handle: 'A!' }, 'invalid_handle'], [{ handle: 'terms' }, 'reserved_handle'], [{ language: 'fr' }, 'invalid_language'], [{ name: '' }, 'invalid_body']] as const) {
      expect(refusal(await accept(world, code, body))).toEqual([400, why]);
    }
    // Somebody took the only place.
    await world.addUser('bob');
    await world.tokenFor('bob');
    expect(refusal(await accept(world, code))[1]).toBe('terms_required');
    expect(refusal(await accept(world, code, { terms: ACCEPT_CHANGED }))[1]).toBe('terms_changed');
    expect(refusal(await accept(world, code, { terms: ACCEPT }))[1]).toBe('no_places_left');
  });

  it('without terms nobody looks at the field, and nothing is kept', async () => {
    const world = await createWorld();
    const made = await accept(world, await invite(world), { terms: 'yes' });
    expect([made.status, made.body.terms]).toEqual([201, undefined]);
    expect(kept(world, 'anna')).toEqual(NOTHING);
  });
});

for (const way of ['an invitation', 'an open server'] as const) {
  describe(`${way}, with mail`, () => {
    const start = (env: Record<string, string> = {}): Promise<MailWorld> => createMailWorld({ env: { ...(way === 'an open server' ? { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } : {}), ...env } });
    const arrives = async (world: MailWorld, address: string, language?: string) => proven(world, address, { language, code: way === 'an invitation' ? await invite(world) : undefined });

    it('needs the acceptance in either language; the proven address waits for it', async () => {
      const world = await start({ TERMS_FILE: await fileOf(TERMS) });
      for (const [handle, language] of [['anna', 'en'], ['berta', 'de']] as const) {
        const browser = await arrives(world, `${handle}@example.org`, language);
        for (const terms of [undefined, false, true, 'on']) expect(refusal(await signUp(browser, { handle, language, terms }))).toEqual([400, 'terms_required']);
        expect(refusal(await signUp(browser, { handle, language, terms: ACCEPT_CHANGED }))).toEqual([409, 'terms_changed']);
        expect(hasAccount(world, handle)).toBe(false);
        const made = await signUp(browser, { handle, language, terms: ACCEPT });
        expect([made.status, (made.body as { terms?: string }).terms]).toEqual([201, undefined]);
        expect(kept(world, handle)).toEqual(ACCEPTED);
      }
      // What somebody accepted is in no log.
      expect(world.log.filter((line) => line.includes(ACCEPT) || line.includes('terms_'))).toEqual([]);
    });

    it('it is asked for after what is wrong in the body, and before what depends on the server', async () => {
      const world = await start({ TERMS_FILE: await fileOf(TERMS) });
      await world.addUser('anna');
      const browser = await arrives(world, 'new@example.org');
      for (const [body, why] of [
        [{ handle: 'A!' }, 'invalid_handle'],
        [{ handle: 'nutzungsbedingungen' }, 'reserved_handle'],
        [{ name: '' }, 'invalid_name'],
        [{ password: 'short' }, 'invalid_password'],
        [{ timezone: 'Mars/Base' }, 'invalid_timezone'],
        [{ language: 'fr' }, 'invalid_language'],
        // Somebody has this handle: the acceptance is asked for first.
        [{ handle: 'anna' }, 'terms_required'],
        [{ handle: 'anna', terms: ACCEPT_CHANGED }, 'terms_changed'],
        [{ handle: 'anna', terms: ACCEPT }, 'handle_taken'],
      ] as const) {
        expect(refusal(await signUp(browser, { handle: 'new', ...body }))[1]).toBe(why);
      }
      expect(refusal(await signUp(world.browser(), { terms: ACCEPT }))[1]).toBe('no_challenge');
    });

    it('without terms nobody looks at the field, and nothing is kept', async () => {
      const world = await start();
      const made = await signUp(await arrives(world, 'anna@example.org'), { terms: false });
      expect([made.status, (made.body as { terms?: string }).terms]).toEqual([201, undefined]);
      expect(kept(world, 'anna')).toEqual(NOTHING);
    });
  });
}

describe('a text that came later or changed', () => {
  it('is told to everybody who has not accepted it, until they do', async () => {
    const file = await fileOf(TERMS);
    const world = await createWorld();
    await world.addUsers('anna', 'bob');
    await world.restart(undefined, { TERMS_FILE: file });
    expect(await told(world, 'anna')).toBe('new');
    for (const none of [undefined, true, ACCEPT.toUpperCase()]) expect(refusal(await agree(world, 'anna', none ?? null))).toEqual([400, 'terms_required']);
    const accepted = await agree(world, 'anna');
    expect([accepted.status, accepted.body.user, accepted.body.terms]).toEqual([200, { handle: 'anna', name: 'Anna Example' }, undefined]);
    expect([await told(world, 'anna'), await told(world, 'bob')]).toEqual([undefined, 'new']);
    expect(kept(world, 'anna')).toEqual(ACCEPTED);
    expect((await agree(world, 'anna')).status).toBe(200);
    // Nobody accepts for a person: not their workspace, not a stranger.
    expect((await world.api('POST', '/api/me/terms', { token: 'bob', body: { terms: ACCEPT } })).status).toBe(403);
    expect((await world.api('POST', '/api/me/terms', { body: { terms: ACCEPT } })).status).toBe(401);
    expect(world.log.filter((line) => line.includes(ACCEPT))).toEqual([]);

    // The operator changes the text, which is read at the next start.
    await world.restart(() => fs.writeFileSync(file, CHANGED));
    expect((await world.api('GET', '/api/terms')).body).toEqual({ text: CHANGED, hash: ACCEPT_CHANGED });
    expect([await told(world, 'anna'), await told(world, 'bob')]).toEqual(['changed', 'new']);
    // What the page still shows from before is not accepted, and what was accepted stays.
    expect(refusal(await agree(world, 'anna'))).toEqual([409, 'terms_changed']);
    expect(kept(world, 'anna')).toEqual(ACCEPTED);
    expect((await agree(world, 'anna', ACCEPT_CHANGED)).status).toBe(200);
    expect(await told(world, 'anna')).toBeUndefined();
  });

  it('an account for a page accepts nothing; whoever acts for it is told of their own, and accepts for themselves', async () => {
    const world = await withTerms();
    await world.addUser('anna');
    expect((await world.api('POST', '/api/page-accounts', { as: 'anna', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    await world.admin('page-account', 'crew', '--manager', 'anna');
    expect((await world.api('POST', '/api/session/act-as', { as: 'anna', body: { handle: 'club' } })).status).toBe(200);
    expect((await world.api('GET', '/api/me', { as: 'anna' })).body).toMatchObject({ user: { handle: 'club' }, actor: { handle: 'anna' }, terms: 'new' });
    const accepted = await agree(world, 'anna');
    expect([accepted.status, accepted.body.user.handle, accepted.body.actor.handle, accepted.body.terms]).toEqual([200, 'club', 'anna', undefined]);
    expect([kept(world, 'anna'), kept(world, 'club'), kept(world, 'crew')]).toEqual([ACCEPTED, NOTHING, NOTHING]);
  });

  it('an administrator sees which people have not accepted it, without the suspended', async () => {
    const world = await createWorld({ env: { ADMINS: 'ruth' } });
    await world.addUsers('ruth', 'bob', 'cleo', 'dora');
    expect((await world.api('POST', '/api/page-accounts', { as: 'bob', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    await world.admin('suspend', 'dora');
    await world.restart(undefined, { TERMS_FILE: await fileOf(TERMS) });
    const list = async () => (await world.api('GET', '/api/admin/accounts', { as: 'ruth' })).body.terms;
    const [bob, cleo, ruth] = ['Bob', 'Cleo', 'Ruth'].map((name) => ({ handle: name.toLowerCase(), name: `${name} Example` }));
    expect(await list()).toEqual({ count: 3, people: [bob, cleo, ruth] });
    await agree(world, 'bob');
    expect(await list()).toEqual({ count: 2, people: [cleo, ruth] });
    expect((await world.api('GET', '/api/admin/accounts', { as: 'bob' })).status).toBe(403);
  });
});

describe('the log says at every start', () => {
  it('that a server open to everybody has no terms, and nothing where it has them or is not open', async () => {
    const world = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    await world.restart();
    expect(world.logged('terms.')).toEqual([1, 2].map(() => expect.stringMatching(/^terms\.none.*TERMS_FILE/)));
    world.log.length = 0;
    await world.restart(undefined, { TERMS_FILE: await fileOf(TERMS) });
    for (const REGISTRATION of ['invite', 'closed']) await world.restart(undefined, { TERMS_FILE: '', REGISTRATION });
    expect(world.logged('terms.')).toEqual([]);
  });

  it('that an account from before has the address of the text as its handle; it keeps it', async () => {
    const world = await createWorld();
    await world.addUser('formerly');
    world.db.prepare("UPDATE users SET handle = 'terms' WHERE handle = 'formerly'").run();
    await world.restart(undefined, { TERMS_FILE: await fileOf(TERMS) });
    expect(world.logged('terms.handle')).toEqual([expect.stringMatching(/"?terms"?.*\/terms/)]);
    await world.session('terms');
    expect((await world.api('GET', '/api/me', { as: 'terms' })).body.user.handle).toBe('terms');
  });
});
