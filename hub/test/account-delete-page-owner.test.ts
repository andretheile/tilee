// The owner of a page account: its longest-standing manager. Only the owner removes another manager
// or deletes it; any manager but the last leaves; a person's own deletion takes them off what they
// manage with others at once, and nothing is handed to anyone or mailed. Here: who the owner is, the
// refusals, and the ways a manager might use page accounts against others, against that rule.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin, runDeleteAccount } from '../src/admin-commands.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';

const TIMES = { logoutMs: 300, syncMs: 50, keepMs: 0, removeWaitMs: 60_000, inventoryWaitMs: 0, checkpointMs: 50 };
const DAY = 24 * 60 * 60 * 1000;
const worlds: MailWorld[] = [];

afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
afterAll(removeTempDirs);

async function pageWorld(people: string[], options: { maxPageAccounts?: number; perHour?: number } = {}): Promise<MailWorld> {
  const w = await createMailWorld({
    config: { registration: 'invite', pages: true, maxPageAccounts: options.maxPageAccounts ?? 5 },
    ...(options.perHour ? { mail: { perHour: options.perHour } } : {}),
    hub: { deletionTimes: TIMES },
  });
  worlds.push(w);
  for (const p of people) {
    await w.person(p, `${p}@example.org`);
    w.session(p);
  }
  return w;
}

const accountsOf = (w: MailWorld) => w.hub.context.server!.accounts;
const managersOf = (w: MailWorld, account: string) => accountsOf(w).managers(idFor(account)).map((m) => m.id);
const pagesOf = (w: MailWorld, person: string) => accountsOf(w).managedBy(idFor(person)).map((a) => a.handle).sort();
const make = async (w: MailWorld, by: string, handle: string) => expect((await w.api('POST', '/api/page-accounts', { as: by, body: { handle, name: 'A page' } })).status).toBe(201);
const add = async (w: MailWorld, by: string, handle: string, who: string) => expect((await w.api('PUT', `/api/page-accounts/${handle}/managers/${who}`, { as: by })).status).toBe(200);
const remove = (w: MailWorld, by: string, handle: string, who: string) => w.api('DELETE', `/api/page-accounts/${handle}/managers/${who}`, { as: by });
const deleteOwn = (w: MailWorld, who: string, pageAccounts?: string[]) => w.api('DELETE', '/api/me', { as: who, body: { password: PASSWORD, handle: who, ...(pageAccounts ? { pageAccounts } : {}) } });
const deleteAlone = (w: MailWorld, by: string, handle: string) => w.api('DELETE', `/api/page-accounts/${handle}`, { as: by, body: { password: PASSWORD, handle } });
const answer = (res: { status: number; body: any }) => [res.status, res.body.error?.code];
/** The owner as the list of the person's page accounts says it. */
const listedOwner = async (w: MailWorld, as: string, account: string) => {
  const list = await w.api('GET', '/api/page-accounts', { as });
  return (list.body.accounts as { handle: string; owner?: string; managers: { handle: string }[] }[]).find((a) => a.handle === account);
};
/** Moves `who`'s start on `account` back by `days`, as if they had managed it that long. */
const managedFor = (w: MailWorld, account: string, who: string, days: number) =>
  w.hub.context.server!.db.prepare('UPDATE page_managers SET added_at = ? WHERE account_id = ? AND manager_id = ?').run(new Date(Date.now() - days * DAY).toISOString(), idFor(account), idFor(who));
/** Every mail to a person, and the log's lines of mails about managers, which the hub never sends. */
const subjectsTo = async (w: MailWorld, person: string) => (await w.mailsTo(`${person}@example.org`)).map((m) => m.subject);
const managerMailLines = (w: MailWorld) => w.log.filter((line) => line.includes('manager-') || line.includes('handed-back'));

// --- who the owner is ----------------------------------------------------------------------------

