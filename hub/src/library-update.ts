// The update of a taken tile to the newest version of what it was taken from: the check before
// the yes (`GET /api/library/updates/:widget`) and the yes (`POST`), which is judged as a take is
// and shares a take's wait for a project's packages (library-take.ts). library-api.ts wires the
// routes.

import type { Context } from 'hono';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import { isProtected, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody } from './http.ts';
import { isHubNativeBoard } from './hub-board.ts';
import { invalidName, langOf, tokenNotAllowed } from './library-api.ts';
import { failTake, HOUR_MS, ideaFrom, judgeIdea, PROJECT_TAKE_WAIT_MS, type PlaybookSend, type ProjectTake, type TakeParts } from './library-take.ts';
import { entryView, galleryName, galleryProjectOf, ideaPlaybook, ideaView, starterView, takenFiles, withRecord, zoneOrNull } from './library.ts';
import { cardTextIn, type IdeaRecord, type ProjectRecord } from './galleries.ts';
import type { PlaybookDelivery } from './playbooks.ts';
import { entryProjectView } from './projects.ts';
import { say } from './said.ts';
import { changesOf, recordOf, starterHash, type TakenRecord } from './tile-updates.ts';
import { tileFacts, type TileFacts } from '@tilee/rules/taken';
import {
  LIBRARY_LIMITS,
  WIDGET_NAME_PATTERN,
  type EntryProjectPart,
  type LibraryEntry,
  type LibraryFile,
  type TakeResponse,
  type TileUpdate,
  type TileUpdatePlaybook,
} from './shared/types.ts';

const updateSchema = z.object(
  {
    // The files' hash of the version the dialog showed, and of the tile as it showed it.
    hash: z.string({ error: 'hash is required: the hash of the version shown' }).regex(/^[0-9a-f]{64}$/, { error: 'hash is a SHA-256 in hex' }),
    base: z.string({ error: 'base is required: the hash of the tile as it was shown' }).regex(/^[0-9a-f]{64}$/, { error: 'base is a SHA-256 in hex' }),
    script: z.literal('seen', { error: 'script is "seen", once the page showed the script' }).optional(),
    project: z.string().regex(/^[0-9a-f]{64}$/, { error: 'project is the digest of the project the page showed' }).optional(),
    playbook: z.string().regex(/^(?:[0-9a-f]{64}|no)$/, { error: 'playbook is the SHA-256 of the instructions shown, or "no"' }).optional(),
    playbookBase: z.string().regex(/^[0-9a-f]{64}$/, { error: 'playbookBase is the SHA-256 of the instructions in force as shown, or null' }).nullable().optional(),
  },
  { error: 'expected { "hash", "base", "script": "seen", "project": "<digest of the project shown>", "playbook": "<sha256 of the instructions shown>" or "no", "playbookBase" }' },
);

/**
 * What an update does to the tile's instructions for the assistant: what the dialog shows (`view`),
 * the text whose yes or no it asks, whether the file goes without a question, and what is recorded
 * when nothing is asked.
 */
interface PlaybookPlan {
  view: TileUpdatePlaybook | null;
  asked: { entry: string; version: number; text: string; sha256: string } | null;
  removes: boolean;
  quiet: PlaybookDelivery | null;
}

// --- updating a taken tile -------------------------------------------------------------------

/** The tile's record of its source and its title, from the owner's working board; null when it has none. */
async function tileRecord(ctx: HubContext, user: string, widget: string): Promise<{ record: TakenRecord; title: string } | null> {
  const manifest = (await ctx.boards.load(user, 'draft')).widgets[widget]?.manifest;
  const record = manifest ? recordOf(manifest) : null;
  return record && manifest ? { record, title: manifest.title } : null;
}

