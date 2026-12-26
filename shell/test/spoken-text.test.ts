// The answer that is read aloud (shell/src/chat/voice/answer.ts), as the device reads it (spoken-text.ts), and the
// voice for it (voices.ts).

import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../src/server/index.ts';
import { answerTo } from '../src/chat/voice/answer.ts';
import { spokenText } from '../src/chat/voice/spoken-text.ts';
import { languageOf, voiceFor } from '../src/chat/voice/voices.ts';

describe('spokenText', () => {
  it('reads sentences, without their marks', () => {
    expect(spokenText('# Today\n\n**Two** things are on your *list*. The [first](https://example.com/a) is `milk`!')).toEqual(['Today.', 'Two things are on your list.', 'The first is milk!']);
  });

  it('leaves out what is for the eye: tables, code, lines, pictures', () => {
    expect(spokenText('Here it is 🎉:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nlet a;\n```\n\n---\n\nDone.')).toEqual(['Here it is:', 'Done.']);
  });

  it('pauses after each item of a list, also of one inside another', () => {
    expect(spokenText('- milk\n- bread\n  - with seeds\n- Is there tea?')).toEqual(['milk.', 'bread.', 'with seeds.', 'Is there tea?']);
  });

  it('says the site of an address, and a comma for an arrow', () => {
    expect(spokenText('See https://www.example.com/a/very/long?address=1 for it. Settings → AI')).toEqual(['See example.com for it.', 'Settings, AI.']);
  });

  it('gives a long sentence in pieces, and loses no word', () => {
    const long = `${Array.from({ length: 60 }, (_, i) => `word${i}${i % 9 === 8 ? ',' : ''}`).join(' ')}.`;
    const pieces = spokenText(long);
    expect(pieces.length).toBeGreaterThan(1);
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThanOrEqual(220);
    expect(pieces.join(' ')).toBe(long);
    expect(pieces[0]).toMatch(/,$/);
  });

  it('reads sentences also in a browser that cannot tell them apart', () => {
    vi.stubGlobal('Intl', { ...Intl });
    expect('Segmenter' in Intl).toBe(false);
    expect(spokenText('Two things are left. One is e.g. milk! And **tea**?')).toEqual(['Two things are left.', 'One is e.g.', 'milk!', 'And tea?']);
    vi.unstubAllGlobals();
  });

  it('has nothing to say to nothing', () => {
    expect(spokenText('')).toEqual([]);
    expect(spokenText('👍')).toEqual([]);
  });
});

describe('the voice', () => {
  const voice = (name: string, lang: string, more = {}) => ({ name, lang, default: false, voiceURI: name, ...more });

  it('knows German and English, and takes the page’s language when it cannot tell', () => {
    expect(languageOf('Heute steht nicht viel auf deiner Liste.', 'en')).toBe('de');
    expect(languageOf('There is not much on your list today.', 'de')).toBe('en');
    expect(languageOf('OK: 42', 'de')).toBe('de');
    expect(languageOf('OK: 42', 'en')).toBe('en');
  });

  it('is of the language, prefers the better one, then the person’s country, and no voice made for fun', () => {
    const voices = [voice('Albert', 'en-US', { default: true }), voice('Daniel', 'en-GB'), voice('Samantha', 'en-US'), voice('Anna', 'de-DE'), voice('Anna (Enhanced)', 'de-DE'), voice('Eddy (German (Germany))', 'de-DE')];
    expect(voiceFor('en', voices, ['en-GB', 'en'])?.name).toBe('Daniel');
    expect(voiceFor('en', voices, ['de-DE'])?.name).toBe('Samantha');
    expect(voiceFor('de', voices, ['en-US'])?.name).toBe('Anna (Enhanced)');
    expect(voiceFor('de', [voice('Samantha', 'en-US')], [])).toBeNull();
    // As Android writes it.
    expect(voiceFor('de', [voice('Deutsch', 'de_DE')], [])?.name).toBe('Deutsch');
  });
});

describe('answerTo', () => {
  const message = (role: ChatMessage['role'], text: string, run: string | null): ChatMessage => ({ id: text, role, text, run, createdAt: 0 }) as unknown as ChatMessage;

  it('is the last word of the AI once the run is over', () => {
    const messages = [message('user', 'What is on it?', 'a'), message('agent', 'Let me look.', 'a'), message('agent', 'Milk.', 'a'), message('agent', 'Something else.', 'b')];
    expect(answerTo('a', { messages, run: { id: 'a' } } as never)).toBeNull();
    expect(answerTo('a', { messages, run: null } as never)).toBe('Milk.');
  });

  it('is what the chat says when there is no answer, and nothing before anything is said', () => {
    expect(answerTo('a', { messages: [message('user', 'Hello', 'a')], run: null } as never)).toBeNull();
    expect(answerTo('a', { messages: [message('user', 'Hello', 'a'), message('system' as never, 'It stopped.', 'a')], run: null } as never)).toBe('It stopped.');
  });
});
