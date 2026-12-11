// Tile ideas shared through galleries, in a browser: the gallery shows the
// ideas of the build's copy of the product's gallery beside the starters, each marked with the
// gallery it comes from; one is taken onto a board after the step that says someone outside this
// server wrote its page; an administrator hides it, and it is gone; and "Share with everyone" on
// one's own entry makes the idea's folder after its own consent, shows every file, offers it as one
// download, and says where it goes. The real hub (no gallery reachable: it reads its build's copy),
// the fake runner of e2e/support, and a browser.

import type { Page } from '@playwright/test';
import { GALLERY_CONSENT_TEXT, GALLERY_CONSENT_VERSION } from '../../hub/src/shared/types.ts';
import { de } from '../../shell/src/i18n/de.ts';
import type { AgentState, FakeRunner } from '../support/fake-runner.ts';
import { expect, pinned, test, type UserOptions, type World } from '../support/server.ts';

const catalog: Record<string, string> = de;
/** A sentence of the page in German, with its values, as the page shows it. */
const inGerman = (key: string, values: Record<string, string> = {}): string => (catalog[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '');

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

async function api(page: Page, origin: string, method: string, path: string, data?: unknown): Promise<{ status: number; body: any }> {
  const res = await page.request.fetch(`${origin}${path}`, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
  const text = await res.text();
  return { status: res.status(), body: text ? JSON.parse(text) : null };
}

interface Person {
  handle: string;
  runner: FakeRunner;
  page: Page;
  origin: string;
}

async function person(world: World, prefix: string, lang: 'en' | 'de', options: UserOptions = {}): Promise<Person> {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  await user.runner.reportSecrets(true);
  const origin = user.runner.hubUrl;
  expect((await api(user.page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  expect((await api(user.page, origin, 'PUT', '/api/me', { language: lang })).status).toBe(200);
  return { ...user, origin };
}

const card = (page: Page, id: string) => page.locator(`article.gallery-card[data-entry="${id}"]`);
const PACKING = 'gi_product_packing-list';

test('the gallery shows an idea of the product’s gallery marked with its source; it is taken onto a board after the step; an administrator hides it', async ({ world, server }) => {
  const viewer = await person(world, 'ideas-take-', 'en');
  const page = viewer.page;
  await page.goto('/gallery');
  // Its own part, after the starters, and a filter of its own.
  const part = page.locator('section[aria-labelledby="gallery-shared"]');
  await expect(part.locator('h2')).toHaveText('From galleries');
  const packing = card(page, PACKING);
  await expect(packing).toBeVisible({ timeout: 15_000 });
  await expect(packing).toHaveAttribute('data-gallery', 'product');
  await expect(packing.locator('.gallery-card-title')).toHaveText('Packing list');
  await expect(packing.locator('.gallery-by')).toHaveText('From the Tilee gallery');
  await expect(packing.locator('.gallery-credit')).toHaveCount(0);
  await page.getByRole('radiogroup', { name: 'Show' }).getByText('From galleries', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'From galleries' })).toBeChecked();
  await expect(page.locator('section.gallery-section h2')).toHaveText(['From galleries']);
  await expect(page.locator('article.gallery-card[data-starter]')).toHaveCount(0);
  // Its preview is the tile with its example, in the sandbox as every preview is.
  await expect(packing.frameLocator('iframe').getByText('Passport')).toBeVisible();

  // Taken onto the board: first the step, which says who wrote its page.
  await packing.getByRole('button', { name: 'Add to my board' }).click();
  const dialog = page.locator('dialog.take-dialog');
  await expect(dialog.getByRole('heading', { name: 'Before you take “Packing list”' })).toBeVisible();
  await expect(dialog.getByTestId('take-sentence')).toHaveText('Someone outside this server wrote this tile’s page, and a tile’s page can pass on what you put into it.');
  await expect(dialog.getByTestId('script-sentence')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add to my board' }).click();
  const trigger = await viewer.runner.waitForTrigger('library-take');
  expect(trigger).toMatchObject({ entry: PACKING, name: 'packing-list', place: true });
  expect(JSON.parse(trigger.files!.find((f) => f.path === 'widget.json')!.content).from).toEqual({ entry: PACKING, version: 1, by: 'Tilee' });
  await expect(packing.locator('.gallery-added')).toHaveText('Added.Open my board');
  await expect.poll(() => viewer.runner.head?.message).toBe('Add widgets/packing-list/ from the library');
  await packing.getByRole('link', { name: 'Open my board' }).click();
  await expect(page.locator(pinned('packing-list'))).toBeVisible();

  // An administrator hides it: it is gone from the gallery, and cannot be taken.
  server.admin('library', 'remove', PACKING);
  try {
    await page.goto('/gallery');
    await expect(card(page, 'gi_product_reading-list')).toBeVisible({ timeout: 15_000 });
    await expect(card(page, PACKING)).toHaveCount(0);
    expect((await api(page, viewer.origin, 'POST', `/api/library/${PACKING}/take`, { version: 1 })).status).toBe(404);
    expect(server.admin('library', 'list')).toContain(`${PACKING}  v1  "Packing list" (gallery product, build), taken 1  [HIDDEN]`);
  } finally {
    server.admin('library', 'restore', PACKING);
  }
});

test('in German the card says its gallery and its texts in German', async ({ world }) => {
  const viewer = await person(world, 'ideas-de-', 'de');
  const page = viewer.page;
  await page.goto('/gallery');
  const reading = card(page, 'gi_product_reading-list');
  await expect(reading).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('section[aria-labelledby="gallery-shared"] h2')).toHaveText(inGerman('From galleries'));
  await expect(reading.locator('.gallery-card-title')).toHaveText('Was ich gerade lese');
  await expect(reading.locator('.gallery-by')).toHaveText(inGerman('From the {app} gallery', { app: 'Tilee' }));
});

test('Share with everyone, from one’s own entry: its own consent first, then every file of the folder, one download, and where it goes; nothing is sent elsewhere', async ({ world }) => {
  const owner = await person(world, 'ideas-share-', 'en', { name: 'Ottilie Owner' });
  const files = {
    'index.html': '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;color:var(--board-fg);background:var(--board-surface)}</style></head><body><p id="v">empty</p><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.text ? d.text : "empty"; });</script></body></html>\n',
    'widget.json': JSON.stringify({ version: 1, title: 'Note', description: 'A note to keep', size: { w: 3, h: 2 } }),
    'example.json': '{ "text": "an example" }',
  };
  expect(await owner.runner.prepareOffer('note', files)).toBe(200);
  const shown = await api(owner.page, owner.origin, 'GET', '/api/library/prepared/note');
  const made = await api(owner.page, owner.origin, 'POST', '/api/library', { widget: 'note', consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);
  const page = owner.page;
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.goto('/gallery');
  const mine = card(page, made.body.id);
  // Only on one's own entry; never on an idea of a gallery or a starter.
  await expect(card(page, 'st_todo').getByRole('button', { name: 'Share with everyone' })).toHaveCount(0);
  await expect(card(page, PACKING).getByRole('button', { name: 'Share with everyone' })).toHaveCount(0, { timeout: 15_000 });
  await mine.getByRole('button', { name: 'Share with everyone' }).click();
  const dialog = page.locator('dialog.contribute-dialog');
  await expect(dialog.getByRole('heading', { name: 'Share “Note” with everyone' })).toBeVisible();
  await expect(dialog.getByLabel('Name of the idea')).toHaveValue('note');
  // The consent of its own, with its version; nothing can be made before it is given.
  const consent = dialog.getByRole('checkbox', { name: GALLERY_CONSENT_TEXT });
  await expect(consent).not.toBeChecked();
  await expect(dialog.getByText(`Consent text, version ${GALLERY_CONSENT_VERSION}. It is kept with the idea’s folder here.`)).toBeVisible();
  const makeButton = dialog.getByRole('button', { name: 'Make the idea’s folder' });
  await expect(makeButton).toBeDisabled();
  await dialog.getByLabel('Name of the idea').fill('keep-a-note');
  await dialog.getByLabel('Credit me as (optional)').fill('Ottilie');
  await dialog.locator('fieldset').nth(1).getByLabel('Title').fill('Notiz');
  await dialog.locator('fieldset').nth(1).getByLabel('Description').fill('Eine Notiz zum Behalten');
  await consent.check();
  await makeButton.click();

  await expect(dialog.getByText('The folder keep-a-note/ is ready. Look at every file, then download it.')).toBeVisible();
  await expect(dialog.locator('details.code-file summary code')).toHaveText(['idea.json', 'index.html', 'widget.json', 'example.json']);
  await dialog.locator('details.code-file[data-file="idea.json"] summary').click();
  await expect(dialog.locator('details.code-file[data-file="idea.json"] pre')).toContainText('"credit": "Ottilie"');
  await expect(dialog.locator('details.code-file[data-file="idea.json"] pre')).toContainText('"licence": "Apache-2.0"');
  const download = dialog.getByRole('link', { name: 'Download keep-a-note.zip' });
  await expect(download).toHaveAttribute('download', 'keep-a-note.zip');
  const [saved] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(saved.suggestedFilename()).toBe('keep-a-note.zip');
  await expect(dialog.getByText('where it adds tiles/keep-a-note/', { exact: false })).toBeVisible();
  const repository = dialog.getByTestId('repository').getByRole('link', { name: 'https://github.com/andretheile/tilee-gallery' });
  await expect(repository).toHaveAttribute('href', 'https://github.com/andretheile/tilee-gallery');
  await expect(repository).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(dialog.getByText('Once the gallery has taken it, it cannot be taken back', { exact: false })).toBeVisible();
  // Every request the page made went to this hub.
  for (const url of requests) expect(/^(?:blob:|data:|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/)/.test(url), url).toBe(true);
});
