// Speaking to the assistant and the builder, end to end: a real microphone's path through the page with a
// sound from a file, a stand-in for the speech service behind the hub, and a stand-in for the device's voice.
// What is said becomes the message, a pause sends it, the answer is read aloud and the microphone opens again;
// pressed while it listens, the words stay in the field; and what stands in the way is said in the chat.

import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { SpeechService } from '../api/support/speech-service.ts';
import type { FakeRunner, Trigger } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { openChat } from '../support/page.ts';
import { claudeReady, expect, test as base, type UserOptions, type World } from '../support/server.ts';
import { hasVoice, microphoneFrom, readAloud, writeHum } from '../support/speech.ts';

const HUM = writeHum(path.join(os.tmpdir(), `tilee-hum-${process.pid}.wav`), 1, 2.5);

const test = base.extend<object, { speech: SpeechService; server: ServerHub }>({
  speech: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const service = await SpeechService.start();
      await use(service);
      await service.close();
    },
    { scope: 'worker' },
  ],
  server: [
    async ({ speech }, use) => {
      const { hub, stop } = await startServerHub({ APP_NAME: 'Tilee', SPEECH_URL: speech.address });
      await use(hub);
      await stop();
    },
    { scope: 'worker' },
  ],
});
test.use({ launchOptions: { args: microphoneFrom(HUM) } });

test.beforeEach(({ speech }) => {
  speech.words = [];
  speech.isAway = false;
});

/** The assistant answers so, with what is for the eye alone. */
const ANSWER = '**Two things** are on it 🛒:\n\n- milk\n- bread\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nShall I add something?';

async function ready(world: World, prefix: string, { voice = 'en-US', ...options }: UserOptions & { voice?: string } = {}) {
  const user = await claudeReady(world, prefix, {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: ANSWER, error: null, commit: null }]);
    },
    ...options,
  });
  await hasVoice(user.page, voice);
  await user.page.reload();
  const panel = await openChat(user.page);
  return { ...user, panel, line: panel.getByTestId('chat-voice'), field: panel.locator('.chat-input'), microphone: panel.locator('.chat-mic') };
}

const SHOTS = process.env.SHOTS_DIR;

/** With SHOTS_DIR set, a screenshot to look at (light and dark). */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: path.join(SHOTS, `${name}-${colorScheme}.png`), animations: 'disabled' });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('spoken, sent by a pause, read aloud, and listening again; the AI is told that it was spoken to', async ({ world, speech }) => {
  const { page, runner, panel, line, field, microphone } = await ready(world, 'vot');
  speech.words = ['What is on my list today?', 'And tomorrow?'];
  await microphone.click();
  await expect(line).toContainText('Listening. A pause sends it.');
  await shot(page, 'voice-listening');
  await expect(field).toHaveValue('What is on my list today?');
  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble').first()).toHaveText('What is on my list today?');
  // The sentences, without the table and the picture.
  await expect.poll(() => readAloud(page)).toEqual(['Two things are on it:', 'milk.', 'bread.', 'Shall I add something?']);
  // Its turn is over: the same sound comes from the microphone, and is the next question.
  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble').nth(1)).toHaveText('And tomorrow?', { timeout: 15_000 });
  const prompts = runner.received.filter((t) => t.type === 'agent-run').map((t) => String(t.prompt));
  expect(prompts[0]).toMatch(/^The user said this message aloud .* Their device reads your final answer to them: .*\n\nWhat is on my list today\?$/s);
  expect(speech.heard.every((seconds) => seconds > 1.4 && seconds < 2.8)).toBe(true);
  await line.getByRole('button', { name: 'Stop talking' }).click();
  await expect(line).toHaveCount(0);
});