/** What an update to the newest version of a record's source writes, and what the dialog shows of it. */
interface UpdateTarget {
  files: LibraryFile[];
  facts: TileFacts;
  /** The version it gets; null for a starter. */
  to: number | null;
  view: LibraryEntry;
  /** Its scripts are another's (an entry of someone else, an idea): the dialog shows those that come or change. */
  strangers: boolean;
  project: EntryProjectPart | null;
  idea: IdeaRecord | null;
  galleryProject: ProjectRecord | null;
  title: string;
}

/**
 * The newest version of the record's source, as everyone may see it now, with its files as an
 * update writes them; `gone` when the source is not there for the asker any more, `none` when it
 * has nothing newer.
 */
function targetOf(parts: TakeParts, c: Context<Env>, user: string, record: TakenRecord): UpdateTarget | 'gone' | 'none' {
  const { ctx, server, resolve } = parts;
  const library = server.library;
  const galleries = server.galleries;
  const found = resolve(record.id);
  if (!found) return 'gone';
  const lang = langOf(c, server);
  if (found.entry) {
    const entry = found.entry;
    if (entry.version <= record.version) return 'none';
    const files = withRecord(entry.files, { entry: entry.id, version: entry.version, by: entry.ownerName });
    if (!files) return 'gone';
    return { files, facts: tileFacts(files), to: entry.version, view: entryView(entry, user), strangers: entry.user !== user, project: entry.project, idea: null, galleryProject: null, title: entry.title };
  }
  if (found.idea) {
    const idea = found.idea;
    if (idea.version <= record.version) return 'none';
    const galleryProject = idea.project ? galleries.store.project(idea.gallery, idea.project) : null;
    if (idea.project && !galleryProject) return 'gone';
    const files = withRecord(idea.files, ideaFrom(parts, idea, galleryProject));
    if (!files || !idea.card) return 'gone';
    const view = ideaView(idea, lang, galleries.store.taken(idea.gallery, idea.name), galleries.store.setting(idea.gallery), galleryProject);
    return { files, facts: tileFacts(files), to: idea.version, view, strangers: true, project: galleryProject ? galleryProjectOf(galleryProject, lang) : null, idea, galleryProject, title: cardTextIn(idea.card, lang).title };
  }
  const starter = found.starter;
  const tongue = record.lang ?? lang;
  if (starterHash(server, starter, tongue) === record.hash) return 'none';
  const taken = library.gallery.take(starter, tongue, zoneOrNull(server.accounts.timezone(user)));
  const files = withRecord(taken.files, { entry: starter.id, version: starter.version, by: ctx.config.appName, lang: tongue });
  if (!files) return 'gone';
  return { files, facts: tileFacts(files), to: null, view: starterView(starter, lang, library.starterTaken(starter.name), ctx.config.appName), strangers: false, project: null, idea: null, galleryProject: null, title: starter.text[tongue].title };
}

/** The tile, its record and the newest version of its source; or the answer that refuses the update. */
async function updatable(parts: TakeParts, c: Context<Env>, user: string, widget: string): Promise<{ title: string; record: TakenRecord; target: UpdateTarget } | Response> {
  // A board on the hub has no runner to write it: its tiles are taken anew.
  if (isHubNativeBoard(parts.server, user)) return apiError(c, 409, 'needs_workspace', 'an update of a tile is made in a workspace; this board lives on the hub');
  const tile = await tileRecord(parts.ctx, user, widget);
  if (!tile) return apiError(c, 404, 'no_source', 'this tile has no record of where it was taken from, so it cannot be updated');
  const target = targetOf(parts, c, user, tile.record);
  if (target === 'gone') return apiError(c, 410, 'source_gone', 'what this tile was taken from is not in the gallery any more');
  if (target === 'none') return apiError(c, 409, 'nothing_newer', 'this tile has the newest version of what it was taken from');
  return { title: tile.title, record: tile.record, target };
}

