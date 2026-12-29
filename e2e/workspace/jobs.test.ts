// The jobs of a tile: long scripts that its person starts at the page, while everything else in the workspace goes on.
// Only a workspace whose users are apart runs any, so these tests are for the runner in its container.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptSecretValue } from '../../shell/src/server/login-crypto.ts';
import type { JobsResponse, SecretsResponse } from '../api/support/types.ts';
import { waitFor } from './support/wait.ts';
import { closeWorlds, type World } from '../api/support/world.ts';
import { atHome } from './support/home.ts';
import type { Page } from './support/page.ts';
import { Failed } from './support/program.ts';
import { closeWorkspaces, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;

const ASK = { label: 'Since when', type: 'date', min: '2020-01-01', max: 'today' };

/**
 * The tile "runs" with the job "import" that runs these commands, and a script that says something at once. Each script gets its
 * name when it is whole: where the tile is there already, the workspace may be starting the one before, which nobody can write to then.
 */
async function makes(script: string, job: object = {}): Promise<void> {
  const manifest = { version: 1, title: 'Runs', refresh: { command: './refresh.sh', every: '6h' }, jobs: { import: { command: './import.sh', title: 'Import everything', ...job } } };
  await workspace.sh(`mkdir -p widgets/runs; cd widgets/runs; echo '<p>runs</p>' > index.html
printf '#!/bin/sh\\necho "{}" | ../../bin/board data set runs -\\n' > refresh.sh.new
cat > import.sh.new <<'END'
#!/bin/sh
board() { ../../bin/board "$@"; }
progress() { printf '{"progress":%s,"note":"%s"}\\n' "$1" "$2"; }
${script}
END
chmod +x *.sh.new; mv refresh.sh.new refresh.sh; mv import.sh.new import.sh; printf '%s' '${JSON.stringify(manifest)}' > widget.json`);
}

type Run = NonNullable<JobsResponse['jobs'][number]['run']>;
const jobs = () => page.get<JobsResponse>('/api/jobs');
const run = async () => (await jobs()).jobs[0]?.run;
const press = (path: string, body?: object) => world.api('POST', path, { as: 'alice', body });
/** Its last run, once this is so. */
const once = (is: (run: Run) => boolean) =>
  waitFor(async () => [await run()].find((now) => now && is(now)), 20_000);
const ended = () => once(({ state }) => state !== 'running');

/** The person starts it as the page shows it, and gets the id of its run. */
async function starts(input?: string): Promise<string> {
  const { digest } = await waitFor(async () => (await jobs()).jobs[0], 15_000);
  const { status, body, text } = await press('/api/widgets/runs/jobs/import/start', { digest, input });
  expect(status, text).toBe(202);
  return body.id;
}

/** How many sessions its user has in the database. */
const SESSIONS = "select count(*) from pg_stat_activity where usename = 'job'";

describe('a job of a tile', () => {
  beforeEach(async () => {
    ({ world, workspace, page } = await atHome('claude'));
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
  });

  test('works on its own while the scripts of tiles go on, and has what they have', async () => {
    const publicKey = await waitFor(async () => (await page.get<SecretsResponse>('/api/secrets')).publicKey ?? undefined);
    await page.asks('PUT', '/api/secrets/TOKEN', await encryptSecretValue('first-value', 'TOKEN', publicKey));
    await makes(
      `progress 0.25 "since $BOARD_JOB_INPUT with $TOKEN"
psql -XqAtc 'create table if not exists weeks (km int); insert into weeks values (42)' || exit 9
echo raw > /files/raw.csv; board file keep /files/raw.csv > /dev/null || exit 8
echo second-value | board secret update TOKEN > /dev/null || exit 7
until [ -e /files/go ]; do sleep 0.05; done
printf '{"ran":"%s %s"}' "$(id -un)" "$BOARD_JOB" | board data set runs - > /dev/null || exit 6
echo '{"done":true,"message":"Imported 1 week with second-value"}'`,
      { ask: ASK, secrets: ['TOKEN'], limit: '2h', database: true },
    );
    const id = await starts('2026-11-01');
    expect(await once(({ progress }) => progress !== null)).toMatchObject({ id, state: 'running', progress: 0.25, note: 'since 2026-11-01 with [secret TOKEN]', input: '2026-11-01' });
    await waitFor(async () => (await page.get('/api/kept')).total === 1, 15_000);

    // It is the only one of its kind, and not in the way of the others.
    expect((await press('/api/widgets/runs/jobs/import/start', { input: '2026-11-01' })).status).toBe(409);
    expect(await page.asks('POST', '/api/workspace/refresh/runs')).toMatchObject({ ok: true });
    expect((await page.get('/api/data/runs')).data).toEqual({});

    await workspace.sh('touch /files/go');
    expect(await ended()).toMatchObject({ id, state: 'done', message: 'Imported 1 week with [secret TOKEN]' });
    expect((await page.get('/api/data/runs')).data).toEqual({ ran: `job ${id}` });
    expect(await workspace.sh('psql -XqAtc "select km from weeks"')).toBe('42\n');
    expect(await workspace.asRoot('cat /home/runner/.board/secrets.json')).toContain('"second-value"');
    expect(workspace.log.join('\n')).not.toMatch(/first-value|second-value/);
  });

  test('that failed says why, and is started again', async () => {
    await makes('[ -e /files/there ] || { echo "no such file: /files/there" >&2; exit 3; }');
    await starts();
    expect(await ended()).toMatchObject({ state: 'failed', message: 'The job exited with code 3: no such file: /files/there', messageSaid: { code: 'job.exit_output' } });
    await workspace.sh('touch /files/there');
    const again = await starts();
    expect(await once(({ id, state }) => id === again && state !== 'running')).toMatchObject({ state: 'done' });
  });

  test('is only the one that the page showed', async () => {
    await makes('touch /files/ran');
    const { digest } = await waitFor(async () => (await jobs()).jobs[0], 15_000);
    // The page does not know it yet.
    await makes('touch /files/ran', { limit: '3h' });
    expect((await press('/api/widgets/runs/jobs/import/start', { digest })).status).toBe(202);
    expect(await ended()).toMatchObject({ state: 'failed', code: 'job_changed', messageSaid: { code: 'job.changed' } });
    await expect(workspace.sh('cat /files/ran')).rejects.toThrow();
  });

  test('is stopped by its person, and nothing of it stays', async () => {
    await makes(`trap '' TERM
setsid sleep 600 &
psql -XqAtc 'select pg_sleep(600)' &
until [ "$(psql -XqAtc "${SESSIONS}")" = 2 ]; do sleep 0.05; done
progress 0.5 Half
wait`, { database: true });
    const id = await starts();
    await once(({ progress }) => progress === 0.5);
    expect((await press(`/api/jobs/${id}/stop`)).status).toBe(200);
    expect(await ended()).toMatchObject({ state: 'stopped', messageSaid: { code: 'job.stopped' } });
    await waitFor(async () => (await workspace.runningAs('job')) === '', 15_000);
    expect(await workspace.sh(`psql -XqAtc "${SESSIONS}"`)).toBe('0\n');
    // The next one has its turn.
    await makes('true');
    const next = await starts();
    expect(await once((now) => now.id === next && now.state !== 'running')).toMatchObject({ state: 'done' });
  });

  test('ends with its workspace, and its person hears of it', async () => {
    await makes('progress 0.1 Begun; sleep 600');
    await starts();
    await once(({ progress }) => progress === 0.1);
    await workspace.stop();
    expect(await ended()).toMatchObject({ state: 'failed', messageSaid: { code: 'job.restarted' } });
    await workspace.start();

    // Also when the runner had no moment to say it. The container ends with it, at times before the command that ended it is back.
    const id = await starts();
    await once((now) => now.id === id && now.progress === 0.1);
    await workspace.asRoot('pkill -KILL -x tilee-runner').catch((error: unknown) => {
      if (!(error instanceof Failed && error.wasEnded)) throw error;
    });
    await workspace.ended;
    expect((await run())?.state).toBe('running');
    await workspace.start();
    expect(await ended()).toMatchObject({ id, state: 'failed', messageSaid: { code: 'job.restarted' } });
    // The runner writes down that nothing is left to tell once the server has heard it, so the page can know it first.
    await waitFor(async () => /"started": *\[\]/.test(await workspace.asRoot('cat /home/runner/.board-runner/jobs.json')));
  });
});
