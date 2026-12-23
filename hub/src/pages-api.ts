// Pages, page accounts and embed hosts in server mode.
//
// A page is `GET /api/pages/:handle` with its data and its event stream, for anyone. What a visitor
// gets is built by pageFor() from the one access check (shares.ts and sharing.ts), keyed by who the
// visitor is: nobody, a signed-in user, or, for the owner's "view as", a stand-in. Every refusal on
// these paths is the same 404, whether the handle does not exist, has no page, or the widget is not
// for this visitor. They are limited like public links.
//
// The owner changes their page, their embed hosts and their page accounts with a session only
// (auth.ts). A session acts for a page account only while its person manages it; the routes that
// manage page accounts and switch into one act for that person (`actor`), never for the account.

import { ASCII_CONTROL } from '@tilee/rules/text';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { handleOf, idOf, toldOf } from './account-ids.ts';
import { handleProblemMessage, normalizeHandle, NOT_OWNER_MESSAGE, PAGE_ACCOUNTS_PER_DAY, type UserRecord } from './accounts.ts';
import { displayNameSchema } from './account-api.ts';
import { clientKey, sessionCookie, type Env } from './auth.ts';
import { pageUrl, type HubContext, type PageSignal, type ServerParts } from './context.ts';
import { effectiveMaxAccounts } from './config.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { PAGE_ABOUT_MAX } from './pages.ts';
import { PUBLIC_STREAMS_PER_CLIENT, PUBLIC_STREAMS_PER_LINK } from './public-api.ts';
import { audienceViewers, dataBody, notifyShared, pageChanged, pageFor, sharedWidget } from './shares.ts';
import { ANONYMOUS, asUser, type Visitor } from './sharing.ts';
import {
  EMBED_HOST_PATTERN,
  EMBED_HOSTS_MAX,
  isReservedHandle,
  type DataResponse,
  type EmbedHostsResponse,
  type ExploreResponse,
  type MeResponse,
  type ManagerRemoved,
  type PageAccount,
  type PageAccountsResponse,
  type PageSettings,
  type PageSettingsResponse,
  type PageView,
  type PageViewer,
} from './shared/types.ts';
import { sessionStream } from './session-streams.ts';
import { connectionOf, sseHead, sseResponse, type SseEvent } from './sse.ts';
import { sendPageBuild } from './page-build.ts';

const MAX_BODY_BYTES = 16 * 1024;

const pageSettingsSchema = z.strictObject(
  {
    enabled: z.boolean({ error: 'enabled must be true or false' }).optional(),
    about: z
      .string({ error: 'about must be a string' })
      .transform((s) => s.trim())
      .refine((s) => [...s].length <= PAGE_ABOUT_MAX, { error: `about may have at most ${PAGE_ABOUT_MAX} characters` })
      .refine((s) => !ASCII_CONTROL.test(s), { error: 'about may not contain control characters or line breaks' })
      .optional(),
    indexing: z.boolean({ error: 'indexing must be true or false' }).optional(),
    background: z.boolean({ error: 'background must be true or false' }).optional(),
    listed: z.boolean({ error: 'listed must be true or false' }).optional(),
  },
  { error: 'expected { "enabled", "about", "indexing", "background", "listed" }' },
);

// A page account's name follows the rules of every display name.
const nameSchema = displayNameSchema;

const createAccountSchema = z.object({ handle: z.string({ error: 'handle is required' }).max(200), name: nameSchema });
const renameSchema = z.object({ name: nameSchema });
const actAsSchema = z.object({ handle: z.string({ error: 'handle is required' }).max(200) });
const hostsSchema = z.object({
  hosts: z
    .array(z.string({ error: 'hosts holds host names' }).max(260), { error: 'hosts must be an array of host names' })
    .max(EMBED_HOSTS_MAX, { error: `at most ${EMBED_HOSTS_MAX} hosts` }),
});

/**
 * Who looks at `owner`'s page. Not signed in (a token counts as nobody here): anonymous. Signed in:
 * that user, as the access check knows them. The owner: the stand-in of `as` (default `public`), so
 * that "view as" shows exactly what such a visitor gets. Null for an `as` that names nothing of the
 * owner's. `as` means nothing for anyone but the owner.
 */
