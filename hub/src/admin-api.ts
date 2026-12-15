// The administrators' paths. New accounts: registration and the places of the server, and the
// invitations, making and withdrawing one. Accounts: every account on the hub with its address and
// where making its workspace stands, with the workspaces of deleted accounts that wait to be removed
// by hand ("Removed") and, where the server has terms of use, who has not accepted them; trying again
// to make a workspace, and deleting an account as the admin command `delete-account` does. And, on a
// server with an account at the gallery's host, the tiles proposed for everyone: each one opened,
// sent, declined and merged. And accounts without the builder: the switch per person, and whether new
// persons start with it.
//
// Every path needs a session (auth.ts: a token gets 403 `token_not_allowed`, as on every session
// path), and a session whose person is one of ADMINS (invitations.ts), also while it acts for a page
// account; anyone else gets 403 `not_admin`. Server mode only: a local hub has no such paths.
//
// The link of a new invitation is in the answer that made it and nowhere else: the hub keeps only the
// hash of its code, and neither the code nor the note ever goes to a log.

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { normalizeHandle, type InvitationRecord } from './accounts.ts';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { checkActorPassword } from './account-api.ts';
import { setBuilder } from './builder-switch.ts';
import { effectiveMaxAccounts } from './config.ts';
import { adminDeletionCheck, HANDLE_MISMATCH_WORDS, lastManagerWords, pageAccountsChangedWords, removeCommand } from './deletions.ts';
import { apiError, readCapped } from './http.ts';
import { reportedRecently } from './provisioning.ts';
import { checkInvitationNote } from './shared/names.ts';
import {
  TERMS_LIST_SHOWN,
  type AdminAccountsResponse,
  type AdminDeletionPreview,
  type AdminProposalFull,
  type Invitation,
  type NewAccountsResponse,
  type NewInvitationResponse,
  type ProposalsResponse,
} from './shared/types.ts';
import { isPlainObject } from './validate.ts';
import { CONTROL_OR_BIDI } from './library-check.ts';
import { previewUrl } from './library-api.ts';
import { parsedExample } from './library.ts';
import { PROPOSAL_LIMITS, type ProposalOutcome } from './gallery-proposals.ts';

const NOTE_BODY_MAX = 4096;

/** A body `{ [key]: boolean }` and nothing else: the boolean, or the refusal (400). */
async function switchBody(c: Context<Env>, key: string): Promise<boolean | Response> {
  const text = (await readCapped(c.req.raw, NOTE_BODY_MAX)) ?? '';
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return apiError(c, 400, 'invalid_json', 'the body must be JSON');
  }
  if (!isPlainObject(raw) || Object.keys(raw).length !== 1 || typeof raw[key] !== 'boolean') return apiError(c, 400, 'invalid_body', `the body is { "${key}": true or false }`);
  return raw[key];
}

/** An invitation as the administrators' list shows it. */
function invitationView(record: InvitationRecord): Invitation {
  return {
    id: record.id,
    note: record.note,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    state: record.state,
    endedAt: record.endedAt,
    madeBy: record.madeBy,
    handle: record.handle,
    account: record.account,
  };
}

