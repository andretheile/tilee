// A conversation with a builder that offers the library first: a small stand-in of the hub object
// (no network) plays the runs, and the harness answers the offer as the page's "Build something
// new anyway" does, once.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BUILD_NEW_LINE, converse } from '../lib/run.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const task = { id: 'countdown-build', job: 'builder', limitSeconds: 60, message: 'Make me a countdown to 22 March 2027.' };

/**
 * The hub as `converse` uses it: every message starts a run that ends at once with the next of
 * `answers` ({ text, offers }), told over the event stream as the hub tells it.
 */
function fakeHub(answers, { status = () => 'done' } = {}) {
  const sent = [];
  const hub = {
    listeners: new Set(),
    sent,
    async call(method, url, body) {
      if (url === '/api/chat/new') return { status: 200, body: { ok: true } };
      assert.equal(`${method} ${url}`, 'POST /api/chat/messages');
      sent.push(body.text);
      const id = `run${sent.length}`;
      const { text, offers } = answers[sent.length - 1];
      const tell = (data) => hub.listeners.forEach((listener) => listener('chat', { conversation: body.conversation, ...data }));
      tell({ run: id, event: { type: 'activity', label: 'Editing widgets/countdown/index.html' } });
      tell({ run: id, event: { type: 'activity', label: 'Looking at the tile countdown', labelSaid: { code: 'activity.looking', values: { tile: 'countdown' } } } });
      tell({ run: id, event: { type: 'text', text } });
      tell({ run: { id, status: status(sent.length), agent: 'codex' } });
      tell({ message: { role: 'agent', run: id, text, ...(offers ? { offers } : {}) } });
      return { status: 200, body: { run: { id, status: 'running' } }, date: null };
    },
    async get(url) {
      throw new Error(`not expected: GET ${url}`);
    },
  };
  return hub;
}

const OFFER = { text: 'I found a ready-made "Countdown" tile in the library. Take it as-is, start from it, or choose "Build something new anyway".', offers: [{ entry: 'st_countdown', sentence: 'Counts down to one date.' }] };

describe('a builder that offers the library first', () => {
  it('is sent what "Build something new anyway" sends, once, and judged on the second run', async () => {
    const hub = fakeHub([OFFER, { text: 'Built the countdown and placed it.' }]);
    const talk = await converse(hub, task, () => {});
    assert.deepEqual(hub.sent, [task.message, `${BUILD_NEW_LINE}\n\n${task.message}`]);
    assert.equal(talk.answer, 'Built the countdown and placed it.');
    assert.deepEqual(talk.offered, ['st_countdown']);
    assert.match(talk.firstAnswer, /^I found a ready-made "Countdown" tile/);
    assert.equal(talk.offeredAgain, undefined);
    assert.equal(talk.run.status, 'done');
    assert.equal(talk.run.activity, 4, 'the activity lines of both runs');
    assert.equal(talk.run.looks, 2, 'it looked at its tile in both');
    assert.equal(hub.listeners.size, 0);
  });

  it('that offers again is not sent anything more, and the result says so', async () => {
    const hub = fakeHub([OFFER, OFFER, { text: 'never' }]);
    const talk = await converse(hub, task, () => {});
    assert.equal(hub.sent.length, 2);
    assert.deepEqual(talk.offeredAgain, ['st_countdown']);
  });

  it('a builder that builds at once, and an assistant, are sent the message only', async () => {
    const built = await converse(fakeHub([{ text: 'Built it.' }, { text: 'never' }]), task, () => {});
    assert.equal(built.offered, undefined);
    assert.equal(built.answer, 'Built it.');
    const hub = fakeHub([OFFER, { text: 'never' }]);
    await converse(hub, { ...task, job: 'assistant' }, () => {});
    assert.equal(hub.sent.length, 1);
  });

  it('the line is the product\'s (LIBRARY_BUILD_NEW_LINE in shell/src/gallery/rules.ts)', () => {
    const source = fs.readFileSync(path.join(ROOT, 'shell', 'src', 'gallery', 'rules.ts'), 'utf8');
    const found = source.match(/export const LIBRARY_BUILD_NEW_LINE = '((?:[^'\\]|\\.)*)';/);
    assert.ok(found, 'LIBRARY_BUILD_NEW_LINE in shell/src/gallery/rules.ts');
    assert.equal(found[1].replace(/\\(.)/g, '$1'), BUILD_NEW_LINE);
  });
});

describe('a task of several messages', () => {
  const twice = { id: 'change-of-mind', job: 'assistant', limitSeconds: 60, messages: ['Put milk on the shopping list.', 'Make that oat milk instead.'] };

  it('sends them one after another in one conversation and is judged on the last answer, with the first words of the first', async () => {
    const hub = fakeHub([{ text: 'Milk is on the list.' }, { text: 'Oat milk instead of milk.' }]);
    const talk = await converse(hub, twice, () => {});
    assert.deepEqual(hub.sent, twice.messages);
    assert.equal(talk.answer, 'Oat milk instead of milk.');
    assert.deepEqual(talk.messages.map((m) => [m.status, m.answer]), [['done', 'Milk is on the list.'], ['done', 'Oat milk instead of milk.']]);
    assert.equal(talk.run.activity, 4, 'the activity lines of both runs');
    assert.equal(typeof talk.firstEventMs, 'number');
    assert.equal(typeof talk.firstWordsMs, 'number');
    assert.ok(talk.firstWordsMs >= talk.firstEventMs);
  });

  it('sends nothing more after a run that did not end as done', async () => {
    const hub = fakeHub([{ text: '' }, { text: 'never' }], { status: () => 'failed' });
    const talk = await converse(hub, twice, () => {});
    assert.equal(hub.sent.length, 1);
    assert.equal(talk.run.status, 'failed');
    assert.equal(talk.firstWordsMs, null, 'no answer, no first words');
  });
});