test('a press while it listens leaves the words in the field, and what is written by hand waits for its person', async ({ world, speech }) => {
  const { page, runner, panel, line, field, microphone } = await ready(world, 'vod');
  await panel.getByRole('tab', { name: 'Builder' }).click();
  speech.words = ['Make the colours warmer', 'and the text larger'];
  await microphone.click();
  await expect(field).toHaveValue('Make the colours warmer');
  await microphone.click();
  await expect(line).toHaveCount(0);
  await expect(microphone).toHaveAccessibleName('Speak');
  await field.pressSequentially(', please,');
  // Spoken on top of what was typed: no pause sends that.
  await microphone.click();
  await expect(field).toHaveValue('Make the colours warmer, please, and the text larger');
  await field.press('End');
  await field.press('.');
  await expect(line).toContainText(/^Listening$/);
  await page.waitForTimeout(4000);
  expect(runner.received.filter((t) => t.type === 'agent-run')).toEqual([]);
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble').first()).toHaveText('Make the colours warmer, please, and the text larger.');
  await expect.poll(() => readAloud(page)).toContain('Shall I add something?');
});

test('a press stops the voice, and whoever reads the answers has none', async ({ world, speech }) => {
  const { page, runner, line, microphone } = await ready(world, 'vor');
  await page.evaluate(() => Object.assign(window, { holdsVoice: true }));
  speech.words = ['What is on my list?'];
  await microphone.click();
  await expect(line).toContainText('Reading aloud', { timeout: 15_000 });
  await microphone.click();
  await expect(line).toContainText('Listening');
  expect(await readAloud(page)).toHaveLength(1);
  await line.getByRole('button', { name: 'Read answers aloud' }).click();
  await expect(line.getByRole('button', { name: 'Read answers aloud' })).toHaveAttribute('aria-pressed', 'false');
  speech.words = ['And tomorrow?'];
  await expect.poll(() => runner.received.filter((t) => t.type === 'agent-run').length, { timeout: 15_000 }).toBe(2);
  expect(String(runner.received.filter((t) => t.type === 'agent-run').at(-1)!.prompt)).not.toContain('reads your final answer');
  await expect(line).toContainText('Listening');
  expect(await readAloud(page)).toHaveLength(1);
});

test('what stands in the way: a server that cannot hear, a password that is typed, and a blocked microphone', async ({ world, speech }) => {
  const { page, panel, line, microphone } = await ready(world, 'voe');
  speech.isAway = true;
  await microphone.click();
  await expect(panel.getByRole('alert')).toHaveText("The server can't hear you right now. Try again in a moment, or type.", { timeout: 15_000 });
  await expect(line).toContainText('Paused');
  // What somebody says beside a password that they type is not for the chat.
  speech.isAway = false;
  await microphone.click();
  await expect(line).toContainText('Listening');
  await page.evaluate(() => {
    const password = document.body.appendChild(document.createElement('input'));
    password.type = 'password';
    password.focus();
    password.remove();
  });
  await expect(line).toContainText('Paused');
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await microphone.click();
  await expect(panel.getByRole('alert')).toHaveText('This page may not use your microphone. Allow it in the browser, then try again.');
  await expect(line).toHaveCount(0);
});

test('on a phone everything fits and is large enough for a finger', async ({ world, speech }) => {
  const { page, panel, line, field, microphone } = await ready(world, 'vop', { viewport: { width: 360, height: 740 }, touch: true });
  speech.words = ['What is on my list today?'];
  await page.evaluate(() => Object.assign(window, { holdsVoice: true }));
  await microphone.tap();
  await expect(line).toContainText('Listening');
  for (const button of [microphone, panel.getByRole('button', { name: 'Send' }), ...(await line.getByRole('button').all())]) {
    const box = (await button.boundingBox())!;
    expect(Math.min(box.width, box.height), await button.innerHTML()).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
  }
  expect((await field.boundingBox())!.width).toBeGreaterThan(140);
  // Nothing is wider than the chat, which could else stand a little to the side.
  expect(await panel.evaluate((chat) => chat.scrollWidth - chat.clientWidth)).toBe(0);
  // The phone's keyboard stays away.
  await expect(field).not.toBeFocused();
  await expect(line).toContainText('Reading aloud', { timeout: 15_000 });
  await expect(field).not.toBeFocused();
});
