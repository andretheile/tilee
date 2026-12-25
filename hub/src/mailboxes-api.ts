// The mailbox a person connects for their assistant to read in their workspace (MAILBOXES=on, server
// mode; without it none of these paths exists and each answers 404). The user name and the app
// password never reach the hub in a form it can read: the page seals them for the runner's key, as
// it seals a secret's value, the hub checks the size and shape of what arrives, writes it once to the
// runner's trigger stream and keeps the server's name and the time once the runner said it took it
// (mailboxes.ts).
//
//   GET    /api/mailbox             what is connected, and the runner's key (session)
//   PUT    /api/mailbox             connects it, or replaces the one there (session): `mail-set`
//   POST   /api/mailbox/test        one try of it (session): `mail-test`
//   DELETE /api/mailbox             forgets it (session): `mail-delete`
//   PUT    /api/workspace/mailbox   the runner: what it holds, at every connection and after every change (workspace token)
//
// Each of the person's paths waits for the runner's answer (at most the triggers' 60 seconds) and
// answers with it and with what the hub keeps then. Only a session reaches them (auth.ts), only for the
// person's own account (never a page account they act for, as passkeys and sign-ins are their own),
// only with a workspace that runs with separate users (as secrets). No answer, log line or event
// here carries any part of the sealed bytes, and the hub logs nothing of a mailbox at all.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { checkEncryptedCode, type CodeLimit } from './agents-api.ts';
import { authEnded, type Env } from './auth.ts';
import { workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody, bodyMax, workspaceOffline } from './http.ts';
import { keepMailbox, mailboxOf } from './mailboxes.ts';
import { secretsRefusal } from './secrets-api.ts';
import { MAIL_SERVER_PATTERN, MAILBOX_CIPHERTEXT_MAX_BYTES } from '@tilee/rules/mail';
import type { MailboxAnswer, MailboxResponse } from './shared/types.ts';
import type { TriggerRecord } from './triggers.ts';

const MAILBOX_LIMIT: CodeLimit = {
  maxBytes: MAILBOX_CIPHERTEXT_MAX_BYTES,
  tooLarge: 'mailbox_too_large',
  invalid: 'invalid_mailbox',
  message: 'the user name and the password may have at most 4 KB together',
};

/** The whole request: the server's name, the sealed bytes in base64url, the page's key and the iv. */
const MAILBOX_BODY_MAX = 8 * 1024;

const reportSchema = z.strictObject(
  {
    mailbox: z
      .strictObject(
        {
          server: z.string().regex(MAIL_SERVER_PATTERN, { error: 'server is a host name in lower case, such as imap.example.org' }),
          setAt: z.iso.datetime({ offset: true, error: 'setAt must be an ISO 8601 date and time with a time zone' }),
          refused: z.boolean({ error: 'refused must be true or false' }),
        },
        { error: 'mailbox is { "server", "setAt", "refused" } and nothing else' },
      )
      .nullable(),
  },
  { error: 'expected { "mailbox": { "server", "setAt", "refused" } | null } and nothing else' },
);

export function registerMailboxRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server || !ctx.config.mailboxes) return;
  const server: ServerParts = ctx.server;
  const { bus } = ctx;

  /**
   * The mailbox is the person's own: never a page account's, whose workspace every manager's
   * assistant reads (the 403), and never on a board kept on the hub, which has no workspace (the 409).
   */
  const notHere = (c: Context<Env>, user: string): Response | null => {
    const account = server.accounts.user(user);
    if (c.get('actor') !== user || account?.kind !== 'person') {
      return apiError(c, 403, 'mailbox_not_for_page_account', 'a mailbox is for your own account only: stop acting for the page account first');
    }
    return account.workspaceMode === 'hub' ? apiError(c, 409, 'no_workspace', 'your board has no workspace, and a mailbox is read in one') : null;
  };

  /** Sends `trigger` and answers with the runner's word, or says the workspace is not there. */
  const relay = async (c: Context<Env>, user: string, record: TriggerRecord | null): Promise<Response> => {
    if (!record) return workspaceOffline(c);
    const settled = server.triggers.settled(user, record.id);
    const outcome = settled ? (await settled).outcome : null;
    // What the answer changed was asked for before this (mailAnswered).
    const own = await server.accountRecords.of(user);
    await own.saved();
    const { ok, message, messageSaid } = outcome ?? { ok: false, message: '' };
    return c.json({ ok, message, ...(messageSaid ? { messageSaid } : {}), mailbox: mailboxOf(own) } satisfies MailboxAnswer);
  };

  /** Whether the workspace can be given a mailbox now (woken first), and the 409 when not. */
  const ready = async (c: Context<Env>, user: string): Promise<Response | null> => {
    const none = notHere(c, user);
    if (none) return none;
    await server.sleep.awake(user, 'secret');
    return secretsRefusal(c, server, await server.accountRecords.of(user));
  };

  app.get('/api/mailbox', async (c) => {
    const user = c.get('user');
    const none = notHere(c, user);
    if (none) return none;
    const own = await server.accountRecords.of(user);
    const state = server.secretReports.state(own);
    const workspace = workspaceStatus(server, user);
    const body: MailboxResponse = {
      available: state.available,
      reason: state.available ? null : state.reason,
      mailbox: mailboxOf(own),
      // The key of the runner that is connected now, and no other.
      publicKey: state.available && workspace.online ? state.publicKey : null,
      workspace,
    };
    return c.json(body);
  });

  app.put(
    '/api/mailbox',
    bodyMax(MAILBOX_BODY_MAX, MAILBOX_LIMIT.message, MAILBOX_LIMIT.tooLarge),
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return apiError(c, 400, MAILBOX_LIMIT.invalid, 'expected { "server", "ephemeralKey", "iv", "ciphertext" }');
      const { server: name, ...sealed } = raw as Record<string, unknown>;
      if (typeof name !== 'string' || !MAIL_SERVER_PATTERN.test(name)) return apiError(c, 400, 'invalid_server', 'the server is a host name in lower case, such as imap.example.org');
      const check = checkEncryptedCode(sealed, MAILBOX_LIMIT);
      if (!check.ok) return apiError(c, check.status, check.code, check.message);
      const user = c.get('user');
      const refusal = await ready(c, user);
      if (refusal) return refusal;
      // Relayed once, kept nowhere: the trigger's record holds the server's name only (triggers.ts).
      return relay(c, user, server.triggers.send(user, { type: 'mail-set', server: name, ...check.code }));
    },
  );

  app.post('/api/mailbox/test', async (c) => {
    const user = c.get('user');
    const refusal = await ready(c, user);
    if (refusal) return refusal;
    if (!mailboxOf(await server.accountRecords.of(user))) return apiError(c, 409, 'no_mailbox', 'no mailbox is connected');
    return relay(c, user, server.triggers.send(user, { type: 'mail-test' }));
  });

  app.delete('/api/mailbox', async (c) => {
    const user = c.get('user');
    const refusal = await ready(c, user);
    if (refusal) return refusal;
    return relay(c, user, server.triggers.send(user, { type: 'mail-delete' }));
  });

  // The runner: what it holds. What the hub keeps follows it, also a refusal at an agent's use (the page
  // then asks for the password anew) and, after a new workspace token, the new runner's file or none.
  app.put('/api/workspace/mailbox', bodyMax(1024, 'the body may have at most 1 KB'), async (c) => {
    const body = await readBody(c, reportSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const changed = keepMailbox(own, body.mailbox, Date.now());
    await own.saved();
    if (changed) bus.publish(user, { event: 'mailbox', data: {} });
    return c.json({ ok: true });
  });
}
