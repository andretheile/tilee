// The operator's terms of use, the hub's side: the setting and the start's refusals, the address
// without a session and what every page is told, the reserved handles, every way of making an account
// refused without the acceptance and taken with it, in its place among each path's refusals, what is
// kept and that it is in no log, a text that came later or changed, told and accepted, never for a
// page account, and the administrators' list, and the start's lines. Without a file no way of making
// an account asks for them. The help's part on the account says where the terms are, only where the
// server has them. The page's side is e2e/tests/terms.spec.ts.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig, OPERATOR_FILE_MAX_BYTES, type HubConfig } from '../src/config.ts';
import { readOperatorFile } from '../src/operator-texts.ts';
import { isReservedHandle, RESERVED_HANDLES, TERMS_ADDRESSES, TERMS_LIST_SHOWN } from '../src/shared/types.ts';
import { helpFacts, UNKNOWN_FACTS } from '../../shell/src/help.ts';
import { helpDe } from '../../shell/src/i18n/help/de.ts';
import { helpEn } from '../../shell/src/i18n/help/en.ts';
import { loadGerman, setLanguage } from '../../shell/src/i18n/index.ts';
import type { SigninOptions } from '../src/shared/types.ts';
import { freePort, idFor, removeTempDirs, tempDir } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';
import { createWorld, type World } from './world.ts';

// The German catalog is a file of its own in the page; here it is loaded once, before the first switch to German.
beforeAll(loadGerman);

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts');
// Markup, a line end of Windows and a letter outside ASCII: the hash is of the bytes as they are.
const TERMS = '# Terms of use\r\n\r\nEach person answers for what they do here. Größe zählt nicht.\n\n<script>alert(1)</script> **not bold**\n';
const CHANGED = '# Terms of use\n\nChanged: each person answers for what they and their agent do here.\n';
const sha256 = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
// What an acceptance of TERMS sends: the hash GET /api/terms gives with the text.
const ACCEPT = sha256(TERMS);

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

/** A file of `text` in a folder of its own. */
async function fileOf(text: string | Buffer, name = 'terms.md'): Promise<string> {
  const file = path.join(await tempDir('hub-terms-'), name);
  fs.writeFileSync(file, text);
  return file;
}

async function start(config: Partial<HubConfig> = {}, dataDir?: string): Promise<World> {
  world = await createWorld({ routineTickMs: 0, config, dataDir });
  return world;
}

const server = () => world!.hub.context.server!;

/** The row of the account with this handle, as the database has it. */
function row(dataDir: string, handle: string): { terms_hash: string | null; terms_accepted_at: string | null } | undefined {
  const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
  try {
    return db.prepare('SELECT terms_hash, terms_accepted_at FROM users WHERE handle = ?').get(handle) as { terms_hash: string | null; terms_accepted_at: string | null } | undefined;
  } finally {
    db.close();
  }
}