/** What a project of the update does in the workspace: nothing, sets it up, or changes it; or the answer that refuses it. */
function projectChange(server: ServerParts, c: Context<Env>, user: string, part: EntryProjectPart | null): TileUpdate['project'] | Response {
  if (!part) return null;
  const standing = server.projects.standing(user, part.name);
  if (standing.kind === 'packages' && standing.part.lockSha256 === part.lockSha256 && [...new Set(standing.part.hosts)].sort().join(' ') === [...new Set(part.hosts)].sort().join(' ')) return null;
  if (standing.kind === 'repository') return apiError(c, 409, 'project_in_the_way', `your workspace has a project named ${part.name} from a repository; this version of the tile sets up one of that name from packages`);
  if (!isProtected(server, user)) return apiError(c, 409, 'not_protected', 'this tile runs a project, which needs a workspace with separate users; it needs an update by your administrator first');
  return { change: standing.kind === 'none' ? 'added' : 'changed', view: entryProjectView(part) };
}

/**
 * What the update does to the tile's instructions for the assistant: only an idea of the product's
 * gallery delivers them, and only the gallery's own (with their record) are changed or taken out;
 * the builder's own for a tile of any other source stay as they are. Compared with the text in
 * force, or the one kept while they are off. While a switch of them is under way, the update waits.
 */
async function playbookPlan(server: ServerParts, c: Context<Env>, user: string, widget: string, target: UpdateTarget, projectChanges: boolean): Promise<PlaybookPlan | Response> {
  const after = ideaPlaybook(target.idea);
  const record = server.playbooks.taken(user, widget);
  const none: PlaybookPlan = { view: null, asked: null, removes: false, quiet: null };
  if (!after && !record) return none;
  if (server.playbooks.switching(user, widget)) return apiError(c, 409, 'playbook_busy', 'a switch of this tile\'s instructions for the assistant is on its way to your workspace; wait for it');
  const file = (await server.snapshots.get(user, 'draft'))?.snapshot.playbooks[widget] ?? null;
  const off = server.playbooks.off(user, widget);
  const before = off ?? (file ? { text: file.text, sha256: file.sha256 } : null);
  const editedByBuilder = before !== null && before.sha256 !== record?.sha256;
  const change = after && !before ? 'added' : !after && before ? 'removed' : after && before && after.sha256 !== before.sha256 ? 'changed' : null;
  // The text stays, but the commands it names change with the project: asked again, while it is followed.
  const reask = change === null && after !== null && projectChanges && !off;
  const asked = change === 'added' || change === 'changed' || reask;
  const view: TileUpdatePlaybook | null =
    change !== null || reask ? { change, before: before?.text ?? null, after: after?.text ?? null, editedByBuilder, reask, asked, sha: after?.sha256 ?? null, base: file?.sha256 ?? null } : null;
  if (asked) return { view, asked: { entry: target.idea!.id, version: target.to!, text: after!.text, sha256: after!.sha256 }, removes: false, quiet: null };
  // The idea has none any more: the gallery's text goes with the update; one the builder changed stays as the person's own.
  if (change === 'removed') return { view, asked: null, removes: !editedByBuilder, quiet: { kind: 'removed', own: editedByBuilder } };
  // The same text with the new version; or a record whose file the builder took out, which goes.
  if (after && record) return { ...none, quiet: { kind: 'same', version: target.to! } };
  return record ? { ...none, quiet: { kind: 'removed', own: false } } : none;
}

/** The runner's facts of the tile as it is now; or the answer that says why there are none. */
async function tileNow(server: ServerParts, c: Context<Env>, user: string, widget: string, entry: string): Promise<TileFacts | Response> {
  const offline = () => apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
  await server.sleep.awake(user, 'take');
  const sent = server.triggers.send(user, { type: 'library-update-check', widget, entry });
  const settled = sent ? server.triggers.settled(user, sent.id) : null;
  if (!settled) return offline();
  const answer = await settled;
  if (answer.timedOut) return offline();
  if (!answer.outcome.ok || !answer.tile) {
    return c.json({ error: { code: 'refused', message: answer.outcome.message, ...(answer.outcome.messageSaid ? { messageSaid: answer.outcome.messageSaid } : {}) } }, 422);
  }
  return answer.tile;
}

