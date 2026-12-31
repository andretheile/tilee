// A tile that connects a service: its script speaks with the person at their page, and keeps what the service gave
// it. Only a workspace whose users are apart keeps secrets, so these tests are for the runner in its container.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptLoginCode, encryptSecretValue } from '../../shell/src/server/login-crypto.ts';
import type { ConnectEvent, SecretsResponse } from '../api/support/types.ts';
import { waitFor } from './support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { Page } from './support/page.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

describe('a tile', () => {
  let world: World;
  let workspace: Workspace;
  let page: Page;

  beforeEach(async () => {
    world = await createWorld();
    await world.addUser('alice');
    await world.separateUsers('alice');
    workspace = await newWorkspace(world, 'alice');
    await workspace.start();
    page = await Page.open(world, 'alice');
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
  });

  const secrets = () => page.get<SecretsResponse>('/api/secrets');
  const names = async () => (await secrets()).secrets.map(({ name }) => name);
  const set = async (name: string, value: string) => page.asks('PUT', `/api/secrets/${name}`, await encryptSecretValue(value, name, await waitFor(async () => (await secrets()).publicKey ?? undefined)));

  /** A tile whose two scripts these are. */
  async function makes(connect: string, refresh: string): Promise<void> {
    const declared = { secrets: ['CLIENT_ID', 'SERVICE_TOKEN'] };
    const manifest = { version: 1, title: 'Runs', connect: { command: './connect.sh', title: 'Connect', ...declared }, refresh: { command: './refresh.sh', every: '6h', ...declared } };
    await workspace.sh(`mkdir -p widgets/runs; cd widgets/runs; echo '<p>runs</p>' > index.html
printf '#!/bin/sh\\n' | tee connect.sh > refresh.sh; chmod +x *.sh
cat >> connect.sh <<'END'
${connect}
END
cat >> refresh.sh <<'END'
${refresh}
END
printf '%s' '${JSON.stringify(manifest)}' > widget.json`);
    await waitFor(async () => (await page.get('/api/board?view=draft')).widgets.runs?.refresh?.lastRun ?? undefined, 15_000);
  }

  /** The person presses the button of the tile. */
  async function presses() {
    const { status, body, text } = await world.api('POST', '/api/widgets/runs/connect', { as: 'alice' });
    expect(status, text).toBe(202);
    const id: string = body.connect;
    const step = <S extends ConnectEvent['step']>(name: S) => page.hears<ConnectEvent>('connect', (told) => told.connect === id && told.step === name) as Promise<Extract<ConnectEvent, { step: S }>>;
    return { id, step, says: async (code: string) => page.asks('POST', `/api/connects/${id}/code`, await encryptLoginCode(code, id, (await step('need-code')).publicKey)) };
  }

  /** What the person types. Digits alone would also stand in one of the log's ids now and then. */
  const CODE = 'heron-4711';

  const ASKS = `
    echo "starting, which is no step"
    printf '{"step":"link","url":"https://service.example/allow?client=%s","note":"Allow it for %s"}\\n' "$CLIENT_ID" "$CLIENT_ID"
    echo '{"step":"need-code","label":"The code it shows"}'
    read code
    printf 'SERVICE_TOKEN=first-%s\\nOTHER=x\\n' "$code" > "$BOARD_SECRETS_OUT"`;

  test('is connected, and its script has from then on what the service gave it', async () => {
    await set('CLIENT_ID', 'tilee-client');
    // Each run uses the token up, and gets the next one.
    await makes(`${ASKS}\nprintf '{"step":"done","ok":true,"message":"Connected with first-%s"}\\n' "$code"`, 'echo "with $SERVICE_TOKEN as $CLIENT_ID" >&2; printf "SERVICE_TOKEN=next-of-%s\\n" "$SERVICE_TOKEN" > "$BOARD_SECRETS_OUT"; exit 1');
    const connection = await presses();
    expect(await connection.step('link')).toMatchObject({ url: 'https://service.example/allow?client=tilee-client', note: 'Allow it for [secret CLIENT_ID]', widget: 'runs' });
    expect(await connection.step('need-code')).toMatchObject({ label: 'The code it shows' });
    expect(await connection.says(CODE)).toMatchObject({ ok: true });
    expect(await connection.step('done')).toMatchObject({ ok: true, message: 'Connected with [secret SERVICE_TOKEN]' });
    await waitFor(async () => (await names()).join() === 'CLIENT_ID,SERVICE_TOKEN');

    const kept = () => workspace.asRoot('cat /home/runner/.board/secrets.json');
    expect(await page.asks('POST', '/api/workspace/refresh/runs')).toMatchObject({ ok: false, message: 'with [secret SERVICE_TOKEN] as [secret CLIENT_ID]' });
    // Also one that failed keeps what the service gave it.
    expect(await kept()).toContain(`"next-of-first-${CODE}"`);
    await page.asks('POST', '/api/workspace/refresh/runs');
    expect(await kept()).toContain(`"next-of-next-of-first-${CODE}"`);
    expect(workspace.log.join('\n')).not.toMatch(/heron|tilee-client/);
  });

  test('that is not connected after all is as it was', async () => {
    await set('SERVICE_TOKEN', 'the one before');
    await makes(`${ASKS}\necho '{"step":"done","ok":false,"message":"The service refused it"}'`, 'true');
    const refused = await presses();
    await refused.says(CODE);
    expect(await refused.step('done')).toMatchObject({ ok: false, message: 'The service refused it' });

    // The person may give up, and a script that goes on is ended.
    const given = await presses();
    await given.step('need-code');
    expect((await world.api('POST', '/api/widgets/runs/connect', { as: 'alice' })).status).toBe(409);
    expect((await world.api('POST', `/api/connects/${given.id}/cancel`, { as: 'alice' })).status).toBe(202);
    expect(await given.step('done')).toMatchObject({ ok: false, messageSaid: { code: 'connect.cancelled' } });
    await waitFor(async () => (await workspace.asRoot('pgrep -u script -f connect.sh || true')) === '');

    // A link to anything but a site's own https address ends it.
    await makes(`echo '{"step":"link","url":"http://service.example/"}'; sleep 60`, 'true');
    expect(await (await presses()).step('done')).toMatchObject({ ok: false, messageSaid: { code: 'connect.not_https' } });
    expect([await names(), await workspace.asRoot('grep -c "the one before" /home/runner/.board/secrets.json')]).toEqual([['SERVICE_TOKEN'], '1\n']);
  });

  test('runs again by itself when its person enters what it needs', async () => {
    await makes('true', '[ "$CLIENT_ID" = right ]');
    const state = async () => (await page.get('/api/board?view=draft')).widgets.runs.refresh;
    expect(await state()).toMatchObject({ ok: false, missingSecrets: ['CLIENT_ID', 'SERVICE_TOKEN'] });
    await set('CLIENT_ID', 'right');
    expect(await waitFor(async () => [await state()].find((now) => now.ok))).toMatchObject({ missingSecrets: ['SERVICE_TOKEN'] });
  });
});
