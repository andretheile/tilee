// What is sent to a route has a size that it may have at most, and nothing larger gets past: a body is read into
// memory, so a route without such a bound would let anybody fill it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Connector, PASSWORD } from '../support/connector-world.ts';
import { createWorld, type Answer, type World } from '../support/world.ts';

const KB = 1024;
const MB = 1024 * KB;

/**
 * The most bytes that each route takes, and what a larger body is refused with; either of two codes where only a runner
 * hears it, which reads neither. A value that is sealed for a workspace has a bound of its own (entered codes in
 * chat/agents.test.ts, secrets in workbench/secrets.test.ts).
 */
const BOUNDS: [bytes: number, code: string, routes: string][] = [
  [KB, 'payload_too_large', `
    PUT /api/me /api/onboarding /api/shown-notes/bob /api/agents/active /api/agents/claude/access /api/playbooks/todo
    PATCH /api/account /api/channels/telegram /api/channels/mail
    POST /api/me/terms /api/me/export /api/proposed/id/take /api/proposed/id/undo /api/proposed/id/close /api/widgets/todo/intake
    POST /api/agents/claude/pause /api/chat/new /api/chat/settings/run`],
  [4 * KB, 'payload_too_large', `
    PUT /api/admin/new-accounts /api/admin/accounts/bob/builder /api/workspace/usage /api/people/bob/todo/answer /api/people/bob/todo/marks
    PUT /api/now-note
    POST /api/admin/invitations /api/people/bob/todo/marks/clear /api/chat/tiles /api/workspace/runs/run/next /api/workspace/runs/run/settings /api/now-lines/dismiss
    POST /api/now-lines/done /api/now-lines/undo /api/now-lines/later /api/library/id/take /api/library/updates/todo
    POST /api/library/updates/todo/merge /api/talks/talk0001/again
    PATCH /api/talks/talk0001
    DELETE /api/admin/accounts/bob`],
  [8 * KB, 'payload_too_large', `
    POST /api/rules /api/widgets/search /api/library /api/wishes /api/wishes/tiles/todo/give
    PUT /api/wishes/id
    PATCH /api/rules/id`],
  [16 * KB, 'payload_too_large', `
    POST /api/session /api/invites/code/accept /api/password-resets/code /api/me/workspace/token /api/codes /api/codes/current/verify /api/signup
    POST /api/password-reset /api/me/password /api/me/address /api/me/address/verify /api/signin/oidc/provider /api/me/identities/provider /api/me/confirm/provider
    POST /api/widgets/todo/history/restore /api/history/restore /api/workspace/projects/todo/settings/proposals /api/queries/todo/open
    POST /api/shared/bob/todo/queries/open /api/pages/bob/queries/todo/open /api/public/token/queries/open /api/notes/list /api/notes/page
    POST /api/notes/unshow /api/notes/tile /api/widgets/todo/jobs/import/start /api/jobs/requests/id/start /api/workspace/jobs/requests
    POST /api/workspace/jobs/id/events /api/lists /api/shares /api/shared/bob/todo/contents/undo /api/widgets/todo/contents/undo
    POST /api/widgets/todo/contents/id/restore /api/workspace/runs/run/undo /api/workspace/runs/run/asks /api/asks /api/asks/prepared/id/send
    POST /api/asks/id/stop /api/page-accounts /api/session/act-as /api/workspace/logins/login/steps /api/workspace/runs/run/suggestion /api/connectors
    POST /api/connectors/id/token /api/connectors/id/tiles/todo/approval /api/workspace/connects/connect/steps /api/sources
    POST /api/workspace/runs/run/offers
    DELETE /api/me/workspace/token /api/me /api/page-accounts/bob /api/connectors/id
    PUT /api/notes/wish /api/shares/todo /api/shares/todo/people/bob /api/asks/id/answer /api/me/page /api/me/embed-hosts /api/agents/models /api/now
    PUT /api/now-lines /api/tile-lines/todo
    PATCH /api/lists/id /api/page-accounts/bob`],
  [32 * KB, 'payload_too_large', `
    PUT /api/projects/todo/settings /api/tile-news/switch /api/workspace/runs/run/arrange
    POST /api/tile-news/looked /api/routines /api/routines/id/change /api/workspace/routines/run
    PATCH /api/routines/id`],
  [64 * KB, 'payload_too_large', `
    POST /api/passkeys/registration /api/passkeys /api/signin/passkey /api/workspace/triggers/id/result /api/db/assistant-grants
    POST /api/db/assistant-grants/table/approve /api/kept/remove /api/kept/verify /api/notes/show /api/workspace/checks/id
    POST /api/workspace/runs/run/tell /api/connector/triggers/id/result /api/notices/seen /api/notices/dismiss /api/notices/clear /api/widget-errors
    PATCH /api/passkeys/id
    PUT /api/workspace/agents /api/layout /api/theme /api/workspace/secrets /api/connector/secrets`],
  [80 * KB, 'payload_too_large', `
    POST /api/workspace/projects/requests/id/done`],
  [256 * KB, 'payload_too_large', `
    POST /api/workspace/projects/requests /api/talks/talk0001/lines`],
  [256 * KB, 'payload_too_large|too_large', `
    PUT /api/workspace/assistant-grants`],
  [256 * KB, 'too_large', `
    POST /api/workspace/assistant-answers/id /api/workspace/kept-answers/id`],
  [392 * KB, 'payload_too_large', `
    POST /api/scripts
    PUT /api/scripts/todo`],
  [400 * KB, 'payload_too_large', `
    POST /api/notes/change`],
  [416 * KB, 'payload_too_large', `
    PUT /api/workspace/projects/state`],
  [512 * KB, 'payload_too_large', `
    POST /api/chat/messages`],
  [640 * KB, 'too_large', `
    POST /api/workspace/merged-answers/id`],
  [MB, 'payload_too_large', `
    PUT /api/connector/refresh-status`],
  [2 * MB, 'payload_too_large', `
    POST /api/workspace/runs/run/events /api/library/check
    PUT /api/workspace/offers/todo`],
  [4 * MB, 'payload_too_large', `
    PUT /api/workspace/refresh-status`],
  [4 * MB, 'too_large', `
    POST /api/workspace/notes-answers/id`],
  [5 * MB, 'image_too_large', `
    PUT /api/assets/background`],
  [Math.ceil((5 * MB * 4) / 3) + 512 * KB, 'payload_too_large', `
    PUT /api/workspace/tile-runs/todo`],
  [8 * MB, 'payload_too_large', `
    PUT /api/workspace/history`],
  [16 * MB + 256 * KB + 1, 'site_too_large', `
    PUT /api/workspace/sites/draft/todo`],
  [17 * MB, 'payload_too_large', `
    PUT /api/workspace/snapshot/draft`],
];

