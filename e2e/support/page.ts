// What several specs ask of the page the same way: a request with its session, whether it fits the
// screen's width, and the chat.

import { expect, type Page } from '@playwright/test';

/** A request with the page's session, as the shell makes it. */
export async function api(page: Page, origin: string, method: string, path: string, data?: unknown): Promise<{ status: number; body: any }> {
  const res = await page.request.fetch(`${origin}${path}`, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
  const text = await res.text();
  return { status: res.status(), body: text ? JSON.parse(text) : null };
}

/** Nothing of the page leaves the screen sideways. */
export async function fitsWidth(page: Page): Promise<void> {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll).toBeLessThanOrEqual(width);
}

/**
 * How far the page reaches past the right edge of the screen. Measured against the screen's width,
 * not innerWidth: on a phone a page that is too wide widens the layout viewport with it.
 */
export const sideways = (page: Page) =>
  page.evaluate((width) => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, window.innerWidth) - width, page.viewportSize()!.width);

/** Opens the chat with its button; the open panel. */
export async function openChat(page: Page) {
  // Open already, as after a reload: the address says so.
  if (!new URL(page.url()).searchParams.has('chat')) await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel).toBeVisible();
  return panel;
}
