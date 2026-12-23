// A person at a browser. Everything here goes through the page, with what a person sees and presses;
// nothing calls the server's API or looks into its data. The stand-in agent in their workspace
// (runner/test/fixtures/fake-cli) does what a marker in the message says instead of thinking about it.

import { expect, type Browser, type BrowserContextOptions, type FrameLocator, type Locator, type Page } from '@playwright/test';
import { noticeOf, openNotices, tileMenuEntry } from '../../support/menu.ts';
import { Line } from './internet.ts';
import type { Tilee } from './tilee.ts';

const PASSWORD = 'correct horse battery staple';
/** The code the stand-in `claude` takes at the end of its sign-in. */
const AGENT_CODE = 'fake-code#fake-state';
/** A workspace is made, or an agent's program starts: long on a busy computer. */
const SLOW = 90_000;

/** A browser with a line of its own, and what went wrong in it. */
export class Visitor {
  readonly problems: string[] = [];
  readonly line: Line;
  readonly page: Page;
  protected readonly browser: Browser;

  protected constructor(browser: Browser, line: Line, page: Page) {
    this.browser = browser;
    this.line = line;
    this.page = page;
    page.on('pageerror', (error) => this.problems.push(`an error in the page: ${error.stack ?? error.message}`));
  }

  protected static async browse(browser: Browser, options: BrowserContextOptions): Promise<{ line: Line; page: Page }> {
    const line = await Line.open();
    const context = await browser.newContext({ ...options, proxy: { server: line.address } });
    return { line, page: await context.newPage() };
  }

  /** Somebody with a browser and no account. */
  static async stranger(browser: Browser, options: BrowserContextOptions = {}): Promise<Visitor> {
    const { line, page } = await Visitor.browse(browser, options);
    return new Visitor(browser, line, page);
  }

  async leave(): Promise<void> {
    for (const host of this.line.strangers) this.problems.push(`the page asked for ${host}, which is none of the servers`);
    await this.page.context().close();
    await this.line.close();
  }
}

export class Person extends Visitor {
  readonly tilee: Tilee;
  readonly name: string;
  readonly handle: string;

  private constructor(browser: Browser, line: Line, page: Page, tilee: Tilee, name: string, handle: string) {
    super(browser, line, page);
    this.tilee = tilee;
    this.name = name;
    this.handle = handle;
  }

  /** What people on other servers type to share with them. */
  get address(): string {
    return `${this.handle}@${this.tilee.host}`;
  }

  /** A new person with an invitation in hand, at the page it leads to. */
  static async invited(browser: Browser, tilee: Tilee, name: string, handle: string, options: BrowserContextOptions = {}): Promise<Person> {
    const { line, page } = await Visitor.browse(browser, options);
    const person = new Person(browser, line, page, tilee, name, handle);
    await page.goto(await tilee.invite());
    return person;
  }

  /** Takes the invitation: the form's three fields, and the page that welcomes them. */
  async accept(): Promise<void> {
    await this.page.getByLabel('Your name').fill(this.name);
    await this.page.getByRole('textbox', { name: /^Your handle/ }).fill(this.handle);
    await this.page.getByLabel('Password').fill(PASSWORD);
    await this.page.getByRole('button', { name: 'Create my board' }).click();
    await expect(this.page).toHaveURL(`${this.tilee.url}/welcome`);
  }

  /** From the welcome page to the board: the workspace is ready, and their AI is signed in there. */
  async connectAgent(): Promise<void> {
    const { page } = this;
    await expect(page.getByTestId('workspace-strip')).toHaveText('Your workspace is ready', { timeout: SLOW });
    await page.getByRole('radiogroup', { name: 'Which AI do you use?' }).getByText('Claude Code').click();
    await page.getByRole('button', { name: 'Continue with Claude' }).click();
    await page.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(page.getByTestId('signin-host')).toHaveText('claude.com', { timeout: SLOW });
    const code = page.getByLabel('Code from claude.com');
    await expect(code).toBeEnabled({ timeout: SLOW });
    await code.fill(AGENT_CODE);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Claude Code is connected' })).toBeVisible({ timeout: SLOW });
    await page.getByRole('button', { name: 'Go to my board' }).click();
    await expect(page).toHaveURL(`${this.tilee.url}/`);
  }

