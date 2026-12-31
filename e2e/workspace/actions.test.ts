// The actions of tiles, from the page that asks for one to the script that does it at a service: what the script gets,
// what it reaches and what not, and that nothing of it stays. The users and the packet filter are those of a workspace's
// container (support/workspace.ts).

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptSecretValue } from '../../shell/src/server/login-crypto.ts';
import type { SecretsResponse } from '../api/support/types.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { HOST, OutThere } from './support/out-there.ts';
import { Page } from './support/page.ts';
import { waitFor } from './support/wait.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;
let outThere: OutThere;

beforeEach(async () => {
  outThere = await OutThere.open();
  outThere.publish({ name: 'lamps', version: '1.0.0', files: { 'lamps/__init__.py': '' } });
  world = await createWorld();
  await world.addUser('alice');
  await world.separateUsers('alice');
  workspace = await newWorkspace(world, 'alice');
  workspace.outThere = outThere;
  await workspace.start();
  page = await Page.open(world, 'alice');
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
  await outThere.close();
});

const ACTIONS = { command: './action.mjs', hosts: [HOST], secrets: ['LAMP_KEY'], can: { look: { title: 'Look', reads: true }, set: { title: 'Set it', input: { to: 'text' } } } };

/** A tile whose script is this, with `asked` for what it was asked. */
const tile = (name: string, script: string, actions: object = ACTIONS, more: object = {}) => `mkdir -p widgets/${name}
cat > widgets/${name}/action.mjs <<'END'
#!/usr/bin/env node
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { json } from 'node:stream/consumers';
const asked = await json(process.stdin);
const says = (answer) => console.log(JSON.stringify(answer));
/** What came of trying it. */
const tries = async (does) => { try { return await does(); } catch (error) { return error.cause?.code ?? error.code ?? error.message; } };
${script}
END
chmod +x widgets/${name}/action.mjs
echo '<p>${name}</p>' > widgets/${name}/index.html
cat > widgets/${name}/widget.json <<'END'
${JSON.stringify({ version: 1, title: name, actions, ...more })}
END
`;

interface OfTile {
  widget: string;
  stand: string;
  digest: string;
}
/** The person looks at what the tile asks for, once the server has it and knows that this workspace can do it, and agrees. */
async function allows(name: string): Promise<void> {
  const { digest } = await waitFor(async () => {
    const { available, tiles } = await page.get<{ available: boolean; tiles: OfTile[] }>('/api/actions');
    return available && tiles.find((one) => one.widget === name && one.stand === 'waiting');
  }, 20_000);
  expect((await world.api('POST', `/api/widgets/${name}/actions/allow`, { as: 'alice', body: { digest } })).status).toBe(200);
}
/** What the tile gets for it: an answer, or the code of a refusal. */
async function acts(name: string, action: string, input: object = {}): Promise<any> {
  const { status, body } = await world.api<any>('POST', `/api/widgets/${name}/actions/${action}/run`, { as: 'alice', body: { input } });
  return status === 200 ? body.answer : body.error.code;
}
async function keeps(name: string, value: string): Promise<void> {
  const { publicKey } = await waitFor(async () => [await page.get<SecretsResponse>('/api/secrets')].find((now) => now.publicKey));
  await page.asks('PUT', `/api/secrets/${name}`, await encryptSecretValue(value, name, publicKey!));
}

