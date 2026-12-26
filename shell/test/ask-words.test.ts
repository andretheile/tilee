// What came of a question to the people who have a tile is said twice: by the hub in the one message to the asker's
// phone, and by the page in the bell. So is what stands under a question: in Telegram and at the tile. Both say the same
// in both languages, and are held to the same cases (docs/test-vectors/ask-words.json).

import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ask, AskChange, AskEntered, AskEnding } from '../src/shared/index.ts';
import { changeText, needText, outcomeText, seesText } from '../src/sharing/ask-words.ts';
import { loadGerman, setLanguage } from '../src/i18n/index.ts';

type Said<T> = T & { en: string; de: string };
interface Cases {
  outcomes: Said<{ ending: AskEnding; need: number; answers: string[]; given: (number | null)[]; gone: number; entered?: AskEntered }>[];
  settled: Said<{ need: number; yes: string }>[];
  enters: Said<{ item: string; values: AskChange['values']; yes: string }>[];
  sees: Said<Pick<Ask, 'asker' | 'byOwner' | 'ref'>>[];
}
const cases = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/ask-words.json', import.meta.url), 'utf8')) as Cases;

const NAMES = ['Theo', 'Mira', 'Noor', 'Ben', 'Kim'];
const LANGUAGES = ['en', 'de'] as const;

// The German catalog loads on demand; from here on a switch to it is immediate.
beforeAll(loadGerman);
afterAll(() => setLanguage('en'));

/** What `say` says in each language, beside what is to be said. */
function holds(said: Said<unknown>, say: () => string, languages: readonly ('en' | 'de')[] = LANGUAGES): void {
  for (const language of languages) {
    setLanguage(language);
    expect(say()).toBe(said[language]);
  }
}

describe('the page says of a question what the hub says on a phone', () => {
  it.each(cases.outcomes)('what came of it: $en', (said) => {
    const { ending, need, answers, given, gone, entered } = said;
    const ask: Ask = {
      id: 'as_1',
      ref: 'rides',
      title: 'Rides',
      owner: 'Anna',
      asker: 'Anna',
      byMe: true,
      byOwner: true,
      text: 'Who can drive?',
      answers,
      need,
      at: '2027-01-04T08:00:00.000Z',
      until: '2027-01-08T08:00:00.000Z',
      timed: false,
      ending,
      endedAt: '2027-01-05T08:00:00.000Z',
      asked: given.length,
      counts: answers.map((_, i) => given.filter((answer) => answer === i).length),
      people: given.map((answer, i) => ({ id: `p${i}`, name: NAMES[i]!, answer })),
      gone,
      ...(entered ? { entered } : {}),
    };
    holds(said, () => outcomeText(ask));
  });

  it.each(cases.settled)('when it is settled: $en', (said) => holds(said, () => needText(said.need, said.yes)));

  it.each(cases.enters)('what a yes enters: $en', (said) => {
    // A day in English is written in the browser's own order on the page.
    const hasDay = [said.item, ...said.values.map(([, value]) => value)].some((text) => /^\d{4}-\d\d-\d\d$/.test(String(text)));
    holds(said, () => changeText(said, said.yes), hasDay ? ['de'] : LANGUAGES);
  });

  it.each(cases.sees)('who sees an answer: $en', (said) => holds(said, () => seesText({ ...said, owner: 'Anna' })));
});
