// What a visitor sees of other users' widgets, and the live
// updates that go with it.
//
// sharedWidget() is the one check that every read of someone else's widget passes through: its
// data, its document, a reference on a board, the list of what is shared with a user, and every
// tile of a page. It is keyed by the visitor (sharing.ts: a signed-in user, nobody, or the owner's
// "view as" stand-in), admits nobody for the owner's own widgets, and only admits a widget that is
// in the owner's published snapshot (an embed only while its owner allows its host). Every refusal
// looks the same, so "not shared with you" cannot be told apart from "does not exist".
//
// The same check decides what the visitor may do: its answer carries `access`,
// `edit` or `view`, and the one write path for someone else's widget acts on that and nothing else.
// It also says whether the visitor may be told who changed the data last (`named`): never on a page
// alone and never for somebody who is not signed in; a public link has no visitor and never names
// anyone.
//
// pageFor() builds a page from that check alone: the owner's order, with the tiles the check
// refuses taken out. "View as" calls it with a stand-in.
//
// A tile from another Tilee server (`@andi@tilee.example/budget`) is not in this server's snapshots and
// has no audience here: its owner's server decides who has it, at every read. sharedWidget() knows none
// of them; the board, the list of what is shared with a user, the tile's data and its document ask
// other-servers.ts for it.
//
// Events about a widget go only to the users and page streams that check admits at the moment of
// sending; a share that ends therefore ends its events at once.

import { hasOwnPage, tileReach } from '@tilee/rules/tile-kinds';
import { isAccountId, refOf, tileIn, toldOf } from './account-ids.ts';
import { noticesChanged } from './notice-events.ts';
import { problemOf, say, type Sentence } from './said.ts';
import { shownRevision } from './given-files.ts';
import { assetUrl, pageWidgetUrl, sharedWidgetUrl, type HubContext, type ServerParts } from './context.ts';
import { boardNow } from './now.ts';
import { embedHost } from './pages.ts';
import { asUser, isEmptyAudience, VIA_PAGE, type Visitor } from './sharing.ts';
import { peopleInfo, settlePeople, writerOf } from './people.ts';
import type { StoredData } from './store.ts';
import type { OtherServers, ReceivedTile } from './other-servers.ts';
import { DEFAULT_THEME } from './shared/theme.ts';
import {
  allPinnedWidgets,
  boardOrderForPage,
  compactLayout,
  WIDGET_NAME_PATTERN,
  isFarOwner,
  manifestTitle,
  parseWidgetRef,
  widgetRef,
  type AccountUser,
  type BoardFile,
  type DataBy,
  type DataResponse,
  type EmbedInfo,
  type EndedShare,
  type PageResponse,
  type PageViewer,
  type PageWidget,
  type Problem,
  type ShareAccess,
  type SharedTitle,
  type SharedWidget,
  type ThemeFile,
  type TilePeople,
  type WidgetInfo,
  type WidgetManifest,
} from './shared/types.ts';
import type { WorkspaceSnapshot } from './workspace.ts';
import { othersSiteInfo } from './site-server.ts';

export interface SharedTarget {
  ref: string;
  /** Whose it is: the account's id, and how it is named. */
  ownerId: string;
  owner: AccountUser;
  name: string;
  via: string[];
  manifest: WidgetManifest;
  revision: string;
  /** What the visitor may do with its data. */
  access: ShareAccess;
  /** Whether the visitor may be told who changed its data last. */
  named: boolean;
}

/**
 * The part of a manifest a viewer or a public page gets. How the owner's workspace refreshes the
 * widget (`refresh`, whose command line may name accounts or keys) is not part of a share.
 */
export function viewerManifest(manifest: WidgetManifest): WidgetManifest {
  const out: WidgetManifest = { version: manifest.version, title: manifest.title, size: manifest.size, dataVersion: manifest.dataVersion };
  if (manifest.description !== undefined) out.description = manifest.description;
  // Its name and description in the viewer's language; what its set-up says is the owner's.
  for (const lang of ['en', 'de'] as const) {
    const words = manifest[lang];
    if (!words || (words.title === undefined && words.description === undefined)) continue;
    out[lang] = { ...(words.title !== undefined ? { title: words.title } : {}), ...(words.description !== undefined ? { description: words.description } : {}) };
  }
  if (manifest.kind === 'embed' && manifest.embed) {
    out.kind = 'embed';
    out.embed = { url: manifest.embed.url };
  }
  if (manifest.kind === 'site' && manifest.site) {
    out.kind = 'site';
    out.site = manifest.site;
  }
  return out;
}