export function pageVisitor(server: ServerParts, signedIn: string, owner: string, as: string | undefined): { visitor: Visitor; viewer: PageViewer } | null {
  if (!signedIn) return { visitor: ANONYMOUS, viewer: { kind: 'anonymous' } };
  if (signedIn !== owner) return { visitor: asUser(signedIn), viewer: { kind: 'user', handle: handleOf(server.db, signedIn) } };
  const view = as ?? 'public';
  let visitor: Visitor;
  if (view === 'public') visitor = ANONYMOUS;
  else if (view === 'signed-in') visitor = { kind: 'stand-in', lists: [] };
  else if (view.startsWith('list:') && server.sharing.ownedList(owner, view.slice(5))) visitor = { kind: 'stand-in', lists: [view.slice(5)] };
  else return null;
  // The views "view as" offers: anyone, anyone signed in, and each of the owner's lists.
  const views: PageView[] = [
    { id: 'public', label: 'Anyone' },
    { id: 'signed-in', label: 'Anyone signed in here' },
    ...server.sharing.ownedLists(owner).map((list) => ({ id: `list:${list.id}`, label: list.name })),
  ];
  return { visitor, viewer: { kind: 'owner', as: view, views } };
}

/** The one answer for a page that is not there, for this visitor: unknown handle, page off, widget not for them. */
const noPage = (c: Context) => apiError(c, 404, 'not_found', 'there is no page here');

