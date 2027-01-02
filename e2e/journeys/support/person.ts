// A person at a browser. Everything here goes through the page, with what a person sees and presses;
// nothing calls the server's API or looks into its data. The stand-in agent in their workspace
// (e2e/fixtures/fake-cli) does what a marker in the message says instead of thinking about it.

import { expect, type Browser, type BrowserContextOptions, type FrameLocator, type Locator, type Page } from '@playwright/test';
import type { AgentName } from '../../../shell/src/rules/agent-words.ts';
import { accountMenu, agentChecks, noticeOf, openAgents, openNotices, tileMenuEntry } from '../../support/menu.ts';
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
  /** What the browser broke off because this computer had a new network address (README.md, "Running them"). */
  readonly brokenOff: string[] = [];
  readonly line: Line;
  readonly page: Page;
  protected readonly browser: Browser;

  protected constructor(browser: Browser, line: Line, page: Page) {
    this.browser = browser;
    this.line = line;
    this.page = page;
    page.on('pageerror', (error) => this.problems.push(`an error in the page: ${error.stack ?? error.message}`));
    page.on('console', (message) => {
      if (message.text().includes('ERR_NETWORK_CHANGED')) this.brokenOff.push(message.location().url);
    });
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

  /** What their page and the tiles in it show just now, in words, for the report of a test that failed. */
  async sees(): Promise<string> {
    const parts = this.page.frames().map(async (frame) => {
      const shown = await frame.locator('body').ariaSnapshot({ timeout: 5000 }).catch((error: Error) => error.message);
      return `\n--- ${frame.url()} ---\n${shown}`;
    });
    return (await Promise.all(parts)).join('\n');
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

  /** Their full address, which people on other servers type to share with them. */
  get fullAddress(): string {
    return `${this.handle}@${this.tilee.host}`;
  }

  /** A new person with an invitation in hand, at the page it leads to. */
  static async invited(browser: Browser, tilee: Tilee, name: string, handle: string, options: BrowserContextOptions = {}): Promise<Person> {
    const { line, page } = await Visitor.browse(browser, options);
    const person = new Person(browser, line, page, tilee, name, handle);
    await page.goto(await tilee.invite());
    return person;
  }

  /** Takes the invitation: the form's three fields, and the page that welcomes them. Some say the handle already. */
  async accept(): Promise<void> {
    await this.page.getByLabel('Your name').fill(this.name);
    const handle = this.page.getByRole('textbox', { name: /^Your username/ });
    if (await handle.isEditable()) await handle.fill(this.handle);
    await expect(handle).toHaveValue(this.handle);
    await this.page.getByLabel('Password').fill(PASSWORD);
    await this.page.getByRole('button', { name: 'Create my board' }).click();
    await expect(this.page).toHaveURL(`${this.tilee.url}/welcome`);
  }

  /** From the welcome page to the board: their AI is signed in, which waits by itself until the workspace is ready. */
  async connectAgent(): Promise<void> {
    const { page } = this;
    await page.getByRole('radiogroup', { name: 'Which AI do you use?' }).getByText('Claude', { exact: true }).click();
    await page.getByRole('button', { name: 'Connect Claude' }).click();
    await page.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(page.getByTestId('signin-host')).toHaveText('claude.com', { timeout: SLOW });
    const code = page.getByLabel('Code from claude.com');
    await expect(code).toBeEnabled({ timeout: SLOW });
    await code.fill(AGENT_CODE);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Claude is connected' })).toBeVisible({ timeout: SLOW });
    await page.getByRole('button', { name: 'Go to my board' }).click();
    await expect(page).toHaveURL(`${this.tilee.url}/`);
  }

  /** From the welcome page to the board without signing an AI in. */
  async passOnAgent(): Promise<void> {
    await this.page.getByRole('button', { name: 'I don’t have any of these' }).click();
    await this.page.getByRole('button', { name: 'Go to my board' }).click();
    await expect(this.page).toHaveURL(`${this.tilee.url}/`);
  }

  /** Has one of the AIs that are signed in answer the chat from now on. */
  async choosesAgent(agent: AgentName): Promise<void> {
    const agents = await openAgents(this.page);
    const answers = agents.locator(`[data-agent="${agent}"]`).getByRole('radio', { name: 'Chat' });
    await answers.check({ timeout: SLOW });
    await expect(answers).toBeChecked();
    await agents.getByRole('button', { name: 'Close', exact: true }).click();
  }

  /** Has the page check that an AI cannot get at its own sign-in or the internet: what it says to each of the three. */
  async checksAgent(agent: AgentName): Promise<(string | null)[]> {
    const agents = await openAgents(this.page);
    const checks = await agentChecks(agents, agent);
    await checks.getByRole('button', { name: 'Check' }).click();
    await checks.getByRole('button', { name: 'Start the check' }).click();
    await expect(checks.getByTestId('separation-version')).toBeVisible({ timeout: 5 * 60_000 });
    const points = await checks.locator('.separation-point').evaluateAll((points) => points.map((point) => point.getAttribute('data-state')));
    await agents.getByRole('button', { name: 'Close', exact: true }).click();
    return points;
  }

  /** The whole way from the invitation to a board of their own, with the First steps put away. */
  async arrive(): Promise<void> {
    await this.accept();
    await this.connectAgent();
    await this.page.getByRole('region', { name: 'First steps' }).getByRole('button', { name: 'Hide' }).click();
  }

  /** The same person at another device, signed in there with their password; `as` is what they type for their name. */
  async onAnotherDevice(options: BrowserContextOptions = {}, as?: string): Promise<Person> {
    const { line, page } = await Visitor.browse(this.browser, options);
    const device = new Person(this.browser, line, page, this.tilee, this.name, this.handle);
    await page.goto(this.tilee.url);
    await device.signIn(as);
    return device;
  }

  async signIn(as = this.handle): Promise<void> {
    await this.page.getByLabel(/^(E-mail address or username|Username)$/).fill(as);
    await this.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await this.page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(this.page.locator('.account-button')).toBeVisible();
  }

  /** The same as their account menu tells it. */
  async address(): Promise<string> {
    const menu = await accountMenu(this.page);
    const address = (await menu.locator('.menu-address').textContent()) ?? '';
    await this.page.keyboard.press('Escape');
    return address;
  }

  /** The page hears of every change at once, and says so. */
  async live(timeout = SLOW): Promise<void> {
    await expect(this.page.locator('.conn')).toHaveAttribute('data-connection', 'live', { timeout });
  }

  /** A tile on the board; one that `owner` shares is on it under their name, with their server if that is another one. */
  tile(name: string, owner?: Person): Locator {
    const whose = owner && `@${owner.tilee === this.tilee ? owner.handle : owner.fullAddress}/`;
    return this.page.locator(`[data-zone="pinned"][data-widget="${whose ?? ''}${name}"]`);
  }

  /** What a tile shows on the board. */
  inside(name: string, owner?: Person): FrameLocator {
    return this.tile(name, owner).frameLocator('iframe');
  }

  /** The chat with the builder or the assistant, opened. */
  async chat(whom: 'builder' | 'assistant'): Promise<Locator> {
    const chat = this.page.getByRole('complementary', { name: 'Chat' });
    if (!(await chat.isVisible())) await this.page.getByRole('button', { name: 'Chat', exact: true }).click();
    await chat.getByRole('tab', { name: whom === 'builder' ? 'Builder' : 'Assistant' }).click();
    return chat;
  }

  /**
   * Writes to the builder or the assistant and waits for the answer. `doing` names a script of
   * e2e/journeys/agent/ that the stand-in agent then runs as its own command.
   */
  async ask(whom: 'builder' | 'assistant', text: string, doing?: string): Promise<Locator> {
    const chat = await this.chat(whom);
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
   * page stops a tile that takes the keyboard by itself (shell/src/parts/focus-guard.ts), which is what
   * Playwright's fill() looks like to it.
   */
  async type(field: Locator, text: string): Promise<void> {
    await field.click();
    await field.pressSequentially(text);
    await field.press('Enter');
  }

  /** Writes a script of their own, from its card in the gallery, and goes back to the board. */
  async writeScript(title: string, language: 'Python' | 'JavaScript' | 'Shell (bash)', code: string): Promise<void> {
    await this.page.goto(`${this.tilee.url}/gallery`);
    const card = this.page.getByTestId('script-card');
    await expect(card.getByRole('button', { name: 'Write a script' })).toBeEnabled({ timeout: SLOW });
    await card.getByRole('button', { name: 'Write a script' }).click();
    const form = this.page.getByTestId('script-dialog');
    await form.getByLabel('Title').fill(title);
    await form.getByLabel('Written in').selectOption({ label: language });
    await form.locator('[name="code"]').fill(code);
    await form.getByRole('button', { name: 'Add to my board' }).click();
    await expect(form).toHaveCount(0, { timeout: SLOW });
    await card.getByRole('link', { name: 'Open my board' }).click();
  }

  /** Opens the script of a tile, finds there what they wrote last, and writes another in its place. */
  async changeScript(name: string, last: string, code: string): Promise<void> {
    await (await tileMenuEntry(this.tile(name), 'Change the script…')).click();
    const form = this.page.getByTestId('script-dialog');
    // It comes from the workspace, which may have to wake up first.
    await expect(form.locator('[name="code"]')).toHaveValue(`${last}\n`, { timeout: SLOW });
    await form.locator('[name="code"]').fill(code);
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toHaveCount(0, { timeout: SLOW });
  }

  /** What the tile of a script shows. */
  printed(name: string): Locator {
    return this.tile(name).getByTestId('script-output');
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

  /** Shares a tile with another person; `as` is what is typed for them. */
  async share(name: string, title: string, other: Person, right: 'Can look' | 'Can tick and add', as = `@${other.handle}`): Promise<void> {
    const window = await this.sharing(name, title);
    await window.getByRole('textbox', { name: 'Name or username' }).fill(as);
    await window.getByRole('radio', { name: right }).check({ force: true });
    await window.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(window.locator('.share-told')).toContainText(other.name);
    await window.getByRole('button', { name: 'Close', exact: true }).click();
  }

  /** Finds a tile that `owner` just shared among the notices and puts it on the board. */
  async takeShared(name: string, title: string, owner: Person): Promise<void> {
    const notice = noticeOf(await openNotices(this.page), 'share');
    await expect(notice).toContainText(`${owner.name} is sharing “${title}” with you`);
    await notice.getByRole('button', { name: 'Show' }).click();
    await this.#putOnBoard(name, title, owner);
  }

  /** Types the address of somebody on another server into a tile's Share window, and what the page says to that. */
  async shareWith(address: string, name: string, title: string): Promise<Locator> {
    const window = await this.sharing(name, title);
    await window.getByRole('textbox', { name: 'Name or username' }).fill(`@${address}`);
    await window.getByRole('button', { name: 'Share', exact: true }).click();
    return window;
  }

  /** Offers a tile to somebody on another server: the address, a second look at what goes where, and the yes. */
  async offer(name: string, title: string, other: Person): Promise<void> {
    const window = await this.shareWith(other.fullAddress, name, title);
    await expect(window.getByTestId('far-confirm')).toContainText(`@${other.fullAddress}`);
    await window.getByRole('button', { name: 'Yes, share it' }).click();
    await expect(window.locator('.share-told')).toContainText(`@${other.fullAddress} still has to accept the tile.`);
    await window.getByRole('button', { name: 'Close', exact: true }).click();
  }

  /** Finds the offer of `owner`, who is on another server, among the notices, takes the tile and puts it on the board. */
  async takeOffered(name: string, title: string, owner: Person): Promise<void> {
    const notice = noticeOf(await openNotices(this.page), 'tile-offer');
    await expect(notice).toContainText(`${owner.name} offers you “${title}”`);
    await expect(notice).toContainText(`From @${owner.fullAddress}.`);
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