describe('an action of a tile', () => {
  test('has its key and its hosts, and reaches nothing else', async () => {
    await keeps('LAMP_KEY', 'anna:first-key');
    await keeps('OTHER_KEY', 'not-for-this-one');
    await workspace.sh(tile('lamp', `
      const get = (url, headers) => tries(async () => (await fetch(url, { headers })).status);
      const opens = (port, host = '127.0.0.1') => tries(() => new Promise((resolve, reject) => net.connect(port, host, () => resolve('open')).on('error', reject)));
      says({
        asked,
        user: os.userInfo().username,
        there: await get('https://${HOST}/simple/lamps/', { authorization: 'Basic ' + Buffer.from(process.env.LAMP_KEY).toString('base64') }),
        gone: await get('https://${HOST}/simple/nothing/'),
        elsewhere: await get('https://elsewhere.test/'),
        plain: await get('http://${HOST}/simple/lamps/'),
        hub: await opens(new URL(process.env.HUB_FOR_TEST ?? 'http://127.0.0.1:${world.env.PORT}').port),
        direct: await opens(${outThere.port}),
        key: process.env.LAMP_KEY,
        names: Object.keys(process.env).filter((name) => /KEY|TOKEN|SECRET/.test(name)).sort(),
        socket: await opens({ path: process.env.BOARD_SOCKET }),
        memory: await tries(() => fs.readdirSync('../../memory').length),
        writes: await tries(() => fs.writeFileSync('here', '')),
        files: await tries(() => fs.writeFileSync('/files/here', '')),
        runner: await tries(() => fs.readFileSync('/home/runner/.board/secrets.json', 'utf8')),
        db: await opens({ path: '/run/board/db/.s.PGSQL.5432' }),
      });`));
    expect(await acts('lamp', 'look')).toMatch(/not_allowed|unknown_action/);
    await allows('lamp');
    const { elsewhere, plain, hub, direct, ...rest } = await acts('lamp', 'set', { to: 'warm' });
    expect(rest).toEqual({
      asked: { action: 'set', input: { to: 'warm' } },
      user: expect.stringMatching(/^action[12]$/),
      there: 200,
      gone: 404,
      // What it prints has the name in the place of the key.
      key: '[secret LAMP_KEY]',
      names: ['BOARD_SECRETS_OUT', 'LAMP_KEY'],
      socket: expect.stringMatching(/^E/),
      memory: 'EACCES',
      writes: 'EACCES',
      files: 'EACCES',
      runner: 'EACCES',
      db: expect.stringMatching(/^E/),
    });
    for (const no of [elsewhere, plain, hub, direct]) expect([200, 'open']).not.toContain(no);
    expect(outThere.readers).toEqual(['anna:first-key']);
    expect(workspace.log.join('\n')).not.toContain('first-key');
  });

  test('keeps a renewed key for the next one, and nothing else of what it did', async () => {
    await keeps('LAMP_KEY', 'first-key');
    await workspace.sh(tile('lamp', `
      const left = [os.homedir() + '/left', '/tmp/left-by-action'].filter((file) => fs.existsSync(file));
      if (asked.action === 'set') {
        fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'LAMP_KEY=' + asked.input.to + '\\n');
        await tries(() => fs.writeFileSync(os.homedir() + '/left', ''));
        await tries(() => fs.writeFileSync('/tmp/left-by-action', ''));
        execFileSync('sh', ['-c', 'sleep 4711 > /dev/null 2>&1 &']);
      }
      says({ left, is: process.env.LAMP_KEY === 'second-key' ? 'the second' : 'the first' });`));
    await allows('lamp');
    expect(await acts('lamp', 'set', { to: 'second-key' })).toEqual({ left: [], is: 'the first' });
    for (let n = 0; n < 2; n += 1) expect(await acts('lamp', 'look')).toEqual({ left: [], is: 'the second' });
    expect(await workspace.runningAs('action1') + (await workspace.runningAs('action2'))).toBe('');
  });

  test('does not wait for a refresh or another tile, and one that takes too long is ended', async () => {
    const quick = { ...ACTIONS, secrets: [] };
    const slow = { refresh: { command: './refresh.sh', every: '6h' } };
    await workspace.sh(`mkdir -p widgets/lamp; printf '#!/bin/sh\\nsleep 45\\n' > widgets/lamp/refresh.sh; chmod +x widgets/lamp/refresh.sh
      ${tile('lamp', `if (asked.action === 'set') await new Promise((resolve) => setTimeout(resolve, 60_000)); says('here');`, quick, slow)}
      ${tile('fan', `says('there');`, quick)}`);
    await allows('lamp');
    await allows('fan');
    await waitFor(async () => (await workspace.runningAs('script')).includes('sleep 45'), 20_000);
    const long = acts('lamp', 'set');
    await waitFor(async () => (await workspace.runningAs('action1') + (await workspace.runningAs('action2'))).includes('action.mjs'));
    const began = Date.now();
    expect(await acts('fan', 'look')).toBe('there');
    expect(Date.now() - began).toBeLessThan(3000);
    expect(await long).toBe('too_slow');
    expect(await acts('lamp', 'look')).toBe('here');
    const { runtimeErrors } = await page.get('/api/check');
    expect(JSON.stringify(runtimeErrors)).toMatch(/Action “set” failed: .*it did not end within 10 seconds/);
  }, 60_000);
});