  /** From the welcome page to the board without signing an AI in. */
  async passOnAgent(): Promise<void> {
    await this.page.getByRole('button', { name: 'I don\'t have any of these' }).click();
    await this.page.getByRole('button', { name: 'Go to my board' }).click();
    await expect(this.page).toHaveURL(`${this.tilee.url}/`);
  }

  /** The whole way from the invitation to a board of their own, with the First steps put away. */
  async arrive(): Promise<void> {
    await this.accept();
    await this.connectAgent();
    await this.page.getByRole('region', { name: 'First steps' }).getByRole('button', { name: 'Hide' }).click();
  }

  /** The same person at another device, signed in there with their password. */
  async onAnotherDevice(options: BrowserContextOptions = {}): Promise<Person> {
    const { line, page } = await Visitor.browse(this.browser, options);
    const device = new Person(this.browser, line, page, this.tilee, this.name, this.handle);
    await page.goto(this.tilee.url);
    await device.signIn();
    return device;
  }

  async signIn(): Promise<void> {
    await this.page.getByLabel(/^(E-mail address or handle|Handle)$/).fill(this.handle);
    await this.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await this.page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(this.page.locator('.account-button')).toBeVisible();
  }

  /** The page hears of every change at once, and says so. */
  async live(timeout = SLOW): Promise<void> {
    await expect(this.page.locator('.conn')).toHaveAttribute('data-connection', 'live', { timeout });
  }

  /** A tile on the board; one that `owner` shares is on it under their name, with their server if that is another one. */
  tile(name: string, owner?: Person): Locator {
    const whose = owner && `@${owner.tilee === this.tilee ? owner.handle : owner.address}/`;
    return this.page.locator(`[data-zone="pinned"][data-widget="${whose ?? ''}${name}"]`);
  }

  /** What a tile shows on the board. */
  inside(name: string, owner?: Person): FrameLocator {
    return this.tile(name, owner).frameLocator('iframe');
  }

  /**
   * Writes to the builder or the assistant and waits for the answer. `doing` names a script of
   * e2e/journeys/agent/ that the stand-in agent then runs as its own command.
   */
  async ask(whom: 'builder' | 'assistant', text: string, doing?: string): Promise<Locator> {
    const chat = this.page.getByRole('complementary', { name: 'Chat' });
    if (!(await chat.isVisible())) await this.page.getByRole('button', { name: 'Chat', exact: true }).click();
    await chat.getByRole('tab', { name: whom === 'builder' ? 'Builder' : 'Assistant' }).click();
    const answers = chat.locator('.chat-msg[data-role="agent"]');
    const before = await answers.count();
    const field = chat.getByRole('textbox', { name: `Message to the ${whom}` });
    await expect(field).toBeEnabled({ timeout: SLOW });
    await field.fill(doing ? `${text} [fake:run /opt/journeys/${doing}]` : text);
    await field.press('Enter');
    await expect(answers).toHaveCount(before + 1, { timeout: SLOW });
    await expect(chat.locator('.chat-live')).toHaveCount(0, { timeout: SLOW });
    return answers.last();
  }

  async closeChat(): Promise<void> {
    const chat = this.page.getByRole('complementary', { name: 'Chat' });
    if (await chat.isVisible()) await chat.getByRole('button', { name: 'Close the chat' }).click();
    await expect(chat).toBeHidden();
  }