/** An embed's address and host, and whether `owner` allows that host. Null for a widget. */
export function embedInfo(server: ServerParts, owner: string, manifest: WidgetManifest): EmbedInfo | null {
  if (manifest.kind !== 'embed' || !manifest.embed) return null;
  const host = embedHost(manifest.embed.url);
  if (!host) return null;
  return { url: manifest.embed.url, host, allowed: server.pages.allowsHost(owner, host) };
}

/**
 * Whether `visitor` may see `owner`'s widget right now, and what it is. Null for every refusal. A
 * string is a signed-in user. An embed whose host the owner has not allowed is shown to nobody but
 * the owner.
 */
export async function sharedWidget(ctx: HubContext, visitor: Visitor | string, owner: string, name: string): Promise<SharedTarget | null> {
  const server = ctx.server;
  if (!server || visitor === '') return null;
  if (!isAccountId(owner) || !WIDGET_NAME_PATTERN.test(name)) return null;
  // Read from disk if the hub does not hold it, and held for the check below.
  const release = await server.snapshots.hold(owner, 'published');
  try {
    return sharedWidgetNow(ctx, visitor, owner, name);
  } finally {
    release();
  }
}

/**
 * The same check, on the published snapshot as the hub holds it this moment, without waiting: what
 * a write asks again at the moment it writes. A snapshot the hub has
 * not read yet counts as none; sharedWidget() reads it first.
 */
export function sharedWidgetNow(ctx: HubContext, visitor: Visitor | string, owner: string, name: string): SharedTarget | null {
  const server = ctx.server;
  if (!server || visitor === '') return null;
  const who: Visitor = typeof visitor === 'string' ? asUser(visitor) : visitor;
  if (!isAccountId(owner) || !WIDGET_NAME_PATTERN.test(name)) return null;
  // What a suspended account shares is shown to nobody.
  if (server.accounts.suspended(owner)) return null;
  const admission = server.sharing.admission(who, owner, name);
  if (!admission) return null;
  const widget = server.snapshots.current(owner, 'published')?.snapshot.widgets[name];
  if (!widget) return null;
  if (widget.manifest.kind === 'embed' && !embedInfo(server, owner, widget.manifest)?.allowed) return null;
  // How far it may go: a site is shown to others on its owner's page only, at its public address.
  const reach = tileReach(widget.manifest);
  if (reach === 'owner' || (reach === 'page' && !admission.via.includes(VIA_PAGE))) return null;
  const ownerRecord = server.accounts.user(owner);
  if (!ownerRecord) return null;
  return {
    ref: widgetRef(ownerRecord.handle, name),
    ownerId: owner,
    owner: toldOf(ownerRecord),
    name,
    via: admission.via,
    manifest: viewerManifest(widget.manifest),
    // Its pictures are part of what a viewer's frame shows.
    revision: shownRevision(server.givenFiles, owner, name, widget.revision),
    // Without a page of its own it has no data to change.
    access: hasOwnPage(widget.manifest) ? admission.access : 'view',
    named: admission.named,
  };
}

/** Who a stored `by` is, by their current name; null for a script, an agent, or an account that is gone. */
function byOf(ctx: HubContext, id: string | null): DataBy {
  if (!id || !ctx.server) return null;
  const user = ctx.server.accounts.user(id);
  return user ? { id: user.handle, name: user.name } : null;
}

/**
 * Stored data as a read answers it; `by` only when the reader may be told it; in a tile that knows its
 * people, by the tile's id for a person who said yes, and never anyone else of its people (a write
 * by one who did not say yes is stored as nobody's, and this is the second
 * guard).
 */
export function dataBody(ctx: HubContext, stored: StoredData | null | undefined, named: boolean, tile?: { owner: string; widget: string }): DataResponse {
  if (!stored) return { data: null, updatedAt: null, by: null };
  return { data: JSON.parse(stored.json) as unknown, updatedAt: stored.updatedAt, by: named ? byOfTile(ctx, tile, stored.by) : null };
}

/** `by` of a write to `tile`: as byOf, but nobody for a person the tile may not name. */
function byOfTile(ctx: HubContext, tile: { owner: string; widget: string } | undefined, id: string | null): DataBy {
  // In a tile that knows its people, a person by the tile's id, or nobody.
  return tile ? writerOf(ctx, tile.owner, tile.widget, id).tell : byOf(ctx, id);
}

