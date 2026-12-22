// Sharing in server mode: lists, people one by one, audiences with what each part
// may do, public links and the audience log for the owner; what others share for everyone else, and
// the one path on which an editor changes someone else's widget's data; and the read-only views of
// both for the workspace token.
//
// Every route acts for c.get('user'), which comes from the session or the token. Paths under
// /api/lists, /api/shares and /api/shared need a session (auth.ts), so no token can ever change an
// audience. The one exception is the data of a widget shared with the user,
// /api/shared/:owner/:widget/data: an assistant's run in a chat reads and writes it for its person,
// with the person's right; a workspace token, a builder's and a routine's run never. Whether the user
// may write is what sharedWidget() says (shares.ts), and nothing else.

import { ASCII_CONTROL } from '@tilee/rules/text';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { normalizeHandle } from './accounts.ts';
import { authEnded, writerOfRequest, type Env } from './auth.ts';
import { undoRun } from './contents-api.ts';
import { publicLinkUrl, type HubContext, type ServerParts } from './context.ts';
import { megabytes, writeData } from './data-write.ts';
import { apiError, baseParam, readBody, bodyMax } from './http.ts';
import {
  audienceViewers,
  changeAudience,
  dataBody,
  notifySharedNotices,
  notifyShares,
  pageChanged,
  sharedWidget,
  sharedWidgetBody,
  sharedWidgetNow,
  sharedWithMe,
} from './shares.ts';
import { FailureLimiter } from './limiter.ts';
import { isEmptyAudience, LIST_MAX_MEMBERS, LIST_NAME_MAX, LISTS_PER_USER, PERSONS_PER_TILE, sharedByName, type AudienceRecord } from './sharing.ts';
import { madeForPeople, namedPeople, notifyPeople, originPending, settlePeople, whosePage } from './people.ts';
import { say } from './said.ts';
import {
  manifestTitle,
  SHARE_ACCESS,
  TILE_PEOPLE_MAX,
  WIDGET_NAME_PATTERN,
  type Audience,
  type ListsResponse,
  type MemberOf,
  type PutDataResponse,
  type ShareAccess,
  type ShareLogEntry,
  type SharedResponse,
  type SharesResponse,
  type WorkspaceSharedResponse,
  type WorkspaceSharesResponse,
} from './shared/types.ts';

const MAX_BODY_BYTES = 16 * 1024;
/**
 * How many handles that nobody has one account may name in an hour, on the lists page and in a tile's
 * Share together: enough for typing mistakes, too few to find out who has an account here.
 */
const HANDLE_MISSES_PER_HOUR = 30;
/** The most tiles one call shares: more than a folder holds. */
const SHARE_MANY_MAX = 100;

const listNameSchema = z.object({
  name: z
    .string({ error: 'name is required' })
    .trim()
    .min(1, { error: 'the name must not be empty' })
    .refine((s) => [...s].length <= LIST_NAME_MAX, { error: `the name may have at most ${LIST_NAME_MAX} characters` })
    .refine((s) => !ASCII_CONTROL.test(s), { error: 'the name may not contain control characters' }),
});

const access = z.enum(SHARE_ACCESS as [ShareAccess, ...ShareAccess[]], { error: 'access is "view" or "edit"' });

/** `lists` of `{ "id", "access" }` and `instance` false, "view" or "edit"; an access left out is view. */
const audienceSchema = z.object({
  lists: z
    .array(z.strictObject({ id: z.string().max(64), access: access.optional().default('view') }, { error: 'lists holds { "id", "access" }' }), {
      error: 'lists must be an array of { "id", "access" }',
    })
    .max(LISTS_PER_USER, { error: `at most ${LISTS_PER_USER} lists` }),
  instance: z.union([z.literal(false), access], { error: 'instance is false, "view" or "edit"' }),
  // "On my page"; left out, the page part stays as it is. Always view-only.
  page: z.boolean({ error: 'page must be true or false' }).optional(),
  // The owner's switch that lets the tile know its people; left out, it stays as it is.
  people: z.boolean({ error: 'people must be true or false' }).optional(),
});

