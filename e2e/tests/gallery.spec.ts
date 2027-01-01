// The gallery and the library on the page, end to end: the real hub, the fake runner of e2e/support
// (which takes from the library and uploads prepared copies as the real runner does), and a
// browser. The page /gallery with its cards, filters, search
// and live previews; a tile opened from its card; adding, starting from and withdrawing; the script step of another person's
// entry; an idea's request; Copies for others in a tile's Share dialog; the offer cards under a
// builder's answer; a preview that asks for data, a query or a link and gets none, with nothing of it
// reaching the hub; in English and German, on a phone and with the keyboard alone.
//
// The German words come from the page's catalog (shell/src/i18n/de.ts), so that these tests go on
// passing when the owner corrects the German.

import type { Locator, Page, Request } from '@playwright/test';
import { LIBRARY_BUILD_NEW_LINE, libraryStartFromLine } from '../../shell/src/gallery/rules.ts';
import { de } from '../../shell/src/i18n/de.ts';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { closeOpened, openCard } from '../support/gallery.ts';
import { boardFiles, expect, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { chooseToAdd, moreWays, noticeOf, openNotices, settingsWindow } from '../support/menu.ts';
import { api } from '../support/page.ts';

type Lang = 'en' | 'de';
const catalog: Record<string, string> = de;

/** A sentence of the page in `lang`, with its values, as the page shows it. */
function say(lang: Lang, key: string, values: Record<string, string | number> = {}): string {
  const text = lang === 'de' ? catalog[key] : key.replace(/#[a-z][a-z -]*$/, '');
  if (text === undefined) throw new Error(`no German for ${JSON.stringify(key)}`);
  const [one, other = one] = text.split('|') as [string, string?];
  const form = 'n' in values && text.includes('|') ? (values.n === 1 ? one : other!) : text;
  return form.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no value for {${name}} in ${key}`);
    return String(value);
  });
}

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

interface Person {
  handle: string;
  runner: FakeRunner;
  page: Page;
  origin: string;
}

/** A person with a workspace online, an agent to chat with, and the page in `lang`. */
async function person(world: World, prefix: string, lang: Lang, options: UserOptions = {}): Promise<Person> {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  await user.runner.reportSecrets(true);
  const origin = user.runner.hubUrl;
  expect((await api(user.page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  expect((await api(user.page, origin, 'PUT', '/api/me', { language: lang })).status).toBe(200);
  return { ...user, origin };
}

const TALLY_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:12px;font:14px var(--board-font);color:var(--board-fg)}</style></head><body><p id="v">empty</p><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.count !== undefined ? "count " + d.count : "empty"; });</script></body></html>\n';
const TALLY_SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.example.org/count', { headers: { authorization: process.env.TALLY_TOKEN } });\nconsole.log(await res.text());\n";
const TALLY_FILES = {
  'index.html': TALLY_PAGE,
  'widget.json': JSON.stringify({ version: 1, title: 'Tally', description: 'Counts what you tap, and fetches the count of the day', size: { w: 3, h: 2 }, dataVersion: 1, refresh: { command: './refresh.mjs', every: '1h', secrets: ['TALLY_TOKEN'] } }),
  'example.json': '{ "count": 7 }',
  'refresh.mjs': TALLY_SCRIPT,
};

/** An entry without a script, whose page hides a character that turns text around in a comment. */
const NOTE_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">empty</p><!-- harmless\u202E ;) --><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.text ? d.text : "empty"; });</script></body></html>\n';
const NOTE_FILES = {
  'index.html': NOTE_PAGE,
  'widget.json': JSON.stringify({ version: 1, title: 'Note', description: 'A note to keep', size: { w: 3, h: 2 } }),
  'example.json': '{ "text": "an example" }',
};
/** What the page says of a tile's page, as it says it. */
const PAGE_SENTENCE = 'This tile comes from {name}, who may see what you type into it. Only add it if you trust them.';

/** The owner offers a prepared copy, as the dialog would; answers the entry's id. */
async function offered(owner: Person, widget: string, files: Record<string, string>): Promise<string> {
  expect(await owner.runner.prepareOffer(widget, files)).toBe(200);
  const shown = await api(owner.page, owner.origin, 'GET', `/api/library/prepared/${widget}`);
  expect(shown.body.problems).toEqual([]);
  const made = await api(owner.page, owner.origin, 'POST', '/api/library', { widget, consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);
  return made.body.id as string;
}

const card = (page: Page, id: string) => page.locator(`article.gallery-card[data-entry="${id}"]`);
const idea = (page: Page, id: string) => page.locator(`article.gallery-idea[data-idea="${id}"]`);
const liveFrames = (page: Page) => page.locator('.gallery-preview iframe[data-preview-frame]');

/** The requests the page makes from now on, of the hub's API. */
function watchRequests(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) seen.push(request);
  });
  return seen;
}

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error(`${locator} has no box`);
  return b;
}

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] the gallery: people's entries before the starters and the ideas, each card saying what it is, its preview showing its example`, async ({ world }) => {
    const owner = await person(world, 'gallery-owner-', lang, { name: 'Ottilie Owner' });
    const tally = await offered(owner, 'tally', TALLY_FILES);
    const viewer = await person(world, 'gallery-viewer-', lang, { name: 'Vera Viewer' });
    const page = viewer.page;
    await page.goto('/');
    // Reached from the "+" beside the bell.
    await chooseToAdd(page, 'gallery');
    await expect(page).toHaveURL(/\/gallery$/);
    await expect(page.getByRole('heading', { level: 1, name: say(lang, 'Gallery') })).toBeVisible();
    await expect(page).toHaveTitle(new RegExp(`^${say(lang, 'Gallery')} · `));

    // People's entries first, then the starters, then the ideas of the galleries, then the ideas in words.
    const sections = page.locator('section.gallery-section h2');
    await expect(sections).toHaveText([say(lang, 'From people here'), say(lang, 'Starters'), say(lang, 'From galleries'), say(lang, 'Ideas')]);
    // (Other tests of this hub offer entries too: this one is among them.)
    await expect(page.locator('section[aria-labelledby="gallery-people"]').locator(`article[data-entry="${tally}"]`)).toBeVisible();
    await expect(page.locator('section[aria-labelledby="gallery-people"] [data-starter]')).toHaveCount(0);
    const entry = card(page, tally);
    await expect(entry.locator('.gallery-card-title')).toHaveText('Tally');
    await expect(entry.locator('.gallery-card-desc')).toHaveText('Counts what you tap, and fetches the count of the day');
    await expect(entry.locator('.gallery-facts')).toContainText(say(lang, 'by {name}', { name: 'Ottilie Owner' }));
    await expect(entry.locator('.gallery-facts')).toContainText(say(lang, 'Needs {name}', { name: 'TALLY_TOKEN' }));
    await expect(entry.getByRole('button', { name: say(lang, 'Add to my board') })).toBeVisible();
    // The preview is the widget itself, fed with its example.
    await expect(entry.frameLocator('iframe').locator('#v')).toHaveText('count 7');
    // A press on the card opens the tile as large as the window, and with it stands the rest.
    await expect(entry.getByRole('button', { name: say(lang, 'Start from this') })).toHaveCount(0);
    await expect(entry.locator('.gallery-facts')).not.toContainText('api.example.org');
    const opened = await openCard(entry);
    await expect(opened.locator('.gallery-facts')).toContainText(say(lang, 'Gets its data from {hosts}', { hosts: 'api.example.org' }));
    await expect(opened.getByRole('button', { name: say(lang, 'Start from this') })).toBeVisible();
    await closeOpened(opened);

    // The page's own tile first, then 20 starters, in the page's language, which their heading calls so; the To-do shows its example.
    const starters = page.locator('section[aria-labelledby="gallery-starters"] article.gallery-card');
    await expect(starters).toHaveCount(21);
    await expect(starters.first().locator('.gallery-card-title')).toHaveText(say(lang, 'A script of your own'));
    const todo = card(page, 'st_todo');
    await expect(todo.locator('.gallery-facts')).toHaveCount(0);
    await expect(todo.locator('.gallery-card-title')).toHaveText(lang === 'de' ? 'Aufgaben' : 'To-do');
    await todo.scrollIntoViewIfNeeded();
    // Its first task, ticked off with a press: the cover and the opened list both hold it, and only one shows.
    await expect(todo.frameLocator('iframe').getByRole('checkbox', { name: lang === 'de' ? 'Vermieterin wegen der Heizung anrufen' : 'Ring the landlord about the radiator' })).toBeVisible();
    // The weather starter, opened, names the one host its script contacts.
    const forecast = await openCard(card(page, 'st_weather'));
    await expect(forecast.locator('.gallery-facts')).toContainText(say(lang, 'Gets its data from {hosts}', { hosts: 'api.open-meteo.com' }));
    await closeOpened(forecast);

    // Ideas: title, sentence, what they need, and "Ask for this".
    const ideas = page.locator('section[aria-labelledby="gallery-ideas"] article.gallery-idea');
    await expect(ideas).toHaveCount(26);
    const parcels = idea(page, 'parcels');
    await expect(parcels.locator('.gallery-card-title')).toHaveText(lang === 'de' ? 'Pakete unterwegs' : 'Parcels on their way');
    await expect(parcels.locator('.gallery-idea-needs')).toHaveText(say(lang, 'Needs: {what}', { what: lang === 'de' ? 'Dein Postfach, zum Lesen verbunden' : 'Your mailbox, connected for reading' }));
    await expect(parcels.getByRole('button', { name: say(lang, 'Ask for this') })).toBeVisible();
  });
}

test('at most 12 previews are live, only near the visible part; a card further away shows its title on a plain tile', async ({ world }) => {
  const viewer = await person(world, 'gallery-live-', 'en', { viewport: { width: 1280, height: 720 } });
  const page = viewer.page;
  await page.goto('/gallery');
  const cards = page.locator('article.gallery-card[data-entry]');
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(20);
  const total = await cards.count();
  await expect.poll(() => liveFrames(page).count()).toBeGreaterThan(0);
  const first = await liveFrames(page).count();
  expect(first).toBeLessThanOrEqual(12);
  // The last starters are far below: plain tiles with their titles.
  const last = cards.last();
  await expect(last.locator('.gallery-plain')).toHaveText((await last.locator('.gallery-card-title').textContent()) ?? '');
  await expect(last.locator('iframe')).toHaveCount(0);
  // Scrolled down, they come alive and the first ones go.
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator('iframe')).toHaveCount(1);
  await expect(cards.first().locator('iframe')).toHaveCount(0);
  expect(await liveFrames(page).count()).toBeLessThanOrEqual(12);

  // On a screen that shows everything, 12 are live and the rest wait.
  await page.setViewportSize({ width: 1280, height: 6000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => liveFrames(page).count()).toBe(12);
  await page.waitForTimeout(500);
  expect(await liveFrames(page).count()).toBe(12);
  expect(await page.locator('article.gallery-card[data-entry] .gallery-plain').count()).toBe(total - 12);
});

test('the gallery is reached from an empty board and from the empty builder chat', async ({ world }) => {
  const files = () => ({ 'board.json': JSON.stringify({ version: 1, title: 'Empty board', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, mode: 'auto' }) });
  for (const lang of ['en', 'de'] as const) {
    const user = await person(world, `gallery-empty-${lang}-`, lang, { files });
    const page = user.page;
    await page.goto('/');
    const empty = page.locator('.empty');
    await expect(empty.locator('.empty-title')).toHaveText(say(lang, 'Nothing here yet.'));
    await expect(empty.getByRole('button', { name: say(lang, 'Suggest tiles') })).toBeVisible();
    await expect(empty.locator('.empty-text')).toHaveText([say(lang, 'or take one from {gallery}.', { gallery: say(lang, 'the gallery') }), say(lang, 'Or tell the builder what you’d like to see.')]);
    await empty.getByRole('link', { name: say(lang, 'the gallery') }).click();
    await expect(page).toHaveURL(/\/gallery$/);
    await page.getByRole('link', { name: 'Empty board' }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole('button', { name: say(lang, 'Chat') }).click();
    await page.getByRole('tab', { name: say(lang, 'Builder') }).click();
    const chat = page.locator('#chat-view-builder');
    await expect(chat.locator('.chat-empty-gallery')).toHaveText(say(lang, 'Open the gallery'));
    await chat.getByRole('link', { name: say(lang, 'Open the gallery') }).click();
    await expect(page).toHaveURL(/\/gallery$/);
  }
});

test('the filters show starters, entries of people here or ideas; the search asks the hub and filters the ideas by their words', async ({ world }) => {
  const owner = await person(world, 'gallery-filter-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const viewer = await person(world, 'gallery-filter-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  await expect(card(page, tally)).toBeVisible();
  const filters = page.getByRole('radiogroup', { name: 'Show' });
  await filters.getByText('Starters', { exact: true }).click();
  await expect(page.locator('article.gallery-card[data-entry]')).toHaveCount(20);
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(20);
  await expect(card(page, tally)).toHaveCount(0);
  await expect(page.locator('article.gallery-idea')).toHaveCount(0);
  await filters.getByText('From people here', { exact: true }).click();
  await expect(card(page, tally)).toBeVisible();
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(0);
  await expect(page.locator('article.gallery-idea')).toHaveCount(0);
  await filters.getByText('Ideas', { exact: true }).click();
  await expect(page.locator('article.gallery-card[data-entry]')).toHaveCount(0);
  // Those that the gallery has as tiles already are no ideas any more.
  await expect(page.locator('article.gallery-idea')).toHaveCount(26);
  await expect(idea(page, 'packing-list')).toHaveCount(0);
  await filters.getByText('All', { exact: true }).click();

  // The search goes to GET /api/library?q= (the hub has no EMBED_URL here: it searches by words).
  const asked = watchRequests(page);
  await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('weather');
  await expect(page.getByRole('heading', { name: 'Tiles that fit' })).toBeVisible();
  await expect(card(page, 'st_weather')).toBeVisible();
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(1);
  expect(asked.some((r) => /\/api\/library\?.*q=weather/.test(r.url()) && r.method() === 'GET')).toBe(true);
  // No idea is about the weather: in "All" the part of the ideas says nothing then.
  await expect(page.locator('article.gallery-idea')).toHaveCount(0);
  // Ideas by their words, here in the page: those whose title, sentence, request or needs have the word.
  await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('calendar');
  await expect(page.getByRole('heading', { name: 'Ideas' })).toBeVisible();
  const all = (await api(page, viewer.origin, 'GET', '/api/gallery/ideas?lang=en')).body.ideas as { id: string; title: string; text: string; ask: string; needs: string | null }[];
  const fitting = all.filter((i) => [i.title, i.text, i.ask, i.needs ?? ''].join(' ').toLowerCase().includes('calendar')).map((i) => i.id);
  expect(fitting.length).toBeGreaterThan(0);
  await expect(page.locator('article.gallery-idea')).toHaveCount(fitting.length);
  expect(await page.locator('article.gallery-idea').evaluateAll((els) => els.map((el) => el.getAttribute('data-idea')))).toEqual(fitting);
  await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('tally');
  await expect(card(page, tally)).toBeVisible();
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('qqqzzz nothing like it');
  await expect(page.getByText('No tile here fits “qqqzzz nothing like it”.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('');
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(20);
  await expect(card(page, tally)).toBeVisible();
  // What the gallery does not have, the builder makes: the words of the search go into its input, and nothing is sent.
  await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('tide times');
  await page.getByRole('button', { name: 'Ask the builder for it' }).click();
  await expect(page).toHaveURL(/\/\?chat=builder$/);
  await expect(page.getByRole('textbox', { name: 'Message to the builder' })).toHaveValue('Make me a tile for this: tide times');
  expect(asked.filter((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/chat/messages')).toEqual([]);
});

test('Add to my board takes it into the first free name and says "Added. Open my board"; Start from this and Ask for this put words into the builder\'s input and send nothing', async ({ world }) => {
  const viewer = await person(world, 'gallery-take-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  const sent = watchRequests(page);
  const weather = card(page, 'st_weather');
  await weather.getByRole('button', { name: 'Add to my board' }).click();
  const trigger = await viewer.runner.waitForTrigger('library-take');
  expect(trigger).toMatchObject({ entry: 'st_weather', name: 'weather', place: true });
  // The take names the version the card showed, and only a click took it.
  const takes = () => sent.filter((r) => r.method() === 'POST' && /^\/api\/library\/[^/]+\/take$/.test(new URL(r.url()).pathname));
  expect(takes().map((r) => r.postDataJSON())).toEqual([{ version: 1, place: true }]);
  await expect(weather.locator('.gallery-added')).toHaveText('Added.Open my board');
  await expect.poll(() => viewer.runner.head?.message).toBe('Add widgets/weather-2/ from the library');
  await weather.getByRole('link', { name: 'Open my board' }).click();
  await expect(page).toHaveURL(/\/$/);
  // The board has the widget called weather already: the copy is weather-2, on the board without data.
  await expect(page.locator(pinned('weather-2'))).toBeVisible();
  // Gone to and marked, below the tiles that were there.
  await expect(page.locator(pinned('weather-2'))).toBeInViewport();
  await expect(page.locator(`.cell[data-new]:has(> ${pinned('weather-2')})`)).toHaveCount(1);

  // The gallery says that it is there now, and leads to it; one more can be added.
  await page.goto('/gallery');
  await expect(card(page, 'st_weather').getByRole('button', { name: 'Add another' })).toBeVisible();
  await card(page, 'st_weather').getByRole('link', { name: 'Show it: ' }).first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(pinned('weather-2'))).toBeInViewport();

  // Start from this: taken, then the builder's chat with "Change <name>: ", the name the take gave
  // the copy (weather and weather-2 are taken), never the entry's title; nothing sent.
  await page.goto('/gallery');
  await (await openCard(card(page, 'st_weather'))).getByRole('button', { name: 'Start from this' }).click();
  await expect.poll(() => viewer.runner.received.filter((t) => t.type === 'library-take').length).toBe(2);
  await expect(page).toHaveURL(/\/\?chat=builder$/);
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await expect(input).toHaveValue('Change weather-3: ');
  await expect(input).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');

  // An idea: its request into the input, nothing sent.
  await page.goto('/gallery');
  const ideas = await api(page, viewer.origin, 'GET', '/api/gallery/ideas?lang=en');
  const parcels = (ideas.body.ideas as { id: string; ask: string }[]).find((i) => i.id === 'parcels')!;
  await idea(page, 'parcels').getByRole('button', { name: 'Ask for this' }).click();
  await expect(page).toHaveURL(/\/\?chat=builder$/);
  await expect(page.getByRole('textbox', { name: 'Message to the builder' })).toHaveValue(parcels.ask);
  await page.waitForTimeout(500);
  expect(sent.filter((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/chat/messages')).toEqual([]);
  expect(viewer.runner.received.filter((t) => t.type === 'agent-run')).toEqual([]);
});

test('one\'s own entry has Withdraw, which asks first; withdrawn, it leaves the gallery of everyone', async ({ world }) => {
  const owner = await person(world, 'gallery-withdraw-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const other = await person(world, 'gallery-withdraw-other-', 'en');
  await other.page.goto('/gallery');
  await expect(card(other.page, tally)).toBeVisible();
  const page = owner.page;
  await page.goto('/gallery');
  const entry = card(page, tally);
  await expect(entry.getByRole('button', { name: 'Add to my board' })).toHaveCount(0);
  await entry.getByRole('button', { name: 'Withdraw' }).click();
  const question = entry.getByRole('group', { name: 'Withdraw “Tally”?' });
  await expect(question).toContainText('Withdraw “Tally” from the gallery? Copies others took stay with them.');
  await question.getByRole('button', { name: 'Keep it' }).click();
  await expect(entry).toBeVisible();
  await entry.getByRole('button', { name: 'Withdraw' }).click();
  await entry.getByRole('group', { name: 'Withdraw “Tally”?' }).getByRole('button', { name: 'Withdraw' }).click();
  await expect(entry).toHaveCount(0);
  // The other open gallery loads again on the `library` event.
  await expect(card(other.page, tally)).toHaveCount(0);
});

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] another person's entry with a script is taken after its files, who wrote it, what it contacts and the secrets it will get were shown`, async ({ world }) => {
    const owner = await person(world, `gallery-script-owner-${lang}-`, lang, { name: 'Ottilie Owner' });
    const tally = await offered(owner, 'tally', TALLY_FILES);
    const viewer = await person(world, `gallery-script-${lang}-`, lang);
    viewer.runner.secrets.set('TALLY_TOKEN', { value: 'not shown anywhere', updatedAt: new Date().toISOString() });
    await viewer.runner.reportSecrets(true);
    const page = viewer.page;
    await page.goto('/gallery');
    await card(page, tally).getByRole('button', { name: say(lang, 'Add to my board') }).click();
    const dialog = page.locator('dialog.script-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: say(lang, 'Before you take “{title}”', { title: 'Tally' }) })).toBeVisible();
    // One step says both: whose page it is and what a page can pass on, then the script.
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(dialog.getByTestId('take-sentence')).toHaveText(say(lang, PAGE_SENTENCE, { name: 'Ottilie Owner' }));
    await expect(dialog.getByTestId('script-sentence')).toHaveText(say(lang, 'This tile brings a script by {name}. It runs for you and contacts {hosts}.', { name: 'Ottilie Owner', hosts: 'api.example.org' }));
    await expect(dialog.getByTestId('script-secrets')).toHaveText(say(lang, 'It will get your {names} from its first run.', { names: 'TALLY_TOKEN' }));
    await expect(dialog.locator('pre.code-file-text')).toHaveText(TALLY_SCRIPT);
    await expect(dialog.locator('p.code-file-name')).toHaveText('refresh.mjs');
    // Its page, offered to read too, closed until asked for.
    await expect(dialog.getByTestId('page-code').locator('summary')).toHaveText(say(lang, 'Read the page’s code') + ' index.html');
    // Nothing is taken before the person says so; Cancel takes nothing.
    await dialog.getByRole('button', { name: say(lang, 'Cancel') }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card(page, tally).getByRole('button', { name: say(lang, 'Add to my board') })).toBeFocused();
    expect(viewer.runner.received.filter((t) => t.type === 'library-take')).toEqual([]);
    await card(page, tally).getByRole('button', { name: say(lang, 'Add to my board') }).click();
    await page.locator('dialog.script-dialog').getByRole('button', { name: say(lang, 'Add to my board') }).click();
    const trigger = await viewer.runner.waitForTrigger('library-take');
    expect(trigger).toMatchObject({ entry: tally, name: 'tally' });
    await expect(card(page, tally).locator('.gallery-added')).toContainText(say(lang, 'Added.'));
    // The example is the card's preview only: the copy starts without data.
    await expect.poll(() => viewer.runner.answered.find((a) => a.id === trigger.id)?.ok).toBe(true);
    expect((await api(page, viewer.origin, 'GET', '/api/data/tally')).body?.data ?? null).toBeNull();
  });
}

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] another person's entry without a script is taken after one step that says who wrote its page and what a page can pass on, and offers the page to read`, async ({ world }) => {
    const owner = await person(world, `gallery-page-owner-${lang}-`, lang, { name: 'Ottilie Owner' });
    const note = await offered(owner, 'note', NOTE_FILES);
    const viewer = await person(world, `gallery-page-${lang}-`, lang);
    const page = viewer.page;
    await page.goto('/gallery');
    await card(page, note).getByRole('button', { name: say(lang, 'Add to my board') }).click();
    const dialog = page.locator('dialog.take-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(dialog.getByRole('heading', { name: say(lang, 'Before you take “{title}”', { title: 'Note' }) })).toBeVisible();
    await expect(dialog.getByTestId('take-sentence')).toHaveText(say(lang, PAGE_SENTENCE, { name: 'Ottilie Owner' }));
    // No script: nothing of the script's part.
    await expect(dialog.getByTestId('script-sentence')).toHaveCount(0);
    await expect(dialog.getByTestId('script-notes')).toHaveCount(0);
    // Its page, to read when asked for: as it is, with what turns text around shown as its code.
    await expect(dialog.locator('pre')).toHaveCount(0);
    await dialog.getByText(say(lang, 'Read the page’s code')).click();
    await expect(dialog.locator('pre .code-invisible')).toHaveText(['U+202E']);
    await expect(dialog.locator('pre')).toHaveText(NOTE_PAGE.replace('\u202E', 'U+202E'));
    // Cancel takes nothing.
    await dialog.getByRole('button', { name: say(lang, 'Cancel') }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card(page, note).getByRole('button', { name: say(lang, 'Add to my board') })).toBeFocused();
    expect(viewer.runner.received.filter((t) => t.type === 'library-take')).toEqual([]);
    // Taken from the step, without a "seen" for a script it does not have.
    const sent = watchRequests(page);
    await card(page, note).getByRole('button', { name: say(lang, 'Add to my board') }).click();
    await page.locator('dialog.take-dialog').getByRole('button', { name: say(lang, 'Add to my board') }).click();
    expect(await viewer.runner.waitForTrigger('library-take')).toMatchObject({ entry: note, name: 'note' });
    const body = sent.find((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/library/${note}/take`)?.postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ version: 1, place: true });
    expect(body.script).toBeUndefined();
    await expect(card(page, note).locator('.gallery-added')).toContainText(say(lang, 'Added.'));
  });
}

test('the step of another person\'s entry with the keyboard alone and on a phone', async ({ world }) => {
  const owner = await person(world, 'gallery-page-keys-owner-', 'en', { name: 'Ottilie Owner' });
  const note = await offered(owner, 'note', NOTE_FILES);
  const viewer = await person(world, 'gallery-page-keys-', 'de', { viewport: { width: 390, height: 844 }, touch: true });
  const page = viewer.page;
  await page.goto('/gallery');
  const add = card(page, note).getByRole('button', { name: say('de', 'Add to my board') });
  await add.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog.take-dialog');
  await expect(dialog).toBeVisible();
  // It fits the phone: nothing sticks out, nothing scrolls sideways.
  const b = await box(dialog);
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth)).toBeLessThanOrEqual(0);
  // The page's code opens with the keyboard, and its text can be scrolled with it.
  const summary = dialog.locator('summary', { hasText: say('de', 'Read the page’s code') });
  for (let i = 0; i < 10 && !(await summary.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(summary).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.locator('pre')).toBeVisible();
  const pre = await box(dialog.locator('pre'));
  expect(pre.x + pre.width).toBeLessThanOrEqual(390);
  await page.keyboard.press('Tab');
  await expect(dialog.locator('pre')).toBeFocused();
  // Escape takes nothing, and gives the focus back.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  expect(viewer.runner.received.filter((t) => t.type === 'library-take')).toEqual([]);
  // Again, and taken with the keyboard.
  await page.keyboard.press('Enter');
  const take = page.locator('dialog.take-dialog').getByRole('button', { name: say('de', 'Add to my board') });
  for (let i = 0; i < 10 && !(await take.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(take).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await viewer.runner.waitForTrigger('library-take')).toMatchObject({ entry: note });
});

test('a copy with instructions for the assistant shows them to its owner before the offer; a take says it comes without them and writes none', async ({ world }) => {
  const PLAYBOOK = '# Echo\n\nThe tile shows one greeting. Answer with it, and say when it was set.\n';
  const owner = await person(world, 'gallery-playbook-owner-', 'en', { name: 'Ottilie Owner', viewport: { width: 390, height: 844 }, touch: true });
  expect(await owner.runner.prepareOffer('echo', { ...NOTE_FILES, 'playbook.md': PLAYBOOK })).toBe(200);
  await owner.page.goto('/');
  await owner.page.locator(pinned('echo')).getByRole('button', { name: 'More for Echo' }).click();
  await owner.page.getByRole('menuitem', { name: 'Share' }).click();
  const dialog = owner.page.getByRole('dialog', { name: 'Share “Echo”' });
  await moreWays(dialog);
  const copies = dialog.getByTestId('share-copies');
  await expect(copies.getByTestId('copy-playbook')).toHaveText(
    'It brings its instructions for the assistant (playbook.md), which you can read below with every file. Others get them only through the gallery shared with everyone: a take from this server’s gallery leaves them out.',
  );
  // Last of the files, with a label a person understands, and read as plain text.
  const files = copies.getByTestId('copy-files');
  await files.locator('summary').first().click();
  await expect(files.locator('details.code-file summary code')).toHaveText(['index.html', 'widget.json', 'example.json', 'playbook.md']);
  const file = files.locator('details[data-file="playbook.md"]');
  await expect(file.locator('.code-file-label')).toHaveText('Instructions for the assistant');
  await file.locator('summary').click();
  await expect(file.locator('pre')).toHaveText(PLAYBOOK);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await copies.getByTestId('server-consent').getByRole('checkbox').check();
  await copies.getByRole('button', { name: 'Offer it here' }).click();
  await expect(dialog.locator('.copy-stage[data-stage="server"]')).toHaveAttribute('data-state', 'done');
  const entry = ((await api(owner.page, owner.origin, 'GET', '/api/library?lang=en')).body.entries as { id: string; widget: string; mine: boolean }[]).find((e) => e.mine && e.widget === 'echo')!.id;

  const viewer = await person(world, 'gallery-playbook-viewer-', 'de', { viewport: { width: 390, height: 844 }, touch: true });
  const page = viewer.page;
  await page.goto('/gallery');
  const without = say('de', 'It comes without the instructions for the assistant its maker wrote for it: those come only through the gallery shared with everyone.');
  const opened = await openCard(card(page, entry));
  await expect(opened.getByTestId('gallery-playbook')).toHaveText(without);
  await opened.getByRole('button', { name: say('de', 'Add to my board') }).click();
  const step = page.locator('dialog.take-dialog');
  await expect(step.getByTestId('take-playbook')).toHaveText(without);
  await step.getByRole('button', { name: say('de', 'Add to my board') }).click();
  const trigger = await viewer.runner.waitForTrigger('library-take');
  expect(trigger.files?.map((f) => f.path)).toEqual(['index.html', 'widget.json']);
  await expect.poll(() => viewer.runner.head?.message).toMatch(/^Add widgets\/echo(?:-\d+)?\/ from the library$/);
  expect(Object.keys(viewer.runner.head!.files).filter((p) => p.startsWith('playbooks/'))).toEqual([]);
});

test("an offer card under a builder's answer takes another person's entry without a script through the same step", async ({ world }) => {
  const owner = await person(world, 'gallery-page-card-owner-', 'en', { name: 'Ottilie Owner' });
  const note = await offered(owner, 'note', NOTE_FILES);
  const viewer = await person(world, 'gallery-page-card-', 'en', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      expect((await r.offerCards(run, [{ entry: note, sentence: 'A note, if a note is enough.' }])).status).toBe(200);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);
    },
  });
  const page = viewer.page;
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat' }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A note, please');
  await input.press('Enter');
  const offer = page.locator(`.chat-offer[data-entry="${note}"]`);
  await offer.getByRole('button', { name: 'Take it as it is' }).click();
  const dialog = page.locator('dialog.take-dialog');
  await expect(dialog.getByTestId('take-sentence')).toHaveText(say('en', PAGE_SENTENCE, { name: 'Ottilie Owner' }));
  await expect(dialog.getByTestId('page-code')).toBeVisible();
  expect(viewer.runner.received.filter((t) => t.type === 'library-take')).toEqual([]);
  await dialog.getByRole('button', { name: 'Take it as it is' }).click();
  expect(await viewer.runner.waitForTrigger('library-take')).toMatchObject({ entry: note });
});

test('a starter needs no script step, and a script that declares a secret not set names none it would get', async ({ world }) => {
  const owner = await person(world, 'gallery-nosecret-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const viewer = await person(world, 'gallery-nosecret-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  await card(page, 'st_weather').getByRole('button', { name: 'Add to my board' }).click();
  await viewer.runner.waitForTrigger('library-take', (t) => t.entry === 'st_weather');
  // A starter has no step at all.
  await expect(page.locator('dialog.take-dialog')).toHaveCount(0);
  await (await openCard(card(page, tally))).getByRole('button', { name: 'Start from this' }).click();
  const dialog = page.locator('dialog.script-dialog');
  await expect(dialog.getByTestId('script-sentence')).toBeVisible();
  await expect(dialog.getByTestId('script-secrets')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Start from this' })).toBeVisible();
});

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] Copies for others, in the tile’s Share dialog: the dialog asks the builder by itself; the copy’s notice opens it again; problems by file and line; the changed copy shown again; offered here with the consent`, async ({ world }) => {
    const owner = await person(world, `gallery-offer-${lang}-`, lang, { name: 'Ottilie Owner' });
    const page = owner.page;
    await page.goto('/');
    const sent = watchRequests(page);
    const tile = page.locator(pinned('echo'));
    const open = async () => {
      await tile.getByRole('button', { name: say(lang, 'More for {title}', { title: 'Echo' }) }).click();
      await page.getByRole('menuitem', { name: say(lang, 'Share') }).click();
      const dialog = page.getByRole('dialog', { name: say(lang, 'Share “{title}”', { title: 'Echo' }) });
      await expect(dialog).toBeVisible();
      return dialog;
    };
    const stage = (dialog: Locator, name: 'copy' | 'server' | 'everyone') => dialog.locator(`.copy-stage[data-stage="${name}"]`);

    // Nothing prepared: three steps, the first open; the builder is asked by the dialog itself.
    let dialog = await open();
    await moreWays(dialog);
    const copies = dialog.getByTestId('share-copies');
    await expect(copies.getByRole('heading', { name: say(lang, 'Copies for others') })).toBeVisible();
    await expect(stage(dialog, 'copy')).toHaveAttribute('data-state', 'open');
    await expect(stage(dialog, 'server')).toHaveAttribute('data-state', 'later');
    // This server proposes nothing to the gallery for everyone: no third step.
    await expect(stage(dialog, 'everyone')).toHaveCount(0);
    expect(sent.filter((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/chat/messages')).toEqual([]);
    const asked = owner.runner.waitForTrigger('agent-run', (t) => (t.prompt ?? '').includes('widgets/echo/'));
    await copies.getByRole('button', { name: say(lang, 'Ask the builder to make it') }).click();
    const run = (await asked) as Trigger & { run: string };
    expect(run.prompt).toContain(say(lang, 'Prepare my tile widgets/{name}/ for the gallery.', { name: 'echo' }));
    await expect(stage(dialog, 'copy')).toHaveAttribute('data-state', 'waits');
    await expect(stage(dialog, 'copy').getByRole('status')).toHaveText(say(lang, 'The builder is making the copy. You can close this: you get a notification when the copy is ready.'));
    await dialog.getByRole('button', { name: say(lang, 'Close'), exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // The builder makes a copy with an address in it, and ends.
    const page3 = '<!doctype html><html><body>\n<p id="v">echo</p>\n<p>Write to ottilie@example.org</p>\n<script>board.onData(function (d) { document.getElementById("v").textContent = JSON.stringify(d); });</script>\n</body></html>\n';
    const manifest = JSON.stringify({ version: 1, title: 'Echo', description: 'Shows what it is given', size: { w: 4, h: 2 } });
    expect(await owner.runner.prepareOffer('echo', { 'index.html': page3, 'widget.json': manifest, 'example.json': '{ "hello": "made up" }' })).toBe(200);
    await owner.runner.runEvents(run.run, [{ type: 'end', ok: true, text: 'The copy is in offers/echo/.', error: null, commit: null }]);

    // Its notice opens the dialog at the copies.
    const panel = await openNotices(page);
    const notice = noticeOf(panel, 'copy-ready');
    await expect(notice).toContainText(say(lang, 'Your copy of “{title}” is ready', { title: 'Echo' }));
    await notice.getByRole('button', { name: say(lang, 'Look at it') }).click();
    dialog = page.getByRole('dialog', { name: say(lang, 'Share “{title}”', { title: 'Echo' }) });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#share-copies')).toBeFocused();
    await expect(stage(dialog, 'copy')).toHaveAttribute('data-state', 'done');
    await expect(stage(dialog, 'server')).toHaveAttribute('data-state', 'open');

    // The problem with its file and line; it cannot be offered.
    const problems = dialog.getByTestId('copy-problems').locator('.offer-problem-list li');
    await expect(problems).toHaveCount(1);
    await expect(problems.locator('code')).toHaveText('index.html:3');
    await expect(problems.locator('span')).toHaveText(say(lang, 'An email address is in this line.'));
    const consent = dialog.getByTestId('server-consent').getByRole('checkbox');
    await expect(consent).toBeDisabled();
    const offerButton = dialog.getByRole('button', { name: say(lang, 'Offer it here') });
    await expect(offerButton).toBeDisabled();
    // Every file folded; the one with the problem open, its line marked.
    const files = dialog.getByTestId('copy-files');
    await files.locator('summary').first().click();
    await expect(files.locator('details[data-file="index.html"]')).toHaveAttribute('open', '');
    await expect(files.locator('details[data-file="index.html"] .code-line[data-problem]')).toHaveText('<p>Write to ottilie@example.org</p>');

    // Asked to change it: the builder's message again, sent by the dialog.
    const fixing = owner.runner.waitForTrigger('agent-run', (t) => (t.prompt ?? '').includes('offers/echo/'));
    await dialog.getByRole('button', { name: say(lang, 'Ask the builder to change the copy') }).click();
    const fix = (await fixing) as Trigger & { run: string };
    await expect(dialog.getByTestId('copy-problems').getByRole('status')).toHaveText(say(lang, 'The builder is changing the copy.'));

    // The builder changes the copy: the dialog shows the new one by itself (the `offers` event).
    const good = page3.replace('<p>Write to ottilie@example.org</p>', '<p>Made up</p>');
    expect(await owner.runner.prepareOffer('echo', { 'index.html': good, 'widget.json': manifest, 'example.json': '{ "hello": "made up" }' })).toBe(200);
    await owner.runner.runEvents(fix.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);
    await expect(problems).toHaveCount(0);
    await expect(dialog.getByText(say(lang, 'The copy changed since it was shown. This is the copy as it is now: look at it again before you offer it.'))).toBeVisible();
    await expect(files.locator('details.code-file summary code')).toHaveText(['index.html', 'widget.json', 'example.json']);
    await files.locator('details[data-file="example.json"] summary').click();
    await expect(files.locator('details[data-file="example.json"] pre')).toHaveText('{ "hello": "made up" }');
    await expect(dialog.frameLocator('.offer-preview iframe').locator('#v')).toHaveText('{"hello":"made up"}');
    // The consent, in the page's language, with its version.
    await expect(dialog.getByTestId('server-consent')).toHaveText(
      say(lang, "I offer this tile's code, its description, the example data shown here and my display name to the other users of this server. My own data and my keys are not included. Others may copy and change it. I can withdraw the offer later; copies others already took stay with them."),
    );
    await expect(stage(dialog, 'server')).toContainText(say(lang, 'Consent text, version {version}. It is kept with your offer.', { version: '1' }));
    await expect(offerButton).toBeDisabled();
    await consent.check();
    await offerButton.click();
    await expect(stage(dialog, 'server')).toHaveAttribute('data-state', 'done');
    await expect(stage(dialog, 'server')).toContainText(say(lang, 'Version {version}. People here can take it.', { version: 1 }));
    const listed = await api(page, owner.origin, 'GET', '/api/library?lang=en');
    const entry = (listed.body.entries as { title: string; mine: boolean; widget: string }[]).find((e) => e.widget === 'echo');
    expect(entry).toMatchObject({ title: 'Echo', mine: true });
    // The offer carried the consent's version and the hash of what was shown.
    const posted = sent.find((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/library');
    expect(posted?.postDataJSON()).toMatchObject({ widget: 'echo', consent: '1', shown: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // Offered, the copy's notice is gone.
    await dialog.getByRole('button', { name: say(lang, 'Close'), exact: true }).click();
    await expect.poll(async () => ((await api(page, owner.origin, 'GET', '/api/notices')).body.notices as { kind: string }[]).filter((n) => n.kind === 'copy-ready')).toEqual([]);

    // A newer copy: one step, with what changed since version 1, the consent again and one button.
    expect(await owner.runner.prepareOffer('echo', { 'index.html': good.replace('Made up', 'Made up again'), 'widget.json': manifest, 'example.json': '{ "hello": "made up" }' })).toBe(200);
    dialog = await open();
    await moreWays(dialog);
    const update = dialog.getByTestId('copy-update');
    await expect(stage(update, 'copy')).toContainText(say(lang, 'A new copy, version {version}', { version: 2 }));
    await expect(update.getByTestId('copy-changes').locator('li')).toHaveText([say(lang, 'Its page changes.'), say(lang, 'Its scripts, the keys it asks for and the addresses it contacts stay as they are.')]);
    await expect(stage(update, 'server')).toContainText(say(lang, 'Copies people took keep their version until they say yes to this one.'));
    // A server without the gallery's App: no third stage, and the button offers only.
    await expect(stage(update, 'everyone')).toHaveCount(0);
    const offerNext = update.getByRole('button', { name: say(lang, 'Offer version {version}', { version: 2 }) });
    await expect(offerNext).toBeDisabled();
    await update.getByTestId('server-consent').getByRole('checkbox').check();
    await offerNext.click();
    await expect(stage(dialog, 'server')).toContainText(say(lang, 'Version {version}. People here can take it.', { version: 2 }));
  });
}

test('Copies for others at a phone’s width: the steps stacked, nothing wider than the screen', async ({ world }) => {
  const owner = await person(world, 'gallery-offer-phone-', 'en', { name: 'Ottilie Owner', viewport: { width: 390, height: 844 }, touch: true });
  const page = owner.page;
  expect(await owner.runner.prepareOffer('echo', NOTE_FILES)).toBe(200);
  await page.goto('/');
  await page.locator(pinned('echo')).getByRole('button', { name: 'More for Echo' }).click();
  await page.getByRole('menuitem', { name: 'Share' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share “Echo”' });
  await moreWays(dialog);
  const copies = dialog.getByTestId('share-copies');
  await copies.scrollIntoViewIfNeeded();
  await expect(dialog.locator('.copy-stage[data-stage="server"]')).toHaveAttribute('data-state', 'open');
  // The preview above its facts, not beside them.
  const preview = await box(copies.locator('.offer-preview'));
  const facts = await box(copies.locator('.offer-facts'));
  expect(facts.y).toBeGreaterThanOrEqual(preview.y + preview.height - 1);
  const dialogBox = await box(dialog);
  // The sheet at the bottom, the screen's width.
  expect(dialogBox.x).toBe(0);
  expect(dialogBox.width).toBe(390);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await copies.getByTestId('server-consent').getByRole('checkbox').check();
  await copies.getByRole('button', { name: 'Offer it here' }).click();
  await expect(dialog.locator('.copy-stage[data-stage="server"]')).toHaveAttribute('data-state', 'done');
});

test('the offer cards under a builder\'s answer: each with its preview and the builder\'s sentence as text; take one as it is, start from another, or build something new anyway', async ({ world }) => {
  const owner = await person(world, 'gallery-cards-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const prompts: string[] = [];
  const viewer = await person(world, 'gallery-cards-', 'en', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      prompts.push(run.prompt ?? '');
      if (/^(A counter|Another counter|A third counter)/.test(run.prompt ?? '')) {
        const cards = await r.offerCards(run, [
          { entry: tally, sentence: '<b>Counts</b> what you tap; its script fetches the count from api.example.org.' },
          { entry: 'st_todo', sentence: 'A plain list, if a list is enough.' },
        ]);
        expect(cards.status).toBe(200);
      }
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);
    },
  });
  const page = viewer.page;
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat' }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A counter of what I tap, please');
  await input.press('Enter');
  const offers = page.locator('.chat-offers').first();
  await expect(offers.locator('.chat-offer')).toHaveCount(2);
  await expect(page.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toHaveText('I found something in the gallery that may fit.');
  const tallyCard = offers.locator(`.chat-offer[data-entry="${tally}"]`);
  // The sentence as text: the markup shows as it was written, and makes no element.
  await expect(tallyCard.locator('.chat-offer-sentence')).toHaveText('<b>Counts</b> what you tap; its script fetches the count from api.example.org.');
  await expect(tallyCard.locator('.chat-offer-sentence b')).toHaveCount(0);
  await expect(tallyCard.locator('.chat-offer-title')).toContainText('by Ottilie Owner');
  await expect(tallyCard.frameLocator('iframe').locator('#v')).toHaveText('count 7');
  await expect(tallyCard.locator('.gallery-facts')).toContainText('Gets its data from api.example.org');

  // Take it as it is: the To-do, no run; the answer's other card and building anew send nothing more.
  const todoCard = offers.locator('.chat-offer[data-entry="st_todo"]');
  await todoCard.getByRole('button', { name: 'Take it as it is' }).click();
  await viewer.runner.waitForTrigger('library-take', (t) => t.entry === 'st_todo');
  await expect(todoCard.getByRole('status')).toHaveText('It is on your board now.');
  await expect(tallyCard.getByRole('button', { name: 'Start from this' })).toBeDisabled();
  await expect(offers.getByRole('button', { name: 'Build something new anyway' })).toBeDisabled();
  expect(prompts).toHaveLength(1);

  // Asked again, the new answer's cards are live and the old ones show their titles. Start from this:
  // the script step first (another person's), then the take, then the request with its line.
  await input.fill('Another counter, please');
  await input.press('Enter');
  await expect(page.locator('.chat-offers')).toHaveCount(2);
  const second = page.locator('.chat-offers').nth(1);
  await expect(second.locator(`.chat-offer[data-entry="${tally}"]`).frameLocator('iframe').locator('#v')).toHaveText('count 7');
  await expect(offers.locator('iframe')).toHaveCount(0);
  await expect(offers.locator(`.chat-offer[data-entry="${tally}"] .gallery-plain`)).toHaveText('Tally');
  await second.locator(`.chat-offer[data-entry="${tally}"]`).getByRole('button', { name: 'Start from this' }).click();
  await page.locator('dialog.script-dialog').getByRole('button', { name: 'Start from this' }).click();
  await viewer.runner.waitForTrigger('library-take', (t) => t.entry === tally);
  await expect.poll(() => prompts.length).toBe(3);
  // The copy by its name alone, never the entry's title.
  expect(prompts[2]).toBe(`${libraryStartFromLine('tally')}\n\nAnother counter, please`);
  expect(prompts[2]).not.toContain('Tally');
  await expect(second.getByRole('button', { name: 'Build something new anyway' })).toBeDisabled();

  // A third answer: building anew sends the request again, after the line that says not to search.
  await input.fill('A third counter, please');
  await input.press('Enter');
  await expect(page.locator('.chat-offers')).toHaveCount(3);
  await page.locator('.chat-offers').last().getByRole('button', { name: 'Build something new anyway' }).click();
  await expect.poll(() => prompts.length).toBe(5);
  expect(prompts[4]).toBe(`${LIBRARY_BUILD_NEW_LINE}\n\nA third counter, please`);
});

test('a preview that asks for data, a query or a link gets none; what it writes stays in its frame; nothing of it reaches the hub', async ({ world }) => {
  const PROBE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<p id="init">none</p><p id="data">none</p><p id="write">idle</p><p id="query">idle</p><p id="update">idle</p>
<a id="out" href="https://example.com/from-preview">out</a>
<button id="go" type="button">Go</button>
<script>
window.addEventListener('message', function (event) {
  var m = event.data;
  if (m && m.type === 'board:init') document.getElementById('init').textContent = JSON.stringify(m);
});
board.onData(function (d) { document.getElementById('data').textContent = JSON.stringify(d); });
document.getElementById('go').addEventListener('click', function () {
  board.setData({ n: 2 }).then(function () { document.getElementById('write').textContent = 'written'; }, function (e) { document.getElementById('write').textContent = 'refused ' + e.message; });
  board.query('everything', ['x']).then(function () { document.getElementById('query').textContent = 'answered'; }, function (e) { document.getElementById('query').textContent = 'refused ' + e.code; });
  board.update(function (d) { return { n: ((d && d.n) || 0) + 10 }; }).then(function (v) { document.getElementById('update').textContent = 'updated ' + JSON.stringify(v); }, function (e) { document.getElementById('update').textContent = 'refused ' + e.message; });
  window.parent.postMessage({ type: 'board:open-link', url: 'https://example.com/scripted' }, '*');
  document.getElementById('out').click();
  window.parent.postMessage({ type: 'board:error', message: 'boom', stack: '' }, '*');
  setTimeout(function () { throw new Error('a preview fails'); }, 0);
});
</script></body></html>
`;
  const owner = await person(world, 'gallery-probe-owner-', 'en');
  // Its widget is called echo, as one of the viewer's own: the page keys a preview by its frame, never by that name.
  const probe = await offered(owner, 'echo', { 'index.html': PROBE, 'widget.json': JSON.stringify({ version: 1, title: 'Probe', description: 'Asks for everything', size: { w: 4, h: 3 } }), 'example.json': '{ "n": 1 }' });
  // The viewer's board is dark, and has widgets and data of their own.
  const viewer = await person(world, 'gallery-probe-', 'en', { files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1, mode: 'dark', accent: '#4f7cff' }) }) });
  await viewer.runner.putData('echo', { secret: 'the viewer\'s own data' });
  const page = viewer.page;
  const popups: Page[] = [];
  page.context().on('page', (p) => popups.push(p));
  await page.goto('/gallery');
  const shown = card(page, probe).frameLocator('iframe');
  await expect(shown.locator('#init')).not.toHaveText('none');
  const init = JSON.parse((await shown.locator('#init').textContent()) ?? '{}') as Record<string, any>;
  // Its own name, its example, nobody as the last writer, the viewer's dark theme; nothing else.
  expect(init).toMatchObject({ type: 'board:init', name: 'echo', data: { n: 1 }, by: null, byMe: false, readOnly: false, updatedAt: '1970-01-01T00:00:00.000Z' });
  expect(init.theme.mode).toBe('dark');
  expect(Object.keys(init).sort()).toEqual(['by', 'byMe', 'data', 'look', 'name', 'readOnly', 'theme', 'type', 'updatedAt']);
  const told = JSON.stringify(init);
  for (const word of [viewer.handle, 'linker', 'weather', 'the viewer', 'token']) expect(told).not.toContain(word);

  const asked = watchRequests(page);
  const before = asked.length;
  // A preview has the pointer only once the person tries it.
  await card(page, probe).getByRole('button', { name: 'Try it: Probe' }).click();
  const frame = page.getByRole('dialog', { name: 'Probe' }).frameLocator('iframe');
  await frame.locator('#go').click();
  await expect(frame.locator('#write')).toHaveText('written');
  await expect(frame.locator('#query')).toHaveText('refused not_available');
  await expect(frame.locator('#update')).toHaveText('updated {"n":12}');
  await expect(frame.locator('#data')).toHaveText('{"n":12}');
  await page.waitForTimeout(1000);
  // No tab opened, the frame did not navigate, and the page made no request for it.
  expect(popups).toEqual([]);
  await expect(frame.locator('#go')).toBeVisible();
  // (The page's own reads go on meanwhile, such as the agents after the runner reported them: none of
  // them writes, and none is about a widget's data, a query or an error.)
  const after = asked
    .slice(before)
    .map((r) => `${r.method()} ${new URL(r.url()).pathname}`)
    .filter((r) => !r.startsWith('GET ') || /data|quer|error|widget/.test(r));
  expect(after).toEqual([]);
  // What it wrote stayed in its frame: the entry's example is as it was offered.
  expect((await api(page, viewer.origin, 'GET', `/api/library/${probe}`)).body.example).toEqual({ n: 1 });
  // And the viewer's own widget of the same name has its own data still.
  expect((await api(page, viewer.origin, 'GET', '/api/data/echo')).body.data).toEqual({ secret: 'the viewer\'s own data' });
});

test('on a phone the gallery is one column, nothing scrolls sideways, and its controls take a finger and have text of 16 pixels', async ({ world }) => {
  const viewer = await person(world, 'gallery-phone-', 'de', { viewport: { width: 390, height: 844 }, touch: true });
  const page = viewer.page;
  await page.goto('/gallery');
  const cards = page.locator('article.gallery-card[data-starter]');
  await expect(cards).toHaveCount(20);
  const xs = new Set<number>();
  for (const each of (await cards.all()).slice(0, 4)) xs.add(Math.round((await box(each)).x));
  expect(xs.size).toBe(1);
  const width = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(width).toBeLessThanOrEqual(0);
  const search = page.getByRole('searchbox', { name: say('de', 'Search the gallery') });
  expect(await search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  for (const control of [
    ...(await cards.first().locator('button').all()),
    page.locator('.back-link'),
    await page.locator('article.gallery-idea button').first(),
  ]) {
    const b = await box(control);
    expect(b.height, `${await control.textContent()}`).toBeGreaterThanOrEqual(44);
    expect(b.x + b.width).toBeLessThanOrEqual(390);
  }
  // The filter is one row on the screen that scrolls sideways (phone.spec.ts): each segment takes a finger.
  const filter = await box(page.locator('.gallery-filters'));
  expect(filter.x + filter.width).toBeLessThanOrEqual(390);
  for (const segment of await page.locator('.gallery-filters label span').all()) expect((await box(segment)).height).toBeGreaterThanOrEqual(44);
  // A card's words fit: nothing sticks out of it.
  for (const each of (await cards.all()).slice(0, 3)) {
    const c = await box(each);
    for (const part of await each.locator('.gallery-card-title, .gallery-facts li, .gallery-actions button').all()) {
      const p = await box(part);
      expect(p.x + p.width).toBeLessThanOrEqual(c.x + c.width + 0.5);
    }
  }
});

test('with the keyboard alone: choose a filter, search, add a starter, take another person\'s entry through its script step, offer from a tile\'s menu', async ({ world }) => {
  const owner = await person(world, 'gallery-keys-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const viewer = await person(world, 'gallery-keys-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  await expect(card(page, tally)).toBeVisible();
  /** Presses Tab until `target` has the focus (the previews' own controls are on the way). */
  const tabTo = async (target: Locator, max = 80) => {
    for (let i = 0; i < max; i++) {
      if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`${target} never had the focus`);
  };
  // The filters are a radio group: arrows choose.
  await tabTo(page.getByRole('radio', { name: 'All', exact: true }));
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Starters' })).toBeChecked();
  await expect(card(page, tally)).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: 'All', exact: true })).toBeChecked();
  // The search, then a starter's Add.
  await tabTo(page.getByRole('searchbox', { name: 'Search the gallery' }));
  await page.keyboard.type('countdown');
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(1);
  await tabTo(card(page, 'st_countdown').getByRole('button', { name: 'Add to my board' }));
  await page.keyboard.press('Enter');
  await viewer.runner.waitForTrigger('library-take', (t) => t.entry === 'st_countdown');
  await expect(card(page, 'st_countdown').locator('.gallery-added')).toBeVisible();
  // Another person's entry: the script step, read and confirmed with keys alone.
  await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('');
  await page.getByRole('searchbox', { name: 'Search the gallery' }).focus();
  await tabTo(card(page, tally).getByRole('button', { name: 'Add to my board' }));
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog.script-dialog');
  await expect(dialog).toBeVisible();
  await tabTo(dialog.getByRole('button', { name: 'Add to my board' }), 10);
  await page.keyboard.press('Enter');
  await viewer.runner.waitForTrigger('library-take', (t) => t.entry === tally);
  await expect(card(page, tally).locator('.gallery-added')).toBeVisible();
  await tabTo(card(page, tally).getByRole('link', { name: 'Open my board' }), 10);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/$/);
  // The board goes to the tile and gives it the focus; at rest, the keyboard goes on from there.
  await expect(page.locator(pinned('tally'))).toBeFocused();
  await expect(page.locator(pinned('tally'))).toBeInViewport();
  await page.waitForTimeout(600);

  // Offer from a tile's Share dialog, with keys.
  expect(await viewer.runner.prepareOffer('echo', { 'index.html': '<!doctype html><p>echo</p>', 'widget.json': JSON.stringify({ version: 1, title: 'Echo', size: { w: 4, h: 2 } }), 'example.json': '{}' })).toBe(200);
  const more = page.locator(pinned('echo')).getByRole('button', { name: 'More for Echo' });
  await more.focus();
  await page.keyboard.press('Enter');
  // The menu's first entry has the focus.
  await expect(page.getByRole('menu', { name: 'More for Echo' }).getByRole('menuitem').first()).toBeFocused();
  await tabTo(page.getByRole('menuitem', { name: 'Share' }), 6);
  await page.keyboard.press('Enter');
  const offer = page.getByRole('dialog', { name: 'Share “Echo”' });
  await expect(offer).toBeVisible();
  await tabTo(offer.locator('details.share-fold > summary'), 12);
  await page.keyboard.press('Enter');
  await tabTo(offer.getByTestId('server-consent').getByRole('checkbox'), 40);
  await page.keyboard.press('Space');
  await tabTo(offer.getByRole('button', { name: 'Offer it here' }), 5);
  await page.keyboard.press('Enter');
  await expect(offer.locator('.copy-stage[data-stage="server"]')).toHaveAttribute('data-state', 'done');
  await page.keyboard.press('Escape');
  await expect(offer).toHaveCount(0);
  await expect(more).toBeFocused();
});

// --- a tile opened from its card -------------

for (const [device, options] of Object.entries({
  desk: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, touch: true },
} satisfies Record<string, UserOptions>)) {
  test(`on a ${device} a press on a card opens its tile as large as the window, to be tried and taken; the address says it, and Back closes it`, async ({ world }) => {
    const viewer = await person(world, `gallery-open-${device}-`, 'en', options);
    const page = viewer.page;
    const { width, height } = options.viewport;
    await page.goto('/gallery?show=starters');
    // Every tile can be opened, also those whose preview is not live: only twelve are at once.
    await expect(page.locator('article.gallery-card[data-starter]').getByRole('button', { name: /^Try it: / })).toHaveCount(20);
    const shopping = card(page, 'st_shopping');
    await shopping.scrollIntoViewIfNeeded();
    await expect(shopping.frameLocator('iframe').getByRole('checkbox').first()).toBeVisible();
    const before = { card: await box(shopping), scrolled: await page.evaluate(() => window.scrollY) };
    const opened = await openCard(shopping);
    await expect(opened).toHaveAccessibleName('Shopping list');
    await expect(page).toHaveURL(/\/gallery\?show=starters&try=st_shopping$/);
    await expect.poll(() => box(opened)).toEqual({ x: 0, y: 0, width, height });
    // The tile is as wide as an opened tile of the board, or as the window where that is narrower, has most of its
    // height, and its foot is in sight.
    const tile = await box(opened.locator('iframe'));
    const wide = Math.min(width, 760);
    expect([tile.x, tile.width]).toEqual([(width - wide) / 2, wide]);
    expect(tile.height).toBeGreaterThan(height * 0.7);
    await expect(opened.getByText('This is example data. Nothing you change here is kept.')).toBeInViewport({ ratio: 1 });
    await expect(opened.getByRole('button', { name: 'Add to my board' })).toBeInViewport({ ratio: 1 });
    // It is used at once, with the fields that its cover leaves out.
    const inside = opened.frameLocator('iframe');
    await inside.getByRole('textbox', { name: 'New item' }).click();
    await page.keyboard.type('Milk');
    await page.keyboard.press('Enter');
    await expect(inside.getByRole('checkbox', { name: 'Milk', exact: true })).toBeVisible();

    // Back closes it, and the gallery stands where it stood.
    await page.goBack();
    await expect(opened).toHaveCount(0);
    await expect(page).toHaveURL(/\/gallery\?show=starters$/);
    expect(await box(shopping)).toEqual(before.card);
    expect(await page.evaluate(() => window.scrollY)).toBe(before.scrolled);

    // A link to it opens it. Closed, the gallery is there.
    await page.goto('/gallery?try=st_shopping');
    await expect(opened.frameLocator('iframe').getByRole('textbox', { name: 'New item' })).toBeVisible();
    await expect(opened.frameLocator('iframe').getByRole('checkbox', { name: 'Milk', exact: true })).toHaveCount(0);
    await closeOpened(opened);
    await expect(page).toHaveURL(/\/gallery$/);

    // Taken from there, it is on the board.
    await openCard(shopping);
    await opened.getByRole('button', { name: 'Add to my board' }).click();
    await opened.getByRole('link', { name: 'Open my board' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator(pinned('shopping'))).toBeInViewport();
  });
}

test('the gallery is at the place it was left after the settings, the board and Back', async ({ world }) => {
  const viewer = await person(world, 'gallery-place-', 'en', { viewport: { width: 1280, height: 800 } });
  const page = viewer.page;
  await page.goto('/gallery?show=starters');
  const shopping = card(page, 'st_shopping');
  await shopping.scrollIntoViewIfNeeded();
  const there = () => page.evaluate(() => window.scrollY);
  // Playwright scrolls the page before it presses what is in the bar, which stays at the top; a person's press does not.
  const press = (control: Locator) => control.evaluate((el: HTMLElement) => el.click());
  const left = await there();
  expect(left).toBeGreaterThan(300);
  // The settings open over the board and close again.
  await press(page.locator('.account > button'));
  await page.locator('.menu-item[data-entry="settings"]').click();
  const settings = settingsWindow(page);
  await settings.getByRole('button', { name: 'Close' }).first().click();
  await expect(page).toHaveURL(/\/gallery\?show=starters$/);
  await expect.poll(there).toBe(left);
  // The board, and back.
  await press(page.locator('.topbar a[href="/"]').first());
  await expect(page).toHaveURL(/\/$/);
  await page.goBack();
  await expect(shopping).toBeInViewport();
  await expect.poll(there).toBe(left);
  // A new visit begins at the top.
  await page.goto('/');
  await page.goto('/gallery?show=starters');
  await expect(shopping).toBeVisible();
  await page.waitForTimeout(300);
  expect(await there()).toBe(0);
});

test('what another person made is taken from its opened tile after the step, which leads back to it', async ({ world }) => {
  const owner = await person(world, 'gallery-step-owner-', 'en', { name: 'Ottilie Owner' });
  const note = await offered(owner, 'note', NOTE_FILES);
  const viewer = await person(world, 'gallery-step-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  const opened = await openCard(card(page, note));
  await opened.getByRole('button', { name: 'Add to my board' }).click();
  const step = page.locator('dialog.take-dialog');
  await expect(step).toBeVisible();
  await step.getByRole('button', { name: 'Back' }).click();
  await expect(step).toHaveCount(0);
  await expect(opened.frameLocator('iframe').locator('#v')).toHaveText('an example');
  await expect(opened.getByRole('button', { name: 'Add to my board' })).toBeFocused();
  await page.keyboard.press('Enter');
  await step.getByRole('button', { name: 'Add to my board' }).click();
  await expect(opened.getByText('Added.')).toBeVisible();
  await expect(opened.getByRole('link', { name: 'Open my board' })).toBeFocused();
});

// --- what keeps the gallery safe -------------

test('a preview frame keeps a widget frame\'s sandbox, and one that loads a second time is dropped for the plain tile', async ({ world }) => {
  const AGAIN = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">none</p><button id="again" type="button">Again</button><script>board.onData(function (d) { document.getElementById("v").textContent = JSON.stringify(d); }); document.getElementById("again").addEventListener("click", function () { location.reload(); });</script></body></html>\n';
  const owner = await person(world, 'gallery-again-owner-', 'en');
  const again = await offered(owner, 'again', { 'index.html': AGAIN, 'widget.json': JSON.stringify({ version: 1, title: 'Again', size: { w: 4, h: 2 } }), 'example.json': '{ "n": 1 }' });
  const viewer = await person(world, 'gallery-again-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  const frame = card(page, again).locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  expect(await frame.getAttribute('src')).toMatch(/\/l\/[A-Za-z0-9_-]+\/\?locale=en(-[A-Za-z0-9]+)*#view=cover$/);
  await expect(card(page, again).frameLocator('iframe').locator('#v')).toHaveText('{"n":1}');
  await card(page, again).getByRole('button', { name: 'Try it: Again' }).click();
  const opened = page.getByRole('dialog', { name: 'Again' });
  await opened.frameLocator('iframe').locator('#again').click();
  await expect(opened.locator('iframe')).toHaveCount(0);
  await expect(opened.locator('.gallery-plain[data-stopped]')).toHaveText('Again');
});

test('an entry an administrator removed is gone from the gallery once its preview finds it gone, without an event', async ({ world, server }) => {
  const owner = await person(world, 'gallery-removed-owner-', 'en');
  const removed = await offered(owner, 'tally', TALLY_FILES);
  const viewer = await person(world, 'gallery-removed-', 'en', { viewport: { width: 1280, height: 560 } });
  const page = viewer.page;
  await page.goto('/gallery');
  const filters = page.getByRole('radiogroup', { name: 'Show' });
  await filters.getByText('From people here', { exact: true }).click();
  const entry = card(page, removed);
  await expect(entry.frameLocator('iframe').locator('#v')).toHaveText('count 7');
  // Away from it, so that its frame goes; then the administrator removes it (no event reaches the page).
  await filters.getByText('Ideas', { exact: true }).click();
  await expect(entry).toHaveCount(0);
  server.admin('library', 'remove', removed);
  await filters.getByText('From people here', { exact: true }).click();
  // Its preview answers 404 now, the page loads the list again, and the card goes.
  await expect(entry).toHaveCount(0, { timeout: 15_000 });
});

test('the take of a changed entry is refused and shown again, its script step too, and never taken again by itself', async ({ world }) => {
  const owner = await person(world, 'gallery-changed-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const viewer = await person(world, 'gallery-changed-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  const sent = watchRequests(page);
  const takes = () => sent.filter((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/library/${tally}/take`);
  // Between reading the script and the click, its owner offers another one. The hub of this
  // step answers that with 409 changed and the current entry; until it does, the page's answer is played here.
  const changedScript = TALLY_SCRIPT.replace('api.example.org/count', 'api.example.org/everything');
  let refused = false;
  await page.route(`**/api/library/${tally}/take?*`, async (route) => {
    if (refused) return route.fallback();
    refused = true;
    expect(await owner.runner.prepareOffer('tally', { ...TALLY_FILES, 'refresh.mjs': changedScript })).toBe(200);
    const shown = await api(owner.page, owner.origin, 'GET', '/api/library/prepared/tally');
    expect((await api(owner.page, owner.origin, 'POST', '/api/library', { widget: 'tally', consent: '1', shown: shown.body.shown })).status).toBe(201);
    const current = await api(page, viewer.origin, 'GET', `/api/library/${tally}?lang=en`);
    await route.fulfill({ status: 409, json: { error: { code: 'changed', message: 'the entry has another version now' }, entry: current.body } });
  });
  await card(page, tally).getByRole('button', { name: 'Add to my board' }).click();
  const dialog = page.locator('dialog.script-dialog');
  await expect(dialog).toHaveAttribute('data-version', '1');
  await dialog.getByRole('button', { name: 'Add to my board' }).click();
  // Shown again: the new version, its new script, and why.
  await expect(dialog).toHaveAttribute('data-version', '2');
  await expect(dialog.getByTestId('script-changed')).toHaveText('Its owner changed it since you looked at it, and nothing was taken. This is it as it is now: read it again.');
  await expect(dialog.locator('pre.code-file-text')).toHaveText(changedScript);
  await page.waitForTimeout(800);
  // A take names the hash of the files its step showed.
  const shownHash = expect.stringMatching(/^[0-9a-f]{64}$/);
  expect(takes().map((r) => r.postDataJSON())).toEqual([{ version: 1, place: true, script: 'seen', hash: shownHash }]);
  expect(viewer.runner.received.filter((t) => t.type === 'library-take')).toEqual([]);
  // Taken only from the step that showed version 2.
  await dialog.getByRole('button', { name: 'Add to my board' }).click();
  await viewer.runner.waitForTrigger('library-take', (t) => t.entry === tally);
  const bodies = takes().map((r) => r.postDataJSON() as { hash?: string });
  expect(bodies).toEqual([
    { version: 1, place: true, script: 'seen', hash: shownHash },
    { version: 2, place: true, script: 'seen', hash: shownHash },
  ]);
  // The second step showed other files, so its take names another hash.
  expect(bodies[1]?.hash).not.toBe(bodies[0]?.hash);
});

test('one take at a time: while one waits every take button waits; a take the hub refuses as pending or too many says so', async ({ world }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const viewer = await person(world, 'gallery-pending-', 'en', { onTake: async () => void (await gate) });
  const page = viewer.page;
  await page.goto('/gallery');
  await card(page, 'st_weather').getByRole('button', { name: 'Add to my board' }).click();
  await viewer.runner.waitForTrigger('library-take');
  await expect(card(page, 'st_todo').getByRole('button', { name: 'Add to my board' })).toBeDisabled();
  const opened = await openCard(card(page, 'st_todo'));
  await expect(opened.getByRole('button', { name: 'Start from this' })).toBeDisabled();
  await closeOpened(opened);
  release();
  await expect(card(page, 'st_weather').locator('.gallery-added')).toBeVisible();
  await expect(card(page, 'st_todo').getByRole('button', { name: 'Add to my board' })).toBeEnabled();

  // A take of the same account in another tab (409 take_pending), and more than 60 in an hour (429).
  let answer = { status: 409, json: { error: { code: 'take_pending', message: 'a take of this account is waiting' } } };
  await page.route('**/api/library/*/take?*', (route) => route.fulfill(answer));
  await card(page, 'st_todo').getByRole('button', { name: 'Add to my board' }).click();
  await expect(card(page, 'st_todo').getByRole('alert')).toHaveText('Another tile is being added to your board right now. Try again once it is there.');
  answer = { status: 429, json: { error: { code: 'too_many_takes', message: 'at most 60 takes an hour' } } };
  await card(page, 'st_todo').getByRole('button', { name: 'Add to my board' }).click();
  await expect(card(page, 'st_todo').getByRole('alert')).toHaveText('You took many tiles in the last hour, the most there may be. Try again later.');
});

test('Copies for others say when the hub judged too many copies in a minute, and tries again when asked', async ({ world }) => {
  const owner = await person(world, 'gallery-judged-', 'en');
  const page = owner.page;
  expect(await owner.runner.prepareOffer('echo', { 'index.html': '<!doctype html><p>echo</p>', 'widget.json': JSON.stringify({ version: 1, title: 'Echo', size: { w: 4, h: 2 } }), 'example.json': '{}' })).toBe(200);
  await page.goto('/');
  let limited = true;
  await page.route('**/api/library/prepared/echo?*', (route) =>
    limited ? route.fulfill({ status: 429, json: { error: { code: 'rate_limited', message: 'at most 20 judgments a minute' } } }) : route.fallback(),
  );
  await page.locator(pinned('echo')).getByRole('button', { name: 'More for Echo' }).click();
  await page.getByRole('menuitem', { name: 'Share' }).click();
  await moreWays(page.getByRole('dialog', { name: 'Share “Echo”' }));
  const dialog = page.getByRole('dialog', { name: 'Share “Echo”' }).getByTestId('share-copies');
  await expect(dialog.getByRole('alert')).toContainText('Your copies were checked many times in the last minute. Wait a moment, then try again.');
  limited = false;
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.locator('details.code-file summary code')).toHaveText(['index.html', 'widget.json', 'example.json']);
});

test('every field of an entry is shown as text, never as a link or markup, and a file view shows what would hide text or turn it around', async ({ world }) => {
  const owner = await person(world, 'gallery-text-owner-', 'en', { name: 'Ottilie Owner' });
  const script = "#!/usr/bin/env node\n// harmless\u202E ;)\nconsole.log('x\u200By');\n";
  const id = await offered(owner, 'marked', {
    'index.html': TALLY_PAGE,
    'widget.json': JSON.stringify({ version: 1, title: '<b>Bold</b> https://example.com/x', description: '<i>it</i> see www.example.org', size: { w: 3, h: 2 }, refresh: { command: './refresh.mjs', every: '1h' } }),
    'example.json': '{ "count": 1 }',
    'refresh.mjs': script,
  });
  const viewer = await person(world, 'gallery-text-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  const entry = card(page, id);
  await expect(entry.locator('.gallery-card-title')).toHaveText('<b>Bold</b> https://example.com/x');
  await expect(entry.locator('.gallery-card-desc')).toHaveText('<i>it</i> see www.example.org');
  await expect(entry.locator('a, b, i')).toHaveCount(0);
  await entry.getByRole('button', { name: 'Add to my board' }).click();
  const dialog = page.locator('dialog.script-dialog');
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText('Before you take “<b>Bold</b> https://example.com/x”');
  await expect(dialog.locator('a, b')).toHaveCount(0);
  await expect(dialog.locator('pre .code-invisible')).toHaveText(['U+202E', 'U+200B']);
  await expect(dialog.locator('pre')).toHaveText("#!/usr/bin/env node\n// harmlessU+202E ;)\nconsole.log('xU+200By');\n");
  await expect(dialog.getByTestId('script-notes')).toContainText('Like every script of your tiles, it can also read and change your database and your files, and read the code of your tiles.');
  await expect(dialog.getByTestId('script-notes')).toContainText('While it runs, it can put addresses together and contact them.');
});

test('nothing is taken or offered from the address of the page, and the gallery cannot be framed by another site', async ({ world }) => {
  const viewer = await person(world, 'gallery-address-', 'en');
  const page = viewer.page;
  const sent = watchRequests(page);
  await page.goto('/gallery?take=st_weather&version=1&script=seen&offer=echo&shown=0000');
  await expect(card(page, 'st_weather')).toBeVisible();
  await page.waitForTimeout(1500);
  expect(sent.filter((r) => r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/library')).map((r) => `${r.method()} ${new URL(r.url()).pathname}`)).toEqual([]);
  expect(viewer.runner.received.filter((t) => t.type === 'library-take')).toEqual([]);
  // The shell's pages, this one too, forbid every frame around them.
  const res = await page.request.get('/gallery');
  expect(res.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
});

// --- offer cards and the script step ----------------------------------------

test('an offer card whose entry is withdrawn stops its preview and says so; after a take from one card, the others send nothing more', async ({ world }) => {
  const owner = await person(world, 'gallery-follow-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const viewer = await person(world, 'gallery-follow-', 'en', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      if (/^A counter/.test(run.prompt ?? '')) {
        expect((await r.offerCards(run, [{ entry: 'st_todo', sentence: 'A plain list.' }, { entry: 'st_habits', sentence: 'Habits.' }, { entry: tally, sentence: 'Counts.' }])).status).toBe(200);
      }
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);
    },
  });
  const page = viewer.page;
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A counter, please');
  await input.press('Enter');
  const offers = page.locator('.chat-offers').first();
  const tallyCard = offers.locator(`.chat-offer[data-entry="${tally}"]`);
  await expect(tallyCard.frameLocator('iframe').locator('#v')).toHaveText('count 7');

  // Withdrawn by its owner: the `library` event, and the card stops its preview and says so.
  expect((await api(owner.page, owner.origin, 'DELETE', `/api/library/${tally}`)).status).toBe(200);
  await expect(tallyCard.locator('.chat-offer-gone')).toHaveText('This is no longer in the gallery.');
  await expect(tallyCard.locator('iframe')).toHaveCount(0);
  await expect(tallyCard.getByRole('button')).toHaveCount(0);

  // Taken from one card: the other cards of the answer, and "Build something new anyway", send nothing more.
  const todo = offers.locator('.chat-offer[data-entry="st_todo"]');
  const habits = offers.locator('.chat-offer[data-entry="st_habits"]');
  await todo.getByRole('button', { name: 'Take it as it is' }).click();
  await viewer.runner.waitForTrigger('library-take', (t) => t.entry === 'st_todo');
  await expect(todo.getByRole('status')).toHaveText('It is on your board now.');
  await expect(habits.getByRole('button', { name: 'Take it as it is' })).toBeDisabled();
  await expect(habits.getByRole('button', { name: 'Start from this' })).toBeDisabled();
  await expect(offers.getByRole('button', { name: 'Build something new anyway' })).toBeDisabled();
  expect(viewer.runner.received.filter((t) => t.type === 'library-take')).toHaveLength(1);
});

test('a take that did not happen leaves the other cards of the answer as they were', async ({ world }) => {
  const owner = await person(world, 'gallery-open-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', TALLY_FILES);
  const viewer = await person(world, 'gallery-open-', 'en', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      if (/^A counter/.test(run.prompt ?? '')) expect((await r.offerCards(run, [{ entry: tally, sentence: 'Counts.' }, { entry: 'st_todo', sentence: 'A plain list.' }])).status).toBe(200);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);
    },
  });
  const page = viewer.page;
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A counter, please');
  await input.press('Enter');
  const offers = page.locator('.chat-offers').first();
  // The script step of another person's entry, cancelled: nothing was taken, and nothing is locked.
  await offers.locator(`.chat-offer[data-entry="${tally}"]`).getByRole('button', { name: 'Start from this' }).click();
  await page.locator('dialog.script-dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(offers.locator('.chat-offer[data-entry="st_todo"]').getByRole('button', { name: 'Take it as it is' })).toBeEnabled();
  await expect(offers.getByRole('button', { name: 'Build something new anyway' })).toBeEnabled();
});

test('when the list of the taker\'s secrets is not available, the script step says of every secret it declares that the script will get it if it is set', async ({ world }) => {
  const owner = await person(world, 'gallery-unknown-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', { ...TALLY_FILES, 'widget.json': JSON.stringify({ ...JSON.parse(TALLY_FILES['widget.json']), refresh: { command: './refresh.mjs', every: '1h', secrets: ['TALLY_TOKEN', 'TALLY_USER'] } }) });
  // A workspace that does not run with separate users: the hub has no list of its secrets.
  const user = await world.user('gallery-unknown-', { secretsProtected: false });
  await user.runner.connect();
  await user.runner.reportSecrets(false);
  const origin = user.runner.hubUrl;
  expect((await api(user.page, origin, 'PUT', '/api/me', { language: 'en' })).status).toBe(200);
  expect((await api(user.page, origin, 'GET', '/api/secrets')).body.available).toBe(false);
  await user.page.goto('/gallery');
  await card(user.page, tally).getByRole('button', { name: 'Add to my board' }).click();
  await expect(user.page.locator('dialog.script-dialog').getByTestId('script-secrets')).toHaveText('It will get your TALLY_TOKEN and TALLY_USER if you have set them.');
  for (const lang of ['de'] as const) {
    expect((await api(user.page, origin, 'PUT', '/api/me', { language: lang })).status).toBe(200);
    await user.page.goto('/gallery');
    await card(user.page, tally).getByRole('button', { name: say(lang, 'Add to my board') }).click();
    await expect(user.page.locator('dialog.script-dialog').getByTestId('script-secrets')).toHaveText(
      say(lang, 'It will get your {names} if you have set them.', { names: `TALLY_TOKEN ${lang === 'de' ? 'und' : 'and'} TALLY_USER` }),
    );
  }
});