describe('TERMS_FILE', () => {
  it('is read in server mode only; empty is none; a file the hub can read is taken', async () => {
    const file = await fileOf(TERMS);
    expect(loadConfig({ MODE: 'server' }, []).termsFile).toBeNull();
    expect(loadConfig({ MODE: 'server', TERMS_FILE: '' }, []).termsFile).toBeNull();
    expect(loadConfig({ MODE: 'server', TERMS_FILE: '  ' }, []).termsFile).toBeNull();
    expect(loadConfig({ MODE: 'server', TERMS_FILE: ` ${file} ` }, []).termsFile).toBe(file);
    // A local hub has no operator and no accounts: the setting is not read, not even a wrong one.
    expect(loadConfig({ TERMS_FILE: '/nonexistent/terms.md' }, []).termsFile).toBeNull();
  });

  it('a file that cannot be read, or that is larger than the notices may be, stops the start with the reason', async () => {
    expect(() => loadConfig({ MODE: 'server', TERMS_FILE: '/nonexistent/terms.md' }, [])).toThrow("TERMS_FILE /nonexistent/terms.md cannot be read by the hub's user (ENOENT)");
    const dir = await tempDir('hub-terms-dir-');
    expect(() => loadConfig({ MODE: 'server', TERMS_FILE: dir }, [])).toThrow(`TERMS_FILE ${dir} cannot be read by the hub's user (not a file)`);
    const largest = await fileOf(Buffer.alloc(OPERATOR_FILE_MAX_BYTES, 'a'));
    expect(loadConfig({ MODE: 'server', TERMS_FILE: largest }, []).termsFile).toBe(largest);
    const oversized = await fileOf(Buffer.alloc(OPERATOR_FILE_MAX_BYTES + 1, 'a'));
    expect(() => loadConfig({ MODE: 'server', TERMS_FILE: oversized }, [])).toThrow(`TERMS_FILE ${oversized} has more than 256 KB`);
  });

  it('the hub itself does not start with such a file, and says why; with a good one its start names the file', async () => {
    const dir = await tempDir('hub-terms-main-');
    const env = async (file: string) => ({ ...process.env, MODE: 'server', DATA_DIR: path.join(dir, 'data'), PORT: String(await freePort()), WIDGET_PORT: String(await freePort()), TERMS_FILE: file });
    const oversized = await fileOf(Buffer.alloc(OPERATOR_FILE_MAX_BYTES + 1, 'a'));
    const refused = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env: await env(oversized), encoding: 'utf8', timeout: 30_000 });
    expect(refused.status).toBe(1);
    expect(refused.stderr.trim()).toBe(`Configuration error: TERMS_FILE ${oversized} has more than 256 KB`);
    expect(refused.stdout).not.toMatch(/Board/);
    const good = await fileOf(TERMS);
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env: await env(good), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
      const deadline = Date.now() + 20_000;
      while (!out.includes('  Data ') && child.exitCode === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      expect(out).toContain(`  Terms      ${good}\n`);
    } finally {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
  });
});

describe('the address and what every page is told', () => {
  it('with a file: its text as written, to anyone without a session, and the options say so', async () => {
    await start({ termsFile: await fileOf(TERMS) });
    const answer = await world!.api('GET', '/api/terms');
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ text: TERMS, hash: ACCEPT });
    expect((await world!.api('GET', '/api/signin/options')).body).toMatchObject({ terms: true, imprint: false, privacy: false });
    world!.addUser('anna');
    expect((await world!.api('GET', '/api/terms', { as: 'anna' })).body).toEqual({ text: TERMS, hash: ACCEPT });
    // A token of the board is refused there, as on every path that needs no sign-in.
    expect((await world!.api('GET', '/api/terms', { token: 'anna' })).body.error.code).toBe('token_not_allowed');
  });

  it('without a file: 404 no_terms, and nothing of the section anywhere, not even the key', async () => {
    await start({ admins: ['anna'] });
    const answer = await world!.api('GET', '/api/terms');
    expect(answer.status).toBe(404);
    expect(answer.body.error.code).toBe('no_terms');
    expect((await world!.api('GET', '/api/signin/options')).body).not.toHaveProperty('terms');
    world!.addUser('anna');
    expect((await world!.api('GET', '/api/me', { as: 'anna' })).body).not.toHaveProperty('terms');
    expect((await world!.api('GET', '/api/admin/accounts', { as: 'anna' })).body).not.toHaveProperty('terms');
    const accept = await world!.api('POST', '/api/me/terms', { as: 'anna' });
    expect(accept.status).toBe(404);
    expect(accept.body.error.code).toBe('no_terms');
  });

  it('terms and nutzungsbedingungen are reserved handles, beside the notices\'', async () => {
    expect(TERMS_ADDRESSES).toEqual(['terms', 'nutzungsbedingungen']);
    for (const handle of TERMS_ADDRESSES) {
      expect(RESERVED_HANDLES).toContain(handle);
      expect(isReservedHandle(handle)).toBe(true);
    }
    await start({ termsFile: await fileOf(TERMS) });
    for (const handle of TERMS_ADDRESSES) {
      expect(server().accounts.handleProblem(handle)).toBe('reserved');
      expect(server().accounts.handleProblem(handle, { allowServerHandles: true })).toBe('reserved');
      const res = await world!.api('POST', `/api/invites/${server().accounts.createInvite(null)}/accept`, { body: { handle, name: 'Someone', password: PASSWORD, terms: ACCEPT } });
      expect(res.status, handle).toBe(400);
      expect(res.body.error.code).toBe('reserved_handle');
    }
  });
});

