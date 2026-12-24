// The keys and tokens of tiles' scripts, from the page that seals one to the runner's home. Only a workspace whose
// users are apart keeps any, so these tests are for the runner in its container (support/workspace.ts).

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptSecretValue } from '../../shell/src/login-crypto.ts';
import type { SecretsResponse } from '../api/support/types.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { Page } from './support/page.ts';
import { APART, closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

describe.skipIf(!APART)('a secret', () => {
  const FILE = '/home/runner/.board/secrets.json';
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

  const onThePage = () => page.get<SecretsResponse>('/api/secrets');
  /** Waits until the page has these names, and no others. */
  const listed = (...names: string[]) => waitFor(async () => JSON.stringify((await onThePage()).secrets.map(({ name }) => name)) === JSON.stringify(names));
  type Key = NonNullable<SecretsResponse['publicKey']>;
  /** What the page seals a value with, for this start of the workspace; another than `before`. */
  const key = (before?: Key): Promise<Key> => waitFor(async () => [(await onThePage()).publicKey].find((now) => now && now.x !== before?.x) ?? undefined);
  const set = async (name: string, value: string, sealedWith?: Key) => page.asks('PUT', `/api/secrets/${name}`, await encryptSecretValue(value, name, sealedWith ?? (await key())));
  /** How often the runner's file has this text. */
  const kept = async (text: string) => Number(await workspace.asRoot(`grep -oF '${text}' ${FILE} | wc -l`));

  test("typed on the page is there by its name, and its value nowhere but in the runner's home", async () => {
    expect(await set('WEATHER_API_KEY', ' sesame-93ab ')).toMatchObject({ type: 'secret-set', ok: true, message: '', name: 'WEATHER_API_KEY' });
    await listed('WEATHER_API_KEY');
    expect(JSON.stringify(await onThePage())).not.toContain('sesame');
    expect(workspace.log.join('\n')).not.toContain('sesame');
    expect(workspace.logged('secrets.set')).toHaveLength(1);

    expect(await kept('"sesame-93ab"')).toBe(1);
    expect(await workspace.asRoot(`stat -c '%U:%G %a' ${FILE}`)).toBe('runner:runner 600\n');
    // Whoever works in the repository, an agent among them, gets no further than the closed home.
    await expect(workspace.sh(`cat ${FILE}`)).rejects.toThrow('Permission denied');
    expect(await workspace.asRoot('grep -rlsF sesame /workspace /files /home /tmp || true')).toBe(`${FILE}\n`);
  });

  test('outlives the workspace, whose key is another with every start', async () => {
    const before = await key();
    await set('ONE', 'the first');
    await set('TWO', 'the second');
    await workspace.stop();
    await workspace.start();
    const after = await key(before);
    await listed('ONE', 'TWO');
    // What was sealed for the earlier start opens no more, and takes the place of nothing.
    expect(await set('ONE', 'too late', before)).toMatchObject({ ok: false, message: expect.stringContaining('Reload the page and enter it again.') });
    expect(await kept('the first')).toBe(1);
    expect((await set('ONE', 'in time', after)).ok).toBe(true);
    expect([await kept('the first'), await kept('in time'), await kept('the second')]).toEqual([0, 1, 1]);
  });

  test('is deleted for good', async () => {
    await set('ONE', 'the first');
    await listed('ONE');
    expect(await page.asks('DELETE', '/api/secrets/ONE')).toMatchObject({ type: 'secret-delete', ok: true });
    await listed();
    expect(await kept('the first')).toBe(0);
  });
});