  /** Opens a tile large, as a press on its title does; what it shows there. */
  async open(name: string, title: string, owner?: Person): Promise<FrameLocator> {
    await this.tile(name, owner).getByRole('button', { name: `Open ${title}`, exact: true }).click();
    const sheet = this.page.locator('dialog.tile-sheet');
    // A press while the sheet still moves in may not reach the tile.
    await sheet.evaluate((dialog) => Promise.all(dialog.getAnimations().map((animation) => animation.finished)));
    return sheet.frameLocator('[data-zone="full"] iframe');
  }

  /**
   * Types into a field of a tile and presses Enter. With a press into it first, as a person has to: the
   * page stops a tile that takes the keyboard by itself (shell/src/focus-guard.ts), which is what
   * Playwright's fill() looks like to it.
   */
  async type(field: Locator, text: string): Promise<void> {
    await field.click();
    await field.pressSequentially(text);
    await field.press('Enter');
  }

  async close(title: string): Promise<void> {
    await this.page.locator('dialog.tile-sheet').getByRole('button', { name: `Close ${title}` }).click();
  }

  /** Opens a tile's Share window. */
  async sharing(name: string, title: string): Promise<Locator> {
    await (await tileMenuEntry(this.tile(name), 'Share')).click();
    const window = this.page.getByRole('dialog', { name: `Share “${title}”` });
    await expect(window).toBeVisible();
    return window;
  }

  async share(name: string, title: string, other: Person, right: 'Can look' | 'Can tick and add'): Promise<void> {
    const window = await this.sharing(name, title);
    await window.getByRole('textbox', { name: 'Name or handle' }).fill(`@${other.handle}`);
    await window.getByRole('radio', { name: right }).check({ force: true });
    await window.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(window.locator('.share-told')).toContainText(other.name);
    await window.getByRole('button', { name: 'Done' }).click();
  }

  /** Finds a tile that `owner` just shared among the notices and puts it on the board. */
  async takeShared(name: string, title: string, owner: Person): Promise<void> {
    const notice = noticeOf(await openNotices(this.page), 'share');
    await expect(notice).toContainText(`${owner.name} shares “${title}” with you`);
    await notice.getByRole('button', { name: 'Show' }).click();
    await this.#putOnBoard(name, title, owner);
  }

  /** Types the address of somebody on another server into a tile's Share window, and what the page says to that. */
  async shareWith(address: string, name: string, title: string): Promise<Locator> {
    const window = await this.sharing(name, title);
    await window.getByRole('textbox', { name: 'Name or handle' }).fill(`@${address}`);
    await window.getByRole('button', { name: 'Share', exact: true }).click();
    return window;
  }

  /** Offers a tile to somebody on another server: the address, a second look at what goes where, and the yes. */
  async offer(name: string, title: string, other: Person): Promise<void> {
    const window = await this.shareWith(other.address, name, title);
    await expect(window.getByTestId('far-confirm')).toContainText(`@${other.address}`);
    await window.getByRole('button', { name: 'Yes, share it' }).click();
    await expect(window.locator('.share-told')).toContainText(`Offered to @${other.address}`);
    await window.getByRole('button', { name: 'Done' }).click();
  }

  /** Finds the offer of `owner`, who is on another server, among the notices, takes the tile and puts it on the board. */
  async takeOffered(name: string, title: string, owner: Person): Promise<void> {
    const notice = noticeOf(await openNotices(this.page), 'tile-offer');
    await expect(notice).toContainText(`${owner.name} offers you “${title}”`);
    await expect(notice).toContainText(`From @${owner.address}.`);
    await notice.getByRole('button', { name: 'Look at it' }).click();
    await this.page.getByRole('button', { name: `Take “${title}”` }).click();
    await this.#putOnBoard(name, title, owner);
  }

  async #putOnBoard(name: string, title: string, owner: Person): Promise<void> {
    await this.page.getByRole('button', { name: `Put ${title} on my board` }).click();
    await this.page.getByRole('dialog').getByRole('button', { name: 'Put on my board' }).click();
    await this.page.goto(this.tilee.url);
    await expect(this.tile(name, owner)).toBeVisible();
  }
}
