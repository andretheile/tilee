// The take of an entry, a starter or an idea of a gallery (`POST /api/library/:id/take`), and the
// takes that wait for their project's packages, which an update of a taken tile shares
// (library-update.ts). library-api.ts wires the route; who may take, and what a take delivers, is
// said at the top of that file.

import type { Context } from 'hono';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import { isProtected, type HubContext, type ServerParts } from './context.ts';
import { answerHub, tooManyHubEdits } from './edit-api.ts';
import { apiError, readBody, workspaceOffline } from './http.ts';
import { isHubNativeBoard, takeIntoHubBoard } from './hub-board.ts';
import { langOf, tokenNotAllowed, tooManyJudgments, unknownEntry } from './library-api.ts';
import { galleryName, galleryProjectOf, ideaBy, ideaFiles, ideaPlaybook, takenFiles, withRecord, type CopyFrom, type EntryRecord, type LoadedStarter } from './library.ts';
import { cardTextIn, type IdeaRecord, type ProjectRecord } from './galleries.ts';
import type { PlaybookDelivery } from './playbooks.ts';
import { projectYes } from './projects.ts';
import { say } from './said.ts';
import { takeFilesProblem, takeHasScript } from '@tilee/rules/board-rules';
import { takenHash } from '@tilee/rules/taken';
import {
  isLibraryId,
  LIBRARY_LIMITS,
  WIDGET_NAME_PATTERN,
  type EntryProjectPart,
  type LibraryEntryFull,
  type LibraryFile,
  type TakeChangedResponse,
  type TakeResponse,
  type TriggerOutcome,
} from './shared/types.ts';
import type { Language } from '../../gallery/render.mjs';

export const HOUR_MS = 60 * 60 * 1000;
/**
 * How long a take waits for the packages of its project to be installed: a minute's wait of a take
 * would not do for some hundred megabytes of wheels. The page waits a little longer.
 */
export const PROJECT_TAKE_WAIT_MS = 20 * 60_000;

const takeSchema = z.object(
  {
    // The version the person saw; another one is 409 `changed`.
    version: z.number({ error: 'version is required: the version of the entry the person saw' }).int().min(1).max(1_000_000),
    as: z.string().regex(WIDGET_NAME_PATTERN, { error: 'as must be a widget name, or null' }).nullable().optional(),
    place: z.boolean({ error: 'place must be true or false' }).optional(),
    script: z.literal('seen', { error: 'script is "seen", once the page showed the script' }).optional(),
    // The hash of the files the page showed (LibraryEntryFull `hash`); another one is 409 `changed`.
    hash: z.string().regex(/^[0-9a-f]{64}$/, { error: 'hash is the hash of the files shown, a SHA-256 in hex' }).optional(),
    // The yes to the project of packages the page showed: its `digest` (projectYes).
    project: z.string().regex(/^[0-9a-f]{64}$/, { error: 'project is the digest of the project the page showed' }).optional(),
    // The yes to the instructions for the assistant the page showed (their SHA-256), or no.
    playbook: z.string().regex(/^(?:[0-9a-f]{64}|no)$/, { error: 'playbook is the SHA-256 of the instructions shown, or "no"' }).optional(),
  },
  { error: 'expected { "version": <the version shown>, "as": "<name>" or null, "place": true, "script": "seen", "hash": "<the hash of the files shown>", "project": "<sha256 of the lock shown>", "playbook": "<sha256 of the instructions shown>" or "no" }' },
);

/** A take that waits for its project's packages, by the id of the request that sets them up. */
export interface ProjectTake {
  user: string;
  /** The id the page waits for. */
  take: string;
  entry: string;
  version: number;
  lang: Language;
  title: string;
  name: string;
  files: LibraryFile[];
  place: boolean;
  project: { name: string; lockSha256: string };
  timer: NodeJS.Timeout;
  /** An update of this tile, from the taken files of this hash, rather than a take; `added` when the project is new to the workspace. */
  update?: { widget: string; base: string; added: boolean };
  /** The instructions for the assistant the trigger carries, as a take's or an update's (PlaybookSend), and what is recorded once it is done. */
  playbook: PlaybookSend;
  delivery?: PlaybookDelivery;
}

