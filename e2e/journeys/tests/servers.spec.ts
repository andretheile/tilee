// Two Tilees on servers of their own, as anybody runs one: the ground for everything they do together.

import { expect, test } from '../support/journey.ts';

test('two servers find each other by name and trust each other’s certificate, and only while both are connected', async ({ journey }) => {
  const [north, south] = await Promise.all([journey.anotherTilee('north'), journey.anotherTilee('south')]);
  expect(await north.reaches(south)).toBe(true);
  expect(await south.reaches(north)).toBe(true);

  await south.machine.unplug();
  expect(await north.reaches(south)).toBe(false);
  await south.machine.plugIn();
  await expect.poll(() => north.reaches(south), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => south.reaches(north), { timeout: 60_000 }).toBe(true);
});