/**
 * A tile that somebody else shares with `user`, here or from another server: whose it is, what it is
 * called and what `user` may do with it. For what names a tile or puts it somewhere.
 */
export async function othersTile(ctx: HubContext, user: string, { owner, name }: { owner: string; name: string }): Promise<Pick<SharedTarget, 'owner' | 'manifest' | 'access'> | null> {
  if (owner === user) return null;
  if (!isFarOwner(owner)) return sharedWidget(ctx, user, owner, name);
  const received = await ctx.server?.others?.tile(user, owner, name);
  return received ? { owner: received.owner, manifest: received.manifest, access: 'view' } : null;
}

/** Everything other users share with `viewer` that can be shown, by owner name and then title. */
export async function sharedWithMe(ctx: HubContext, viewer: string): Promise<SharedTarget[]> {
  const server = ctx.server;
  if (!server) return [];
  const out: SharedTarget[] = [];
  for (const { owner, widget } of server.sharing.sharedWith(viewer)) {
    const target = await sharedWidget(ctx, viewer, owner, widget);
    if (target) out.push(target);
  }
  // By the titles the viewer reads, in their language.
  const lang = server.accounts.language(viewer) ?? 'en';
  return out.sort(
    (a, b) =>
      a.owner.name.localeCompare(b.owner.name) ||
      a.owner.handle.localeCompare(b.owner.handle) ||
      manifestTitle(a.manifest, lang).localeCompare(manifestTitle(b.manifest, lang)) ||
      a.name.localeCompare(b.name),
  );
}

/** Every tile from other servers that `viewer` took and that can be shown, as the list has them. */
export async function receivedWidgets(ctx: HubContext, viewer: string): Promise<SharedWidget[]> {
  const server = ctx.server;
  if (!server?.others) return [];
  const tiles = await server.others.tiles(viewer);
  return Promise.all(tiles.map(async (tile) => ({ ref: tile.ref, name: tile.share.widget, ...(await receivedBody(ctx, server.others!, viewer, tile)) })));
}

/** What the board and the list say alike of a tile from another server: it is there to look at, and says where it is from. */
async function receivedBody(ctx: HubContext, others: OtherServers, viewer: string, { owner, manifest, revision, share }: ReceivedTile) {
  return {
    owner,
    manifest,
    revision,
    url: sharedWidgetUrl(ctx.server as ServerParts, ctx.config, viewer, owner.handle, share.widget),
    via: ['server'],
    access: 'view' as const,
    server: { name: share.server, standing: await others.standing(share.server) },
  };
}

export function sharedWidgetBody(ctx: HubContext, viewer: string, target: SharedTarget): SharedWidget {
  const server = ctx.server as ServerParts;
  return {
    ref: target.ref,
    owner: target.owner,
    name: target.name,
    manifest: target.manifest,
    revision: target.revision,
    url: target.manifest.kind === 'embed' ? (target.manifest.embed?.url ?? '') : sharedWidgetUrl(server, ctx.config, viewer, target.ownerId, target.name),
    via: target.via,
    access: target.access,
    ...peopleOf(ctx, viewer, target),
  };
}

/** `people` for a viewer who is one of the tile's people, while it knows them. */
function peopleOf(ctx: HubContext, viewer: string, target: SharedTarget): { people?: TilePeople } {
  const people = peopleInfo(ctx, target.ownerId, target.name, viewer);
  return people ? { people } : {};
}

/**
 * The references (`@owner/name`) on a board: the ones shared with `user`
 * as widgets for `/api/board`, every other one as a warning. While a tile is shared, its title is kept
 * for this board (sharing.ts, noteTitle), so that a share that ended still has a name: `ended` says
 * what the board itself showed before, and nothing the hub knows since. Every reason it ended for
 * reads the same; a reference this board never showed is not in it.
 */