/** What a take's or an update's trigger carries of the instructions for the assistant: nothing, the text to write, or (an update) the file to take out. */
export type PlaybookSend = { playbook?: { text: string; sha256: string } } | { playbook: { text: string; sha256: string } | null; playbookBase: string | null };

/** An entry, a starter or an idea of a gallery that everyone may see. */
export type Resolved = { entry: EntryRecord; starter: null; idea: null } | { entry: null; starter: LoadedStarter; idea: null } | { entry: null; starter: null; idea: IdeaRecord };

/** What the take and the update share with the library's routes (registerLibraryRoutes makes it once). */
export interface TakeParts {
  ctx: HubContext;
  server: ServerParts;
  /** An entry, a starter or an idea of a gallery that everyone may see, as shown to the asker. */
  resolve: (id: string) => Resolved | null;
  /** The whole entry as the page shows it to the asker: what a `changed` answer carries. */
  full: (c: Context<Env>, id: string) => LibraryEntryFull | null;
  /** Accounts whose take of a gallery's idea is being judged now. */
  ideaTakesJudged: Set<string>;
  /** Takes that wait for their project's packages, by the id of the request that sets them up. */
  projectTakes: Map<string, ProjectTake>;
}

/**
 * An idea of a gallery judged again at the moment of its take or update, after everything else that
 * can refuse it, against the account's judgments of a minute; its gallery's project first. Null
 * when it may be taken.
 */
export async function judgeIdea(parts: TakeParts, c: Context<Env>, user: string, idea: IdeaRecord, galleryProject: ProjectRecord | null): Promise<Response | null> {
  const { server } = parts;
  const galleries = server.galleries;
  if (!server.judge.allowJudgment(user)) return tooManyJudgments(c);
  // Its project first: the idea is judged with what the hub has of its gallery's projects then.
  const projectVerdict = galleryProject ? await galleries.recheckProject(galleryProject) : null;
  const verdict = await galleries.recheck(idea);
  if (projectVerdict && !projectVerdict.ok) {
    return c.json({ error: { code: 'entry_refused', message: 'the project of this idea does not pass its check now and is gone from the gallery with it; nothing was taken' }, problems: projectVerdict.problems }, 422);
  }
  if (!verdict?.ok) {
    return c.json({ error: { code: 'entry_refused', message: 'this idea does not pass its check now and is gone from the gallery; nothing was taken' }, problems: verdict?.problems ?? [] }, 422);
  }
  return null;
}

/** Where a copy of an idea comes from, as its widget.json says it: the idea, its version, who it is by, its gallery's project's version. */
export function ideaFrom(parts: TakeParts, idea: IdeaRecord, galleryProject: ProjectRecord | null): CopyFrom {
  return {
    entry: idea.id,
    version: idea.version,
    by: ideaBy(idea, parts.server.galleries.store.setting(idea.gallery), parts.ctx.config.appName),
    ...(galleryProject ? { project: galleryProject.version } : {}),
  };
}