/** GET /api/library/updates/:widget, before the yes: what the update changes, from the tile as it is now to the newest version. */
export async function checkUpdate(parts: TakeParts, c: Context<Env, '/api/library/updates/:widget'>): Promise<Response> {
  const { server } = parts;
  if (c.get('auth') !== 'session') return tokenNotAllowed(c, "an update is the person's, on the page");
  const user = c.get('user');
  const widget = c.req.param('widget');
  if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
  const found = await updatable(parts, c, user, widget);
  if (found instanceof Response) return found;
  const { title, record, target } = found;
  const project = projectChange(server, c, user, target.project);
  if (project instanceof Response) return project;
  const playbook = await playbookPlan(server, c, user, widget, target, project !== null);
  if (playbook instanceof Response) return playbook;
  const now = await tileNow(server, c, user, widget, record.id);
  if (now instanceof Response) return now;
  const { touched, ...changes } = changesOf(now, target.facts);
  const answer: TileUpdate = {
    widget,
    title,
    kind: record.kind,
    from: record.kind === 'starter' ? null : record.version,
    to: target.to,
    source: target.view,
    ...changes,
    // Another's script is read before the yes, as at a take.
    scriptFiles: target.strangers ? target.files.filter((f) => touched.includes(f.path)) : [],
    project,
    edited: now.hash !== record.hash,
    hash: target.facts.hash,
    base: now.hash,
    playbook: playbook.view,
  };
  return c.json(answer);
}

