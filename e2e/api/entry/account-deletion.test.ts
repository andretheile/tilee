// Deleting an account, for good: who may ask and what they have to say, what is asked of its workspace, what
// holds from that moment on, and that its handle is nobody's for a year. What is left on the disk is in
// deletion-traces.test.ts, and the workspaces that the server made in deletion-workspaces.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { createDeletingWorld, deleted, deletedMails, deletesOwn, gone, logouts, runnerThatIsAsked } from '../support/deletions.ts';
import { tempDir } from '../support/folders.ts';
import { sha256 } from '../support/hash.ts';
import { PASSWORD, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { accept, invite, proven, signUp } from '../support/sign-up.ts';
import { tracesOf } from '../support/traces.ts';
import { waitFor } from '../support/wait.ts';
import { DAY_MS } from '../support/world.ts';

let world: MailWorld;
const start = async (options: MailWorldOptions = {}, ...people: string[]) => {
  world = await createDeletingWorld(options);
  for (const handle of people) await world.person(handle, `${handle}@example.org`);
};
afterEach(() => world.close());

const answer = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const makesPage = async (as: string, handle: string, ...managers: string[]) => {
  expect((await world.api('POST', '/api/page-accounts', { as, body: { handle, name: handle } })).status).toBe(201);
  for (const manager of managers) expect((await world.api('PUT', `/api/page-accounts/${handle}/managers/${manager}`, { as })).status).toBe(200);
};
const actsFor = (as: string, handle: string | null) => (handle ? world.api('POST', '/api/session/act-as', { as, body: { handle } }) : world.api('DELETE', '/api/session/act-as', { as }));
const deletions = () => world.db.prepare('SELECT handle FROM account_deletions').all().map(({ handle }) => handle);
const signIn = async (login: string) => (await world.browser().api('POST', '/api/session', { login, password: PASSWORD })).status;

describe('a person deletes their own', () => {
  it('on the page, with their password, their handle typed again, and the page accounts named that go with it', async () => {
    await start({ env: { ADMINS: 'ruth' } }, 'quentin', 'rosa', 'ruth');
    await makesPage('quentin', 'quentinclub');
    await makesPage('rosa', 'sharedclub', 'quentin');
    const body = { password: PASSWORD, handle: 'quentin', pageAccounts: ['quentinclub'] };
    const asks = (more: Record<string, unknown> = {}, init: Record<string, unknown> = { as: 'quentin' }) => world.api('DELETE', '/api/me', { ...init, body: { ...body, ...more } });
    expect((await asks({}, {})).status).toBe(401);
    for (const init of [{ token: 'quentin' }, { as: 'quentin', headers: { origin: 'https://evil.example' } }, { as: 'quentin', noOrigin: true }]) expect((await asks({}, init)).status).toBe(403);
    for (const handle of [undefined, 'rosa', 'quentin2', '']) expect([handle, ...answer(await asks({ handle }))]).toEqual([handle, 400, 'handle_mismatch']);
    expect(answer(await deletesOwn(world, 'ruth'))).toEqual([409, 'administrator']);
    // The one that he shares with rosa stays, and is not named.
    for (const pageAccounts of [undefined, [], ['sharedclub'], ['quentinclub', 'sharedclub'], ['quentinclub', 'otherclub']]) {
      const refused = await asks({ pageAccounts });
      expect([pageAccounts, ...answer(refused), refused.body.pageAccounts]).toEqual([pageAccounts, 409, 'last_manager', ['quentinclub']]);
    }
    await actsFor('quentin', 'quentinclub');
    expect(answer(await asks())).toEqual([409, 'acting_as_page']);
    await actsFor('quentin', null);
    expect(deletions()).toEqual([]);

    const browser = await world.signedIn('quentin');
    const going = await browser.api('DELETE', '/api/me', body);
    expect([going.status, going.body, browser.cookies.size]).toEqual([202, { deleted: true }, 0]);
    // Asked again in another tab, whose session is gone.
    expect((await asks()).status).toBe(401);
    await gone(world, 'quentin', 'quentinclub');
    expect((await world.api('GET', '/api/page-accounts', { as: 'rosa' })).body.accounts).toEqual([expect.objectContaining({ handle: 'sharedclub', managers: [{ handle: 'rosa', name: 'Rosa' }] })]);
    const [mail] = await deletedMails(world, 'quentin@example.org');
    expect(mail!.text).toContain('Your Example account @quentin and everything in it was deleted, as you asked.');
  });

  it('a wrong password there counts as a failed sign-in', async () => {
    await start({}, 'quentin');
    const browser = await world.signedIn('quentin');
    const asks = (password: string) => browser.api('DELETE', '/api/me', { password, handle: 'quentin' });
    for (let i = 0; i < 5; i++) expect(answer(await asks('not the password at all'))).toEqual([401, 'bad_credentials']);
    expect((await browser.api('POST', '/api/session', { login: 'quentin', password: PASSWORD })).status).toBe(429);
    expect((await asks(PASSWORD)).status).toBe(429);
    expect([deletions(), await signIn('quentin')]).toEqual([[], 200]);
  });

  it('a page account goes alone, by its only manager', async () => {
    await start({}, 'quentin', 'rosa');
    await makesPage('quentin', 'quentinclub');
    await makesPage('rosa', 'sharedclub', 'quentin');
    await makesPage('rosa', 'rosaclub');
    const asks = async (handle: string, body: Record<string, unknown> = {}, init: Record<string, unknown> = { as: 'quentin' }) => answer(await world.api('DELETE', `/api/page-accounts/${handle}`, { ...init, body: { password: PASSWORD, handle, ...body } }));
    // rosa made it, so only she deletes it, once she is alone with it.
    expect(await asks('sharedclub')).toEqual([403, 'not_owner']);
    expect(await asks('sharedclub', {}, { as: 'rosa' })).toEqual([409, 'other_managers']);
    for (const handle of ['rosaclub', 'quentin']) expect(await asks(handle)).toEqual([404, 'unknown_page_account']);
    expect(await asks('quentinclub', { handle: 'sharedclub' })).toEqual([400, 'handle_mismatch']);
    expect(await asks('quentinclub', { password: 'not the password at all' })).toEqual([401, 'bad_credentials']);
    expect(await asks('quentinclub', {}, { token: 'quentin' })).toEqual([403, 'token_not_allowed']);
    await actsFor('quentin', 'quentinclub');
    expect(await asks('quentinclub')).toEqual([409, 'acting_as_page']);
    await actsFor('quentin', null);
    expect(deletions()).toEqual([]);
    expect(await asks('quentinclub')).toEqual([202, undefined]);
    await gone(world, 'quentinclub');
    expect(tracesOf(world, 'quentinclub')).toEqual([]);
    expect([(await world.api('GET', '/api/me', { as: 'quentin' })).status, await deletedMails(world, 'quentin@example.org')]).toEqual([200, []]);
    // He is nothing's last manager any more.
    await deleted(world, 'quentin');
  });
});

describe('the operator deletes one', () => {
  it('whose handle they type again; from then on it is refused everywhere, and its person hears who did it', async () => {
    await start({ waits: { 'deletion-logout': 60_000 } }, 'quentin', 'rosa');
    await makesPage('quentin', 'quentinclub');
    const runner = await runnerThatIsAsked(world, 'quentin');
    const typed = world.adminReading('quentin\n', 'delete-account', 'quentin', '--with-page-accounts');
    const logout = await waitFor(() => logouts(runner)[0]);
    expect(await world.admin('users')).toMatch(/^.*\bquentin\b.*\[being deleted\]/m);
    expect([(await world.api('GET', '/api/me', { as: 'quentin' })).status, await signIn('quentin')]).toEqual([401, 401]);
    await world.answer('quentin', logout.id, true);
    const { code, out } = await typed;
    expect([code, out[0], out.at(-1)]).toEqual([0, expect.stringMatching(/^Marked "quentin", "quentinclub" as being deleted/), expect.stringMatching(/^Deleted "quentin", "quentinclub"\./)]);
    // Its place among the accounts is free, but a workspace that the server made stands until it is removed.
    expect(out[0]).toMatch(/place in MAX_ACCOUNTS is free; a workspace .* keeps its place in MAX_WORKSPACES until it is removed\.$/);
    await gone(world, 'quentin', 'quentinclub');
    expect((await deletedMails(world, 'quentin@example.org'))[0]!.text).toContain('Your Example account @quentin and everything in it was deleted by the person who runs Example.');
  });

  it('that is suspended, of which the note of its suspension goes too', async () => {
    await start({}, 'quentin');
    await world.workspace('quentin', 'hub');
    await world.admin('suspend', 'quentin');
    expect(tracesOf(world, 'quentin')).toContain('takedowns');
    expect((await world.adminReading('quentin\n', 'delete-account', 'quentin')).code).toBe(0);
    await gone(world, 'quentin');
    expect(tracesOf(world, 'quentin')).toEqual([]);
  });
});

describe('its workspace', () => {
  it('is asked to sign its agents out, may answer, and is then refused; the page is gone at once', async () => {
    await start({ waits: { 'deletion-logout': 10_000 } }, 'quentin');
    const [runner, page] = [await runnerThatIsAsked(world, 'quentin'), await world.shell('quentin')];
    expect((await deletesOwn(world, 'quentin')).status).toBe(202);
    await page.ended;
    // Claude Code is signed in there, Codex is not.
    const [logout] = await waitFor(() => (logouts(runner).length > 0 ? logouts(runner) : undefined));
    expect(logout).toMatchObject({ agent: 'claude' });
    expect(deletions()).toEqual(['quentin']);
    expect(await world.answer('quentin', logout!.id, true)).toBe(200);
    await gone(world, 'quentin');
    expect(logouts(runner)).toHaveLength(1);
    await runner.ended;
    expect((await world.api('GET', '/api/workspace/triggers', { token: 'quentin' })).status).toBe(401);
    expect(world.logged('account.deleted')).toEqual([expect.stringMatching(/@quentin\b/)]);
    expect((await deletedMails(world, 'quentin@example.org'))[0]!.text).toContain('The files of your workspace are removed from the server within 7 days.');
  });

  it('that does not answer is not waited for longer than for so long; one that is away not at all', async () => {
    await start({ waits: { 'deletion-logout': 1500 } }, 'quentin', 'olga');
    const runner = await runnerThatIsAsked(world, 'quentin');
    (await runnerThatIsAsked(world, 'olga')).close();
    await waitFor(async () => !(await world.online('olga')));
    const [began] = [performance.now(), await deleted(world, 'quentin')];
    expect(performance.now() - began).toBeGreaterThan(1450);
    expect(logouts(runner)).toHaveLength(1);
    await deleted(world, 'olga');
    expect(world.logged('account.logout')).toEqual([expect.stringMatching(/@quentin\b.*claude/)]);
  });

  it('that is their own computer is asked for nothing: nothing of the server reaches into it', async () => {
    await start({ waits: { 'deletion-logout': 60_000 } }, 'quentin');
    // The operator's token would make it the server's.
    await world.tokenFor('quentin');
    await world.workspace('quentin', 'byo');
    const runner = await runnerThatIsAsked(world, 'quentin');
    await deleted(world, 'quentin');
    await runner.ended;
    expect(logouts(runner)).toEqual([]);
    expect((await deletedMails(world, 'quentin@example.org'))[0]!.text).toContain('Your own workspace is disconnected. Its files are on your computer and stay there until you delete them.');
  });
});

describe('from the moment it is asked for', () => {
  it('the account is for everybody as one that is suspended, and its place is free', async () => {
    const file = path.join(await tempDir('terms-'), 'terms.md');
    fs.writeFileSync(file, '# Terms\n\nBe kind.\n');
    await start({ env: { ADMINS: 'ruth', TERMS_FILE: file, REGISTRATION: 'open', WORKSPACE_MODE: 'byo', MAX_PEOPLE: '4', MAX_ACCOUNTS: '6' }, waits: { 'deletion-logout': 60_000 } }, 'ruth', 'quentin', 'rosa', 'dora');
    const left = async () => (await world.browser().api('GET', '/api/signin/options')).body.accountsLeft;
    const waitingForTerms = async () => (await world.api('GET', '/api/admin/accounts', { as: 'ruth' })).body.terms.people.map(({ handle }: { handle: string }) => handle);
    await makesPage('quentin', 'quentinclub');
    await makesPage('rosa', 'sharedclub', 'quentin');
    await publish(world, 'quentin');
    expect((await world.api('PUT', '/api/shares/todo', { as: 'quentin', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const shared = async () => (await world.api('GET', '/api/shared', { as: 'rosa' })).text.includes('quentin');
    expect([await shared(), await left(), await waitingForTerms()]).toEqual([true, 0, ['dora', 'quentin', 'rosa', 'ruth']]);
    // Suspended, dora keeps her place.
    await world.admin('suspend', 'dora');
    expect([await left(), await waitingForTerms()]).toEqual([0, ['quentin', 'rosa', 'ruth']]);

    const runner = await runnerThatIsAsked(world, 'quentin');
    expect((await deletesOwn(world, 'quentin', ['quentinclub'])).status).toBe(202);
    const logout = await waitFor(() => logouts(runner)[0]);
    expect([await shared(), await left(), await waitingForTerms(), await signIn('quentin')]).toEqual([false, 1, ['rosa', 'ruth'], 401]);
    expect((await world.api('POST', '/api/me/terms', { as: 'quentin', body: { terms: sha256('# Terms\n\nBe kind.\n') } })).status).toBe(401);
    // Of the page account they shared, rosa is the last manager.
    expect(answer(await world.api('DELETE', '/api/page-accounts/sharedclub/managers/rosa', { as: 'rosa' }))).toEqual([409, 'last_manager']);
    expect(deletions()).toContain('quentin');
    await world.answer('quentin', logout.id, true);
    // Somebody else comes in, and makes the page account that there is room for again.
    const terms = sha256('# Terms\n\nBe kind.\n');
    expect((await signUp(await proven(world, 'carol@example.org'), { handle: 'carol', terms })).status).toBe(201);
    await world.session('carol');
    await makesPage('carol', 'carolclub');
    expect(answer(await world.api('POST', '/api/page-accounts', { as: 'carol', body: { handle: 'caroltwo', name: 'Two' } }))).toEqual([409, 'accounts_full']);
  });

  it('what they accepted goes with them', async () => {
    const text = '# Terms\n\nEach person answers for what they do here.\n';
    const file = path.join(await tempDir('terms-'), 'terms.md');
    fs.writeFileSync(file, text);
    await start({ env: { TERMS_FILE: file } }, 'quentin');
    expect((await world.api('POST', '/api/me/terms', { as: 'quentin', body: { terms: sha256(text) } })).status).toBe(200);
    const kept = () => JSON.stringify(world.db.prepare('SELECT * FROM users').all()).includes(sha256(text));
    expect(kept()).toBe(true);
    await deleted(world, 'quentin');
    expect([kept(), tracesOf(world, 'quentin')]).toEqual([false, []]);
  });
});

describe('the handle', () => {
  it('is taken for a year, for every way to make an account; the address is not', async () => {
    await start({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', ADMINS: 'ruth' }, waits: { 'deletion-logout': 1000 } }, 'quentin', 'rosa', 'ruth');
    await runnerThatIsAsked(world, 'quentin');
    const taken = async (browser: Awaited<ReturnType<typeof proven>>) => {
      expect((await browser.api('GET', '/api/signup/handle?handle=quentin')).body).toMatchObject({ available: false, problem: 'taken' });
      expect(answer(await signUp(browser, { handle: 'quentin' }))).toEqual([409, 'handle_taken']);
      expect(answer(await world.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'quentin', name: 'Q' } }))).toEqual([409, 'handle_taken']);
      for (const args of [['page-account', 'quentin', '--manager', 'rosa'], ['invite', '--handle', 'quentin']]) expect((await world.tryAdmin(...args)).code).toBe(1);
    };
    const somebody = await proven(world, 'somebody@example.org');
    expect((await deletesOwn(world, 'quentin')).status).toBe(202);
    // Also while it still goes.
    await taken(somebody);
    await gone(world, 'quentin');
    const back = await proven(world, 'quentin@example.org');
    await taken(back);
    expect((await signUp(back, { handle: 'quentin2' })).status).toBe(201);
    // Kept is a hash of it, in the database and beside it.
    expect(world.db.prepare('SELECT hash FROM retired_handles').all()).toEqual([{ hash: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(fs.readFileSync(path.join(world.dataDir, 'retired-handles'), 'utf8')).toMatch(/^[0-9a-f]{64} \d{4}-\d\d-\d\dT[0-9:.]+Z\n$/);
    await world.pass(366 * DAY_MS);
    await world.restart();
    expect(world.db.prepare('SELECT hash FROM retired_handles').all()).toEqual([]);
    // Still not free while a workspace of that name waits to be removed by hand.
    const another = await proven(world, 'another@example.org');
    for (const handle of ['rosa', 'ruth']) await world.session(handle);
    await taken(another);
    expect((await world.api('DELETE', '/api/admin/workspace-removals/quentin', { as: 'ruth' })).status).toBe(200);
    expect((await signUp(another, { handle: 'quentin' })).status).toBe(201);
  });

  it('nobody who has it later finds anything of the one before', async () => {
    await start({}, 'quentin');
    const png = fs.readFileSync(new URL('../support/pictures/small.png', import.meta.url));
    let push!: (chunk: Uint8Array | null) => void;
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (push = (chunk) => (chunk ? controller.enqueue(chunk) : controller.close())) });
    // A picture is still on its way when the account goes.
    const uploading = world.request('PUT', '/api/assets/background', { as: 'quentin', raw: body, headers: { 'content-type': 'image/png' } });
    push(new Uint8Array(png.subarray(0, 100)));
    expect((await (await world.signedIn('quentin')).api('DELETE', '/api/me', { password: PASSWORD, handle: 'quentin' })).status).toBe(202);
    await gone(world, 'quentin');
    push(new Uint8Array(png.subarray(100)));
    push(null);
    expect((await uploading).status).toBe(401);
    expect(tracesOf(world, 'quentin')).toEqual([]);
    await world.pass(366 * DAY_MS);
    await world.restart();
    const code = await invite(world, 'quentin');
    expect((await signUp(await proven(world, 'someone.else@example.org', { code }), { handle: 'quentin' })).status).toBe(201);
    await world.session('quentin');
    expect((await world.api('GET', '/api/assets', { as: 'quentin' })).body.background).toBeNull();
    expect((await accept(world, code)).status).toBe(404);
  });
});
