import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeText, needText, outcomeText, seesText } from '../../shell/src/ask-words.ts';
import { loadGerman, setLanguage } from '../../shell/src/i18n/index.ts';
import { askOutcome, changeSaid, needSaid, seesSaid } from '../src/ask-words.ts';
import { ASK_NEED_ALL, type Ask, type AskChange, type AskEntered, type AskEnding } from '../src/shared/types.ts';

// What came of a question is said twice: by the hub in the one message to the asker's phone, and by the
// page in the bell. So is what stands under a question: in Telegram and at the tile. Both say the same, in
// both languages.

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

describe('what stands under a question', () => {
  afterAll(() => setLanguage('en'));
  const change = (values: AskChange['values'], item = '2027-01-07'): AskChange => ({ list: 'days', id: 'thu', item, values });

  it('Telegram and the page say the same of when it is settled, who sees an answer, and what a yes enters', () => {
    for (const language of ['en', 'de'] as const) {
      setLanguage(language);
      for (const yes of ['Yes', 'Ja', 'I can']) {
        for (const need of [1, 2, ASK_NEED_ALL]) expect(needSaid(need, yes, language)).toBe(needText(need, yes));
        const all: AskChange['values'] = [['who', '$name'], ['by', '$person'], ['on', '$today'], ['done', true], ['open', false], ['note', ''], ['gone', null], ['seats', 4], ['text', 'With the van']];
        // A day in English is written in the browser's own order on the page: compared in German only.
        const days: AskChange[] = language === 'de' ? [change(all), change([['day', '2027-01-09']])] : [];
        for (const one of [change(all, 'Thursday'), change([['who', '$name']], ''), ...days]) expect(changeSaid(one, yes, language)).toBe(changeText(one, yes));
      }
      for (const who of [{ asker: 'Theo', owner: 'Alice', byOwner: false, ref: '@alice/rides' }, { asker: 'Alice', owner: 'Alice', byOwner: true, ref: '@alice/rides' }, { asker: 'Theo', owner: 'Alice', byOwner: false, ref: 'rides' }]) expect(seesSaid(who, language)).toBe(seesText(who));
    }
    setLanguage('en');
    expect(changeText(change([['who', '$name']], 'Thursday'), 'Yes')).toBe('The first yes is entered: Thursday, who = their name.');
  });
});