export async function resolveReferences(
  ctx: HubContext,
  user: string,
  board: BoardFile,
): Promise<{ widgets: Record<string, WidgetInfo>; problems: Problem[]; ended: Record<string, EndedShare> }> {
  const widgets: Record<string, WidgetInfo> = {};
  const ended: Record<string, EndedShare> = {};
  const problems: Problem[] = [];
  const refs = new Set([...allPinnedWidgets(board.pinned), ...board.now.map((e) => e.widget)].filter((w) => w.startsWith('@')));
  ctx.server?.sharing.keepTitles(user, refs);
  for (const ref of refs) {
    const parsed = tileIn(ctx.server?.db, ref);
    if (!parsed) continue;
    if (!ctx.server) {
      problems.push(problemOf('warning', 'board.json', say('problem.not_shared_local', { ref })));
      continue;
    }
    if (parsed.owner === user) {
      problems.push(problemOf('warning', 'board.json', say('problem.own_ref', { ref, name: parsed.name })));
      continue;
    }
    const received = await ctx.server.others?.tile(user, parsed.owner, parsed.name);
    if (received) {
      const { manifest, revision, url, ...shared } = await receivedBody(ctx, ctx.server.others!, user, received);
      widgets[ref] = { manifest, revision, url, shared };
      continue;
    }
    if (isFarOwner(parsed.owner)) {
      const absent = await ctx.server.others?.absent(user, parsed.owner, parsed.name);
      problems.push(problemOf('warning', 'board.json', say(absent?.waits ? 'problem.server_waits' : 'problem.not_shared', { ref })));
      if (absent) ended[ref] = absent;
      continue;
    }
    const target = await sharedWidget(ctx, user, parsed.owner, parsed.name);
    if (!target) {
      problems.push(problemOf('warning', 'board.json', say('problem.not_shared', { ref })));
      const kept = ctx.server.sharing.keptTitle(user, parsed.owner, parsed.name);
      if (kept) ended[ref] = kept;
      continue;
    }
    ctx.server.sharing.noteTitle(user, parsed.owner, parsed.name, titleOnly(target.manifest));
    const embed = embedInfo(ctx.server, target.ownerId, target.manifest);
    widgets[ref] = {
      manifest: target.manifest,
      revision: target.revision,
      url: embed ? embed.url : sharedWidgetUrl(ctx.server, ctx.config, user, target.ownerId, target.name),
      shared: { owner: target.owner, via: target.via, access: target.access },
      ...peopleOf(ctx, user, target),
      ...(embed ? { embed } : {}),
      // Someone else's site, put on this board from their page: its public address.
      ...(target.manifest.kind === 'site' ? await othersSiteInfo(ctx, target.ownerId, target.manifest, target.revision) : {}),
    };
  }
  return { widgets, problems, ended };
}

/** What a tile is called, in each language its manifest has. */
export function titleOnly(manifest: WidgetManifest): SharedTitle {
  const en = manifest.en?.title;
  const de = manifest.de?.title;
  return { title: manifest.title, ...(en !== undefined ? { en: { title: en } } : {}), ...(de !== undefined ? { de: { title: de } } : {}) };
}

/**
 * The embed hosts the shell's policy lists for `user`'s board and their sharing pages:
 * their own embeds whose host they allowed, in either view, and the embeds of others
 * that they may see (on their board or shared with them), which the check only admits while their
 * owner allows the host. Nothing else, so the policy never lists a host only another account uses.
 * Every load of the board asks it, so it looks only at the tiles of owners who allow a host.
 */
export async function boardFrameHosts(ctx: HubContext, user: string): Promise<string[]> {
  const server = ctx.server;
  if (!server) return [];
  const hosts = new Set<string>();
  const refs = new Set<string>();
  for (const view of ['draft', 'published'] as const) {
    const snapshot = (await server.snapshots.get(user, view))?.snapshot;
    for (const widget of Object.values(snapshot?.widgets ?? {})) {
      const embed = embedInfo(server, user, widget.manifest);
      if (embed?.allowed) hosts.add(embed.host);
    }
    for (const widget of allPinnedWidgets(snapshot?.board.pinned ?? [])) refs.add(widget);
  }
  for (const entry of boardNow(ctx, await ctx.store.today(user))) refs.add(entry.widget);
  const others = new Map(
    [...[...refs].flatMap((ref) => tileIn(server.db, ref) ?? []), ...server.sharing.sharedWith(user).map(({ owner, widget }) => ({ owner, name: widget }))]
      .filter(({ owner }) => owner !== user)
      .map((tile) => [`${tile.owner}/${tile.name}`, tile]),
  );
  // The check reads the owner's published board, for each tile. An owner who allows no host has no embed
  // that the check admits, and most owners of what is shared with everyone on the server allow none.
  const allowing = server.pages.allowingHosts([...others.values()].map(({ owner }) => owner));
  for (const { owner, name } of others.values()) {
    if (!allowing.has(owner)) continue;
    const target = await sharedWidget(ctx, user, owner, name);
    const embed = target && embedInfo(server, owner, target.manifest);
    if (embed?.allowed) hosts.add(embed.host);
  }
  return [...hosts].sort();
}