describe('the owner is the longest-standing manager', () => {
  it('the maker owns it; when the maker leaves, the next longest-standing does; one added again counts from then; a tie goes to the earlier row', async () => {
    const w = await pageWorld(['rosa', 'quentin', 'anna']);
    await make(w, 'rosa', 'club');
    await add(w, 'rosa', 'club', 'quentin');
    await add(w, 'quentin', 'club', 'anna');
    expect(accountsOf(w).ownerOf(idFor('club'))).toBe(idFor('rosa'));
    // The list says it, to every manager, and puts the owner first.
    expect(await listedOwner(w, 'anna', 'club')).toMatchObject({ owner: 'rosa', managers: [{ handle: 'rosa' }, { handle: 'quentin' }, { handle: 'anna' }] });
    // rosa leaves: quentin, added before anna, is the owner.
    expect((await remove(w, 'rosa', 'club', 'rosa')).status).toBe(200);
    expect(accountsOf(w).ownerOf(idFor('club'))).toBe(idFor('quentin'));
    // quentin adds rosa again: she counts from now, behind anna.
    await add(w, 'quentin', 'club', 'rosa');
    expect(await listedOwner(w, 'rosa', 'club')).toMatchObject({ owner: 'quentin', managers: [{ handle: 'quentin' }, { handle: 'anna' }, { handle: 'rosa' }] });
    // The same start: the earlier row wins; an earlier start wins outright.
    const db = w.hub.context.server!.db;
    const quentinsStart = (db.prepare(`SELECT added_at FROM page_managers WHERE account_id = '${idFor('club')}' AND manager_id = '${idFor('quentin')}'`).get() as { added_at: string }).added_at;
    db.prepare(`UPDATE page_managers SET added_at = ? WHERE account_id = '${idFor('club')}' AND manager_id = '${idFor('anna')}'`).run(quentinsStart);
    expect(accountsOf(w).ownerOf(idFor('club'))).toBe(idFor('quentin'));
    managedFor(w, 'club', 'anna', 30);
    expect(accountsOf(w).ownerOf(idFor('club'))).toBe(idFor('anna'));
  });

  it('a person\'s deletion takes them off at once, and the next manager owns it; a suspended owner stays the owner', async () => {
    const w = await pageWorld(['rosa', 'quentin', 'sam', 'bob']);
    await make(w, 'rosa', 'club');
    await add(w, 'rosa', 'club', 'quentin');
    // rosa's own deletion: club has another manager, so it is not hers to name; she is off it in the mark's step.
    expect((await deleteOwn(w, 'rosa')).status).toBe(202);
    expect(managersOf(w, 'club')).toEqual([idFor('quentin')]);
    expect(accountsOf(w).ownerOf(idFor('club'))).toBe(idFor('quentin'));
    await w.hub.context.server!.deletions.settled();
    expect(await listedOwner(w, 'quentin', 'club')).toMatchObject({ owner: 'quentin', managers: [{ handle: 'quentin' }] });
    // A suspended owner stays the owner: the others leave, and remove or delete nothing.
    await make(w, 'sam', 'samsclub');
    await add(w, 'sam', 'samsclub', 'bob');
    accountsOf(w).setSuspended(idFor('sam'), true);
    expect(accountsOf(w).ownerOf(idFor('samsclub'))).toBe(idFor('sam'));
    expect(answer(await remove(w, 'bob', 'samsclub', 'sam'))).toEqual([403, 'not_owner']);
    expect(answer(await deleteAlone(w, 'bob', 'samsclub'))).toEqual([403, 'not_owner']);
    expect((await remove(w, 'bob', 'samsclub', 'bob')).status).toBe(200);
    expect(managersOf(w, 'samsclub')).toEqual([idFor('sam')]);
  });
});

// --- what only the owner does --------------------------------------------------------------------