let world: World;
let connector: Connector;
beforeAll(async () => {
  world = await createWorld({ env: { PAGES: 'on', WORKSPACE_MODE: 'hybrid', ADMINS: 'alice' } });
  await world.addUser('alice', 'Alice', { password: PASSWORD });
  await world.addUser('bob');
  connector = await Connector.of(world, 'alice');
});
afterAll(() => world.close());

/** Sends a body of so many bytes, as whoever may ask this route. */
function sends(method: string, path: string, bytes: number): Promise<Answer<any>> {
  const body = `{"padding":"${'x'.repeat(bytes - 14)}"}`;
  if (path.startsWith('/api/connector/')) return connector.api(method, path, body);
  return world.api(method, path, { ...(path.startsWith('/api/workspace/') ? { token: 'alice' } : { as: 'alice' }), body });
}

describe('a body', () => {
  let nowhere: string;
  beforeAll(async () => {
    nowhere = (await world.api('POST', '/api/nowhere', { as: 'alice', body: {} })).text;
  });

  it.each(BOUNDS)('of at most %i bytes, or it is %s', async (bytes, code, lines) => {
    for (const line of lines.trim().split('\n')) {
      const [method, ...paths] = line.trim().split(' ');
      for (const path of paths) {
        const [over, right] = [await sends(method!, path, bytes + 1), await sends(method!, path, bytes)];
        const said = ({ status, body }: Answer<any>) => [status, body?.error?.code];
        // What is refused whatever is sent may be refused before the body is looked at.
        const refused = over.status !== 413 && over.status !== 400 && right.status === over.status;
        expect.soft(said(over), `${method} ${path}`).toEqual(refused ? said(right) : [413, expect.stringMatching(`^(${code})$`)]);
        expect.soft(right.status, `${method} ${path}`).not.toBe(413);
        expect.soft(right.text, `${method} ${path}`).not.toBe(nowhere.replace('POST /api/nowhere', `${method} ${path}`));
      }
    }
  }, 60_000);
});
