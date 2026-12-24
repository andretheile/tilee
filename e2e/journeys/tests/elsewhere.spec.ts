// Workspaces on another machine than the board's. A person never notices where theirs is; whoever runs
// the server looks after it on the machine it is on. Mira has no AI: she writes her scripts herself.

import { expect, test } from '../support/journey.ts';

/** A Tilee whose own machine makes no workspaces. */
const APART = { compose: ['compose.link.yaml'], env: { PROVISION_MAX_WORKSPACES: '0', SLEEP_AFTER: '1' } };

test('a script runs in a workspace on another machine, which sleeps and wakes', async ({ journey }) => {
  const tilee = await journey.anotherTilee('apart', APART);
  const shed = await tilee.withMachine('shed', { PROVISION_SLEEP: 'on' });
  const mira = await journey.invited('Mira', { at: tilee });
  await mira.accept();
  await mira.passOnAgent();

  await mira.writeScript('Greeting', 'Python', 'print("Good morning from", "Python")');
  await expect(mira.printed('greeting')).toHaveText('Good morning from Python');
  expect(await tilee.workspace(mira.handle, shed)).toBe('running');
  expect(await tilee.workspace(mira.handle)).toBe('none');

  // Nobody looks: the workspace sleeps over there. The board still shows what it had, and a change wakes it.
  await mira.page.goto('about:blank');
  await expect.poll(() => tilee.workspace(mira.handle, shed), { timeout: 4 * 60_000, intervals: [2_000] }).toBe('stopped');
  await mira.page.goto(tilee.url);
  await expect(mira.printed('greeting')).toHaveText('Good morning from Python');
  await mira.changeScript('greeting', 'print("Good morning from", "Python")', 'print("Good evening")');
  await expect(mira.printed('greeting')).toHaveText('Good evening');
});

test('the cable between the machines is out for a while', async ({ journey }) => {
  const tilee = await journey.anotherTilee('cabled', APART);
  const attic = await tilee.withMachine('attic');
  const mira = await journey.invited('Mira', { at: tilee });
  await mira.accept();
  await mira.passOnAgent();
  await mira.writeScript('Greeting', 'Python', 'print("Good evening")');
  await expect(mira.printed('greeting')).toHaveText('Good evening');

  await attic.unplug();
  await expect(mira.printed('greeting')).toHaveText('Good evening');
  await attic.plugIn();
  // What she asks for now goes into a connection that is dead already, and is answered all the same.
  await mira.changeScript('greeting', 'print("Good evening")', 'print("Back again")');
  await expect(mira.printed('greeting')).toHaveText('Back again');
});

test('the other machine loses its power, its workspaces are updated there, and one is removed', async ({ journey }) => {
  const tilee = await journey.anotherTilee('tended', APART);
  const barn = await tilee.withMachine('barn');
  const mira = await journey.invited('Mira', { at: tilee });
  await mira.accept();
  await mira.passOnAgent();
  await mira.writeScript('Count', 'Shell (bash)', 'echo one');
  await expect(mira.printed('count')).toHaveText('one');

  // Nobody types anything after the power is back.
  await barn.powerCut();
  await expect.poll(() => tilee.workspace(mira.handle, barn), { timeout: 60_000 }).toBe('running');

  // The operator updates the workspaces where they are, and what is in them stays.
  const made = () => barn.run(`docker container inspect --format '{{.Id}}' board-ws-${mira.handle}`);
  const before = await made();
  await barn.run('docker build --quiet --tag board-workspace:latest - <<< $\'FROM board-workspace:latest\\nLABEL newer=yes\'');
  expect(await barn.run('scripts/update-workspaces')).toContain(mira.handle);
  expect(await made()).not.toBe(before);
  await expect(async () => {
    await mira.page.reload();
    await mira.changeScript('count', 'echo one', 'echo two');
  }).toPass({ timeout: 2 * 60_000 });
  await expect(mira.printed('count')).toHaveText('two');

  // Removed there, it is gone for its person too, and the board stays with what it showed.
  await barn.run(`scripts/remove-workspace ${mira.handle}`);
  expect(await tilee.workspace(mira.handle, barn)).toBe('none');
  await mira.page.reload();
  await expect(mira.printed('count')).toHaveText('two');
});