export function registerAdminRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { config } = ctx;

  // Only an administrator gets past here. A token never reaches this (auth.ts: a session path).
  app.use('/api/admin/*', async (c, next) => {
    if (c.get('auth') !== 'session' || !server.invitations.isAdmin(c.get('actor'))) {
      return apiError(c, 403, 'not_admin', 'only the administrators of this server may do this');
    }
    return next();
  });

  const newAccountsAnswer = (): NewAccountsResponse => ({
    places: server.accounts.places(config.maxWorkspaces),
    registration: config.registration,
    invitations: server.accounts.invitations().map(invitationView),
    builder: !server.accounts.newAccountsWithoutBuilder(),
  });

  app.get('/api/admin/new-accounts', (c) => c.json(newAccountsAnswer()));

  // `{ "builder": boolean }`: whether persons who join from now on start with the builder. Existing
  // accounts keep what they have.
  app.put(
    '/api/admin/new-accounts',
    bodyLimit({ maxSize: NOTE_BODY_MAX, onError: (c) => apiError(c, 413, 'payload_too_large', `the body may have at most ${NOTE_BODY_MAX} bytes`) }),
    async (c) => {
      const raw = await switchBody(c, 'builder');
      if (raw instanceof Response) return raw;
      server.accounts.setNewAccountsWithoutBuilder(!raw);
      server.invitations.changed();
      return c.json(newAccountsAnswer());
    },
  );

  app.post(
    '/api/admin/invitations',
    bodyLimit({ maxSize: NOTE_BODY_MAX, onError: (c) => apiError(c, 413, 'payload_too_large', `the body may have at most ${NOTE_BODY_MAX} bytes`) }),
    async (c) => {
      // `{ "note"? }`; an empty body is an invitation without a note.
      const text = (await readCapped(c.req.raw, NOTE_BODY_MAX)) ?? '';
      let raw: unknown = {};
      if (text.trim()) {
        try {
          raw = JSON.parse(text);
        } catch {
          return apiError(c, 400, 'invalid_json', 'the body must be JSON');
        }
      }
      if (!isPlainObject(raw) || Object.keys(raw).some((key) => key !== 'note')) return apiError(c, 400, 'invalid_note', 'the body is { "note" }, the note optional');
      if (raw.note !== undefined && raw.note !== null && typeof raw.note !== 'string') return apiError(c, 400, 'invalid_note', 'note is text');
      const note = checkInvitationNote(raw.note as string | null | undefined);
      if (!note.ok) return apiError(c, 400, 'invalid_note', note.message);
      const made = server.accounts.createInvitation({
        handle: null,
        note: note.note,
        madeBy: c.get('actor'),
        total: config.maxWorkspaces,
        registration: config.registration,
      });
      if (!made.ok) {
        if (made.reason === 'registration_closed') return apiError(c, 409, 'registration_closed', 'invitations are switched off on this server (REGISTRATION=closed)');
        return apiError(c, 409, 'no_places_left', `all ${config.maxWorkspaces} places are taken (MAX_WORKSPACES)`);
      }
      server.invitations.changed();
      const body: NewInvitationResponse = { invitation: invitationView(made.invitation), link: `${config.publicOrigin}/invite/${made.code}` };
      return c.json(body, 201);
    },
  );

  app.delete('/api/admin/invitations/:id', (c) => {
    const result = server.accounts.withdrawInvitation(c.req.param('id') ?? '');
    if (result === 'unknown') return apiError(c, 404, 'unknown_invitation', 'there is no such invitation');
    if (result === 'ended') return apiError(c, 409, 'invitation_ended', 'this invitation was used, withdrawn or ran out already');
    // The mail codes sent for the invitation stop with it.
    server.codes?.endInvitation(result.id);
    server.invitations.changed();
    return c.json({ invitation: invitationView(result) });
  });

  // --- tiles proposed for everyone ------------------------------------------------------------

  const proposals = server.proposals;
  if (proposals) {
    /** What a send, a decline or a merge came to, as the page reads it. */
    const outcome = (c: Context<Env>, result: ProposalOutcome, failed: 'send_failed' | 'merge_failed'): Response => {
      if (result.ok) return c.json({ proposal: result.proposal });
      if (result.code === 'unknown') return apiError(c, 404, 'unknown_proposal', 'there is no such proposal');
      if (result.code === 'busy') return apiError(c, 503, 'busy', 'the hub is busy with other judgments; try again in a moment');
      if (result.code === 'failed') return c.json({ error: { code: failed, message: `the gallery's host did not do it (${result.failure.code}${result.failure.status ? ` ${result.failure.status}` : ''})` }, failure: result.failure, proposal: result.proposal }, 409);
      const message = result.code === 'sending' ? 'it is being sent now' : result.code === 'not_sent' ? 'it is not sent and open at the gallery' : 'it does not wait for an answer';
      return c.json({ error: { code: result.code, message }, state: result.state ?? null }, 409);
    };

    app.get('/api/admin/proposals', (c) => c.json({ account: proposals.account(), proposals: proposals.list() } satisfies ProposalsResponse));

    app.get('/api/admin/proposals/:id', (c) => {
      const found = proposals.one(c.req.param('id') ?? '');
      if (!found) return apiError(c, 404, 'unknown_proposal', 'there is no such proposal');
      const { user: _owner, ...proposal } = found;
      const lang = server.accounts.language(c.get('user')) ?? 'en';
      const session = c.get('session');
      const body: AdminProposalFull = {
        ...proposal,
        example: parsedExample(found.files.find((f) => f.path === 'example.json')?.content ?? 'null'),
        ...(session ? { preview: previewUrl(server, config.widgetOrigin, c.get('user'), session, 'q', found.id, found.hash.slice(0, 16), lang) } : {}),
      };
      return c.json(body);
    });

    app.post('/api/admin/proposals/:id/send', async (c) => outcome(c, await proposals.send(c.req.param('id') ?? ''), 'send_failed'));

    app.post('/api/admin/proposals/:id/merge', async (c) => outcome(c, await proposals.merge(c.req.param('id') ?? ''), 'merge_failed'));

    app.post(
      '/api/admin/proposals/:id/decline',
      bodyLimit({ maxSize: NOTE_BODY_MAX, onError: (c) => apiError(c, 413, 'payload_too_large', `the body may have at most ${NOTE_BODY_MAX} bytes`) }),
      async (c) => {
        // `{ "reason"? }`: a sentence for the person, plain text, or none.
        const text = (await readCapped(c.req.raw, NOTE_BODY_MAX)) ?? '';
        let raw: unknown = {};
        if (text.trim()) {
          try {
            raw = JSON.parse(text);
          } catch {
            return apiError(c, 400, 'invalid_json', 'the body must be JSON');
          }
        }
        if (!isPlainObject(raw) || Object.keys(raw).some((key) => key !== 'reason')) return apiError(c, 400, 'invalid_reason', 'the body is { "reason" }, the reason optional');
        if (raw.reason !== undefined && raw.reason !== null && typeof raw.reason !== 'string') return apiError(c, 400, 'invalid_reason', 'reason is text');
        const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
        if (reason.length > PROPOSAL_LIMITS.reason || CONTROL_OR_BIDI.test(reason)) {
          return apiError(c, 400, 'invalid_reason', `a reason is plain text on one line, at most ${PROPOSAL_LIMITS.reason} characters`);
        }
        return outcome(c, proposals.decline(c.req.param('id') ?? '', reason || null), 'send_failed');
      },
    );
  }

  // --- every account on the hub, and deleting one ----------------------------------------------
  //
  // The list holds every account's address, so it goes to an administrator's own session only: a
  // session that acts for a page account is the page account's, which is no administrator (403
  // `not_admin`, as for anyone else). Every answer under /api/ is `no-store` (api.ts).

  const ownSession = async (c: Context<Env>, next: () => Promise<void>) => {
    if (c.get('user') !== c.get('actor')) return apiError(c, 403, 'not_admin', 'only the administrators of this server may do this, from their own board');
    return next();
  };
  app.use('/api/admin/accounts', ownSession);
  app.use('/api/admin/accounts/*', ownSession);
  app.use('/api/admin/workspace-removals/*', ownSession);

  const accountsAnswer = (): AdminAccountsResponse => {
    const terms = server.texts.terms;
    return {
      accounts: server.accounts.adminAccounts({
        sleep: Boolean(server.provisioning),
        admins: config.admins,
        setup: (handle) => server.onboarding.workspace(handle),
        agentConnected: (handle) => server.onboarding.agentConnected(handle),
      }),
      maxAccounts: effectiveMaxAccounts(config),
      removals: server.accounts.workspaceRemovals().map((removal) => ({ ...removal, command: removeCommand(removal.handle) })),
      // Who has not accepted the terms the server has now; only where it has them.
      ...(terms ? { terms: server.accounts.personsWithoutTerms(terms.hash, TERMS_LIST_SHOWN) } : {}),
    };
  };

  app.get('/api/admin/accounts', (c) => c.json(accountsAnswer()));

  // `{ "on": boolean }`: switches a person's builder on or off (builder-switch.ts); no password, it
  // can be undone. A page account has no switch of its own (409 `not_a_person`).
  app.put(
    '/api/admin/accounts/:handle/builder',
    bodyLimit({ maxSize: NOTE_BODY_MAX, onError: (c) => apiError(c, 413, 'payload_too_large', `the body may have at most ${NOTE_BODY_MAX} bytes`) }),
    async (c) => {
      const on = await switchBody(c, 'on');
      if (on instanceof Response) return on;
      const handle = normalizeHandle(c.req.param('handle') ?? '');
      const result = setBuilder(server, ctx.bus, handle, on);
      if (!result.ok) {
        if (result.reason === 'not_found') return apiError(c, 404, 'unknown_account', `there is no account "${handle.slice(0, 40)}"`);
        return apiError(c, 409, 'not_a_person', 'a page account has no builder of its own: what counts is the person who acts for it');
      }
      return c.json(accountsAnswer());
    },
  );

  // An administrator removed the workspace of a deleted account on the server.
  app.delete('/api/admin/workspace-removals/:handle', (c) => {
    const handle = normalizeHandle(c.req.param('handle') ?? '');
    const removed = server.deletions.workspaceRemoved(handle, c.get('actor'));
    if (removed === 'unknown') return apiError(c, 404, 'unknown_removal', 'no workspace of this handle waits to be removed');
    if (removed !== 'removed') {
      // Which machine, when it last reported, and whether its
      // provisioner counts as connected; when it does not, the admin CLI's command that forgets its report.
      const connected = (server.provisioning?.connectedTo(removed.listed) ?? false) || reportedRecently(removed.reportedAt, Date.now());
      return c.json(
        {
          error: { code: 'workspace_still_listed', message: `the provisioner of "${removed.listed}" still reports this workspace on its machine; it is removed when its report no longer names it` },
          machine: removed.listed,
          reportedAt: removed.reportedAt,
          connected,
          command: connected ? null : `forget-inventory ${removed.listed}`,
        },
        409,
      );
    }
    return c.json(accountsAnswer());
  });


  /** What goes with an account, or the admin command's refusal of it. */
  app.get('/api/admin/accounts/:handle/deletion', (c) => {
    const handle = normalizeHandle(c.req.param('handle') ?? '');
    const check = adminDeletionCheck(server.accounts, config.admins, handle);
    if (!check.ok && check.code === 'unknown_account') return apiError(c, 404, check.code, check.message);
    const user = server.accounts.user(handle)!;
    const pageAccounts = check.ok ? check.pageAccounts : [];
    const going = [handle, ...pageAccounts];
    const body: AdminDeletionPreview = {
      handle,
      kind: user.kind,
      pageAccounts,
      workspaces: going.map((id) => ({ handle: id, mode: server.accounts.user(id)?.workspaceMode ?? 'hub' })),
      sharedTiles: server.accounts.sharedTileCount(going),
      refusal: check.ok ? null : { code: check.code, message: check.message },
    };
    return c.json(body);
  });

  /**
   * Deletes another account, as the admin command `delete-account` does and with its refusals in its
   * words: `{ handle, password, pageAccounts }`, the handle typed again, the administrator's own
   * password (under the limits of a sign-in), and the page accounts whose last manager it is, named
   * exactly as they were shown (none named: refused as the command without --with-page-accounts).
   * The mark is the answer's step; the hub's deletion carries out the rest (deletions.ts), and the
   * person gets the mail of a deletion by the person who runs the server.
   */
  app.delete(
    '/api/admin/accounts/:handle',
    bodyLimit({ maxSize: NOTE_BODY_MAX, onError: (c) => apiError(c, 413, 'payload_too_large', `the body may have at most ${NOTE_BODY_MAX} bytes`) }),
    async (c) => {
      const handle = normalizeHandle(c.req.param('handle') ?? '');
      const text = (await readCapped(c.req.raw, NOTE_BODY_MAX)) ?? '';
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      const named = isPlainObject(raw) ? raw.pageAccounts ?? [] : null;
      if (
        !isPlainObject(raw) ||
        Object.keys(raw).some((key) => key !== 'handle' && key !== 'password' && key !== 'pageAccounts') ||
        !Array.isArray(named) ||
        named.length > 100 ||
        !named.every((v) => typeof v === 'string' && v.length <= 64)
      ) {
        return apiError(c, 400, 'invalid_body', 'the body is { "handle", "password", "pageAccounts" }: the handle typed again, your password, and the page accounts that go with it');
      }
      const check = adminDeletionCheck(server.accounts, config.admins, handle);
      if (!check.ok) return apiError(c, check.code === 'unknown_account' ? 404 : 409, check.code, check.message);
      const pageAccounts = (named as string[]).map(normalizeHandle);
      if (check.pageAccounts.length > 0 && pageAccounts.length === 0) {
        return c.json({ error: { code: 'last_manager', message: lastManagerWords(handle, check.pageAccounts) }, pageAccounts: check.pageAccounts }, 409);
      }
      if (typeof raw.handle !== 'string' || normalizeHandle(raw.handle) !== handle) return apiError(c, 400, 'handle_mismatch', HANDLE_MISMATCH_WORDS);
      const refused = await checkActorPassword(c, ctx, raw.password, 'accounts');
      if (refused) return refused;
      const result = server.deletions.begin(handle, { by: 'admin', pageAccounts, admin: c.get('actor') });
      if (!result.ok) {
        if (result.reason === 'last_manager') return c.json({ error: { code: 'page_accounts_changed', message: pageAccountsChangedWords(result.pageAccounts) }, pageAccounts: result.pageAccounts }, 409);
        // Marked a moment ago by another request, or gone.
        const again = adminDeletionCheck(server.accounts, config.admins, handle);
        return again.ok ? apiError(c, 409, 'deleting', `Failed: ${result.reason}`) : apiError(c, again.code === 'unknown_account' ? 404 : 409, again.code, again.message);
      }
      return c.json({ deleted: result.accounts }, 202);
    },
  );

  /**
   * Queues `create` again for an account whose last one failed for good. Without
   * PROVISIONER_SOCKET there is no provisioner and no job of any account to judge, so an account that
   * exists is answered `no_provisioner` before `not_failed`.
   */
  app.post('/api/admin/workspaces/:handle/retry', (c: Context<Env>) => {
    const handle = normalizeHandle(c.req.param('handle') ?? '');
    if (!server.accounts.user(handle)) return apiError(c, 404, 'unknown_account', `there is no account "${handle.slice(0, 40)}"`);
    const provisioning = server.provisioning;
    if (!provisioning) {
      return apiError(
        c,
        409,
        'no_provisioner',
        `this server has no provisioner (PROVISIONER_SOCKET is not set): make the workspace on the server with scripts/add-workspace ${handle}`,
      );
    }
    const result = provisioning.retry(handle);
    if (result.ok) return c.json({ job: result.job }, 202);
    if (result.reason === 'unknown_account') return apiError(c, 404, 'unknown_account', `there is no account "${handle}"`);
    return apiError(c, 409, 'not_failed', 'the last try to make this workspace has not failed: it is still going, it ended well, or there was none');
  });
}