const personSchema = z.strictObject({ access });

/** Several tiles shared at once: their names, and the lists, people and everyone on the server they get. */
const manySchema = z.object({
  widgets: z
    .array(z.string().regex(WIDGET_NAME_PATTERN, { error: 'widget names are lowercase letters, digits and hyphens, at most 40 characters' }), { error: 'widgets must be an array of names' })
    .min(1, { error: 'name at least one widget' })
    .max(SHARE_MANY_MAX, { error: `at most ${SHARE_MANY_MAX} widgets at once` }),
  lists: audienceSchema.shape.lists,
  // People one by one, by their exact handle; a page from before there were such shares names none.
  persons: z
    .array(z.strictObject({ id: z.string().max(64), access }, { error: 'persons holds { "id", "access" }' }), { error: 'persons must be an array of { "id", "access" }' })
    .max(PERSONS_PER_TILE, { error: `at most ${PERSONS_PER_TILE} people` })
    .optional()
    .default([]),
  instance: audienceSchema.shape.instance,
});

/**
 * `workspaceWriteRate` counts a run's write to another user's widget in the same count as its writes
 * to its own (api.ts); it answers the 429 when the count is used up.
 */
export function registerSharingRoutes(app: Hono<Env>, ctx: HubContext, workspaceWriteRate: (c: Context<Env>) => Response | null): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { sharing } = server;
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');

  const unknownList = (c: Context) => apiError(c, 404, 'unknown_list', 'there is no such list');
  // Handles: every way to name a person by their handle answers alike, with one count of misses.
  const misses = new FailureLimiter(HANDLE_MISSES_PER_HOUR, 60 * 60_000, Date.now, 10_000, 'forget');
  const unknownUser = (c: Context<Env>, handle: string) => {
    misses.fail(c.get('user'));
    return apiError(c, 404, 'unknown_user', `there is no user "${handle.slice(0, 40)}"`);
  };
  /**
   * After too many handles nobody has, no new one is looked up for a while, whether somebody has it or
   * not, so that the refusal tells nothing; the people the owner knows already are still taken.
   */
  const tooManyMisses = (c: Context<Env>, handles: readonly string[]): Response | null => {
    const owner = c.get('user');
    if (!misses.blocked(owner) || handles.every((handle) => handle === owner || sharing.knows(owner, handle))) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(misses.retryAfterMs(owner) / 1000))));
    return apiError(c, 429, 'too_many_handles', 'you named many handles that nobody has here; try again later');
  };
  const ownHandle = (c: Context) => apiError(c, 400, 'own_tile', 'you always see your own widgets; share them with other people');
  const tooManyPersons = (c: Context) => apiError(c, 409, 'too_many_persons', `a tile can be shared with at most ${PERSONS_PER_TILE} people one by one; make a list of them`);

  const pagesOff = (c: Context) => apiError(c, 409, 'pages_off', 'this server has no pages (PAGES is off)');

  const audienceBody = (owner: string, widget: string, audience: AudienceRecord): Audience => ({
    lists: audience.lists.map((l) => ({ id: l.id, name: l.name, access: l.access })),
    ...(audience.persons.length > 0 ? { persons: audience.persons } : {}),
    instance: audience.instance,
    public: audience.public ? { url: publicLinkUrl(ctx.config, audience.public.token), createdAt: audience.public.createdAt } : null,
    page: audience.page,
    // Only while the switch is on; every other answer has no `people`.
    ...(server.people.switched(owner, widget) ? { people: true as const } : {}),
  });

  /** `:widget`, validated. */
  const widgetName = (c: Context<Env>): string | Response => {
    const name = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    }
    return name;
  };

  /**
   * A widget can only be shared once it exists in the published snapshot:
   * there, with a valid manifest and a document, which is also what keeps a share alive (shares.ts).
   */
  const isPublished = async (owner: string, name: string): Promise<boolean> =>
    Boolean((await server.snapshots.get(owner, 'published'))?.snapshot.widgets[name]);

  /** A site is shown to others on the page only. */
  const isSite = async (owner: string, name: string): Promise<boolean> =>
    (await server.snapshots.get(owner, 'published'))?.snapshot.widgets[name]?.manifest.kind === 'site';
  const sitePageOnly = (c: Context) =>
    apiError(c, 409, 'site_page_only', 'a site is shown to others only on your page, at its own public address: put it on your page instead');

  const notPublished = (c: Context, name: string) =>
    apiError(
      c,
      409,
      'not_published',
      `"${name}" is not in your published board: a widget can be shared once your agent has committed it`,
    );

  // --- lists ------------------------------------------------------------------

  app.get('/api/lists', async (c) => {
    const user = c.get('user');
    const { owned, memberOf } = sharing.lists(user);
    const lang = server.accounts.language(user) ?? 'en';
    // What the user sees through each, by the one check, so that they know what leaving it ends.
    const tiles = async (owner: string, widgets: readonly string[]): Promise<MemberOf['tiles']> => {
      const targets = await Promise.all(widgets.map((widget) => sharedWidget(ctx, user, owner, widget)));
      return targets.flatMap((target) => (target ? [{ ref: target.ref, title: manifestTitle(target.manifest, lang) }] : []));
    };
    const ways: MemberOf[] = [];
    for (const owner of sharing.personOwners(user)) ways.push({ id: null, owner, tiles: await tiles(owner.id, sharing.personWidgets(owner.id, user)) });
    for (const list of memberOf) ways.push({ ...list, tiles: await tiles(list.owner.id, sharing.listWidgets(list.owner.id, list.id)) });
    return c.json({ owned, memberOf: ways } satisfies ListsResponse);
  });

  app.post('/api/lists', limit, async (c) => {
    const body = await readBody(c, listNameSchema);
    if (body instanceof Response) return body;
    const owner = c.get('user');
    const result = sharing.createList(owner, body.name);
    if (!result.ok) {
      return result.reason === 'taken'
        ? apiError(c, 409, 'list_name_taken', `you already have a list called "${body.name}"`)
        : apiError(c, 409, 'too_many_lists', `you can have at most ${LISTS_PER_USER} lists`);
    }
    notifyShares(ctx, owner);
    return c.json(result.list, 201);
  });

  app.patch('/api/lists/:id', limit, async (c) => {
    const body = await readBody(c, listNameSchema);
    if (body instanceof Response) return body;
    const owner = c.get('user');
    const id = c.req.param('id') ?? '';
    const result = sharing.renameList(owner, id, body.name);
    if (result === 'not_found') return unknownList(c);
    if (result === 'taken') return apiError(c, 409, 'list_name_taken', `you already have a list called "${body.name}"`);
    // Only the owner: its members never learn what it is called, or that it was renamed.
    notifyShares(ctx, owner);
    return c.json({ id, name: body.name });
  });

  app.delete('/api/lists/:id', (c) => {
    const owner = c.get('user');
    const deleted = sharing.deleteList(owner, c.req.param('id') ?? '');
    if (!deleted) return unknownList(c);
    // A tile shared with it loses the people who left with it.
    settlePeople(ctx, owner);
    notifyShares(ctx, owner, ...deleted.members);
    notifySharedNotices(ctx, deleted.members);
    // A member looking at the owner's page sees less at once.
    pageChanged(ctx, owner);
    return c.json({ ok: true });
  });

  app.put('/api/lists/:id/members/:handle', (c) => {
    const owner = c.get('user');
    const id = c.req.param('id') ?? '';
    const member = normalizeHandle(c.req.param('handle') ?? '');
    const blocked = tooManyMisses(c, [member]);
    if (blocked) return blocked;
    switch (sharing.addMember(owner, id, member)) {
      case 'not_found':
        return unknownList(c);
      case 'unknown_user':
        return unknownUser(c, member);
      case 'self':
        return apiError(c, 400, 'own_list', 'you always see your own widgets; add other people to your lists');
      case 'full':
        return apiError(c, 409, 'list_full', `a list can have at most ${LIST_MAX_MEMBERS} members`);
      case 'added':
        notifyShares(ctx, owner, member);
        notifySharedNotices(ctx, [member]);
        pageChanged(ctx, owner);
        return c.json({ ok: true });
      case 'already':
        return c.json({ ok: true });
    }
  });

  // The owner removes anyone; a member removes themself (leaves). Anything else is "no such list".
  app.delete('/api/lists/:id/members/:handle', (c) => {
    const actor = c.get('user');
    const member = normalizeHandle(c.req.param('handle') ?? '');
    const result = sharing.removeMember(actor, c.req.param('id') ?? '', member);
    if (!result) return unknownList(c);
    if (result.removed) {
      // Who left by themself is not told that the owner stopped.
      if (member === actor) sharing.forgetTitles(actor, result.owner);
      settlePeople(ctx, result.owner);
      notifyShares(ctx, result.owner, member);
      notifySharedNotices(ctx, [member]);
      pageChanged(ctx, result.owner);
    }
    return c.json({ ok: true });
  });

  // --- audiences and public links ---------------------------------------------

  app.get('/api/shares', (c) => {
    const widgets: SharesResponse['widgets'] = {};
    const owner = c.get('user');
    for (const [name, audience] of sharing.audiences(owner)) {
      if (!isEmptyAudience(audience)) widgets[name] = audienceBody(owner, name, audience);
    }
    return c.json({ widgets } satisfies SharesResponse);
  });

  app.get('/api/shares/log', (c) => c.json(sharing.log(c.get('user')) satisfies ShareLogEntry[]));

  app.put('/api/shares/:widget', limit, async (c) => {
    const name = widgetName(c);
    if (typeof name !== 'string') return name;
    const body = await readBody(c, audienceSchema);
    if (body instanceof Response) return body;
    const owner = c.get('user');
    // Without pages on this instance (PAGES), "on my page" cannot be set; a stored one stays as it is.
    if (body.page === true && !ctx.config.pages) return pagesOff(c);
    const page = ctx.config.pages ? body.page : undefined;
    // Taking a share away is always possible; adding one needs the widget in the published board.
    if ((body.lists.length > 0 || body.instance || page) && !(await isPublished(owner, name))) return notPublished(c, name);
    if ((body.lists.length > 0 || body.instance) && (await isSite(owner, name))) return sitePageOnly(c);
    // A tile that knows its people is shared with people by name only;
    // everyone on the server is refused while the switch is on (switched off in the same request, it may).
    const switchStays = body.people === true || (body.people === undefined && server.people.switched(owner, name) !== null);
    if (switchStays && body.instance) {
      return apiError(c, 409, 'people_named_only', 'a tile that knows its people is shared with people by name only: switch that off first, or share it by name');
    }
    // The switch only for a tile made for it, shared by
    // name, and with at most 30 people; switched on here and nowhere else, for the page it has now.
    let author: string | null = null;
    if (body.people === true) {
      const manifest = (await server.snapshots.get(owner, 'published'))?.snapshot.widgets[name]?.manifest;
      if (!madeForPeople(manifest)) {
        return apiError(c, 409, 'people_not_offered', 'this tile is not made to know its people: its widget.json does not say "people": true in the published board');
      }
      const { persons } = sharing.audience(owner, name);
      if (!sharedByName({ lists: body.lists.map((l) => ({ ...l, name: '' })), persons })) {
        return apiError(c, 409, 'people_need_list', 'a tile knows only people it is shared with by name: share it with someone first');
      }
      const named = new Set(persons.map((p) => p.id));
      for (const list of body.lists) for (const member of sharing.members(owner, list.id)) if (member !== owner) named.add(member);
      if (named.size + 1 > TILE_PEOPLE_MAX) {
        return apiError(c, 409, 'too_many_people', `a tile knows at most ${TILE_PEOPLE_MAX} people, you included; it is shared with ${named.size}`);
      }
      author = manifest ? whosePage(ctx, owner, name, manifest).key : '';
      // A page just taken or published waits for the hub's record of
      // where it came from, rather than being switched on as unknown and ending by itself once it lands.
      if (manifest && originPending(ctx, owner, name, manifest)) {
        return apiError(c, 409, 'people_wait', 'this tile was just taken or published and the hub has not recorded where its page came from yet; switch it on once that is done');
      }
    }
    const result = changeAudience(ctx, owner, name, () => {
      const set = sharing.setAudience(owner, name, body.lists, body.instance, page);
      if (!set.ok) return set;
      if (author !== null && server.people.switchOn(owner, name, author)) sharing.note(owner, name, say('share.people_on'));
      if (body.people === false && server.people.switchOff(owner, name)) sharing.note(owner, name, say('share.people_off'));
      return set;
    });
    if (!result.ok) return unknownList(c);
    // The people of the tile hear that it knows them now, or no longer.
    if (body.people !== undefined) notifyPeople(ctx, owner, name, namedPeople(ctx, owner, name));
    return c.json(audienceBody(owner, name, sharing.audience(owner, name)));
  });

  // One person, by their exact handle: shared with them at once, or what they may do changed. Whom else
  // the tile is shared with stays, so two pages of the owner cannot undo each other's change.
  app.put('/api/shares/:widget/people/:handle', limit, async (c) => {
    const name = widgetName(c);
    if (typeof name !== 'string') return name;
    const body = await readBody(c, personSchema);
    if (body instanceof Response) return body;
    const owner = c.get('user');
    // The tile is asked about first: a refusal of it says nothing of the handle.
    if (!(await isPublished(owner, name))) return notPublished(c, name);
    if (await isSite(owner, name)) return sitePageOnly(c);
    const person = normalizeHandle(c.req.param('handle') ?? '');
    const blocked = tooManyMisses(c, [person]);
    if (blocked) return blocked;
    switch (changeAudience(ctx, owner, name, () => sharing.sharePerson(owner, name, person, body.access))) {
      case 'unknown_user':
        return unknownUser(c, person);
      case 'self':
        return ownHandle(c);
      case 'too_many':
        return tooManyPersons(c);
      case 'ok':
        return c.json(audienceBody(owner, name, sharing.audience(owner, name)));
    }
  });

  // Taking it away is always possible, and answers the same whoever the handle is.
  app.delete('/api/shares/:widget/people/:handle', (c) => {
    const name = widgetName(c);
    if (typeof name !== 'string') return name;
    const owner = c.get('user');
    changeAudience(ctx, owner, name, () => sharing.stopPerson(owner, name, normalizeHandle(c.req.param('handle') ?? '')));
    return c.json(audienceBody(owner, name, sharing.audience(owner, name)));
  });

  // Several of the owner's tiles at once (a folder's Share): each gets the lists, people and everyone on the
  // server named here besides what it has, all at the same moment. The checks of one tile's share apply
  // to each; one refused refuses all, naming it. Nothing about the tiles being together is kept.
  app.post('/api/shares', limit, async (c) => {
    const body = await readBody(c, manySchema);
    if (body instanceof Response) return body;
    const owner = c.get('user');
    const widgets = [...new Set(body.widgets)];
    const persons = [...new Map(body.persons.map((p) => [normalizeHandle(p.id), { id: normalizeHandle(p.id), access: p.access }])).values()];
    if (body.lists.length === 0 && persons.length === 0 && !body.instance) return apiError(c, 400, 'nobody', 'name a person, a list or everyone on the server');
    for (const name of widgets) {
      if (!(await isPublished(owner, name))) return notPublished(c, name);
      if (await isSite(owner, name)) return sitePageOnly(c);
      if (body.instance && server.people.switched(owner, name) !== null) {
        return apiError(c, 409, 'people_named_only', `"${name}" knows its people, so it is shared with people by name only`);
      }
    }
    const blocked = tooManyMisses(c, persons.map((p) => p.id));
    if (blocked) return blocked;
    const before = widgets.flatMap((name) => audienceViewers(ctx, owner, name));
    const result = sharing.shareMany(owner, widgets, body.lists, persons, body.instance);
    if (!result.ok) {
      switch (result.reason) {
        case 'unknown_list':
          return unknownList(c);
        case 'unknown_user':
          return unknownUser(c, result.handle);
        case 'self':
          return ownHandle(c);
        case 'too_many':
          return tooManyPersons(c);
      }
    }
    settlePeople(ctx, owner);
    notifySharedNotices(ctx, [...before, ...widgets.flatMap((name) => audienceViewers(ctx, owner, name))]);
    notifyShares(ctx, owner);
    pageChanged(ctx, owner);
    const shared: SharesResponse['widgets'] = {};
    for (const name of widgets) shared[name] = audienceBody(owner, name, sharing.audience(owner, name));
    return c.json({ widgets: shared } satisfies SharesResponse);
  });

  app.post('/api/shares/:widget/public-link', async (c) => {
    const name = widgetName(c);
    if (typeof name !== 'string') return name;
    const owner = c.get('user');
    if (!(await isPublished(owner, name))) return notPublished(c, name);
    if (await isSite(owner, name)) return sitePageOnly(c);
    const { link, replaced } = sharing.createPublicLink(owner, name);
    // A replaced link stops working at once, open pages included.
    if (replaced) server.publicBus.disconnect(replaced.hash);
    notifyShares(ctx, owner);
    return c.json({ url: publicLinkUrl(ctx.config, link.token) }, 201);
  });

  app.delete('/api/shares/:widget/public-link', (c) => {
    const name = widgetName(c);
    if (typeof name !== 'string') return name;
    const owner = c.get('user');
    const revoked = sharing.revokePublicLink(owner, name);
    if (revoked) {
      server.publicBus.disconnect(revoked.hash);
      notifyShares(ctx, owner);
    }
    return c.json({ ok: true });
  });

  // --- what others share with the user ----------------------------------------

  app.get('/api/shared', async (c) => {
    const viewer = c.get('user');
    const widgets = (await sharedWithMe(ctx, viewer)).map((target) => sharedWidgetBody(ctx, viewer, target));
    return c.json({ widgets } satisfies SharedResponse);
  });

  const notShared = (c: Context) => apiError(c, 404, 'not_found', 'this widget is not shared with you');

  app.get('/api/shared/:owner/:widget/data', async (c) => {
    const target = await sharedWidget(ctx, c.get('user'), c.req.param('owner') ?? '', c.req.param('widget') ?? '');
    // One answer for every reason: not shared, no such user or widget, not published, your own.
    if (!target) return notShared(c);
    return c.json(dataBody(ctx, ctx.store.get(target.owner.id, target.name), target.named, { owner: target.owner.id, widget: target.name }));
  });

  /** The person's right to change a widget shared with them, at this moment: null while it holds. */
  const editRight = (c: Context<Env>, editor: string, owner: string, widget: string): Response | null => {
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const now = sharedWidgetNow(ctx, editor, owner, widget);
    if (!now) return notShared(c);
    if (now.access !== 'edit') return apiError(c, 403, 'read_only', `${now.owner.name} shares this widget with you to view, not to change`);
    return null;
  };
  const ownersFull =
    (name: string) =>
    ({ limit }: { limit: number }): string =>
      `${name}'s widgets have reached the ${megabytes(limit)} this server keeps for them, so this change was not saved; ${name} has to make room first`;

  // An editor changes the data, as the owner does in their browser. A person with a session gets here,
  // and the run of their assistant in a chat (auth.ts); what they may do is the one check's answer,
  // asked again at the moment of the write: a right that ended while the body was on its way writes
  // nothing. The change is recorded as the person's, whoever of the two made it.
  app.put('/api/shared/:owner/:widget/data', async (c) => {
    const tooMany = workspaceWriteRate(c);
    if (tooMany) return tooMany;
    const editor = c.get('user');
    const owner = c.req.param('owner') ?? '';
    const widget = c.req.param('widget') ?? '';
    const target = await sharedWidget(ctx, editor, owner, widget);
    if (!target) return notShared(c);
    const base = baseParam(c);
    if (base instanceof Response) return base;
    const written = await writeData(ctx, c, {
      owner: target.owner.id,
      widget: target.name,
      by: editor,
      writer: writerOfRequest(c),
      base,
      named: target.named,
      right: () => editRight(c, editor, owner, widget),
      snapshot: { user: target.owner.id, view: 'published' },
      full: ownersFull(target.owner.name),
    });
    if (written instanceof Response) return written;
    return c.json(written satisfies PutDataResponse);
  });

  // The user no longer wants what this person shares with them one by one (a list is left at
  // /api/lists/:id/members/:handle). The answer is the same whether they shared anything.
  app.delete('/api/shared/:owner', (c) => {
    const person = c.get('user');
    const owner = normalizeHandle(c.req.param('owner') ?? '');
    const widgets = sharing.leaveOwner(person, owner);
    if (widgets.length > 0) {
      sharing.forgetTitles(person, owner);
      settlePeople(ctx, owner);
      notifyShares(ctx, owner, person);
      notifySharedNotices(ctx, [person]);
      pageChanged(ctx, owner);
    }
    return c.json({ ok: true });
  });

  // What an editor's own assistant changed there, undone by the editor (a session's alone): only that
  // one change, and nothing is told of what the widget held before.
  app.post('/api/shared/:owner/:widget/contents/undo', limit, async (c) => {
    const editor = c.get('user');
    const owner = c.req.param('owner') ?? '';
    const widget = c.req.param('widget') ?? '';
    const target = await sharedWidget(ctx, editor, owner, widget);
    if (!target) return notShared(c);
    return undoRun(ctx, c, {
      owner: target.owner.id,
      widget: target.name,
      by: editor,
      named: target.named,
      right: () => editRight(c, editor, owner, widget),
      snapshot: { user: target.owner.id, view: 'published' },
      full: ownersFull(target.owner.name),
    });
  });

  // Nothing else under /api/shared changes anything: not the code, not a layout, not an audience.
  app.on(['PUT', 'POST', 'PATCH', 'DELETE'], ['/api/shared', '/api/shared/*'], (c) =>
    apiError(c, 405, 'read_only', 'only the data of a widget shared with you to edit can be changed, at /api/shared/<owner>/<widget>/data'),
  );

  // --- the workspace's read-only view ---------------------------------

  app.get('/api/workspace/shares', (c) => {
    const user = c.get('user');
    const widgets: WorkspaceSharesResponse['widgets'] = {};
    for (const [name, audience] of sharing.audiences(user)) {
      if (isEmptyAudience(audience)) continue;
      // How many people, never who: the agent has no use for their names (WorkspaceSharesResponse).
      const byName = (n: number): string[] => (n === 0 ? [] : [n === 1 ? '1 person by name' : `${n} people by name`]);
      const edit = [...audience.lists.filter((l) => l.access === 'edit').map((l) => l.name), ...byName(audience.persons.filter((p) => p.access === 'edit').length), ...(audience.instance === 'edit' ? ['instance'] : [])];
      widgets[name] = { lists: [...audience.lists.map((l) => l.name), ...byName(audience.persons.length)], instance: audience.instance !== false, public: audience.public !== null, page: audience.page, edit };
    }
    // That another system writes the widget's data, never the address itself.
    for (const { widget } of server.push.list(user)) {
      widgets[widget] = { ...(widgets[widget] ?? { lists: [], instance: false, public: false, page: false, edit: [] }), push: true };
    }
    return c.json({ widgets } satisfies WorkspaceSharesResponse);
  });

  app.get('/api/workspace/shared-with-me', async (c) => {
    const widgets = (await sharedWithMe(ctx, c.get('user'))).map(({ ref, owner, name, manifest, revision, via, access }) => ({
      ref,
      owner,
      name,
      manifest,
      revision,
      via,
      access,
    }));
    return c.json({ widgets } satisfies WorkspaceSharedResponse);
  });
}
