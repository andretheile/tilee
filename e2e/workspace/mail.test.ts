// The mailbox that a person connects for their assistant: sealed at the page, kept by the runner alone, read by a helper
// that is a user of its own, and never changed. So these tests are for the runner in its container. The mail server is a
// stand-in (support/mail-server.ts); what the hub keeps of a mailbox see ../api/workbench/mailbox.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptMailbox } from '../../shell/src/login-crypto.ts';
import type { MailboxAnswer, MailboxResponse, SecretsResponse } from '../api/support/types.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import type { Chat } from './support/chat.ts';
import { asAlice, atHomeOn } from './support/home.ts';
import { MailServer, PASSWORD, planFolder, SERVER, USER } from './support/mail-server.ts';
import type { Page } from './support/page.ts';
import { APART, closeWorkspaces, type Workspace } from './support/workspace.ts';

const FILE = '/home/runner/.board/mail.json';
const PLAN = 'Day;Duty\n1;F\n2;S\n';

let world: World;
let workspace: Workspace;
let page: Page;
let chat: Chat;
let server: MailServer;

const mailbox = async () => (await page.get<MailboxResponse>('/api/mailbox')).mailbox;
/** What the page seals the sign-in with, for this start of the workspace. */
const key = async () => waitFor(async () => (await page.get<SecretsResponse>('/api/secrets')).publicKey ?? undefined);
const asks = (method: string, path = '/api/mailbox', body?: unknown): Promise<MailboxAnswer> => asAlice(world, method, path, body) as Promise<MailboxAnswer>;
const connect = async (password = PASSWORD, name = SERVER) => asks('PUT', '/api/mailbox', { server: name, ...(await encryptMailbox(name, USER, password, await key())) });
const tries = () => asks('POST', '/api/mailbox/test');

/** An agent of hers has this script run by its shell: what it printed. */
async function has(script: string, conversation: 'builder' | 'assistant' = 'assistant'): Promise<string> {
  await workspace.sh(`cat > /files/do.sh <<'END'\nmail() { bin/board mail "$@" 2>&1; }\n${script}\nEND`);
  return (await (await chat.says('Look at my mail [fake:run /files/do.sh]', conversation)).answer()).text;
}
const internet = (assistant: string, sites: string[] = []) => asAlice(world, 'PUT', '/api/agents/models', { internet: { assistant, sites } });

