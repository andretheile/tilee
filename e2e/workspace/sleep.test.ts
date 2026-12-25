// A workspace that its server's machine puts to sleep: it is asked first, and says no while it is in the middle of
// something.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { looking, Machine } from '../api/support/machine.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, type World } from '../api/support/world.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
let machine: Machine;
let workspace: Workspace;

beforeEach(async () => {
  world = await Machine.world();
  await world.addUser('alice');
  machine = await Machine.connect(world);
  await machine.has([{ handle: 'alice' }]);
  workspace = await newWorkspace(world, 'alice');
  await workspace.start();
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

const board = async (view: 'draft' | 'published') => (await world.api('GET', `/api/board?view=${view}`, { as: 'alice' })).body;
const putToSleep = () => looking(world, world.tryAdmin('sleep', 'alice'));
const tile = (script: string) => `mkdir -p widgets/clock; echo '<p>clock</p>' > widgets/clock/index.html
printf '%s\\n' '#!/bin/sh' '${script}' > widgets/clock/refresh.sh; chmod +x widgets/clock/refresh.sh
printf '%s' '{"version":1,"title":"Clock","refresh":{"command":"./refresh.sh","every":"1h"}}' > widgets/clock/widget.json`;

test('says no while a script runs, and yes once it is over, with everything of it on the server', async () => {
  await workspace.sh(`${tile('until [ -e ../../done ]; do sleep 0.1; done')}; git add --all; git commit --quiet -m Clock`);
  await waitFor(() => workspace.logged('refresh.start').length > 0, 15_000);
  expect(await putToSleep()).toMatchObject({ code: 3, out: [expect.stringContaining('a refresh script runs')] });

  await workspace.sh('touch done');
  await waitFor(async () => (await board('draft')).widgets.clock.refresh?.ok === true, 15_000);
  // This would be committed only in a minute.
  const pinned = [{ widget: 'clock', x: 2, y: 1, w: 5, h: 4 }];
  expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } })).status).toBe(202);
  await waitFor(() => workspace.logged('trigger.done').some((line) => line.includes('board-edit')));
  const asleep = putToSleep();
  const stop = await machine.nextJob('stop', 'alice');
  expect(workspace.logged('sleep.ready')).toHaveLength(1);
  expect((await machine.provisioner.step(stop.id, 'accepted')).status).toBe(200);
  expect(await workspace.stop()).toBe(0);
  expect((await machine.provisioner.done(stop.id, true, null, 'stopped')).status).toBe(200);
  expect(await asleep).toMatchObject({ code: 0, out: ['asleep'] });
  const { board: { pinned: placed }, widgets } = await board('published');
  expect([placed, widgets.clock.refresh.ok]).toEqual([pinned, true]);
});
