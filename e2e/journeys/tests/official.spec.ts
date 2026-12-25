// Official builds: an operator takes the images that the project signed instead of building them, and
// is kept from any other, while the people on the server notice nothing of either.

import { expect, test } from '../support/journey.ts';

/**
 * An image in the project's own registry that is signed, but by a trial run on a branch and not by a
 * release: what somebody could offer who got that far. It is only fetched and refused, never started.
 */
const TRIAL = 'sha-2f50d6528277';
const RELEASE = 'andretheile/tilee/.github/workflows/release.yml@refs/tags/v0.6.0';

/** The official build of this commit, where there is one: release.yml has just published it. */
const { JOURNEYS_OFFICIAL: official, JOURNEYS_OFFICIAL_SIGNER: signer } = process.env;

test('an image without a release’s signature is refused, and an update after it keeps the server as it was', async ({ journey }) => {
  const tilee = await journey.anotherTilee('careful');
  const mira = await journey.arrives('Mira', { at: tilee });
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();

  // The reason counts: a registry or a log that cannot be reached refuses everything.
  const refusal = await tilee.fetchOfficialBuild(TRIAL, RELEASE).then(() => 'taken', String);
  expect(refusal).toContain('no matching CertificateIdentity found');
  expect(refusal).toContain('nothing was changed');

  await tilee.update();
  await mira.live();
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toBeVisible();
  expect(await tilee.build()).toContain('runs no official build');
});

test('a server changes to the official build, and everybody finds their things', async ({ journey }) => {
  test.skip(!official, 'JOURNEYS_OFFICIAL names no official build of this commit');
  const tilee = await journey.anotherTilee('proven');
  const mira = await journey.arrives('Mira', { at: tilee });
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();

  await tilee.fetchOfficialBuild(official!, signer);
  await tilee.update();

  await mira.live();
  const milk = mira.inside('todo').getByRole('checkbox', { name: 'Milk' });
  await milk.click();
  await expect(milk).toHaveCount(0);
  await mira.ask('assistant', 'We are out of milk again', 'adds-milk.sh');
  await expect(milk).toBeVisible();
  expect(await tilee.build(signer)).toContain(`runs the official build ${official}`);
});
