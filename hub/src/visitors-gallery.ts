// The gallery for a visitor without an account, only on a hub where anyone may register
// (REGISTRATION=open): what the product brings and what the galleries the hub follows show, so that
// someone who comes from a link sees what they can build before they sign up.
//
//   GET /api/visitors/gallery?lang=en|de   the starters nobody hid and the ideas of the followed
//                                          galleries, each with its made-up example and the address of
//                                          its preview; never an entry of this server's own gallery,
//                                          never a count, a mark or anything of an account
//   <widget origin>/gallery/<kind>/<id>/<version>/
//                                          the preview's document (widget-server.ts): `s` a starter by
//                                          its name, `g` an idea of a gallery by its id; its language
//                                          comes from the frame's `locale=`, as every tile frame's does
//
// Every path is GET (HEAD), takes no body, sets and reads no cookie (they are answered before the
// sign-in check, which is what reads and renews a session's cookie), and counts in the table of client
// addresses of every public path (public-api.ts, publicLimiter). No answer depends on who asks: the
// list is made once a minute for each language, carries an ETag and may be kept for a minute by
// anyone; a preview's document names everything it is made of in its address and may be kept a day.
// On any other hub none of it exists: the paths answer as any path the hub does not know.

import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { Env } from './auth.ts';
import { etagFor, matchesIfNoneMatch } from './compress.ts';
import type { HubConfig } from './config.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError } from './http.ts';
import { ideaView, parsedExample, starterView } from './library.ts';
import { GALLERY_IDEA_ID_PATTERN, WIDGET_NAME_PATTERN, type LibraryEntry, type VisitorEntry, type VisitorGalleryResponse } from './shared/types.ts';
import type { Language } from '../../gallery/render.mjs';

/** How long the hub keeps a made list, and anyone else may keep its answer. */
export const VISITOR_LIST_KEEP_MS = 60_000;
/** How long a preview's document may be kept: its address names its version, but the hub's own part of it (the SDK) changes with the hub. */
export const VISITOR_PREVIEW_MAX_AGE_S = 86_400;

/** Whether the hub shows its gallery to visitors: only where anyone may register. */
export function visitorsWelcome(config: Pick<HubConfig, 'registration'>): boolean {
  return config.registration === 'open';
}

/** The kinds of a visitor's preview: a starter by its name, an idea of a followed gallery by its id. */
export type VisitorPreviewKind = 's' | 'g';

/** The address of a visitor's preview: kind, id and version, and nothing else (the frame adds its `locale=`). */
export function visitorPreviewUrl(widgetOrigin: string, kind: VisitorPreviewKind, id: string, version: number): string {
  return `${widgetOrigin}/gallery/${kind}/${id}/${version}/`;
}

/**
 * The page and the widget's name of a visitor's preview, or null: only a starter nobody hid or an idea
 * the hub lists now, only in the version the address names, only in English or German.
 */
export function visitorPreviewPage(server: ServerParts, kind: string, id: string, version: string): { html: string; name: string } | null {
  if (!/^[1-9][0-9]{0,8}$/.test(version)) return null;
  if (kind === 's') {
    if (!WIDGET_NAME_PATTERN.test(id)) return null;
    const starter = server.library.visibleStarter(id);
    const html = starter?.files.find((f) => f.path === 'index.html')?.content;
    return starter && starter.name === id && String(starter.version) === version && html !== undefined ? { html, name: starter.name } : null;
  }
  if (kind === 'g') {
    if (!GALLERY_IDEA_ID_PATTERN.test(id)) return null;
    const idea = server.galleries.store.idea(id);
    const html = idea?.card ? idea.files.find((f) => f.path === 'index.html')?.content : undefined;
    return idea && String(idea.version) === version && html !== undefined ? { html, name: idea.name } : null;
  }
  return null;
}

/** Of a card's view, what a visitor sees: named one by one, so that nothing else ever goes along. */
function visitorEntry(view: LibraryEntry, preview: string, example: unknown): VisitorEntry {
  return {
    id: view.id,
    version: view.version,
    title: view.title,
    description: view.description,
    tags: [...view.tags],
    by: { name: view.by.name },
    hasScript: view.hasScript,
    contacts: [...view.contacts],
    wantsSecrets: [...view.wantsSecrets],
    starter: view.starter,
    widget: view.widget,
    ...(view.gallery ? { gallery: { id: view.gallery.id, host: view.gallery.host } } : {}),
    ...(view.project ? { project: view.project } : {}),
    ...(view.playbook ? { playbook: true as const } : {}),
    preview,
    example,
  };
}

/** The list in a language: the starters, then the followed galleries' ideas, as the signed-in gallery orders them. */
function visitorList(ctx: HubContext, server: ServerParts, lang: Language): VisitorGalleryResponse {
  const origin = ctx.config.widgetOrigin;
  const entries: VisitorEntry[] = [];
  for (const starter of server.library.visibleStarters()) {
    // The count of takes is no part of what a visitor sees.
    const view = starterView(starter, lang, 0, ctx.config.appName);
    entries.push(visitorEntry(view, visitorPreviewUrl(origin, 's', starter.name, starter.version), server.library.gallery.example(starter, lang, null)));
  }
  const store = server.galleries.store;
  for (const idea of store.visible(true)) {
    if (!idea.card) continue;
    const view = ideaView(idea, lang, 0, store.setting(idea.gallery), idea.project ? store.project(idea.gallery, idea.project) : null);
    const example = parsedExample(idea.files.find((f) => f.path === 'example.json')?.content ?? 'null');
    entries.push(visitorEntry(view, visitorPreviewUrl(origin, 'g', idea.id, idea.version), example));
  }
  return { entries };
}

/**
 * The visitor's paths, before the sign-in check and behind `guard`, the public paths' limit: only on a
 * hub with open registration.
 */
export function registerVisitorGallery(app: Hono<Env>, ctx: HubContext, guard: MiddlewareHandler<Env>): void {
  const server = ctx.server;
  if (!server || !visitorsWelcome(ctx.config)) return;
  /** The list of each language as it was made, with its ETag and when. */
  const made = new Map<Language, { body: string; etag: string; at: number }>();
  const listOf = (lang: Language) => {
    const kept = made.get(lang);
    if (kept && Date.now() - kept.at < VISITOR_LIST_KEEP_MS) return kept;
    const body = JSON.stringify(visitorList(ctx, server, lang));
    const fresh = { body, etag: etagFor(body), at: Date.now() };
    made.set(lang, fresh);
    return fresh;
  };

  app.use('/api/visitors/*', guard);
  app.all('/api/visitors/*', (c: Context<Env>) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      c.header('Allow', 'GET, HEAD');
      return apiError(c, 405, 'method_not_allowed', 'the gallery for visitors is read with GET');
    }
    if (c.req.path !== '/api/visitors/gallery') return apiError(c, 404, 'not_found', `no endpoint ${c.req.method} ${c.req.path}`);
    const asked = c.req.query('lang');
    const lang: Language = asked === 'de' ? 'de' : 'en';
    const list = listOf(lang);
    const headers = { 'Cache-Control': `public, max-age=${VISITOR_LIST_KEEP_MS / 1000}`, ETag: list.etag, 'Content-Type': 'application/json; charset=utf-8' };
    if (matchesIfNoneMatch(c.req.header('if-none-match'), list.etag)) return c.body(null, 304, headers);
    return c.body(list.body, 200, headers);
  });
}
