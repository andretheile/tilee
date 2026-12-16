// A project, a repository at a commit or packages from PyPI named by a lock: the hub's paths.
//
//   GET    /api/projects                              session: the record, the requests, the state
//   POST   /api/projects/requests/:id/approve         session: the person's yes
//   POST   /api/projects/requests/:id/decline         session: the person's no
//   DELETE /api/projects/:name                        session: the person removes a project
//   GET    /api/projects/:name/settings               session: its settings, with each value and where it comes from
//   PUT    /api/projects/:name/settings               session: { values }: the person's values, all or none
//   POST   /api/projects/:name/settings/proposals/:id/set   session: the person sets what a run proposed
//   DELETE /api/projects/:name/settings/proposals/:id       session: "Not now"
//   POST   /api/workspace/projects/:name/settings/proposals a builder's or an assistant's run token in a
//                                                     chat: { name, value }, a value it proposes
//   GET    /api/workspace/projects                    runner: the record it follows
//   POST   /api/workspace/projects/requests           runner: a request, with what it fetched and checked
//   POST   /api/workspace/projects/requests/:id/done  runner: how an apply ended
//   PUT    /api/workspace/projects/state              runner: each project's state
//
// What a runner sends is checked field by field and bounded: a runner may be a
// stranger's software.

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { Env } from './auth.ts';
import { workspaceStatus, type HubContext } from './context.ts';
import { apiError, readBody } from './http.ts';
import { RUN_ID_PATTERN } from './chat.ts';
import { PROJECT_REQUEST_MAX_BYTES, hiddenCharacterIn, projectRequestProblem, type ProjectRequestBody } from '@tilee/rules/project-request';
import { COMMANDS_OFFERED_MAX_BYTES } from '@tilee/rules/project-commands';
import { SETTINGS_DECLARED_MAX_BYTES } from '@tilee/rules/project-settings';
import { PROJECT_COMMIT_PATTERN, PROJECT_SLOTS, projectNameProblem, type ProjectsResponse } from './shared/types.ts';
import { SETTING_NAME, SETTINGS_MAX } from '@tilee/rules/project-settings';

const REQUEST_ID = /^[0-9a-f-]{36}$/;
const STATE_MAX_BYTES = PROJECT_SLOTS * (SETTINGS_DECLARED_MAX_BYTES + COMMANDS_OFFERED_MAX_BYTES + 4 * 1024) + 16 * 1024;

const name = z.string().refine((v) => projectNameProblem(v) === null, { error: 'not a project name' });
const commit = z.string().regex(PROJECT_COMMIT_PATTERN);
const text = (max: number) => z.string().max(max).refine((v) => !hiddenCharacterIn(v, true), { error: 'control characters' });

// The person's values by name: a text (a number, a switch's true or false, a choices' list joined by
// commas), a number, true or false, a list of a choices' values, or null for the default. Each is
// checked against its setting by the shared rules (project-settings.ts).
const settingsBody = z.strictObject(
  {
    values: z
      .record(z.string().max(64), z.union([z.string().max(4096), z.number(), z.boolean(), z.array(z.string().max(64)).max(64), z.null()]))
      .refine((v) => Object.keys(v).length <= SETTINGS_MAX, { error: `at most ${SETTINGS_MAX} values` }),
  },
  { error: 'expected { "values": { "<NAME>": <value or null>, ... } }' },
);

// What a run proposes: one setting's name and the value as text (bin/board sends what was typed).
const proposalBody = z.strictObject(
  {
    name: z.string({ error: 'name is the name of one of the project\'s settings' }).regex(SETTING_NAME, { error: 'name is the name of one of the project\'s settings, such as COACH_NAME' }),
    value: z.string({ error: 'value is the value as text' }).max(4096, { error: 'value is at most 4096 characters' }),
  },
  { error: 'expected { "name", "value" } and nothing else' },
);

const doneSchema = z.strictObject({
  ok: z.boolean(),
  // A long reason is cut, never a reason to refuse the answer.
  message: z.string().max(64 * 1024).optional(),
});

const stateSchema = z.strictObject({
  projects: z
    .array(
      z.strictObject({
        name,
        state: z.enum(['ready', 'fetching', 'building', 'failed', 'missing']),
        commit: commit.nullable(),
        // Packages: the sha256 of the lock the environment is built from.
        lock: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
        env: z.enum(['python', 'node']).nullable(),
        message: text(300).nullable(),
        // Packages: what the runner read of the package's contract. Its sections are checked again
        // with the shared rules by the record (projects.ts), which keeps nothing the rules refuse.
        contract: z
          .strictObject({
            lock: z.string().regex(/^[0-9a-f]{64}$/),
            found: z.boolean(),
            problem: text(300).nullable(),
            settings: z.unknown(),
            settingsProblem: text(300).nullable(),
            commands: z.unknown(),
            commandsProblem: text(300).nullable(),
          })
          .optional(),
      }),
    )
    .max(PROJECT_SLOTS),
});