describe.skipIf(!APART)('a mailbox', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    server = await MailServer.open(planFolder('Plan Januar.txt', Buffer.from(PLAN)));
    ({ world, workspace, page, chat } = await atHomeOn(await createWorld({ env: { MAILBOXES: 'on' } }), 'claude'));
    await workspace.stop();
    workspace.mailServer = server;
    await workspace.start();
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
    await server.close();
  });

  test('is connected at the page, tried, and forgotten, and only the runner has the sign-in', async () => {
    expect(await connect(' \n')).toMatchObject({ ok: false, message: 'The password is empty, longer than 1 KB or has a line break in it. Nothing was stored.' });
    expect(await connect()).toMatchObject({ ok: true, mailbox: { server: SERVER, refused: false } });
    expect(await tries()).toMatchObject({ ok: true, message: `${SERVER} took the sign-in, and the inbox can be read.` });
    // A provider locks an account that keeps trying, whatever is entered in between.
    await connect();
    expect((await tries()).message).toMatch(/^The mailbox was tried less than a minute ago; try again in \d+ seconds\.$/);
    expect(server.logins).toBe(1);

    expect(await workspace.asRoot(`stat -c '%U:%G %a' ${FILE}`)).toBe('runner:runner 600\n');
    expect(await workspace.asRoot(`grep -rlsF '${PASSWORD}' /workspace /files /home /tmp /run/board || true`)).toBe(`${FILE}\n`);
    expect(workspace.log.join('\n')).not.toMatch(/correct horse|bob@example/);

    await workspace.stop();
    await workspace.start();
    expect(await has('bin/board connections')).toContain(`Mail: ${SERVER}, connected`);
    expect(await asks('DELETE')).toMatchObject({ ok: true, mailbox: null });
    expect(await workspace.asRoot(`ls ${FILE} 2> /dev/null || echo none`)).toBe('none\n');
    expect(await has('mail folders')).toContain('No mailbox is connected.');
  });

  test('is read by the commands of the assistant and of nobody else, and nothing in it changes', async () => {
    await connect();
    const seen = await has(`bin/board connections
mail folders
mail list --limit 2
mail search invoice --since 2026-12-02
mail read 4711-12
mail read 4711-11
mail read 4711-13
mail read 4711-99
mail list --folder Nowhere`);
    for (const shown of ['This run may read it', '3 folders:', 'Work Stuff', 'INBOX: 5 mails in all', '4711-15', 'INBOX: 1 mail found', 'Über das Wetter', 'Shall we meet at noon?', '1. invoice-2026-12.pdf', '[no_message]', '[no_folder]']) {
      expect(seen).toContain(shown);
    }
    expect(seen).not.toContain('SECRET-ATTACHMENT-CONTENT');
    expect(server.changes).toEqual([]);
    expect(workspace.logged('mail.call').length).toBeGreaterThanOrEqual(6);
    expect(workspace.log.join('\n')).not.toMatch(/bob@example|correct horse|Lunch|Wetter|noon|Nowhere|invoice/);

    const before = server.logins;
    expect(await has('bin/board connections; mail list', 'builder')).toMatch(/This run may not read it: A builder run[^]*\[not_for_builder\]/);
    // An address could carry away what is in a mail.
    await internet('sites', ['news.example']);
    expect(await has('mail list')).toContain('[web_open]');
    await internet('search');
    // Only a program that has no network, which the agent's own is not.
    expect((await (await chat.says('[fake:exec /files/do.sh]', 'assistant')).answer()).text).not.toContain('5 mails');
    await workspace.sh(`mkdir -p widgets/post; cd widgets/post; echo '<p></p>' > index.html
printf '#!/bin/sh\\n../../bin/board mail list > /files/said 2>&1\\n' > refresh.sh; chmod +x refresh.sh
echo '{"version":1,"title":"Post","refresh":{"command":"./refresh.sh","every":"6h"}}' > widget.json`);
    await waitFor(async () => (await workspace.sh('cat /files/said 2> /dev/null || true')).includes('[not_for_scripts]'), 15_000);
    expect(server.logins).toBe(before);
  });

  test('gives the assistant a file that came with a mail, as if the person had attached it', async () => {
    await connect();
    const saved = await has(`mail search Station --folder Plans
mail save 812-1 1 --folder Plans
mail save 812-1 2 --folder Plans
mail save 4711-13 1`);
    const path = /\/files\/uploads\/[\d-]+\/Plan Januar\.csv/.exec(saved)?.[0];
    expect(saved).toContain('812-1');
    expect(path, saved).toBeDefined();
    expect(saved).toContain(`Saved (csv, ${PLAN.length} bytes)`);
    expect(saved).toContain('[no_attachment]');
    expect(await workspace.asRoot(`stat -c '%U %a' '${path}'; cat '${path}'`)).toBe(`work 644\n${PLAN}`);
    expect(server.changes).toEqual([]);
    expect(workspace.log.join('\n')).not.toMatch(/Januar|Station/);
  });

  test('asks nothing more of a server that refused the sign-in, until that is entered anew', async () => {
    await connect('an old password');
    expect(await has('mail list; mail folders; bin/board connections')).toMatch(/refused the user name or password\. Nothing[^]*\[mail_refused\][^]*so nothing is tried again[^]*the server refused/);
    expect(server.logins).toBe(1);
    await waitFor(async () => (await mailbox())?.refused);
    expect(await connect()).toMatchObject({ mailbox: { refused: false } });
    expect(await has('mail list')).toContain('INBOX: 5 mails in all');

    server.takes('a new password');
    expect(await tries()).toMatchObject({ ok: false, message: expect.stringContaining('refused the user name or password'), mailbox: { refused: true } });
  });
});
