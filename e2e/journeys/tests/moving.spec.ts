// Tilee on another server: what an operator carries over by hand, and what the person finds there.

import { expect, test } from '../support/journey.ts';

test('a person moves to another server with their board, their data and their AI', async ({ journey }) => {
  const [old, next] = await Promise.all([journey.anotherTilee('old'), journey.anotherTilee('next')]);
  const mira = await journey.arrives('Mira', { at: old });
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');

  const there = await journey.invited('Mira', { at: next });
  await there.accept();
  await expect(there.page.getByTestId('workspace-strip')).toHaveText('Your AI’s place is ready', { timeout: 90_000 });
  const archive = await old.exportWorkspace(mira.handle, test.info().outputPath('mira.archive'));
  await next.importWorkspace(there.handle, archive);

  // The first visit there still asks for an AI, although the one that came along is signed in.
  await there.page.goto(next.url);
  await there.passOnAgent();
  await expect(there.inside('todo').getByRole('checkbox', { name: 'Milk' })).toBeVisible({ timeout: 60_000 });
  // The AI is signed in there without another sign-in, and works on the same list.
  await there.ask('assistant', 'We need more milk', 'adds-milk.sh');
  await expect(there.inside('todo').getByRole('checkbox', { name: 'Milk' })).toHaveCount(2);
  // The old server still has it all, until the operator removes it.
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toHaveCount(1);
});