export function registerPageRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { accounts, pages, sharing } = server;
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');

  /** Whose page `:handle` is: NOBODY's where nobody has the handle, or it cannot be one. */
  const ownerIn = (c: Context<Env>): string => idOf(server.db, c.req.param('handle') ?? '');

  const visitorFor = (c: Context<Env>, owner: string) =>
    pageVisitor(server, c.get('auth') === 'session' ? c.get('user') : '', owner, c.req.query('as'));

  app.get('/api/pages/:handle', async (c) => {
    const owner = ownerIn(c);
    const who = visitorFor(c, owner);
    if (!who) return noPage(c);
    const built = await pageFor(ctx, who.visitor, owner, who.viewer);
    if (!built) return noPage(c);
    return c.json(built.page);
  });

  app.get('/api/pages/:handle/data/:widget', async (c) => {
    const owner = ownerIn(c);
    const who = visitorFor(c, owner);
    if (!who || !pages.isOn(owner)) return noPage(c);
    const target = await sharedWidget(ctx, who.visitor, owner, c.req.param('widget') ?? '');
    if (!target) return noPage(c);
    const stored = hasOwnPage(target.manifest) ? await ctx.store.get(owner, target.name) : undefined;
    // Who changed it last only for a visitor on one of the owner's lists or a user of the server.
    return c.json(dataBody(ctx, stored, target.named, { owner, widget: target.name }) satisfies DataResponse);
  });

  // A page is read-only for everyone.
  app.on(['PUT', 'POST', 'PATCH', 'DELETE'], ['/api/pages/*'], (c) => apiError(c, 405, 'read_only', 'a page is read-only'));

  /** A data signal's two events, so that every stream of the page sends the same bytes (sse.ts). */
  const dataEvents = new WeakMap<PageSignal, { named: SseEvent; unnamed: SseEvent }>();

  app.get('/api/pages/:handle/events', async (c) => {
    const owner = ownerIn(c);
    const who = visitorFor(c, owner);
    if (!who) return noPage(c);
    const first = await pageFor(ctx, who.visitor, owner, who.viewer);
    if (!first) return noPage(c);
    if (c.req.method === 'HEAD') return sseHead();
    const { visitor, viewer } = who;
    const streamKey = `${owner}\n${clientKey(c, ctx.config)}`;
    // Counted and subscribed in the same synchronous step, so the limits cannot be raced.
    // Open page streams per page and client address, so that one client cannot take all of a page's.
    if (server.pageBus.count(owner) >= PUBLIC_STREAMS_PER_LINK || server.pageClients.count(streamKey) >= PUBLIC_STREAMS_PER_CLIENT) {
      return apiError(c, 429, 'too_many_streams', 'too many open views of this page; try again later');
    }
    let fingerprint = first.fingerprint;
    // A visitor who is signed in looks as their session's account: the stream ends with that
    // session, or when it no longer acts for that account. It does
    // not count toward the 12 streams of the board.
    const owned =
      c.get('auth') === 'session'
        ? sessionStream(ctx.sessionStreams, { person: c.get('actor'), session: c.get('session') ?? '', account: c.get('user'), counted: false })
        : null;
    /** The event for a data signal, made once for all streams of the page that may be told who wrote it, and once for the others. */
    const dataEvent = (signal: Extract<PageSignal, { kind: 'data' }>, named: boolean): SseEvent => {
      let made = dataEvents.get(signal);
      if (!made) {
        const base = { name: signal.name, data: signal.data, updatedAt: signal.updatedAt };
        made = { named: { event: 'data', data: { ...base, by: signal.by } }, unnamed: { event: 'data', data: { ...base, by: null } } };
        dataEvents.set(signal, made);
      }
      return named ? made.named : made.unnamed;
    };
    return sseResponse({
      signal: c.req.raw.signal,
      cut: connectionOf(c),
      onKeepalive: owned?.keepalive,
      // Switching the page off ends every stream at once (pageBus.disconnect).
      subscribe: (send, close) => {
        const release = owned?.attach(close) ?? (() => {});
        const counted = server.pageClients.open(streamKey);
        sendPageBuild(ctx.config, send);
        let checking: Promise<void> = Promise.resolve();
        // Each signal passes the same check as a read, at the moment it is sent.
        const admission = (name: string) => (pages.isOn(owner) ? sharing.admission(visitor, owner, name) : null);
        const admits = (name: string) => admission(name) !== null;
        const unsubscribe = server.pageBus.subscribe(
          owner,
          (signal) => {
            if (signal.kind === 'data') {
              const admitted = admission(signal.name);
              if (admitted) send(dataEvent(signal, admitted.named));
            } else if (signal.kind === 'widget') {
              if (admits(signal.name)) send({ event: 'widget', data: { name: signal.name, revision: signal.revision } });
            } else {
              // Worked out again for this visitor; the visitor hears only of a change to their own view.
              checking = checking.then(async () => {
                const next = await pageFor(ctx, visitor, owner, viewer);
                if (!next) return close();
                if (next.fingerprint === fingerprint) return;
                fingerprint = next.fingerprint;
                send({ event: 'page', data: {} });
              });
            }
          },
          close,
        );
        return () => {
          unsubscribe();
          release();
          counted();
        };
      },
      open: ctx.openStreams,
    });
  });

  // --- the owner's page settings ------------------------------------------------

  const settingsBody = (user: string, handle = handleOf(server.db, user)): PageSettingsResponse => ({
    ...pages.settings(user),
    url: pageUrl(ctx.config, handle),
    unavailable: isReservedHandle(handle) ? 'reserved_handle' : null,
    explore: ctx.config.explore,
  });

  // Without pages on this instance (PAGES), there are no page settings either.
  const pagesOff = (c: Context) => apiError(c, 409, 'pages_off', 'this server has no pages (PAGES is off)');

  app.get('/api/me/page', (c) => (ctx.config.pages ? c.json(settingsBody(c.get('user'))) : pagesOff(c)));

  app.put('/api/me/page', limit, async (c) => {
    if (!ctx.config.pages) return pagesOff(c);
    const body = await readBody(c, pageSettingsSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const next: PageSettings = { ...pages.settings(user), ...body };
    const handle = handleOf(server.db, user);
    if (next.enabled && isReservedHandle(handle)) {
      return apiError(c, 409, 'reserved_handle', `"/${handle}" is a path of this board, so this account cannot have a page there; ask an administrator`);
    }
    // Everyone who could see one of the page's widgets through the page hears about the change.
    const widgets = [...sharing.audiences(user)].filter(([, audience]) => audience.page).map(([name]) => name);
    const before = audienceViewers(ctx, user, ...widgets);
    const previous = pages.set(user, next);
    if (previous.enabled && !next.enabled) server.pageBus.disconnect(user);
    // Who saw a tile through the page alone has it no longer.
    if (previous.enabled !== next.enabled) server.tileNews.settle(user);
    notifyShared(ctx, [...before, ...audienceViewers(ctx, user, ...widgets)]);
    pageChanged(ctx, user);
    ctx.bus.publish(user, { event: 'page', data: {} });
    return c.json(settingsBody(user));
  });

  app.get('/api/explore', (c) => {
    // Off unless the instance settings say otherwise (and it lists pages, so it needs them): then it does not exist.
    if (!ctx.config.explore || !ctx.config.pages) return apiError(c, 404, 'not_found', `no endpoint ${c.req.method} ${c.req.path}`);
    return c.json({ pages: pages.listed() } satisfies ExploreResponse);
  });

  // --- embed hosts ----------------------------------------------------------------

  app.get('/api/me/embed-hosts', (c) => c.json({ hosts: pages.embedHosts(c.get('user')) } satisfies EmbedHostsResponse));

  app.put('/api/me/embed-hosts', limit, async (c) => {
    const body = await readBody(c, hostsSchema);
    if (body instanceof Response) return body;
    const hosts = [...new Set(body.hosts.map((h) => h.trim().toLowerCase().replace(/:443$/, '')))];
    const bad = hosts.find((h) => !EMBED_HOST_PATTERN.test(h));
    if (bad !== undefined) return apiError(c, 400, 'invalid_host', `"${bad.slice(0, 80)}" is not a host name such as "example.org" or "example.org:8443"`);
    const user = c.get('user');
    const embeds = [...sharing.audiences(user)].map(([name]) => name);
    const before = audienceViewers(ctx, user, ...embeds);
    pages.setEmbedHosts(user, hosts);
    notifyShared(ctx, [...before, ...audienceViewers(ctx, user, ...embeds)]);
    pageChanged(ctx, user);
    ctx.bus.publish(user, { event: 'board', data: {} });
    return c.json({ hosts: pages.embedHosts(user) } satisfies EmbedHostsResponse);
  });

  // --- page accounts --------------------------------------------------------------

  // `owner`, its longest-standing manager,
  // the only one who removes other managers or deletes it; the managers come in that order.
  const accountBody = ({ id, handle, name }: UserRecord): PageAccount => {
    const managers = accounts.managers(id);
    const owner = accounts.ownerOf(id);
    return { handle, name, managers: managers.map(toldOf), owner: (managers.find((manager) => manager.id === owner) ?? managers[0])?.handle ?? '' };
  };
  const unknownAccount = (c: Context) => apiError(c, 404, 'unknown_page_account', 'you manage no page account with this handle');
  /** The account `handle` names, when the person signed in manages it; null for every other one, existing or not. */
  const managed = (c: Context<Env>, handle = c.req.param('handle') ?? ''): UserRecord | null => {
    const account = accounts.byHandle(normalizeHandle(handle));
    return account && accounts.manages(c.get('actor'), account.id) ? account : null;
  };

  app.get('/api/page-accounts', (c) => {
    const actor = c.get('actor');
    const body: PageAccountsResponse = {
      // One being deleted is gone from the list at once.
      accounts: accounts
        .managedBy(actor)
        .filter((a) => !accounts.beingDeleted(a.id))
        .map(accountBody),
      max: server.maxPageAccounts,
    };
    return c.json(body);
  });

  app.post('/api/page-accounts', limit, async (c) => {
    const body = await readBody(c, createAccountSchema);
    if (body instanceof Response) return body;
    const handle = normalizeHandle(body.handle);
    // MAX_ACCOUNTS counts page accounts too.
    // At most PAGE_ACCOUNTS_PER_DAY in 24 hours.
    const result = accounts.createPageAccount(handle, body.name, c.get('actor'), server.maxPageAccounts, effectiveMaxAccounts(ctx.config), { perDay: PAGE_ACCOUNTS_PER_DAY });
    if (!result.ok) {
      if (result.reason === 'too_many_today') {
        return c.json(
          { error: { code: 'page_accounts_today', message: `you can make at most ${PAGE_ACCOUNTS_PER_DAY} page accounts in 24 hours; the next one from ${result.retryAt}` }, retryAt: result.retryAt },
          429,
        );
      }
      switch (result.reason) {
        case 'accounts_full':
          return apiError(c, 409, 'accounts_full', 'this server has reached its maximum number of accounts (MAX_ACCOUNTS)');
        case 'too_many':
          return apiError(c, 409, 'too_many_page_accounts', `you can manage at most ${server.maxPageAccounts} page accounts`);
        case 'taken':
          return apiError(c, 409, 'handle_taken', handleProblemMessage(handle, 'taken'));
        case 'not_a_person':
          return apiError(c, 403, 'not_a_person', 'only a person can create a page account');
        default:
          return apiError(c, 400, result.reason === 'reserved' ? 'reserved_handle' : 'invalid_handle', handleProblemMessage(handle, result.reason));
      }
    }
    return c.json(accountBody(result.account), 201);
  });

  app.patch('/api/page-accounts/:handle', limit, async (c) => {
    const account = managed(c);
    if (!account) return unknownAccount(c);
    const body = await readBody(c, renameSchema);
    if (body instanceof Response) return body;
    accounts.rename(account.id, body.name);
    pageChanged(ctx, account.id);
    return c.json(accountBody({ ...account, name: body.name }));
  });

  app.put('/api/page-accounts/:handle/managers/:user', (c) => {
    const account = managed(c);
    if (!account) return unknownAccount(c);
    const manager = server.handleMisses.named(c.req.param('user') ?? '');
    switch (accounts.addManager(account.id, manager.id, server.maxPageAccounts)) {
      case 'unknown_user':
        return server.handleMisses.elsewhere(c, manager.handle) ?? apiError(c, 404, 'unknown_user', `there is no person "${manager.handle.slice(0, 40)}" here`);
      case 'too_many':
        return apiError(c, 409, 'too_many_page_accounts', `${manager.handle} manages ${server.maxPageAccounts} page accounts already`);
      default:
        return c.json(accountBody(account));
    }
  });

  app.delete('/api/page-accounts/:handle/managers/:user', (c) => {
    const account = managed(c);
    if (!account) return unknownAccount(c);
    const handle = normalizeHandle(c.req.param('user') ?? '');
    const manager = idOf(server.db, handle);
    // The sources this manager made for the account end in the same step.
    let ended: { id: string; name: string }[] = [];
    const by = c.get('actor');
    // Any manager leaves; only the owner
    // removes another.
    const result = accounts.removeManager(
      account.id,
      manager,
      (sources) => {
        ended = sources;
      },
      by,
    );
    if (result === 'last') return apiError(c, 409, 'last_manager', 'a page account needs at least one manager; add another one first');
    if (result === 'not_found') return apiError(c, 404, 'unknown_user', `${handle.slice(0, 40)} does not manage this page account`);
    if (result === 'not_owner') return apiError(c, 403, 'not_owner', NOT_OWNER_MESSAGE);
    // The streams the removed manager opened for the account end at once.
    ctx.sessionStreams.recheck(manager);
    for (const source of ended) server.publishes.dropSource(source.id);
    if (ended.length > 0) ctx.bus.publish(account.id, { event: 'sources', data: {} });
    // The step says what it ended, and the push addresses of the account, which the manager
    // may have seen and which keep working: whoever remains can make them anew.
    const removed: ManagerRemoved = { sources: ended.map((s) => s.name), pushAddresses: server.push.list(account.id).map((p) => p.widget).sort() };
    return c.json({ ...accountBody(account), removed });
  });

  // Switching into a page account and back. Only for the session that asks.
  const meBody = (c: Context<Env>, acting: string | null): MeResponse => {
    const actor = accounts.user(c.get('actor'));
    const account = acting ? accounts.user(acting) : actor;
    const body: MeResponse = {
      user: { handle: account?.handle ?? '', name: account?.name ?? '' },
      timezone: account ? accounts.timezone(account.id) : null,
      language: actor ? accounts.language(actor.id) : null,
    };
    if (acting && actor) {
      body.kind = 'page';
      body.actor = toldOf(actor);
    }
    return body;
  };

  app.post('/api/session/act-as', limit, async (c) => {
    const body = await readBody(c, actAsSchema);
    if (body instanceof Response) return body;
    const account = managed(c, body.handle);
    if (!account) return unknownAccount(c);
    const session = sessionCookie(c, ctx.config);
    if (!session) return apiError(c, 401, 'not_signed_in', 'sign in first');
    accounts.setActingAs(session, account.id);
    // The session's streams belong to the account it acted for until now: they end, and the page,
    // which loads afresh for the new account, opens its own.
    ctx.sessionStreams.recheck(c.get('actor'));
    return c.json(meBody(c, account.id));
  });

  app.delete('/api/session/act-as', (c) => {
    const session = sessionCookie(c, ctx.config);
    if (session) accounts.setActingAs(session, null);
    ctx.sessionStreams.recheck(c.get('actor'));
    return c.json(meBody(c, null));
  });
}