// --- live updates -------------------------------------------------------------------------------

/**
 * Who to ask about when a widget's event goes out: whom it is shared with by name and, when it is shared
 * with everyone, every user with an open stream. Nobody else could hear of it.
 */
function listening(ctx: HubContext, server: ServerParts, owner: string, widget: string): string[] {
  const { users, instance } = server.sharing.viewers(owner, widget);
  return instance ? [...users, ...ctx.bus.users()] : users;
}

/**
 * The users who may see at least one of these widgets right now and could hear about it, each once. They
 * pass the same check as a read; whoever may see one of the widgets is not asked about the next.
 */
export function audienceViewers(ctx: HubContext, owner: string, ...widgets: string[]): string[] {
  const server = ctx.server;
  if (!server) return [];
  const out = new Set<string>();
  for (const widget of widgets) {
    const left = listening(ctx, server, owner, widget).filter((user) => !out.has(user));
    for (const user of server.sharing.admittedAmong(owner, widget, left).keys()) out.add(user);
  }
  return [...out];
}

/** The users of one widget (audienceViewers), each with whether they may be told who changes it. */
export function audienceOf(ctx: HubContext, owner: string, widget: string): { user: string; named: boolean }[] {
  const server = ctx.server;
  if (!server) return [];
  return [...server.sharing.admittedAmong(owner, widget, listening(ctx, server, owner, widget))].map(([user, { named }]) => ({ user, named }));
}

async function inPublished(server: ServerParts, owner: string, widget: string): Promise<boolean> {
  return Boolean((await server.snapshots.get(owner, 'published'))?.snapshot.widgets[widget]);
}

/**
 * A widget's data changed, written by `by`: the owner, its viewers and its
 * public page hear about it, each told who wrote it only when they may be.
 */
export async function dataChanged(ctx: HubContext, owner: string, widget: string, data: unknown, updatedAt: string, by: DataBy = null): Promise<void> {
  ctx.bus.publish(owner, { event: 'data', data: { name: widget, data, updatedAt, by } });
  const server = ctx.server;
  server?.others?.tileChanged(owner, widget);
  if (!server || !(await inPublished(server, owner, widget))) return;
  const ref = refOf(server.db, owner, widget);
  // Two events for all viewers, not one each: every stream then sends the same bytes (sse.ts).
  const named = { event: 'shared-data' as const, data: { ref, data, updatedAt, by } };
  const unnamed = { event: 'shared-data' as const, data: { ref, data, updatedAt, by: null } };
  for (const viewer of audienceOf(ctx, owner, widget)) ctx.bus.publish(viewer.user, viewer.named ? named : unnamed);
  const link = server.sharing.audience(owner, widget).public;
  if (link) server.publicBus.publish(link.hash, { event: 'data', data: { data, updatedAt, by: null } });
  // Page streams pass it on only to visitors the check admits, and name the writer only to some (pages-api.ts).
  server.pageBus.publish(owner, { kind: 'data', name: widget, data, updatedAt, by });
}

/**
 * Something about `owner`'s page may have changed for some visitor: an audience, a list, the
 * published board, the page's settings, the allowed hosts. Each open page stream works out its own
 * view again and tells its visitor only when that view changed.
 */
export function pageChanged(ctx: HubContext, owner: string): void {
  ctx.server?.pageBus.publish(owner, { kind: 'changed' });
}

/** Tells the users in `users` that what is shared with them changed. */
export function notifyShared(ctx: HubContext, users: Iterable<string>): void {
  for (const user of new Set(users)) ctx.bus.publish(user, { event: 'shared', data: {} });
}

/**
 * Tells the users in `users` that what is shared with them changed and their notices may have too: a
 * share began or ended, they were put on a list or taken off it, a list of theirs was renamed or
 * deleted, a shared tile's title changed.
 */
export function notifySharedNotices(ctx: HubContext, users: Iterable<string>): void {
  for (const user of new Set(users)) {
    ctx.bus.publish(user, { event: 'shared', data: {} });
    noticesChanged(ctx.bus, user);
  }
}