export function registerProjectRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;

  const runnerOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'token' ? null : apiError(c, 403, 'token_not_allowed', 'Only the workspace\'s runner uses this path.');
  const sessionOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'session' ? null : apiError(c, 403, 'session_required', 'Only the person, signed in on the page, sees and answers this.');

  app.get('/api/projects', (c) => {
    const refused = sessionOnly(c);
    if (refused) return refused;
    const user = c.get('user');
    const body: ProjectsResponse = {
      projects: server.projects.list(user),
      requests: server.projects.requests(user),
      slots: PROJECT_SLOTS,
      workspace: workspaceStatus(server, user),
    };
    return c.json(body);
  });

  app.post('/api/projects/requests/:id/approve', async (c) => {
    const refused = sessionOnly(c);
    if (refused) return refused;
    const id = c.req.param('id') ?? '';
    if (!REQUEST_ID.test(id)) return apiError(c, 404, 'not_found', 'There is no such request.');
    const user = c.get('user');
    await server.sleep.awake(user, 'project');
    const result = server.projects.approve(user, id);
    if (!result.ok) return apiError(c, result.status, result.code, result.message);
    return c.json({ ok: true }, 202);
  });

  app.post('/api/projects/requests/:id/decline', (c) => {
    const refused = sessionOnly(c);
    if (refused) return refused;
    const id = c.req.param('id') ?? '';
    if (!REQUEST_ID.test(id)) return apiError(c, 404, 'not_found', 'There is no such request.');
    const result = server.projects.decline(c.get('user'), id);
    if (!result.ok) return apiError(c, result.status, result.code, result.message);
    return c.json({ ok: true });
  });

  app.delete('/api/projects/:name', (c) => {
    const refused = sessionOnly(c);
    if (refused) return refused;
    const project = c.req.param('name') ?? '';
    if (projectNameProblem(project) !== null || !server.projects.remove(c.get('user'), project)) return apiError(c, 404, 'not_found', 'There is no such project.');
    return c.json({ ok: true });
  });

  // A project's settings: the person's alone, on the page. A run's token, the runner's and a
  // connector's are refused (as the playbook switch refuses them): no value changes without a click.
  app.get('/api/projects/:name/settings', (c) => {
    const refused = sessionOnly(c);
    if (refused) return refused;
    const project = c.req.param('name') ?? '';
    const view = projectNameProblem(project) === null ? server.projectSettings.view(c.get('user'), project) : null;
    if (!view) return apiError(c, 404, 'not_found', 'There is no such project.');
    return c.json(view);
  });

  app.put(
    '/api/projects/:name/settings',
    bodyLimit({ maxSize: 32 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'The values of a project are at most 32 KB.') }),
    async (c) => {
      const refused = sessionOnly(c);
      if (refused) return refused;
      const project = c.req.param('name') ?? '';
      if (projectNameProblem(project) !== null) return apiError(c, 404, 'not_found', 'There is no such project.');
      const body = await readBody(c, settingsBody);
      if (body instanceof Response) return body;
      const result = server.projectSettings.save(c.get('user'), project, body.values);
      if (!result.ok) return c.json({ error: { code: result.code, message: result.message, ...(result.fields ? { fields: result.fields } : {}) } }, result.status);
      server.projects.changed(c.get('user'));
      return c.json(result.view);
    },
  );

  // A waiting proposal: the person sets it (their own act, checked again now) or puts it away.
  app.post('/api/projects/:name/settings/proposals/:id/set', (c) => {
    const refused = sessionOnly(c);
    if (refused) return refused;
    const project = c.req.param('name') ?? '';
    const id = c.req.param('id') ?? '';
    if (projectNameProblem(project) !== null || !REQUEST_ID.test(id)) return apiError(c, 404, 'proposal_gone', 'This suggestion waits no longer: it was set, put away or replaced.');
    const user = c.get('user');
    const result = server.projectSettings.setProposal(user, project, id);
    // A refusal may have taken the proposal away: the page hears of it either way.
    server.projects.changed(user);
    if (!result.ok) return apiError(c, result.status, result.code, result.message);
    return c.json(result.view);
  });

  app.delete('/api/projects/:name/settings/proposals/:id', (c) => {
    const refused = sessionOnly(c);
    if (refused) return refused;
    const project = c.req.param('name') ?? '';
    const id = c.req.param('id') ?? '';
    const user = c.get('user');
    if (projectNameProblem(project) !== null || !REQUEST_ID.test(id) || !server.projectSettings.dropProposal(user, project, id)) {
      return apiError(c, 404, 'proposal_gone', 'This suggestion waits no longer: it was set, put away or replaced.');
    }
    server.projects.changed(user);
    return c.json({ ok: true });
  });

  // A builder's or an assistant's run in a chat proposes a value (bin/board project settings <name>
  // --propose NAME=value); the person sets it with one press. auth.ts lets every run's token here, so
  // that a routine's run, a check's, a script and a job hear why not, in a sentence.
  app.post('/api/workspace/projects/:name/settings/proposals', bodyLimit({ maxSize: 16 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'A proposal is at most 16 KB.') }), async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) {
      return apiError(c, 403, 'run_token_required', "A tile's script or job does not propose a setting: only a builder's or an assistant's run in a chat does, and only the person sets one, in Settings, Projects.");
    }
    if (run.routine !== null) {
      return apiError(c, 403, 'not_for_routines', "A routine's run does not propose a setting: nobody is there to answer it. Say in the routine's answer what the person may want to change, and where (Settings, Projects).");
    }
    if (!RUN_ID_PATTERN.test(run.id)) return apiError(c, 403, 'not_for_checks', "A check's run does not propose a setting: only a builder's or an assistant's run in a chat does.");
    const project = c.req.param('name') ?? '';
    if (projectNameProblem(project) !== null) return apiError(c, 404, 'not_found', `There is no project ${project.slice(0, 40)}: bin/board project list names them.`);
    const body = await readBody(c, proposalBody);
    if (body instanceof Response) return body;
    if (!c.get('stillAuthorized')()) return apiError(c, 401, 'invalid_token', 'the run token is not valid: its run has ended');
    const user = c.get('user');
    const result = server.projectSettings.propose(user, project, body.name, body.value, run.mode === 'builder' ? 'builder' : 'assistant', run.id);
    if (!result.ok) return apiError(c, result.status, result.code, result.message);
    server.projects.changed(user);
    return c.json(
      {
        proposal: result.id,
        replaced: result.replaced,
        message: `Proposed ${body.name} = "${result.value}"${result.replaced ? ', in place of the proposal that waited for it' : ''}. Nothing is set yet: the person sets it with one press under your answer, or in Settings, Projects. Say in one sentence what you proposed and why.`,
      },
      201,
    );
  });

  app.get('/api/workspace/projects', (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    return c.json({ projects: server.projects.recordForRunner(c.get('user')) });
  });

  app.post(
    '/api/workspace/projects/requests',
    bodyLimit({ maxSize: PROJECT_REQUEST_MAX_BYTES, onError: (c) => apiError(c, 413, 'payload_too_large', 'A project request is at most 256 KB.') }),
    async (c) => {
      const refused = runnerOnly(c);
      if (refused) return refused;
      // One description of the request, shared with the runner (rules/project-request.ts).
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      const problem = projectRequestProblem(raw);
      if (problem) return apiError(c, 400, 'invalid_body', problem);
      const result = server.projects.request(c.get('user'), raw as ProjectRequestBody);
      if (!result.ok) return apiError(c, result.status, result.code, result.message);
      return c.json({ id: result.id }, 201);
    },
  );

  app.post(
    '/api/workspace/projects/requests/:id/done',
    bodyLimit({ maxSize: 80 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'The answer is too large.') }),
    async (c) => {
      const refused = runnerOnly(c);
      if (refused) return refused;
      const id = c.req.param('id') ?? '';
      if (!REQUEST_ID.test(id)) return apiError(c, 404, 'not_found', 'There is no such request being carried out.');
      const body = await readBody(c, doneSchema);
      if (body instanceof Response) return body;
      if (!server.projects.done(c.get('user'), id, body.ok, body.message)) return apiError(c, 404, 'not_found', 'There is no such request being carried out.');
      return c.json({ ok: true });
    },
  );

  app.put(
    '/api/workspace/projects/state',
    // With each project's contract: its settings (SETTINGS_DECLARED_MAX_BYTES) and its commands
    // (COMMANDS_OFFERED_MAX_BYTES), for each of PROJECT_SLOTS projects, and room for the rest.
    bodyLimit({ maxSize: STATE_MAX_BYTES, onError: (c) => apiError(c, 413, 'payload_too_large', `The state of the projects is at most ${STATE_MAX_BYTES / 1024} KB.`) }),
    async (c) => {
      const refused = runnerOnly(c);
      if (refused) return refused;
      const body = await readBody(c, stateSchema);
      if (body instanceof Response) return body;
      server.projects.report(c.get('user'), body.projects);
      return c.json({ ok: true });
    },
  );
}