/** POST /api/library/:id/take: the person's take of an entry, a starter or an idea of a gallery; the answer, or the refusal. */
export async function takeFromLibrary(parts: TakeParts, c: Context<Env, '/api/library/:id/take'>): Promise<Response> {
  const { ctx, server, resolve, full, ideaTakesJudged, projectTakes } = parts;
  const library = server.library;
  const galleries = server.galleries;
  if (c.get('auth') !== 'session') return tokenNotAllowed(c, "taking is the person's, on the page");
  const user = c.get('user');
  const id = c.req.param('id');
  const found = isLibraryId(id) ? resolve(id) : null;
  if (!found) return unknownEntry(c);
  const body = await readBody(c, takeSchema);
  if (body instanceof Response) return body;
  const lang = langOf(c, server);
  // The version the person saw, or nothing is taken; the current one comes with the answer.
  const current = found.entry ? found.entry.version : found.idea ? found.idea.version : found.starter.version;
  if (body.version !== current) {
    const changed: TakeChangedResponse = { error: { code: 'changed', message: `the entry is at version ${current} now; show it again before it is taken` }, entry: full(c, id) };
    return c.json(changed, 409);
  }
  let files: LibraryFile[];
  let title: string;
  let name: string;
  let version: number;
  let hasScript: boolean;
  /** What comes of an idea's instructions for the assistant, by the person's word; none for every other source. */
  let delivery: PlaybookDelivery | undefined;
  /** An idea's project of its gallery, as the hub lists it now (an idea is shown only with it). */
  const galleryProject: ProjectRecord | null = found.idea?.project ? galleries.store.project(found.idea.gallery, found.idea.project) : null;
  if (found.idea?.project && !galleryProject) return unknownEntry(c);
  /** The project of packages it goes with: an entry's copy of its owner's record, or an idea's gallery's project, in the taker's language. */
  const project: EntryProjectPart | null = found.entry?.project ?? (galleryProject ? galleryProjectOf(galleryProject, lang) : null);
  // The yes names everything shown of the project: another one is a project that changed since.
  const projectChanged = (): Response => {
    const changed: TakeChangedResponse = { error: { code: 'changed', message: 'the project this tile sets up is not the one shown; show it again before it is taken' }, entry: full(c, id) };
    return c.json(changed, 409);
  };
  // A board that lives on the hub takes what it can show itself.
  const hub = isHubNativeBoard(server, user);
  const needsWorkspace = () => apiError(c, 409, 'needs_workspace', 'this tile includes a script and needs a workspace, which Settings, Workspace sets up');
  if (found.entry) {
    const entry = found.entry;
    // A board on the hub is told that a script needs a workspace before it is shown another's script.
    if (hub && (entry.hasScript || project)) return needsWorkspace();
    // Another person's script runs in the taker's workspace: the page shows it first.
    if (entry.hasScript && entry.user !== user && body.script !== 'seen') {
      return apiError(c, 409, 'script_not_seen', 'this entry brings a script by someone else; show it, and take it with "script": "seen"');
    }
    // Its project's packages and hosts are shown to anyone who takes it, its owner too, and the yes names the lock shown.
    if (project && body.project === undefined) {
      return apiError(c, 409, 'project_not_seen', 'this entry goes with a project of packages; show what will be installed and reached, and take it with "project": the digest of the project shown');
    }
    if (project && body.project !== projectYes(project)) return projectChanged();
    // A project and its jobs run as a user of their own, which only a workspace with separate users has.
    if (project && !isProtected(server, user)) {
      return apiError(c, 409, 'not_protected', 'this tile runs a project, which needs a workspace with separate users; it needs an update by your administrator first');
    }
    const recorded = withRecord(entry.files, { entry: entry.id, version: entry.version, by: entry.ownerName });
    if (!recorded) return unknownEntry(c);
    files = recorded;
    title = entry.title;
    name = entry.widget;
    version = entry.version;
    hasScript = entry.hasScript;
  } else if (found.idea) {
    const idea = found.idea;
    // As an entry is taken, from someone outside this server.
    if (hub && (idea.hasScript || project)) return needsWorkspace();
    if (idea.hasScript && body.script !== 'seen') {
      return apiError(c, 409, 'script_not_seen', 'this idea brings a script by someone outside this server; show it, and take it with "script": "seen"');
    }
    // Its gallery's project, as an entry's: shown to whoever takes it, the yes naming the lock shown, only into a workspace with separate users.
    if (project && body.project === undefined) {
      return apiError(c, 409, 'project_not_seen', 'this idea goes with a project of packages of its gallery; show what will be installed and reached, and take it with "project": the digest of the project shown');
    }
    if (project && body.project !== projectYes(project)) return projectChanged();
    if (project && !isProtected(server, user)) {
      return apiError(c, 409, 'not_protected', 'this tile runs a project, which needs a workspace with separate users; it needs an update by your administrator first');
    }
    // Its instructions for the assistant, of the product's gallery only, into a workspace only: the
    // yes names the text shown, or the person says no and they are kept off.
    const playbook = hub ? null : ideaPlaybook(idea);
    if (playbook && body.playbook === undefined) {
      return apiError(c, 409, 'playbook_not_seen', 'this idea brings instructions for the assistant; show them, and take it with "playbook": their SHA-256 for the person\'s yes, or "no"');
    }
    if (playbook && body.playbook !== 'no' && body.playbook !== playbook.sha256) {
      const changed: TakeChangedResponse = { error: { code: 'changed', message: 'the instructions for the assistant are not the ones shown; show them again before it is taken' }, entry: full(c, id) };
      return c.json(changed, 409);
    }
    if (playbook) delivery = { kind: 'shown', entry: idea.id, version: idea.version, text: playbook.text, sha256: playbook.sha256, yes: body.playbook !== 'no' };
    // Its check again comes last, right before the take is written or sent (checkIdea, below).
    const recorded = withRecord(ideaFiles(idea), ideaFrom(parts, idea, galleryProject));
    if (!recorded || !idea.card) return unknownEntry(c);
    files = recorded;
    title = cardTextIn(idea.card, lang).title;
    name = idea.name;
    version = idea.version;
    hasScript = idea.hasScript;
  } else {
    const starter = found.starter;
    const taken = library.gallery.take(starter);
    const recorded = withRecord(taken.files, { entry: starter.id, version: starter.version, by: ctx.config.appName });
    if (!recorded) return unknownEntry(c);
    files = recorded;
    title = starter.text[lang].title;
    name = starter.name;
    version = starter.version;
    hasScript = starter.hasScript;
  }
  // Exactly the files the page showed, when it names them; and always for an idea with a script: a
  // gallery may change an idea's files under the same version, and the script read must be the one
  // that runs.
  if ((body.hash !== undefined || (found.idea && hasScript)) && body.hash !== takenHash(files)) {
    const changed: TakeChangedResponse = { error: { code: 'changed', message: 'the files of the entry are not the ones shown; show it again before it is taken' }, entry: full(c, id) };
    return c.json(changed, 409);
  }
  const toWrite = takenFiles(files);
  let counted = false;
  /**
   * An idea of a gallery is judged again at the moment
   * of its take, after everything else that can refuse the take, against the account's judgments of
   * a minute. Null when it may be taken.
   */
  let checked = false;
  const checkIdea = async (): Promise<Response | null> => {
    if (!found.idea || checked) return null;
    checked = true;
    return judgeIdea(parts, c, user, found.idea, galleryProject);
  };
  if (hub) {
    if (hasScript || project || takeHasScript(toWrite)) return needsWorkspace();
    // What a take into a board on the hub may bring is what a workspace may take (and no
    // script), with its sizes, judged before anything is written.
    const problem = takeFilesProblem(toWrite);
    if (problem) return apiError(c, 422, 'entry_refused', `this tile cannot be taken: ${problem}`);
    // On the hub too: one take at a time, and it counts toward the hour's 60 before the work.
    if (server.takes.waiting(user).length > 0 || !server.hubBoards.startTake(user)) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way; wait for its answer');
    try {
      if (library.takesSince(user, HOUR_MS) >= LIBRARY_LIMITS.takesPerHour) return apiError(c, 429, 'too_many_takes', `at most ${LIBRARY_LIMITS.takesPerHour} takes an hour`);
      const limited = tooManyHubEdits(c, ctx, user);
      if (limited) return limited;
      // One take at a time on the hub (startTake): an account has one such judgment going at most.
      const refused = await checkIdea();
      if (refused) return refused;
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
      library.noteTake(user);
      counted = true;
      const answer = await takeIntoHubBoard(ctx, user, { entry: id, name: body.as ?? name, files: toWrite, place: body.place ?? true, title, may: c.get('stillAuthorized') });
      const answered = answerHub(c, ctx, answer, answer.kind === 'done' && answer.outcome.widget ? { widget: answer.outcome.widget } : {});
      if (answered) return answered;
      // The board became a workspace's meanwhile: the take goes there, as below.
    } finally {
      server.hubBoards.endTake(user);
    }
  }
  // One take at a time, and at most 60 an hour.
  if (server.takes.waiting(user).length > 0) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
  if (!counted && library.takesSince(user, HOUR_MS) >= LIBRARY_LIMITS.takesPerHour) return apiError(c, 429, 'too_many_takes', `at most ${LIBRARY_LIMITS.takesPerHour} takes an hour`);
  // A sleeping workspace is woken, and the take waits for it.
  await server.sleep.awake(user, 'take');
  if (server.takes.waiting(user).length > 0) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
  if (!server.triggers.isOnline(user)) return workspaceOffline(c);
  if (found.idea && !checked) {
    // One judgment of a take at a time per account, so that a burst of one account never fills the
    // workers' queue for everyone else.
    if (ideaTakesJudged.has(user)) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
    ideaTakesJudged.add(user);
    let refused: Response | null;
    try {
      refused = await checkIdea();
    } finally {
      ideaTakesJudged.delete(user);
    }
    if (refused) return refused;
  }
  // The names whose data the hub still keeps: a copy never gets someone's old data.
  const avoid = await ctx.store.widgetsWithData(user);
  // Nothing is awaited from here until the take is noted as on its way: of two at the same moment, one goes.
  if (server.takes.waiting(user).length > 0) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
  if (!server.triggers.isOnline(user)) return workspaceOffline(c);
  if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
  // The text the person said yes to goes with the take; with their no, none does.
  const sent: PlaybookSend = delivery?.kind === 'shown' && delivery.yes ? { playbook: { text: delivery.text, sha256: delivery.sha256 } } : {};
  let projectThere = false;
  if (project && (found.entry || found.idea)) {
    // The project first: the person's own yes to a request of theirs, carried out at once; for an
    // idea, the gallery's project as the hub lists it, never anything of the tile's files.
    const origin = found.entry
      ? { entry: id, version, title, by: found.entry.ownerName.slice(0, 120), user: found.entry.user }
      : { entry: id, version, title, by: galleryName(galleries.store.setting(found.idea!.gallery), ctx.config.appName), user: null };
    const asked = server.projects.takeRequest(user, project, origin);
    if (!asked.ok) return apiError(c, asked.status, asked.code, asked.message);
    if (asked.kind === 'requested') {
      const take = randomUUID();
      const waiting: ProjectTake = {
        user,
        take,
        entry: id,
        version,
        lang,
        title,
        name: body.as ?? name,
        files: toWrite,
        place: body.place ?? true,
        project: { name: project.name, lockSha256: project.lockSha256 },
        playbook: sent,
        ...(delivery ? { delivery } : {}),
        timer: setTimeout(() => {
          // Nothing is taken; a project that is done later is taken away then (projects.ts, done).
          if (projectTakes.get(asked.id) !== waiting) return;
          projectTakes.delete(asked.id);
          server.takes.drop(take);
          failTake(ctx, waiting, say('library.take.project_timeout', { name: project.name, n: PROJECT_TAKE_WAIT_MS / 60_000 }));
        }, PROJECT_TAKE_WAIT_MS),
      };
      waiting.timer.unref();
      projectTakes.set(asked.id, waiting);
      server.takes.add(take, { user, entry: id, version, lang, ...(delivery ? { playbook: delivery } : {}) });
      if (!counted) library.noteTake(user);
      const answer: TakeResponse = { trigger: take, project: 'installing' };
      return c.json(answer, 202);
    }
    projectThere = true;
  }
  const trigger = server.triggers.send(user, {
    type: 'library-take',
    entry: id,
    version,
    title,
    name: body.as ?? name,
    avoid,
    files: toWrite,
    place: body.place ?? true,
    ...(project ? { project: { name: project.name, lockSha256: project.lockSha256 } } : {}),
    ...sent,
  });
  if (!trigger) return workspaceOffline(c);
  server.takes.add(trigger.id, { user, entry: id, version, lang, ...(delivery ? { playbook: delivery } : {}) });
  if (!counted) library.noteTake(user);
  const answer: TakeResponse = { trigger: trigger.id, ...(projectThere ? { project: 'there' as const } : {}) };
  return c.json(answer, 202);
}