/** Tells a user that their own audiences or lists changed. */
export function notifyShares(ctx: HubContext, ...users: string[]): void {
  for (const user of new Set(users)) ctx.bus.publish(user, { event: 'shares', data: {} });
}

/**
 * Runs `change` on one widget's audience and tells everyone it affects: the owner, and the users
 * who could see the widget before or can see it now.
 */
export function changeAudience<T>(ctx: HubContext, owner: string, widget: string, change: () => T): T {
  const before = audienceViewers(ctx, owner, widget);
  const result = change();
  // Who left a tile's people loses their answers and marks.
  settlePeople(ctx, owner);
  notifySharedNotices(ctx, [...before, ...audienceViewers(ctx, owner, widget)]);
  notifyShares(ctx, owner);
  pageChanged(ctx, owner);
  return result;
}

/** Ends a widget's whole audience, public link included. */
function unshare(ctx: HubContext, owner: string, widget: string, change: Sentence): boolean {
  const server = ctx.server;
  if (!server) return false;
  const removed = changeAudience(ctx, owner, widget, () => server.sharing.removeAudience(owner, widget, change));
  if (removed?.public) server.publicBus.disconnect(removed.public.hash);
  return removed !== null;
}

const UNPUBLISHED_CHANGE = say('share.unpublished');

/**
 * After a published snapshot arrived: widgets that left it lose
 * their audience and their push address, so that a later widget of the same name does not inherit
 * them; viewers hear about new documents and changed manifests; public pages hear about anything
 * that changes their view.
 *
 * "In the published snapshot" means what can be shown: a valid manifest and a document, the same
 * test as for sharing a widget in the first place. A commit that breaks a shared widget therefore
 * ends its shares; otherwise a commit could drop it and a later commit put something else under
 * the same name in front of the old audience.
 */
export function afterPublishedUpload(ctx: HubContext, owner: string, previous: WorkspaceSnapshot | null, current: WorkspaceSnapshot): void {
  const server = ctx.server;
  if (!server) return;
  const themeChanged = JSON.stringify(previous?.theme ?? null) !== JSON.stringify(current.theme);
  for (const [widget, audience] of server.sharing.audiences(owner)) {
    if (isEmptyAudience(audience)) continue;
    const after = current.widgets[widget];
    // One that became what the assistant knows is shared with nobody any more, as if it had left.
    if (!after || tileReach(after.manifest) === 'owner') {
      unshare(ctx, owner, widget, UNPUBLISHED_CHANGE);
      continue;
    }
    const before = previous?.widgets[widget];
    const manifestChanged = JSON.stringify(before?.manifest ?? null) !== JSON.stringify(after.manifest);
    const revisionChanged = before?.revision !== after.revision;
    const shown = shownRevision(server.givenFiles, owner, widget, after.revision);
    // Who may see it is asked only for a widget that changed: most commits change one of the board's.
    if (manifestChanged) {
      const viewers = audienceViewers(ctx, owner, widget);
      // Title or size changed: the list and the boards change; the notices name the title.
      if (!before || (['en', 'de'] as const).some((lang) => manifestTitle(before.manifest, lang) !== manifestTitle(after.manifest, lang))) notifySharedNotices(ctx, viewers);
      else notifyShared(ctx, viewers);
    } else if (revisionChanged) {
      const ref = refOf(server.db, owner, widget);
      for (const viewer of audienceViewers(ctx, owner, widget)) ctx.bus.publish(viewer, { event: 'shared-widget', data: { ref, revision: shown } });
    }
    if (audience.public && (manifestChanged || revisionChanged || themeChanged)) {
      server.publicBus.publish(audience.public.hash, { event: 'widget', data: { revision: shown } });
    }
    if (revisionChanged && !manifestChanged) server.pageBus.publish(owner, { kind: 'widget', name: widget, revision: shown });
  }
  for (const [widget, before] of Object.entries(server.others ? (previous?.widgets ?? {}) : {})) {
    const after = current.widgets[widget];
    if (!after || !hasOwnPage(after.manifest) || tileReach(after.manifest) !== 'anyone') server.others!.tileGone(owner, widget);
    else if (before.revision !== after.revision || JSON.stringify(before.manifest) !== JSON.stringify(after.manifest)) server.others!.tileChanged(owner, widget);
  }
  server.sharing.dropPageShares(owner, new Set(Object.keys(current.widgets).filter((name) => tileReach(current.widgets[name]!.manifest) !== 'owner')), UNPUBLISHED_CHANGE);
  // A switch whose published page changed hands or no longer asks for it goes.
  settlePeople(ctx, owner);
  // A push address goes with its widget too, and one without contents has none.
  const pushable = new Set(Object.entries(current.widgets).filter(([, w]) => hasOwnPage(w.manifest)).map(([name]) => name));
  if (server.push.dropExcept(owner, pushable).length > 0) ctx.bus.publish(owner, { event: 'push-addresses', data: {} });
  // The layout, a manifest or the theme may have changed; each page stream sees whether its view did.
  pageChanged(ctx, owner);
}

