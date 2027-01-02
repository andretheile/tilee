// A chat with the bot in Telegram, for the films: a page of their own with what the hub sends to the stand-in for Telegram
// (e2e/api/support/telegram-stand-in.ts), word for word. It is drawn plainly and is no copy of Telegram's app.

import type { Browser, Page } from '@playwright/test';
import type { SentMessage, TelegramStandIn } from '../api/support/telegram-stand-in.ts';
import type { Film } from './film.ts';

const STYLE = `
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body { display: grid; grid-template-rows: auto 1fr auto; background: #dfe7ee; color: #15191f; font: 15px/1.35 'Liberation Sans', system-ui, sans-serif; }
  header { display: flex; align-items: center; gap: 10px; padding: 34px 14px 10px; background: #fff; }
  header img { width: 36px; height: 36px; border-radius: 50%; }
  header small { display: block; color: #66717d; font-size: 12.5px; }
  main { display: flex; flex-direction: column; justify-content: flex-end; gap: 8px; min-height: 0; overflow: hidden; padding: 12px 10px; }
  main > div { max-width: 84%; }
  main > .mine { align-self: flex-end; }
  p { margin: 0; padding: 8px 12px; border-radius: 14px; background: #fff; white-space: pre-wrap; overflow-wrap: anywhere; }
  .mine p { background: #d5efc7; }
  .buttons { display: flex; gap: 5px; margin-top: 5px; }
  .buttons button { flex: 1; padding: 10px; border: 0; border-radius: 10px; background: #b9c9d6; color: inherit; font: inherit; font-weight: 700; }
  form { display: flex; align-items: flex-end; gap: 8px; padding: 9px 10px 16px; background: #fff; }
  textarea { flex: 1; field-sizing: content; max-height: 120px; resize: none; padding: 9px 13px; border: 0; border-radius: 19px; outline: 0; background: #edf1f4; color: inherit; font: inherit; }
  form button { display: grid; place-items: center; width: 38px; height: 38px; padding: 0; border: 0; border-radius: 50%; background: #2f7fb8; }`;
const ARROW = '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 15V3M4 8l5-5 5 5"/></svg>';
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export class TelegramChat {
  readonly page: Page;
  readonly #telegram: TelegramStandIn;
  readonly #chat: number;
  /** What was said before the film is not in it. */
  readonly #before: number;
  readonly #lines: (string | SentMessage)[] = [];

  private constructor(page: Page, telegram: TelegramStandIn, chat: number) {
    this.page = page;
    this.#telegram = telegram;
    this.#chat = chat;
    this.#before = telegram.to(chat).length;
  }

  /** The chat of a person that is connected with their account already. */
  static async open(browser: Browser, telegram: TelegramStandIn, chat: number, icon: string): Promise<TelegramChat> {
    const context = await browser.newContext({ viewport: { width: 340, height: 640 }, deviceScaleFactor: 3, colorScheme: 'light' });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html lang="en"><style>${STYLE}</style>
      <header><img alt="" src="data:image/svg+xml,${encodeURIComponent(icon)}"><div><b>Tilee</b><small>bot in Telegram</small></div></header>
      <main></main><form><textarea rows="1" placeholder="Message" aria-label="Message"></textarea><button type="button" aria-label="Send">${ARROW}</button></form></html>`);
    return new TelegramChat(page, telegram, chat);
  }

  /** Draws the chat as it stands now. */
  async draws(): Promise<void> {
    for (const message of this.#telegram.to(this.#chat).slice(this.#before)) if (!this.#lines.includes(message)) this.#lines.push(message);
    const lines = this.#lines.map((line) => {
      if (typeof line === 'string') return `<div class="mine"><p>${escape(line)}</p></div>`;
      const buttons = line.buttons.map((row) => `<div class="buttons">${row.map(({ text }) => `<button type="button">${escape(text)}</button>`).join('')}</div>`);
      return `<div><p>${escape(line.text)}</p>${buttons.join('')}</div>`;
    });
    await this.page.locator('main').evaluate((main, html) => void (main.innerHTML = html), lines.join(''));
  }

  /** The person writes this and sends it. */
  async writes(film: Film, text: string): Promise<void> {
    const field = this.page.getByRole('textbox');
    await film.press(field, { hold: 80 });
    await film.type(this.page, text, { letters: 3, ms: 80 });
    const sends = async () => {
      await field.fill('');
      this.#lines.push(text);
      this.#telegram.text(this.#chat, text);
      await this.draws();
    };
    await film.press(this.page.getByRole('button', { name: 'Send' }), { does: sends, hold: 300 });
  }

  /** The person presses a button under the newest message. */
  async presses(film: Film, label: string): Promise<void> {
    const message = this.#telegram.to(this.#chat).at(-1)!;
    await film.press(this.page.getByRole('button', { name: label, exact: true }), { does: async () => void this.#telegram.press(this.#chat, message, label), hold: 100 });
  }
}