/** A take that ended before its trigger was sent: the page hears it under the id it waits for. */
export function failTake(ctx: HubContext, waiting: ProjectTake, sentence: ReturnType<typeof say>): void {
  const outcome: TriggerOutcome = {
    id: waiting.take,
    type: waiting.update ? 'library-update' : 'library-take',
    ok: false,
    message: sentence.text,
    entry: waiting.entry,
    ...(waiting.update ? { widget: waiting.update.widget } : {}),
    ...(sentence.said ? { messageSaid: sentence.said } : {}),
  };
  ctx.bus.publish(waiting.user, { event: 'trigger', data: outcome });
}

/** When a take's or an update's project is done, the tile follows, naming it; or the page hears why not. */
export function finishProjectTakes(parts: TakeParts): void {
  const { ctx, server, projectTakes } = parts;
  server.projects.onDone(async (user, request, ok, message) => {
    const waiting = projectTakes.get(request);
    if (!waiting || waiting.user !== user) return { waited: false };
    projectTakes.delete(request);
    clearTimeout(waiting.timer);
    // The names whose data the hub still keeps, as they are now: a copy never gets old data. Asked while
    // the take still counts as on its way, so that no other one comes in between.
    const avoid = !ok || waiting.update ? [] : await ctx.store.widgetsWithData(user);
    server.takes.drop(waiting.take);
    if (!ok) {
      failTake(ctx, waiting, say(waiting.update ? 'library.update.project_failed' : 'library.take.project_failed', { name: waiting.project.name, why: message ?? '' }));
      return { waited: true };
    }
    // The project is there: now the tile, naming it, so that the runner checks its own record for it.
    const update = waiting.update;
    const sent = update
      ? server.triggers.send(user, { type: 'library-update', widget: update.widget, entry: waiting.entry, version: waiting.version, base: update.base, files: waiting.files, project: waiting.project, ...waiting.playbook })
      : server.triggers.send(user, {
          type: 'library-take',
          entry: waiting.entry,
          version: waiting.version,
          title: waiting.title,
          name: waiting.name,
          avoid,
          files: waiting.files,
          place: waiting.place,
          project: waiting.project,
          ...(waiting.playbook.playbook ? { playbook: waiting.playbook.playbook } : {}),
        });
    if (!sent) {
      failTake(ctx, waiting, say(update ? 'library.update.project_offline' : 'library.take.project_offline', { name: waiting.project.name }));
      // Nobody waits for the project now: one the take made is taken away again.
      return { waited: false };
    }
    const made = !update || update.added ? { madeProject: waiting.project.name } : {};
    server.takes.add(sent.id, { user, entry: waiting.entry, version: waiting.version, lang: waiting.lang, alias: waiting.take, ...made, ...(update ? { update: true as const } : {}), ...(waiting.delivery ? { playbook: waiting.delivery } : {}) });
    return { waited: true };
  });
}
