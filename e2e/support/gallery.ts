import type { Locator } from '@playwright/test';

/** Opens the tile in its card, as a press on the card does: with it stands all that is said of the tile, and "Start from this". */
export async function openCard(card: Locator): Promise<Locator> {
  // Its example loads once the card is in view.
  await card.scrollIntoViewIfNeeded();
  await card.locator('.preview-try-card').click();
  // The card is taller now: its buttons come into view here, not with the press on one of them. A press
  // in the same moment as a scroll can still land in the preview's frame, which stood there before.
  await card.locator('.gallery-actions').scrollIntoViewIfNeeded();
  await card.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return card;
}
