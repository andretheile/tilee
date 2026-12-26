// The order of things in a conversation by voice (shell/src/chat/voice/talk.ts), without a microphone or a voice.

import { beforeEach, describe, expect, it } from 'vitest';
import type { Heard } from '../src/chat/voice/phrases.ts';
import { Talk, type TalkState } from '../src/chat/voice/talk.ts';

const PACE = { sends: 1500, rests: 12_000, restsWhileReading: 45_000 };
const settled = () => new Promise((resolve) => setTimeout(resolve));
const phrase = new Int16Array(1);

/** A device and a chat that a test plays. */
function world({ aloud = true } = {}) {
  const said: string[] = [];
  const states: TalkState[] = [];
  const troubles: unknown[] = [];
  const w = {
    states,
    troubles,
    /** What is written in the message. */
    message: '',
    sent: [] as string[],
    read: [] as string[],
    /** The device has no voice for the answers. */
    mute: false,
    elsewhere: false,
    /** What the server makes of the next phrases, and what stands in its way. */
    said,
    /** Holds back the words. */
    slow: null as Promise<void> | null,
    away: null as unknown,
    noMicrophone: null as unknown,
    refuses: null as unknown,
    open: null as { heard: Heard; lost: () => void } | null,
    finish: () => {},
    /** Somebody says this, and is quiet for so long. */
    async says(words: string, quiet = 1600) {
      said.push(words);
      w.open!.heard.phrase(phrase);
      await settled();
      await w.isQuiet(quiet);
    },
    async isQuiet(ms: number) {
      w.open?.heard.quiet(ms);
      await settled();
    },
    talk: null as unknown as Talk,
  };
  w.talk = new Talk(
    {
      async open(heard, lost) {
        await settled();
        if (w.noMicrophone) throw w.noMicrophone;
        w.open = { heard, lost };
        return { close: () => void (w.open = null) };
      },
      async words() {
        await w.slow;
        if (w.away) throw w.away;
        return said.shift() ?? '';
      },
      read(answer) {
        if (w.mute) return null;
        w.read.push(answer);
        const done = new Promise<void>((resolve) => (w.finish = resolve));
        return { done, stop: () => w.finish() };
      },
      isElsewhere: () => w.elsewhere,
    },
    {
      write: (words) => void (w.message = `${w.message} ${words}`.trim()),
      async send() {
        if (w.refuses) throw w.refuses;
        w.sent.push(w.message);
        w.message = '';
        return `run${w.sent.length}`;
      },
    },
    PACE,
    { changed: ({ state }) => void (states.at(-1) !== state && states.push(state)), trouble: (error) => troubles.push(error), level: () => {} },
    aloud,
  );
  return w;
}

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});
const starts = async () => {
  w.talk.press();
  await settled();
  await settled();
  expect(w.talk.now.state).toBe('listening');
};