// --- pages ------------------------------------------------------------------

// The page's order and how it is laid out (compactLayout) are in shared/types.ts, which the page's
// arrange mode uses too.
export { compactLayout } from './shared/types.ts';

/** The owner's look on the page: a picture only when the page may show one and there is one. */
export function pageTheme(theme: ThemeFile, picture: boolean): ThemeFile {
  if (theme.background.kind === 'image' && !picture) return { ...theme, background: { kind: 'none' }, tileOpacity: 1 };
  return theme;
}

/** What `visitor` sees of `owner`'s page, with a fingerprint that ignores signed addresses. Null without a page. */
export async function pageFor(
  ctx: HubContext,
  visitor: Visitor,
  owner: string,
  viewer: PageViewer,
): Promise<{ page: PageResponse; fingerprint: string } | null> {
  const server = ctx.server;
  if (!server || !isAccountId(owner)) return null;
  const account = server.accounts.user(owner);
  if (!account || !server.pages.isOn(owner)) return null;
  const settings = server.pages.settings(owner);
  const snapshot = (await server.snapshots.get(owner, 'published'))?.snapshot ?? null;
  // The page's own arrangement, or the board's order, in which a folder's tiles stand in a row where
  // the folder stands; never a folder's fields.
  const own = snapshot?.board.page?.pinned ?? null;
  const order = (own ?? boardOrderForPage(snapshot?.board.pinned ?? [])).filter((e) => !parseWidgetRef(e.widget));

  // Every tile goes through the one check, for this visitor.
  const widgets: Record<string, PageWidget> = {};
  const candidates = [...new Set([...order.map((e) => e.widget), ...Object.keys(snapshot?.widgets ?? {}).sort()])];
  for (const name of candidates) {
    const target = await sharedWidget(ctx, visitor, owner, name);
    if (!target) continue;
    const embed = embedInfo(server, owner, target.manifest);
    widgets[name] = {
      manifest: target.manifest,
      revision: target.revision,
      url: embed ? embed.url : pageWidgetUrl(server, ctx.config, visitor, owner, name),
      ...(embed ? { embed } : {}),
      // A site on the page is shown at its public address.
      ...(target.manifest.kind === 'site' ? await othersSiteInfo(ctx, owner, target.manifest, target.revision) : {}),
    };
  }
  const keep = new Set(Object.keys(widgets));
  const ordered = new Set(order.map((e) => e.widget));
  const extra = Object.keys(widgets)
    .filter((name) => !ordered.has(name))
    .map((name) => ({ widget: name, ...(widgets[name]?.manifest.size ?? { w: 4, h: 3 }) }));
  const layout = compactLayout(order, keep, extra, own === null);

  const ownTheme = snapshot?.theme ?? { ...DEFAULT_THEME };
  const asset = ownTheme.background.kind === 'image' && settings.background ? await server.assets.info(owner, 'background') : null;
  const theme = pageTheme(ownTheme, asset !== null);
  const frameHosts = [...new Set(Object.values(widgets).flatMap((w) => (w.embed ? [w.embed.host] : [])))].sort();
  const page: PageResponse = {
    appName: ctx.config.appName,
    owner: { handle: account.handle, name: account.name, about: settings.about, kind: account.kind },
    theme,
    layout,
    widgets,
    background: asset ? { url: assetUrl(server, ctx.config, owner, 'background', asset.version) } : null,
    indexing: settings.indexing,
    viewer,
    frameHosts,
  };
  const fingerprint = JSON.stringify({
    owner: page.owner,
    theme,
    layout,
    widgets: Object.entries(widgets).map(([name, w]) => [name, w.manifest, w.revision]),
    picture: asset?.version ?? null,
    indexing: page.indexing,
  });
  return { page, fingerprint };
}
