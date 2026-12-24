// Who is offered a mailbox: whoever comes to a server that has them, and never a page account, as all who
// manage the page would have its assistant read it.

import { afterEach, expect, test } from 'vitest';
import { refusal } from '../support/database-world.ts';
import { fakeEncrypted } from '../support/runner-key.ts';
import type { SigninOptions } from '../support/types.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

test('the sign-in page says whether the server offers them', async () => {
  for (const [MAILBOXES, offered] of [['on', true], ['off', undefined]] as const) {
    const world = await createWorld({ env: { MAILBOXES } });
    expect((await world.api<SigninOptions>('GET', '/api/signin/options')).body.mailboxes).toBe(offered);
  }
});

test('a page account has none, whoever acts for it', async () => {
  const world = await createWorld({ env: { MAILBOXES: 'on' } });
  await world.addUser('alice');
  const own = world.cookieOf('alice');
  const cookie = await world.session('alice');
  const asClub = (method: string, path: string, body?: unknown) => world.api(method, path, { headers: { cookie }, body });
  expect((await asClub('POST', '/api/page-accounts', { handle: 'club', name: 'Club Example' })).status).toBe(201);
  expect((await asClub('POST', '/api/session/act-as', { handle: 'club' })).status).toBe(200);
  for (const [method, path, body] of [
    ['GET', '/api/mailbox', undefined],
    ['PUT', '/api/mailbox', { server: 'imap.example.org', ...fakeEncrypted(40) }],
    ['POST', '/api/mailbox/test', undefined],
    ['DELETE', '/api/mailbox', undefined],
  ] as const) {
    expect(refusal(await asClub(method, path, body)), `${method} ${path}`).toEqual([403, 'mailbox_not_for_page_account']);
  }
  expect((await world.api('GET', '/api/mailbox', { headers: { cookie: own } })).status, 'her own').toBe(200);
});