describe('a conversation by voice', () => {
  it('goes from one to the other: spoken, sent by a pause, read aloud, and listening again', async () => {
    await starts();
    await w.says('What is on', 700);
    expect([w.message, w.sent]).toEqual(['What is on', []]);
    await w.says('my list today?');
    expect(w.sent).toEqual(['What is on my list today?']);
    expect([w.talk.now, w.open]).toEqual([{ state: 'waiting', run: 'run1', sendsItself: true }, null]);
    w.talk.answered('Milk.');
    expect([w.talk.now.state, w.read, w.open]).toEqual(['reading', ['Milk.'], null]);
    w.finish();
    await settled();
    await settled();
    expect(w.talk.now.state).toBe('listening');
    await w.says('Thanks.');
    expect(w.sent).toHaveLength(2);
    expect(w.states).toEqual(['opening', 'listening', 'sending', 'waiting', 'reading', 'opening', 'listening', 'sending', 'waiting']);
  });

  it('waits for the words of what was said last before it sends', async () => {
    let come = () => {};
    w.slow = new Promise((resolve) => (come = resolve));
    await starts();
    await w.says('Hello', 5000);
    expect([w.sent, w.talk.now.state]).toEqual([[], 'listening']);
    come();
    await settled();
    await w.isQuiet(5020);
    expect(w.sent).toEqual(['Hello']);
  });

  it('is ended by the button, and keeps what was said in the message', async () => {
    let come = () => {};
    w.slow = new Promise((resolve) => (come = resolve));
    await starts();
    await w.says('Buy bread', 0);
    w.talk.press();
    expect([w.talk.now.state, w.open]).toEqual(['writing', null]);
    come();
    await settled();
    expect([w.talk.now.state, w.message, w.sent]).toEqual(['off', 'Buy bread', []]);
  });

  it('leaves a message to whoever writes on it by hand, until they send it', async () => {
    await starts();
    await w.says('Buy bread', 0);
    w.talk.byHand(true);
    await w.isQuiet(5000);
    expect([w.sent, w.talk.now.state]).toEqual([[], 'listening']);
    w.said.push('and milk');
    w.open!.heard.phrase(phrase);
    w.talk.send();
    await settled();
    expect(w.sent).toEqual(['Buy bread and milk']);
    expect(w.talk.now.sendsItself).toBe(true);
  });

  it('stops reading when somebody wants to speak, and does not read what comes while they do', async () => {
    await starts();
    await w.says('Hello');
    w.talk.answered('A long answer.');
    w.talk.press();
    await settled();
    await settled();
    expect([w.talk.now.state, w.read.length]).toEqual(['listening', 1]);
    await w.says('Something else');
    w.talk.press();
    await settled();
    await settled();
    w.talk.answered('Late.');
    expect([w.talk.now.state, w.read.length]).toEqual(['listening', 1]);
  });

  it('reads to whoever is elsewhere, and opens no microphone by itself there', async () => {
    await starts();
    await w.says('Hello');
    w.elsewhere = true;
    w.talk.answered('Hi.');
    expect([w.talk.now.state, w.read]).toEqual(['reading', ['Hi.']]);
    w.finish();
    await settled();
    await settled();
    expect([w.talk.now.state, w.open]).toEqual(['paused', null]);
    w.talk.press();
    await settled();
    await settled();
    expect(w.talk.now.state).toBe('listening');
  });

  it('rests when nobody speaks, when the page is hidden and when the microphone goes away', async () => {
    await starts();
    await w.isQuiet(11_000);
    expect(w.talk.now.state).toBe('listening');
    await w.says('', 0);
    await w.isQuiet(12_000);
    expect([w.talk.now.state, w.open, w.sent]).toEqual(['paused', null, []]);
    await starts();
    w.talk.elsewhere();
    expect([w.talk.now.state, w.open]).toEqual(['paused', null]);
    await starts();
    w.open!.lost();
    expect(w.talk.now.state).toBe('paused');
    w.talk.end();
    expect(w.talk.now.state).toBe('off');
  });

  it('gives whoever reads the answers themselves the time for it', async () => {
    w = world({ aloud: false });
    await starts();
    await w.says('Hello');
    w.talk.answered('Hi.');
    await settled();
    await settled();
    expect([w.read, w.talk.now.state]).toEqual([[], 'listening']);
    await w.isQuiet(40_000);
    expect(w.talk.now.state).toBe('listening');
    await w.isQuiet(45_000);
    expect(w.talk.now.state).toBe('paused');
    // Nor has a device a voice for every language.
    w.talk.reads(true);
    w.mute = true;
    await starts();
    await w.says('Hello');
    w.talk.answered('Bonjour.');
    await settled();
    await settled();
    await w.isQuiet(40_000);
    expect(w.talk.now.state).toBe('listening');
    w.talk.end();
    w.mute = false;
    await starts();
    await w.says('Hello');
    w.talk.answered('Hi.');
    w.talk.reads(false);
    await settled();
    await settled();
    expect(w.talk.now.state).toBe('listening');
  });

  it('says what stood in the way: no microphone ends it, no words and no way to send only pause it', async () => {
    w.noMicrophone = 'blocked';
    w.talk.press();
    await settled();
    await settled();
    expect([w.talk.now.state, w.troubles]).toEqual(['off', ['blocked']]);
    w.noMicrophone = null;
    await starts();
    await w.says('Buy', 0);
    w.away = 'away';
    await w.says('bread', 0);
    expect([w.talk.now.state, w.open, w.message, w.troubles]).toEqual(['paused', null, 'Buy', ['blocked', 'away']]);
    w.away = null;
    w.refuses = 'offline';
    await starts();
    await w.isQuiet(1600);
    // The message is still there, and the chat says why itself.
    expect([w.talk.now.state, w.message, w.troubles.length]).toEqual(['paused', 'Buy', 2]);
  });

  it('is gone with its chat, also when the browser still asks for the microphone', async () => {
    w.talk.press();
    w.talk.drop();
    await settled();
    await settled();
    expect([w.open, w.talk.now.state]).toEqual([null, 'off']);
  });
});
