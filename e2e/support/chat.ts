// What the assistant's chat is about: one menu under the two sides, with the whole board, the tiles and
// folders that have a chat of their own, and those that can get one (Chat.tsx, ChatScope).

import type { Locator } from '@playwright/test';
import { expect } from '@playwright/test';

/** The button of that menu; it shows what the chat is about. */
export const chatAbout = (panel: Locator): Locator => panel.locator('.chat-scope-button');

/** Opens the menu. */
export async function chatMenu(panel: Locator): Promise<Locator> {
  await chatAbout(panel).click();
  const menu = panel.locator('.chat-scope-menu');
  await expect(menu).toBeVisible();
  return menu;
}

/** The chats there are, by what they are about; the menu is closed again. */
export async function chatsIn(panel: Locator): Promise<string[]> {
  const menu = await chatMenu(panel);
  const names = await menu.getByRole('menuitemradio').allInnerTexts();
  await panel.page().keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  return names.map((name) => name.trim());
}

/** Shows the chat about `title`; a tile or folder without one gets it. */
export async function chooseChat(panel: Locator, title: string): Promise<void> {
  const menu = await chatMenu(panel);
  await menu.locator('.menu-item').filter({ hasText: title }).first().click();
  await expect(chatAbout(panel)).toHaveText(title);
}