/** POST /api/library/updates/:widget, the yes: the update is judged as a take is, and the runner replaces the tile's taken files. */
export async function sendUpdate(parts: TakeParts, c: Context<Env, '/api/library/updates/:widget'>): Promise<Response> {
  const { ctx, server, ideaTakesJudged, projectTakes } = parts;
  const library = server.library;
  const galleries = server.galleries;
  if (c.get('auth') !== 'session') return tokenNotAllowed(c, "an update is the person's, on the page");
  const user = c.get('user');
  const widget = c.req.param('widget');
  if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
  const body = await readBody(c, updateSchema);
  if (body instanceof Response) return body;
  const found = await updatable(parts, c, user, widget);
  if (found instanceof Response) return found;
  const { record, target } = found;
  const lang = langOf(c, server);
  // Exactly the version the dialog showed, or nothing: it shows the newest one again.
  if (target.facts.hash !== body.hash) return apiError(c, 409, 'changed', 'what this tile was taken from changed since the update was shown; show it again');
  const shown = Object.keys(target.facts.scripts).length > 0 && target.strangers;
  if (shown && body.script !== 'seen') return apiError(c, 409, 'script_not_seen', 'this version brings a script by someone else; show it, and update with "script": "seen"');
  const project = projectChange(server, c, user, target.project);
  if (project instanceof Response) return project;
  if (project && body.project !== project.view.digest) return apiError(c, 409, 'changed', 'the project this version sets up is not the one shown; show the update again');
  // Its instructions for the assistant: the person's yes to the text shown, or no, which takes the
  // update and keeps them off; and the file in force as the dialog showed it.
  const plan = await playbookPlan(server, c, user, widget, target, project !== null);
  if (plan instanceof Response) return plan;
  if ((plan.asked && body.playbook === undefined) || (plan.view && body.playbookBase === undefined)) {
    return apiError(c, 409, 'playbook_not_seen', 'this update changes the instructions for the assistant; show them, and update with "playbook": their SHA-256 for the person\'s yes, or "no", and "playbookBase"');
  }
  if (plan.asked && body.playbook !== 'no' && body.playbook !== plan.asked.sha256) return apiError(c, 409, 'changed', 'the instructions for the assistant are not the ones shown; show the update again');
  const yes = body.playbook !== 'no';
  const delivery: PlaybookDelivery | null = plan.asked ? { kind: 'shown', ...plan.asked, yes } : plan.quiet;
  const sent: PlaybookSend =
    plan.asked || plan.removes ? { playbook: plan.asked && yes ? { text: plan.asked.text, sha256: plan.asked.sha256 } : null, playbookBase: body.playbookBase ?? null } : {};
  // A take's limits: one at a time, at most 60 an hour.
  const pending = () => apiError(c, 409, 'take_pending', 'a take or an update of this account is still on its way to the workspace; wait for its answer');
  if (server.takes.waiting(user).length > 0) return pending();
  if (library.takesSince(user, HOUR_MS) >= LIBRARY_LIMITS.takesPerHour) return apiError(c, 429, 'too_many_takes', `at most ${LIBRARY_LIMITS.takesPerHour} takes an hour`);
  await server.sleep.awake(user, 'take');
  if (server.takes.waiting(user).length > 0) return pending();
  if (!server.triggers.isOnline(user)) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
  if (target.idea) {
    if (ideaTakesJudged.has(user)) return pending();
    ideaTakesJudged.add(user);
    let refused: Response | null;
    try {
      refused = await judgeIdea(parts, c, user, target.idea, target.galleryProject);
    } finally {
      ideaTakesJudged.delete(user);
    }
    if (refused) return refused;
    if (server.takes.waiting(user).length > 0) return pending();
    if (!server.triggers.isOnline(user)) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
  }
  if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
  const files = takenFiles(target.files);
  const version = target.to ?? record.version;
  const part = target.project;
  if (project && part) {
    // The project first, as at a take: the person's own yes, carried out at once; the tile follows.
    const origin = target.idea
      ? { entry: record.id, version, title: target.title, by: galleryName(galleries.store.setting(target.idea.gallery), ctx.config.appName), user: null }
      : { entry: record.id, version, title: target.title, by: target.view.by.name.slice(0, 120), user: library.entry(record.id)?.user ?? null };
    const asked = server.projects.takeRequest(user, part, origin, { update: project.change === 'changed' });
    if (!asked.ok) return apiError(c, asked.status, asked.code, asked.message);
    if (asked.kind === 'requested') {
      const take = randomUUID();
      const waiting: ProjectTake = {
        user,
        take,
        entry: record.id,
        version,
        lang,
        title: target.title,
        name: widget,
        files,
        place: false,
        project: { name: part.name, lockSha256: part.lockSha256 },
        update: { widget, base: body.base, added: project.change === 'added' },
        playbook: sent,
        ...(delivery ? { delivery } : {}),
        timer: setTimeout(() => {
          if (projectTakes.get(asked.id) !== waiting) return;
          projectTakes.delete(asked.id);
          server.takes.drop(take);
          failTake(ctx, waiting, say('library.update.project_timeout', { name: part.name, n: PROJECT_TAKE_WAIT_MS / 60_000 }));
        }, PROJECT_TAKE_WAIT_MS),
      };
      waiting.timer.unref();
      projectTakes.set(asked.id, waiting);
      server.takes.add(take, { user, entry: record.id, version, lang, update: true, ...(delivery ? { playbook: delivery } : {}) });
      library.noteTake(user);
      const answer: TakeResponse = { trigger: take, project: 'installing' };
      return c.json(answer, 202);
    }
  }
  const trigger = server.triggers.send(user, {
    type: 'library-update',
    widget,
    entry: record.id,
    version,
    base: body.base,
    files,
    ...(part ? { project: { name: part.name, lockSha256: part.lockSha256 } } : {}),
    ...sent,
  });
  if (!trigger) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
  server.takes.add(trigger.id, { user, entry: record.id, version, lang, update: true, ...(delivery ? { playbook: delivery } : {}) });
  library.noteTake(user);
  const answer: TakeResponse = { trigger: trigger.id, ...(part ? { project: 'there' as const } : {}) };
  return c.json(answer, 202);
}
