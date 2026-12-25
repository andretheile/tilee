// The hub and its web front (src/front.ts, crates/front) as two processes: what the hub does when the front
// cannot start, and when it ends by itself.

import { spawnSync } from 'node:child_process';
import net from 'node:net';
import { afterAll, afterEach, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createInvite, freePort, idFor, openEvents, removeTempDirs, serverConfig, tempDir, waitFor } from './helpers.ts';
import { createHub } from './test-hub.ts';

let running: Hub | null = null;
const log: string[] = [];

afterEach(async () => {
  log.length = 0;
  await running?.close();
  running = null;
});
afterAll(removeTempDirs);

async function made(change: { frontProgram?: string } = {}): Promise<Hub> {
  const config = serverConfig(await tempDir('hub-front-'), { port: await freePort(), widgetPort: await freePort() });
  running = createHub({ ...config, ...change }, { routineTickMs: 0, log: (line) => log.push(line) });
  return running;
}

/** Kills the web front of this process's one hub, as a crash does. */
function killFront(): void {
  expect(spawnSync('pkill', ['-KILL', '-P', String(process.pid), 'tilee-front']).status).toBe(0);
}

it('a front that ends by itself is started again; its live connections end, and their subscribers are let go', async () => {
  const hub = await made();
  const { config, context } = hub;
  await hub.start();
  const { accounts, triggers } = context.server!;
  expect(accounts.acceptInvite(createInvite(accounts, null), { handle: 'alice', name: 'Alice', password: 'not used' }).ok).toBe(true);
  const connect = () => openEvents(`${config.publicOrigin}/api/workspace/triggers`, { authorization: `Bearer ${accounts.createWorkspaceToken(idFor('alice'))}` });
  const runner = await connect();
  await waitFor(() => (triggers.isOnline(idFor('alice')) ? true : undefined));
  for (let round = 1; round <= 2; round++) {
    killFront();
    await waitFor(() => (log.filter((line) => line.startsWith('front.ended: ended by SIGKILL')).length === round ? true : undefined));
    expect(context.live.size).toBe(0);
    expect(triggers.isOnline(idFor('alice'))).toBe(false);
    await waitFor(() => fetch(`${config.publicOrigin}/api/health`).then((res) => (res.ok ? true : undefined), () => undefined));
  }
  await runner.ended;
  const again = await connect();
  await waitFor(() => (triggers.isOnline(idFor('alice')) ? true : undefined));
  again.close();
  await waitFor(() => (triggers.isOnline(idFor('alice')) ? undefined : true));
});

it('the hub does not start without the front, and says what is missing', async () => {
  const hub = await made({ frontProgram: '/nowhere/tilee-front' });
  await expect(hub.start()).rejects.toThrow(/the web front \/nowhere\/tilee-front did not start: .*ENOENT.*"pnpm native" builds it/);
});

it('the hub does not start on a port that is taken, and says which', async () => {
  const hub = await made();
  const { config } = hub;
  const other = net.createServer();
  await new Promise<void>((resolve) => other.listen(config.widgetPort, config.host, resolve));
  try {
    await expect(hub.start()).rejects.toMatchObject({ code: 'EADDRINUSE', message: expect.stringContaining(`port ${config.widgetPort}`) });
  } finally {
    other.close();
  }
});

it('a request that follows one whose body the hub did not read is answered', async () => {
  const hub = await made();
  const { config, context } = hub;
  await hub.start();
  const { accounts } = context.server!;
  expect(accounts.acceptInvite(createInvite(accounts, null), { handle: 'alice', name: 'Alice', password: 'not used' }).ok).toBe(true);
  const token = accounts.createWorkspaceToken(idFor('alice'));
  const large = JSON.stringify({ lockDiff: 'x'.repeat(300 * 1024) });
  const statuses = new Set<number>();
  for (let round = 0; round < 60; round++) {
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    // One whose length says too much, and one that says no length and is cut off while it comes.
    const said = fetch(`${config.publicOrigin}/api/workspace/projects/requests`, { method: 'POST', headers, body: large });
    const unsaid = fetch(`${config.publicOrigin}/api/workspace/projects/requests`, { method: 'POST', headers, body: new Blob([large]).stream(), duplex: 'half' } as RequestInit);
    for (const refused of await Promise.all([said, unsaid])) statuses.add(refused.status);
    for (let i = 0; i < 6; i++) expect((await fetch(`${config.publicOrigin}/api/health`)).status).toBe(200);
  }
  expect([...statuses]).toEqual([413]);
});