describe('an invitation without mail', () => {
  const accept = (code: string, body: Record<string, unknown>) => world!.api('POST', `/api/invites/${code}/accept`, { body: { handle: 'anna', name: 'Anna Berg', password: PASSWORD, ...body } });

  it('is refused without the acceptance, whatever else is sent, and the invitation stays usable; with it the account is made', async () => {
    const file = await fileOf(TERMS);
    await start({ termsFile: file });
    const code = server().accounts.createInvite(null);
    // `true` is no acceptance: only the hash is, exactly as given.
    for (const terms of [undefined, false, true, 'true', 1, null, {}, ACCEPT.toUpperCase(), ACCEPT.slice(1)]) {
      const res = await accept(code, terms === undefined ? {} : { terms });
      expect(res.status, JSON.stringify(terms)).toBe(400);
      expect(res.body.error.code).toBe('terms_required');
    }
    expect(server().accounts.user(idFor('anna'))).toBeNull();
    const made = await accept(code, { terms: ACCEPT, language: 'de' });
    expect(made.status).toBe(201);
    expect(row(world!.dataDir, 'anna')).toEqual({ terms_hash: sha256(TERMS), terms_accepted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    // Accepted when the account was made: nothing to tell on the board.
    world!.session('anna');
    expect((await world!.api('GET', '/api/me', { as: 'anna' })).body).not.toHaveProperty('terms');
  });

  it('its place: after the body\'s other checks, before what depends on the server\'s state', async () => {
    await start({ termsFile: await fileOf(TERMS), maxWorkspaces: 1 });
    const code = server().accounts.createInvite(null);
    expect((await accept(code, { handle: 'A!' })).body.error.code).toBe('invalid_handle');
    expect((await accept(code, { handle: 'terms' })).body.error.code).toBe('reserved_handle');
    expect((await accept(code, { language: 'fr' })).body.error.code).toBe('invalid_language');
    expect((await accept(code, { name: '' })).status).toBe(400);
    expect((await accept(code, { name: '' })).body.error.code).not.toBe('terms_required');
    // An invitation that does not work is still 404 first.
    expect((await world!.api('POST', `/api/invites/${'x'.repeat(43)}/accept`, { body: {} })).body.error.code).toBe('invalid_invite');
    // The server's one place is taken: the missing acceptance is still what is said first.
    world!.addUser('bob');
    const second = server().accounts.createInvite(null);
    expect((await accept(second, { handle: 'cleo' })).body.error.code).toBe('terms_required');
    expect((await accept(second, { handle: 'cleo', terms: ACCEPT })).body.error.code).toBe('no_places_left');
    // The hash of another text: what is said there too, before the place.
    expect((await accept(second, { handle: 'cleo', terms: sha256(CHANGED) })).body.error.code).toBe('terms_changed');
  });

  it('on a server without terms the field is not looked at, whatever it holds, and nothing is kept', async () => {
    await start();
    const made = await accept(server().accounts.createInvite(null), { terms: false });
    expect(made.status).toBe(201);
    expect(row(world!.dataDir, 'anna')).toEqual({ terms_hash: null, terms_accepted_at: null });
    const other = await world!.api('POST', `/api/invites/${server().accounts.createInvite(null)}/accept`, { body: { handle: 'bob', name: 'Bob', password: PASSWORD, terms: 'yes' } });
    expect(other.status).toBe(201);
    expect(made.body).not.toHaveProperty('terms');
  });
});

describe('an invitation with mail and an open sign-up', () => {
  let mail: MailWorld;
  afterEach(() => mail?.close());

  async function setUp(config: Partial<HubConfig>): Promise<void> {
    mail = await createMailWorld({ config: { admins: ['root'], ...config } });
  }

  /** A browser that proved `address`, for an invitation or, without one, for an open sign-up. */
  async function proven(address: string, invite: string | null, language: 'en' | 'de' = 'en'): Promise<Browser> {
    const browser = mail.browser();
    const started = await browser.api('POST', '/api/codes', { purpose: 'signup', ...(invite ? { invite } : {}), address, language });
    expect(started.status).toBe(202);
    const code = codeIn((await mail.mailsTo(address)).at(-1));
    expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    return browser;
  }

  const signUp = (browser: Browser, body: Record<string, unknown>) => browser.api('POST', '/api/signup', { handle: 'anna', name: 'Anna Berg', password: PASSWORD, ...body });

  for (const way of ['invitation', 'open'] as const) {
    it(`${way}: refused without the acceptance, in both languages, the proof kept; taken with it, and what is kept`, async () => {
      const file = await fileOf(TERMS);
      await setUp(way === 'open' ? { registration: 'open', workspaceMode: 'byo', termsFile: file } : { termsFile: file });
      const invite = () => (way === 'invitation' ? mail.hub.context.server!.accounts.createInvite(null) : null);
      for (const [handle, language] of [
        ['anna', 'en'],
        ['berta', 'de'],
      ] as const) {
        const browser = await proven(`${handle}@example.org`, invite(), language);
        for (const terms of [undefined, false, true, 'on']) {
          const res = await signUp(browser, { handle, language, ...(terms === undefined ? {} : { terms }) });
          expect(res.status, `${handle} ${String(terms)}`).toBe(400);
          expect(res.body.error.code).toBe('terms_required');
        }
        expect(mail.hub.context.server!.accounts.user(idFor(handle))).toBeNull();
        // The proven address waits: the same browser makes the account once the box is ticked.
        const made = await signUp(browser, { handle, language, terms: ACCEPT });
        expect(made.status, handle).toBe(201);
        expect(made.body).not.toHaveProperty('terms');
        expect(row(mail.hub.config.dataDir, handle)).toEqual({ terms_hash: sha256(TERMS), terms_accepted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/) });
      }
      // In no log, neither the hash nor that it was kept.
      const hash = sha256(TERMS);
      expect(mail.log.filter((line) => line.includes(hash) || /terms_(hash|accepted)/.test(line))).toEqual([]);
    });

    it(`${way}: its place, after the body's checks and before what depends on the server's state`, async () => {
      await setUp(way === 'open' ? { registration: 'open', workspaceMode: 'byo', termsFile: await fileOf(TERMS) } : { termsFile: await fileOf(TERMS) });
      await mail.person('anna');
      const browser = await proven('new@example.org', way === 'invitation' ? mail.hub.context.server!.accounts.createInvite(null) : null);
      expect((await signUp(browser, { handle: 'A!' })).body.error.code).toBe('invalid_handle');
      expect((await signUp(browser, { handle: 'nutzungsbedingungen' })).body.error.code).toBe('reserved_handle');
      expect((await signUp(browser, { handle: 'new', name: '' })).body.error.code).toBe('invalid_name');
      expect((await signUp(browser, { handle: 'new', password: 'short' })).body.error.code).toBe('invalid_password');
      expect((await signUp(browser, { handle: 'new', timezone: 'Mars/Base' })).body.error.code).toBe('invalid_timezone');
      expect((await signUp(browser, { handle: 'new', language: 'fr' })).body.error.code).toBe('invalid_language');
      // A handle someone has: the missing acceptance is said first, then the handle.
      expect((await signUp(browser, { handle: 'anna' })).body.error.code).toBe('terms_required');
      expect((await signUp(browser, { handle: 'anna', terms: sha256(CHANGED) })).body.error.code).toBe('terms_changed');
      expect((await signUp(browser, { handle: 'anna', terms: ACCEPT })).body.error.code).toBe('handle_taken');
      // Without a proven address nothing is looked at.
      expect((await mail.browser().api('POST', '/api/signup', { handle: 'new', terms: ACCEPT })).body.error.code).toBe('no_challenge');
    });

    it(`${way}: on a server without terms the field is not looked at, and nothing is kept`, async () => {
      await setUp(way === 'open' ? { registration: 'open', workspaceMode: 'byo' } : {});
      const options = await mail.browser().api('GET', '/api/signin/options');
      expect(options.body).not.toHaveProperty('terms');
      const browser = await proven('anna@example.org', way === 'invitation' ? mail.hub.context.server!.accounts.createInvite(null) : null);
      const made = await signUp(browser, { terms: false });
      expect(made.status).toBe(201);
      expect(made.body).not.toHaveProperty('terms');
      expect(row(mail.hub.config.dataDir, 'anna')).toEqual({ terms_hash: null, terms_accepted_at: null });
    });
  }
});

describe('a text that came later or changed', () => {
  it('an account made before the terms is told once, until it accepts; a changed text is told again as changed', async () => {
    const file = await fileOf(TERMS);
    // Accounts made while the server had no terms.
    const before = await start();
    before.addUser('anna');
    before.addUser('bob');
    await before.close();
    world = null;

    const first = await start({ termsFile: file }, before.dataDir);
    first.session('anna');
    first.session('bob');
    expect((await first.api('GET', '/api/me', { as: 'anna' })).body.terms).toBe('new');
    const accepted = await first.api('POST', '/api/me/terms', { as: 'anna', body: { terms: ACCEPT } });
    expect(accepted.status).toBe(200);
    expect(accepted.body.user).toEqual({ handle: 'anna', name: 'Anna Example' });
    expect(accepted.body).not.toHaveProperty('terms');
    expect((await first.api('GET', '/api/me', { as: 'anna' })).body).not.toHaveProperty('terms');
    const kept = row(first.dataDir, 'anna');
    expect(kept).toEqual({ terms_hash: sha256(TERMS), terms_accepted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    // Accepting again keeps the newest only, and changes nothing else.
    expect((await first.api('POST', '/api/me/terms', { as: 'anna', body: { terms: ACCEPT } })).status).toBe(200);
    expect((await first.api('GET', '/api/me', { as: 'bob' })).body.terms).toBe('new');
    // A token of the board cannot accept for its person: a session's only.
    expect((await first.api('POST', '/api/me/terms', { token: 'bob', body: { terms: ACCEPT } })).status).toBe(403);
    expect((await first.api('POST', '/api/me/terms', { body: { terms: ACCEPT } })).status).toBe(401);
    expect(first.log.filter((line) => line.includes(sha256(TERMS)))).toEqual([]);
    await first.close();
    world = null;

    // The operator changes the text: the next start reads it, and whoever accepted the old is told it changed.
    fs.writeFileSync(file, CHANGED);
    const second = await start({ termsFile: file }, first.dataDir);
    second.session('anna');
    second.session('bob');
    expect((await second.api('GET', '/api/terms')).body).toEqual({ text: CHANGED, hash: sha256(CHANGED) });
    expect((await second.api('GET', '/api/me', { as: 'anna' })).body.terms).toBe('changed');
    expect((await second.api('GET', '/api/me', { as: 'bob' })).body.terms).toBe('new');
    expect((await second.api('POST', '/api/me/terms', { as: 'anna', body: { terms: sha256(CHANGED) } })).status).toBe(200);
    expect(row(second.dataDir, 'anna')?.terms_hash).toBe(sha256(CHANGED));
    expect((await second.api('GET', '/api/me', { as: 'anna' })).body).not.toHaveProperty('terms');
  });

  it('a page account accepts nothing and is never told; the person acting for it is told of theirs, and accepts for themselves', async () => {
    await start({ termsFile: await fileOf(TERMS) });
    world!.addUser('anna');
    // Made in the page and by the admin CLI: neither asks for an acceptance.
    expect((await world!.api('POST', '/api/page-accounts', { as: 'anna', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    const errors: string[] = [];
    expect(runAdmin(['page-account', 'crew', '--manager', 'anna'], world!.hub.config, { out: () => {}, err: (line) => errors.push(line) }), errors.join('\n')).toBe(0);
    expect((await world!.api('POST', '/api/session/act-as', { as: 'anna', body: { handle: 'club' } })).status).toBe(200);
    const acting = await world!.api('GET', '/api/me', { as: 'anna' });
    expect(acting.body).toMatchObject({ user: { handle: 'club' }, actor: { handle: 'anna' }, terms: 'new' });
    const accepted = await world!.api('POST', '/api/me/terms', { as: 'anna', body: { terms: ACCEPT } });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ user: { handle: 'club' }, actor: { handle: 'anna' } });
    expect(accepted.body).not.toHaveProperty('terms');
    expect(row(world!.dataDir, 'anna')?.terms_hash).toBe(sha256(TERMS));
    for (const page of ['club', 'crew']) expect(row(world!.dataDir, page)).toEqual({ terms_hash: null, terms_accepted_at: null });
    expect(server().accounts.termsAccepted(idFor('club'))).toBeNull();
    expect(server().accounts.acceptTerms(idFor('club'), sha256(TERMS))).toBe(false);
  });

  it('the administrators\' list: who has not accepted the current text, persons only, the suspended left out', async () => {
    const file = await fileOf(TERMS);
    const before = await start({ admins: ['root'] });
    for (const handle of ['root', 'bob', 'cleo', 'dora']) before.addUser(handle);
    await before.close();
    world = null;
    await start({ admins: ['root'], termsFile: file }, before.dataDir);
    world!.session('root');
    world!.session('bob');
    expect((await world!.api('POST', '/api/page-accounts', { as: 'bob', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    server().accounts.setSuspended(idFor('dora'), true);
    const list = async () => (await world!.api('GET', '/api/admin/accounts', { as: 'root' })).body.terms;
    expect(await list()).toEqual({
      count: 3,
      people: [
        { handle: 'bob', name: 'Bob Example' },
        { handle: 'cleo', name: 'Cleo Example' },
        { handle: 'root', name: 'Root Example' },
      ],
    });
    expect((await world!.api('POST', '/api/me/terms', { as: 'bob', body: { terms: ACCEPT } })).status).toBe(200);
    expect(await list()).toEqual({ count: 2, people: [{ handle: 'cleo', name: 'Cleo Example' }, { handle: 'root', name: 'Root Example' }] });
    // Small: the first ones by handle, and how many in all.
    expect(server().accounts.personsWithoutTerms(sha256(TERMS), 1)).toEqual({ count: 2, people: [{ handle: 'cleo', name: 'Cleo Example' }] });
    expect(TERMS_LIST_SHOWN).toBeLessThanOrEqual(50);
    // Not an administrator: not shown.
    expect((await world!.api('GET', '/api/admin/accounts', { as: 'bob' })).status).toBe(403);
  });
});

describe('the text the person was shown', () => {
  // Each acceptance sends back the hash GET /api/terms gave with the text the page showed. Here the
  // operator changes the file while the page is open: the hub keeps nothing and answers 409
  // `terms_changed`, and the text loaded again is the one accepted. `true` alone is no acceptance.
  const SHOWN = { text: TERMS, hash: sha256(TERMS) };
  const NOW = { text: CHANGED, hash: sha256(CHANGED) };
  let mail: MailWorld | null = null;
  afterEach(async () => {
    await mail?.close();
    mail = null;
  });

  it('an invitation without mail: refused with the hash of the text from before the restart, the invitation kept; accepted with the new one', async () => {
    const file = await fileOf(TERMS);
    const first = await start({ termsFile: file });
    const code = server().accounts.createInvite(null);
    expect((await first.api('GET', '/api/terms')).body).toEqual(SHOWN);
    await first.close();
    world = null;
    fs.writeFileSync(file, CHANGED);
    const second = await start({ termsFile: file }, first.dataDir);
    const accept = (terms: unknown) => second.api('POST', `/api/invites/${code}/accept`, { body: { handle: 'anna', name: 'Anna', password: PASSWORD, terms } });
    const refused = await accept(SHOWN.hash);
    expect([refused.status, refused.body.error?.code]).toEqual([409, 'terms_changed']);
    expect(server().accounts.user(idFor('anna'))).toBeNull();
    expect(server().accounts.invite(code)).toBeTruthy();
    for (const terms of [true, 'TRUE', NOW.hash.toUpperCase(), `${NOW.hash} `]) expect((await accept(terms)).body.error?.code, String(terms)).toBe('terms_required');
    expect((await second.api('GET', '/api/terms')).body).toEqual(NOW);
    expect((await accept(NOW.hash)).status).toBe(201);
    expect(row(second.dataDir, 'anna')?.terms_hash).toBe(NOW.hash);
  });

  for (const way of ['invitation', 'open'] as const) {
    it(`${way} with mail: refused with the hash of the text the page showed once the hub has another, the proven address kept; accepted with the new one`, async () => {
      const file = await fileOf(TERMS);
      mail = await createMailWorld({ config: { termsFile: file, ...(way === 'open' ? { registration: 'open', workspaceMode: 'byo' } : {}) } });
      const hub = mail.hub.context.server!;
      const browser = mail.browser();
      expect((await browser.api('GET', '/api/terms')).body).toEqual(SHOWN);
      const invite = way === 'invitation' ? hub.accounts.createInvite(null) : null;
      expect((await browser.api('POST', '/api/codes', { purpose: 'signup', ...(invite ? { invite } : {}), address: 'anna@example.org', language: 'en' })).status).toBe(202);
      const code = codeIn((await mail.mailsTo('anna@example.org')).at(-1));
      expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
      // What a restart with the changed file gives the hub (it reads the file at start), in this process
      // so that the browser's proven address is kept.
      fs.writeFileSync(file, CHANGED);
      hub.texts = { ...hub.texts, terms: readOperatorFile(file) };
      const signUp = (terms: unknown) => browser.api('POST', '/api/signup', { handle: 'anna', name: 'Anna Berg', password: PASSWORD, language: 'en', terms });
      const refused = await signUp(SHOWN.hash);
      expect([refused.status, refused.body.error?.code]).toEqual([409, 'terms_changed']);
      expect(hub.accounts.user(idFor('anna'))).toBeNull();
      expect((await signUp(true)).body.error?.code).toBe('terms_required');
      expect((await browser.api('GET', '/api/terms')).body).toEqual(NOW);
      expect((await signUp(NOW.hash)).status).toBe(201);
      expect(row(mail.dataDir, 'anna')?.terms_hash).toBe(NOW.hash);
    });
  }

  it('the board\'s "Accept": refused with the hash of the text from before the restart, nothing kept; accepted with the new one', async () => {
    const file = await fileOf(TERMS);
    const first = await start({ termsFile: file, admins: ['root'] });
    first.addUser('anna');
    first.addUser('root');
    first.session('anna');
    expect((await first.api('GET', '/api/me', { as: 'anna' })).body.terms).toBe('new');
    expect((await first.api('GET', '/api/terms', { as: 'anna' })).body).toEqual(SHOWN);
    await first.close();
    world = null;
    fs.writeFileSync(file, CHANGED);
    const second = await start({ termsFile: file, admins: ['root'] }, first.dataDir);
    second.session('anna');
    const accept = (body?: unknown) => second.api('POST', '/api/me/terms', { as: 'anna', ...(body === undefined ? {} : { body }) });
    const refused = await accept({ terms: SHOWN.hash });
    expect([refused.status, refused.body.error?.code]).toEqual([409, 'terms_changed']);
    expect(row(second.dataDir, 'anna')).toEqual({ terms_hash: null, terms_accepted_at: null });
    for (const body of [undefined, {}, { terms: true }]) expect((await accept(body)).body.error?.code, JSON.stringify(body)).toBe('terms_required');
    expect((await second.api('GET', '/api/me', { as: 'anna' })).body.terms).toBe('new');
    expect((await second.api('GET', '/api/terms', { as: 'anna' })).body).toEqual(NOW);
    const accepted = await accept({ terms: NOW.hash });
    expect(accepted.status).toBe(200);
    expect(accepted.body).not.toHaveProperty('terms');
    expect(row(second.dataDir, 'anna')?.terms_hash).toBe(NOW.hash);
  });
});

describe('the start says what the operator is to know', () => {
  const NONE = "terms.none: anyone may register here (REGISTRATION=open) and TERMS_FILE is not set, so nobody accepts terms of use when an account is made; whether the server needs them is the operator's to know";

  it('a server open to anyone without terms starts, and says so at every start', async () => {
    const first = await start({ registration: 'open', workspaceMode: 'byo' });
    expect(first.log).toContain(NONE);
    expect((await first.api('GET', '/api/health')).status).toBe(200);
    await first.close();
    world = null;
    const again = await start({ registration: 'open', workspaceMode: 'byo' }, first.dataDir);
    expect(again.log).toContain(NONE);
  });

  it('with terms, or without open registration, it says nothing of them', async () => {
    const withTerms = await start({ registration: 'open', workspaceMode: 'byo', termsFile: await fileOf(TERMS) });
    expect(withTerms.log.filter((line) => line.startsWith('terms.'))).toEqual([]);
    await withTerms.close();
    world = null;
    for (const registration of ['invite', 'closed'] as const) {
      const closed = await start({ registration });
      expect(closed.log.filter((line) => line.startsWith('terms.')), registration).toEqual([]);
      await closed.close();
      world = null;
    }
  });

  it('an account made before with one of the addresses as its handle keeps it, and every start names it', async () => {
    const first = await start();
    first.hub.context.server!.db.prepare(`INSERT INTO users (id, handle, name, password, created_at) VALUES ('${idFor('terms')}', 'terms', 'Terms From Before', 'x', '2026-11-01T00:00:00Z')`).run();
    await first.close();
    world = null;
    const again = await start({ termsFile: await fileOf(TERMS) }, first.dataDir);
    expect(again.log.filter((line) => line.startsWith('terms.handle'))).toEqual([
      'terms.handle: the account "terms" has a handle that is an address of the terms of use (/terms); the address shows the terms of use, and the account has no page there',
    ]);
  });
});

describe('the database', () => {
  it('the acceptance is two columns of the account\'s own row', async () => {
    await start();
    const db = new DatabaseSync(path.join(world!.dataDir, 'hub.sqlite'));
    try {
      const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      expect(columns('users')).toEqual(expect.arrayContaining(['terms_hash', 'terms_accepted_at']));
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
      for (const table of tables.filter((t) => t !== 'users')) expect(columns(table).filter((c) => c.startsWith('terms')), table).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('the help says where the terms are', () => {
  afterEach(() => setLanguage('en'));
  const options = (terms: boolean): SigninOptions => ({ addresses: true, codes: true, privacy: true, imprint: true, appName: 'Example', registration: 'open', workspaceMode: 'byo', accountsLeft: 3, ...(terms ? { terms: true as const } : {}) });

  for (const [language, writer, words, unknown] of [
    ['en', helpEn, /terms of use/i, /^If your server has terms of use/m],
    ['de', helpDe, /Nutzungsbedingungen/, /^Wenn dein Server Nutzungsbedingungen hat/m],
  ] as const) {
    it(`${language}: in the part on the account where the server has them, nowhere where it has none, and "if your server" where the page could not ask`, () => {
      setLanguage(language);
      const withTerms = writer(helpFacts(options(true)));
      expect(withTerms.parts.account.body).toMatch(words);
      expect(withTerms.parts.account.body).not.toMatch(unknown);
      const without = writer(helpFacts(options(false)));
      const all = Object.values(without.parts).map((part) => `${part.title}\n${part.body}`).join('\n');
      expect(all).not.toMatch(words);
      expect(writer(UNKNOWN_FACTS).parts.account.body).toMatch(unknown);
      // The facts know it from the options' field, which a server without terms leaves out.
      expect(helpFacts(options(true)).terms).toBe(true);
      expect(helpFacts(options(false)).terms).toBe(false);
    });
  }
});
