// A copy of a tile for others, the whole way in the builder's chat, with the suite's stand-in
// agent: the person asks in words; the run that made the copy has its next step under the answer
// (the copy folded, the consent, the button), and the press offers it; a later run that changes the
// tile has the quiet hint under its answer, whose "Make a new copy" sends the dialog's message; the
// new copy's answer has the one step of a new version. At each point the tile's Share dialog shows
// the same state. With SHOTS_DIR set, the pictures of each point.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { moreWays } from '../support/menu.ts';
import type { AgentState, Trigger } from '../support/fake-runner.ts';
import { expect, pinned, test } from '../support/server.ts';
import { api } from '../support/page.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string, target?: Locator) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

const MANIFEST = JSON.stringify({ version: 1, title: 'Echo', description: 'Shows what it is given', size: { w: 4, h: 2 } });
const PAGE = '<!doctype html><html><body>\n<p id="v">echo</p>\n<script>board.onData(function (d) { document.getElementById("v").textContent = JSON.stringify(d); });</script>\n</body></html>\n';
const COPY = { 'index.html': PAGE, 'widget.json': MANIFEST, 'example.json': '{ "hello": "made up" }' };

test('a copy for others from the builder’s chat: asked in words, offered under the answer, the hint after a change, and the new version in one step', async ({ world }) => {
  const user = await world.user('chat-copies-', { name: 'Ottilie Owner', viewport: { width: 1440, height: 1000 } });
  const { runner, page } = user;
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  const origin = runner.hubUrl;
  expect((await api(page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  await page.goto('/');

  const chat = page.getByRole('complementary', { name: 'Chat' });
  await page.getByRole('button', { name: 'Chat' }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  const ask = async (text: string): Promise<Trigger & { run: string }> => {
    const asked = runner.waitForTrigger('agent-run', (t) => (t.prompt ?? '').includes(text));
    await input.fill(text);
    await input.press('Enter');
    return (await asked) as Trigger & { run: string };
  };
  const answer = (text: string) => chat.locator('.chat-msg[data-role="agent"]', { hasText: text });
  const card = chat.locator('.chat-copy[data-widget="echo"]');
  const stage = (place: Locator, name: 'copy' | 'server' | 'everyone') => place.locator(`.copy-stage[data-stage="${name}"]`);
  // The tile's Share dialog, opened and closed again around `look`.
  const inDialog = async (look: (dialog: Locator) => Promise<void>) => {
    await page.locator(pinned('echo')).getByRole('button', { name: 'More for Echo' }).click();
    await page.getByRole('menuitem', { name: 'Share' }).click();
    const dialog = page.getByRole('dialog', { name: 'Share “Echo”' });
    await expect(dialog).toBeVisible();
    await moreWays(dialog);
    await look(dialog.getByTestId('share-copies'));
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toHaveCount(0);
  };

  // Asked in words; the builder makes the copy and says what it holds. Nothing sends the person to the dialog.
  let run = await ask('Put my Echo tile into the gallery, please');
  expect(await runner.prepareOffer('echo', COPY)).toBe(200);
  await runner.runEvents(run.run, [{ type: 'end', ok: true, text: 'The copy of Echo is ready: its page and made-up example data.', error: null, commit: null, offers: ['echo'] }]);
  await expect(answer('The copy of Echo is ready')).toBeVisible();
  await expect(card).toBeVisible();
  await expect(card.locator('.chat-copy-title')).toHaveText('Copy of “Echo” for others');
  await expect(stage(card, 'copy')).toHaveAttribute('data-state', 'done');
  await expect(stage(card, 'server')).toHaveAttribute('data-state', 'open');
  // The copy live with its example, folded at first; its files folded.
  const live = card.getByTestId('copy-live');
  await expect(live).not.toHaveAttribute('open', '');
  await expect(card.locator('.offer-preview iframe')).toHaveCount(0);
  await live.locator('summary').click();
  await expect(card.frameLocator('.offer-preview iframe').locator('#v')).toHaveText('{"hello":"made up"}');
  await expect(card.getByTestId('copy-files')).not.toHaveAttribute('open', '');
  const consent = card.getByTestId('server-consent').getByRole('checkbox');
  const offerHere = card.getByRole('button', { name: 'Offer it here' });
  await expect(offerHere).toBeDisabled();
  await shot(page, 'chat-copy-before-consent', chat);
  // The dialog: the same stage.
  await inDialog(async (copies) => {
    await expect(stage(copies, 'copy')).toHaveAttribute('data-state', 'done');
    await expect(stage(copies, 'server')).toHaveAttribute('data-state', 'open');
  });

  // The consent and the press are the person's: offered here.
  await consent.check();
  await offerHere.click();
  await expect(stage(card, 'server')).toHaveAttribute('data-state', 'done');
  await expect(stage(card, 'server')).toContainText('Version 1. People here can take it.');
  const listed = await api(page, origin, 'GET', '/api/library?lang=en');
  expect((listed.body.entries as { widget: string; mine: boolean; version: number }[]).find((e) => e.widget === 'echo')).toMatchObject({ mine: true, version: 1 });
  await shot(page, 'chat-copy-after-offer', chat);
  await inDialog(async (copies) => {
    await expect(stage(copies, 'server')).toHaveAttribute('data-state', 'done');
    await expect(stage(copies, 'server')).toContainText('Version 1. People here can take it.');
  });

  // A later run changes the tile: the quiet hint under that answer, from the hub; no hint under the copy's answer.
  run = await ask('Make Echo show the time too');
  await runner.commit('Make Echo show the time too', { ...runner.draft, 'widgets/echo/index.html': PAGE.replace('echo</p>', 'echo <time></time></p>') });
  await runner.runEvents(run.run, [{ type: 'end', ok: true, text: 'Echo shows the time now.', error: null, commit: runner.head?.sha ?? null, widgets: ['echo'] }]);
  const hint = chat.getByTestId('changed-hint');
  await expect(hint).toHaveCount(1);
  await expect(hint).toContainText('“Echo” is in the gallery as version 1 and has changed since.');
  await expect(chat.locator('.chat-next').last()).toHaveAttribute('data-run', run.run);
  await shot(page, 'chat-hint', chat);
  await inDialog(async (copies) => {
    await expect(copies.getByTestId('copy-outdated')).toContainText('Your tile changed since you offered version 1.');
  });

  // "Make a new copy" sends the dialog's message; the builder makes it, and its answer has the one step.
  const making = runner.waitForTrigger('agent-run', (t) => (t.prompt ?? '').includes('Prepare my tile widgets/echo/ for the gallery.'));
  await hint.getByRole('button', { name: 'Make a new copy' }).click();
  run = (await making) as Trigger & { run: string };
  await expect(chat.locator('.chat-msg[data-role="user"]').last()).toContainText('Prepare my tile widgets/echo/ for the gallery.');
  await expect(hint).toContainText('The builder is making the copy.');
  expect(await runner.prepareOffer('echo', { ...COPY, 'index.html': COPY['index.html'].replace('echo</p>', 'echo <time></time></p>') })).toBe(200);
  await runner.runEvents(run.run, [{ type: 'end', ok: true, text: 'The new copy of Echo shows the time; since version 1 only its page changed.', error: null, commit: null, offers: ['echo'], widgets: [] }]);
  // The hint goes: the copy is newer than the change. The older answer says that a later one has the copy.
  await expect(hint).toHaveCount(0);
  const cards = chat.locator('.chat-copy[data-widget="echo"]');
  await expect(cards).toHaveCount(1);
  await expect(chat.locator('.chat-copy-later')).toHaveText(['A later answer has the newer copy of “Echo”.']);
  const update = cards.getByTestId('copy-update');
  await expect(stage(update, 'copy')).toContainText('A new copy, version 2');
  await expect(update.getByTestId('copy-changes').locator('li')).toHaveText(['Its page changes.', 'Its scripts, the secrets it asks for and the addresses it contacts stay as they are.']);
  // No "Not now" in the chat: the answer stays where it is.
  await expect(update.getByRole('button', { name: 'Not now' })).toHaveCount(0);
  const offerNext = update.getByRole('button', { name: 'Offer version 2' });
  await expect(offerNext).toBeDisabled();
  await shot(page, 'chat-new-version', chat);
  await inDialog(async (copies) => {
    await expect(copies.getByTestId('copy-update')).toBeVisible();
    await expect(copies.getByRole('button', { name: 'Offer version 2' })).toBeDisabled();
  });
  await update.getByTestId('server-consent').getByRole('checkbox').check();
  await offerNext.click();
  await expect(stage(cards, 'server')).toContainText('Version 2. People here can take it.');

  // After a reload the answers show the state of now: offered, with no button left to press.
  await page.reload();
  await page.getByRole('button', { name: 'Chat' }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  await expect(stage(chat.locator('.chat-copy[data-widget="echo"]'), 'server')).toContainText('Version 2. People here can take it.');
  await expect(chat.getByRole('button', { name: /Offer/ })).toHaveCount(0);
  await expect(chat.getByTestId('changed-hint')).toHaveCount(0);
  await inDialog(async (copies) => {
    await expect(stage(copies, 'server')).toContainText('Version 2. People here can take it.');
  });

  // At a phone's width the card stays within the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await chat.locator('.chat-copy').boundingBox();
  expect(box && box.x + box.width).toBeLessThanOrEqual(390);
  await shot(page, 'chat-copy-phone', chat);
});