describe('only the owner removes another manager or deletes the page account', () => {
  it('another manager adds, leaves, and gets not_owner for removing someone or deleting it; the owner removes and, alone, deletes; the last never leaves', async () => {
    const w = await pageWorld(['rosa', 'quentin', 'anna']);
    await make(w, 'rosa', 'club');
    await add(w, 'rosa', 'club', 'quentin');
    // Any manager adds.
    await add(w, 'quentin', 'club', 'anna');
    const refused = await remove(w, 'quentin', 'club', 'anna');
    expect(answer(refused)).toEqual([403, 'not_owner']);
    expect(refused.body.error.message).toContain('only the owner');
    expect(answer(await remove(w, 'quentin', 'club', 'rosa'))).toEqual([403, 'not_owner']);
    expect(answer(await deleteAlone(w, 'quentin', 'club'))).toEqual([403, 'not_owner']);
    expect(managersOf(w, 'club')).toEqual([idFor('rosa'), idFor('quentin'), idFor('anna')]);
    // He leaves; the owner removes anna; with others there she does not delete it; alone she does.
    expect((await remove(w, 'quentin', 'club', 'quentin')).status).toBe(200);
    expect(answer(await deleteAlone(w, 'rosa', 'club'))).toEqual([409, 'other_managers']);
    expect((await remove(w, 'rosa', 'club', 'anna')).status).toBe(200);
    expect(answer(await remove(w, 'rosa', 'club', 'rosa'))).toEqual([409, 'last_manager']);
    expect((await deleteAlone(w, 'rosa', 'club')).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(accountsOf(w).user(idFor('club'))).toBeNull();
    // Nobody was mailed about any of it.
    await w.settle();
    for (const who of ['quentin', 'anna']) expect(await subjectsTo(w, who)).toEqual([]);
    expect(managerMailLines(w)).toEqual([]);
  });

  it('the admin CLI is bound by neither: it adds a manager and deletes a page account whoever manages it', async () => {
    const w = await pageWorld(['rosa', 'quentin']);
    await make(w, 'rosa', 'club');
    expect(runAdmin(['page-account', 'club', '--manager', 'quentin'], w.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    expect(managersOf(w, 'club')).toEqual([idFor('rosa'), idFor('quentin')]);
    const code = await runDeleteAccount(['club'], w.hub.config, { out: () => {}, err: () => {}, in: () => 'club\n' }, { waitMs: 5_000, pollMs: 20 });
    expect(code).toBe(0);
    await w.hub.context.server!.deletions.settled();
    expect(accountsOf(w).user(idFor('club'))).toBeNull();
  });
});

// --- a manager who uses page accounts against others ----------------------------------------------

describe('a manager against the owner, mails by adding and removing, a page account left to someone', () => {
  it('quentin, whom rosa added, removes neither her nor anna and cannot delete rosa\'s page account; nobody is mailed', async () => {
    const w = await pageWorld(['rosa', 'quentin', 'anna']);
    await make(w, 'rosa', 'rosasshop');
    for (const who of ['quentin', 'anna']) await add(w, 'rosa', 'rosasshop', who);
    expect(answer(await remove(w, 'quentin', 'rosasshop', 'rosa'))).toEqual([403, 'not_owner']);
    expect(answer(await remove(w, 'quentin', 'rosasshop', 'anna'))).toEqual([403, 'not_owner']);
    expect(answer(await deleteAlone(w, 'quentin', 'rosasshop'))).toEqual([403, 'not_owner']);
    expect(managersOf(w, 'rosasshop')).toEqual([idFor('rosa'), idFor('quentin'), idFor('anna')]);
    expect(accountsOf(w).deletions()).toEqual([]);
    await w.settle();
    for (const who of ['rosa', 'anna']) expect(await subjectsTo(w, who)).toEqual([]);
  });

  it('eve adds and removes rosa 8 times on her own page account (MAIL_PER_HOUR 8): rosa gets no mail at all', async () => {
    const w = await pageWorld(['eve', 'rosa'], { perHour: 8 });
    await make(w, 'eve', 'evesown');
    for (let i = 0; i < 8; i++) {
      await add(w, 'eve', 'evesown', 'rosa');
      expect((await remove(w, 'eve', 'evesown', 'rosa')).status).toBe(200);
    }
    await w.settle();
    expect(await subjectsTo(w, 'rosa')).toEqual([]);
    expect(managerMailLines(w)).toEqual([]);
  });

  it('a stranger makes a page account, adds quentin and leaves: he owns it, deletes it at once, and his own deletion names it like any other', async () => {
    const w = await pageWorld(['eve', 'quentin']);
    await make(w, 'eve', 'trap');
    await add(w, 'eve', 'trap', 'quentin');
    expect((await remove(w, 'eve', 'trap', 'eve')).status).toBe(200);
    expect(await listedOwner(w, 'quentin', 'trap')).toMatchObject({ owner: 'quentin' });
    // Unnamed, his own deletion is refused, as he is its last manager, with nothing handed to anyone.
    const unnamed = await deleteOwn(w, 'quentin');
    expect(answer(unnamed)).toEqual([409, 'last_manager']);
    expect(unnamed.body).toEqual({ error: expect.objectContaining({ code: 'last_manager' }), pageAccounts: ['trap'] });
    // Alone, at once.
    expect((await deleteAlone(w, 'quentin', 'trap')).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(accountsOf(w).user(idFor('trap'))).toBeNull();
    // A second trap goes with his own account when he names it.
    await make(w, 'eve', 'traptwo');
    await add(w, 'eve', 'traptwo', 'quentin');
    expect((await remove(w, 'eve', 'traptwo', 'eve')).status).toBe(200);
    expect((await deleteOwn(w, 'quentin', ['traptwo'])).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(accountsOf(w).user(idFor('traptwo'))).toBeNull();
    expect(pagesOf(w, 'eve')).toEqual([]);
  });
});

describe('page accounts made to tie others down or to take them, against the owner\'s rule', () => {
  it('eve adds vera to two page accounts and removes her at once, then deletes herself: vera gets nothing, both go with eve', async () => {
    const w = await pageWorld(['eve', 'vera'], { maxPageAccounts: 2 });
    await make(w, 'vera', 'verasown');
    for (const handle of ['dumpone', 'dumptwo']) {
      await make(w, 'eve', handle);
      await add(w, 'eve', handle, 'vera');
      expect((await remove(w, 'eve', handle, 'vera')).status).toBe(200);
    }
    const unnamed = await deleteOwn(w, 'eve');
    expect(unnamed.body).toEqual({ error: expect.objectContaining({ code: 'last_manager' }), pageAccounts: ['dumpone', 'dumptwo'] });
    expect((await deleteOwn(w, 'eve', ['dumpone', 'dumptwo'])).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(pagesOf(w, 'vera')).toEqual(['verasown']);
  });

  it('wanda leaves eve\'s page account by herself: eve\'s deletion gives her nothing', async () => {
    const w = await pageWorld(['eve', 'wanda']);
    await make(w, 'eve', 'unwanted');
    await add(w, 'eve', 'unwanted', 'wanda');
    managedFor(w, 'unwanted', 'eve', 31);
    managedFor(w, 'unwanted', 'wanda', 30);
    expect((await remove(w, 'wanda', 'unwanted', 'wanda')).status).toBe(200);
    expect(answer(await deleteOwn(w, 'eve'))).toEqual([409, 'last_manager']);
    expect((await deleteOwn(w, 'eve', ['unwanted'])).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(pagesOf(w, 'wanda')).toEqual([]);
  });

  it('evetwo leaves, eve removes xavier, eve deletes the page account at once: xavier gets nothing and is not stuck', async () => {
    const w = await pageWorld(['eve', 'evetwo', 'xavier']);
    await make(w, 'eve', 'stuck');
    await add(w, 'eve', 'stuck', 'evetwo');
    await add(w, 'eve', 'stuck', 'xavier');
    expect((await remove(w, 'evetwo', 'stuck', 'evetwo')).status).toBe(200);
    expect((await remove(w, 'eve', 'stuck', 'xavier')).status).toBe(200);
    expect((await deleteAlone(w, 'eve', 'stuck')).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(pagesOf(w, 'xavier')).toEqual([]);
  });

  it('eve cannot remove rosa from the page account rosa made; eve\'s own deletion takes eve off it, and rosa keeps it within her limit', async () => {
    const w = await pageWorld(['eve', 'rosa'], { maxPageAccounts: 2 });
    await make(w, 'rosa', 'rosasown');
    await make(w, 'rosa', 'rosaandeve');
    await add(w, 'rosa', 'rosaandeve', 'eve');
    expect(answer(await remove(w, 'eve', 'rosaandeve', 'rosa'))).toEqual([403, 'not_owner']);
    // rosa is at her limit, so nobody can fill her last place.
    await make(w, 'eve', 'fillerone');
    expect((await w.api('PUT', '/api/page-accounts/fillerone/managers/rosa', { as: 'eve' })).status).toBe(409);
    expect((await deleteOwn(w, 'eve', ['fillerone'])).status).toBe(202);
    expect(managersOf(w, 'rosaandeve')).toEqual([idFor('rosa')]);
    await w.hub.context.server!.deletions.settled();
    expect(pagesOf(w, 'rosa')).toEqual(['rosaandeve', 'rosasown']);
    await w.settle();
    expect(await subjectsTo(w, 'rosa')).toEqual([]);
  });

  it('sam made it; eve cannot remove him; suspended, he stays its owner; eve\'s deletion takes her off and leaves it with him', async () => {
    const w = await pageWorld(['eve', 'sam']);
    await make(w, 'sam', 'samsclub');
    await add(w, 'sam', 'samsclub', 'eve');
    expect(answer(await remove(w, 'eve', 'samsclub', 'sam'))).toEqual([403, 'not_owner']);
    accountsOf(w).setSuspended(idFor('sam'), true);
    expect(accountsOf(w).ownerOf(idFor('samsclub'))).toBe(idFor('sam'));
    expect(answer(await deleteAlone(w, 'eve', 'samsclub'))).toEqual([403, 'not_owner']);
    expect((await deleteOwn(w, 'eve')).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(managersOf(w, 'samsclub')).toEqual([idFor('sam')]);
  });
});

describe('managers who act together, or remove and add someone again, against the owner\'s rule', () => {
  it('evetwo makes trap and adds eve and vera: eve cannot remove evetwo; left alone with it, vera owns it and deletes it at once', async () => {
    const w = await pageWorld(['eve', 'evetwo', 'vera'], { maxPageAccounts: 2 });
    await make(w, 'vera', 'verasown');
    await make(w, 'evetwo', 'trap');
    await add(w, 'evetwo', 'trap', 'eve');
    await add(w, 'evetwo', 'trap', 'vera');
    expect(answer(await remove(w, 'eve', 'trap', 'evetwo'))).toEqual([403, 'not_owner']);
    // The others leave instead: then vera, its last manager, is its owner.
    expect((await remove(w, 'evetwo', 'trap', 'evetwo')).status).toBe(200);
    expect(accountsOf(w).ownerOf(idFor('trap'))).toBe(idFor('eve'));
    expect((await remove(w, 'eve', 'trap', 'eve')).status).toBe(200);
    expect(await listedOwner(w, 'vera', 'trap')).toMatchObject({ owner: 'vera', managers: [{ handle: 'vera' }] });
    expect(answer(await remove(w, 'vera', 'trap', 'vera'))).toEqual([409, 'last_manager']);
    expect((await deleteAlone(w, 'vera', 'trap')).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(accountsOf(w).user(idFor('trap'))).toBeNull();
  });

  it('eve removes rosa from three page accounts of her own: no mail; from the one rosa made she cannot', async () => {
    const w = await pageWorld(['eve', 'rosa']);
    await make(w, 'rosa', 'rosasown');
    await add(w, 'rosa', 'rosasown', 'eve');
    for (const handle of ['eone', 'etwo', 'ethree']) {
      await make(w, 'eve', handle);
      await add(w, 'eve', handle, 'rosa');
      expect((await remove(w, 'eve', handle, 'rosa')).status).toBe(200);
    }
    expect(answer(await remove(w, 'eve', 'rosasown', 'rosa'))).toEqual([403, 'not_owner']);
    expect(answer(await deleteAlone(w, 'eve', 'rosasown'))).toEqual([403, 'not_owner']);
    await w.settle();
    expect(await subjectsTo(w, 'rosa')).toEqual([]);
    expect(managerMailLines(w)).toEqual([]);
  });

  it('eve keeps vera 8 days, removes her, adds her back and removes her again: nothing holds, eve deletes it at once, vera is not mailed', async () => {
    const w = await pageWorld(['eve', 'vera']);
    await make(w, 'eve', 'sticky');
    await add(w, 'eve', 'sticky', 'vera');
    managedFor(w, 'sticky', 'eve', 9);
    managedFor(w, 'sticky', 'vera', 8);
    expect((await remove(w, 'eve', 'sticky', 'vera')).status).toBe(200);
    await add(w, 'eve', 'sticky', 'vera');
    expect((await remove(w, 'eve', 'sticky', 'vera')).status).toBe(200);
    expect((await deleteAlone(w, 'eve', 'sticky')).status).toBe(202);
    await w.settle();
    expect(await subjectsTo(w, 'vera')).toEqual([]);
  });

  it('rosa made it, eve and evetwo manage it beside her: neither removes anyone but themselves, and eve\'s deletion leaves it with rosa and evetwo', async () => {
    const w = await pageWorld(['eve', 'evetwo', 'rosa']);
    await make(w, 'rosa', 'rosasown');
    await add(w, 'rosa', 'rosasown', 'eve');
    await add(w, 'eve', 'rosasown', 'evetwo');
    managedFor(w, 'rosasown', 'evetwo', 8);
    managedFor(w, 'rosasown', 'rosa', 9);
    expect(accountsOf(w).ownerOf(idFor('rosasown'))).toBe(idFor('rosa'));
    expect(answer(await remove(w, 'eve', 'rosasown', 'rosa'))).toEqual([403, 'not_owner']);
    expect(answer(await remove(w, 'eve', 'rosasown', 'evetwo'))).toEqual([403, 'not_owner']);
    expect(answer(await remove(w, 'evetwo', 'rosasown', 'rosa'))).toEqual([403, 'not_owner']);
    expect((await deleteOwn(w, 'eve')).status).toBe(202);
    await w.hub.context.server!.deletions.settled();
    expect(managersOf(w, 'rosasown')).toEqual([idFor('rosa'), idFor('evetwo')]);
    expect(answer(await deleteAlone(w, 'evetwo', 'rosasown'))).toEqual([403, 'not_owner']);
  });
});
