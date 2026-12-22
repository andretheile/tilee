import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outcomeText } from '../../shell/src/ask-words.ts';
import { loadGerman, setLanguage } from '../../shell/src/i18n/index.ts';
import { askOutcome } from '../src/ask-words.ts';
import { ASK_NEED_ALL, type Ask, type AskEntered, type AskEnding } from '../src/shared/types.ts';

// What came of a question is said twice: by the hub in the one message to the asker's phone, and by the
// page in the bell. Both say the same, in both languages.

// The German catalog loads on demand; from here on a switch to it is immediate.
beforeAll(loadGerman);

const NAMES = ['Theo', 'Mira', 'Noor', 'Ben'];

function ended(answers: (number | null)[], more: Partial<Ask> & { ending: AskEnding }): Ask {
  const options = more.answers ?? ['Yes', 'No'];
  return {
    id: 'as_1',
    ref: 'rides',
    title: 'Rides',
    owner: 'Alice',
    asker: 'Alice',
    byMe: true,
    byOwner: true,
    text: 'Who can drive on Saturday?',
    answers: options,
    need: 1,
    at: '2027-01-04T08:00:00.000Z',
    until: '2027-01-08T08:00:00.000Z',
    timed: false,
    endedAt: '2027-01-05T08:00:00.000Z',
    asked: answers.length,
    counts: options.map((_, i) => answers.filter((answer) => answer === i).length),
    people: answers.map((answer, i) => ({ id: `p${i}`, name: NAMES[i]!, answer })),
    gone: 0,
    ...more,
  };
}

const CASES: [string, Ask][] = [
  ['one yes', ended([0, null, 1], { ending: 'settled' })],
  ['a yes in other words', ended([0, null], { ending: 'settled', answers: ['I can', 'Not me', 'Maybe'] })],
  ['nobody', ended([1, 1, null], { ending: 'time' })],
  ['nobody, and one lost the tile', ended([1], { ending: 'short', gone: 1 })],
  ['too few', ended([0, 1, null], { ending: 'time', need: 2 })],
  ['enough', ended([0, 0, 1, null], { ending: 'settled', need: 2 })],
  ['everyone', ended([0, 1, 2], { ending: 'settled', need: ASK_NEED_ALL, answers: ['Yes', 'No', 'Later'] })],
  ['time is up for everyone', ended([0, null, null], { ending: 'time', need: ASK_NEED_ALL })],
  ...(['made', 'changed', 'gone', 'no_right', 'unnamed', 'failed'] satisfies AskEntered[]).map((entered): [string, Ask] => [`entered: ${entered}`, ended([0], { ending: 'settled', entered })]),
];

describe('what came of a question', () => {
  afterAll(() => setLanguage('en'));

  it.each(CASES)('the phone and the page say the same: %s', (_, ask) => {
    for (const language of ['en', 'de'] as const) {
      setLanguage(language);
      expect(outcomeText(ask)).toBe(askOutcome(ask, language));
    }
  });

  it('reads as the plan has it', () => {
    setLanguage('en');
    expect(outcomeText(CASES[0]![1])).toBe('Theo said yes: Who can drive on Saturday?');
    expect(outcomeText(CASES[2]![1])).toBe('Nobody yet: 2 said no, 1 has not answered. “Who can drive on Saturday?”');
    setLanguage('de');
    expect(outcomeText(CASES[0]![1])).toBe('Theo hat Ja gesagt: Who can drive on Saturday?');
  });
});
