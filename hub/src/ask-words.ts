// What came of a question, as the one message to its asker says it on the phone (asks.ts), in the
// account's language. The page says the same with its own catalog (shell/src/ask-words.ts);
// hub/test/ask-words.test.ts holds the two to each other.

import { isPlainNo, isPlainYes } from '@tilee/rules/ask';
import { ASK_NEED_ALL, type Ask, type AskEntered, type Language } from './shared/types.ts';

const WORDS = {
  en: {
    saidYes: '{name} said yes',
    said: '{name} said “{answer}”',
    yes: '{n} said yes|{n} said yes',
    no: '{n} said no|{n} said no',
    other: '{n} said “{answer}”|{n} said “{answer}”',
    silent: '{n} has not answered|{n} have not answered',
    gone: '{n} cannot be asked|{n} cannot be asked',
    nobody: 'Nobody yet: {tally}.',
    some: '{n} of {need} so far: {tally}.',
    enough: 'Enough: {tally}.',
    all: 'Everyone has answered: {tally}.',
    time: 'Time is up: {tally}.',
    made: 'Entered in the tile.',
    changed: 'Not entered: the place in the tile was changed meanwhile.',
    placeGone: 'Not entered: the place in the tile is gone.',
    no_right: 'Not entered: you may no longer change the tile.',
    unnamed: 'Not entered: the tile does not have the name.',
    failed: 'Not entered: it could not be saved.',
  },
  de: {
    saidYes: '{name} hat Ja gesagt',
    said: '{name} hat „{answer}“ gesagt',
    yes: '{n} hat Ja gesagt|{n} haben Ja gesagt',
    no: '{n} hat Nein gesagt|{n} haben Nein gesagt',
    other: '{n} hat „{answer}“ gesagt|{n} haben „{answer}“ gesagt',
    silent: '{n} hat nicht geantwortet|{n} haben nicht geantwortet',
    gone: '{n} kann nicht gefragt werden|{n} können nicht gefragt werden',
    nobody: 'Noch niemand: {tally}.',
    some: '{n} von {need} bisher: {tally}.',
    enough: 'Genug: {tally}.',
    all: 'Alle haben geantwortet: {tally}.',
    time: 'Die Zeit ist um: {tally}.',
    made: 'In die Kachel eingetragen.',
    changed: 'Nicht eingetragen: Die Stelle in der Kachel wurde inzwischen geändert.',
    placeGone: 'Nicht eingetragen: Die Stelle in der Kachel gibt es nicht mehr.',
    no_right: 'Nicht eingetragen: Du darfst die Kachel nicht mehr ändern.',
    unnamed: 'Nicht eingetragen: Die Kachel hat den Namen nicht.',
    failed: 'Nicht eingetragen: Es konnte nicht gespeichert werden.',
  },
} as const satisfies Record<Language, Record<string, string>>;

type Word = keyof (typeof WORDS)['en'];
const ENTERED: Record<AskEntered, Word> = { made: 'made', changed: 'changed', gone: 'placeGone', no_right: 'no_right', unnamed: 'unnamed', failed: 'failed' };

/** What the outcome of a question is told by; `people` as the asker sees them. */
export type AskOutcome = Pick<Ask, 'text' | 'answers' | 'need' | 'ending' | 'asked' | 'counts' | 'people' | 'gone' | 'entered'>;

/** "Theo said yes: Who can drive on Saturday?", or "Nobody yet: 2 said no, 1 has not answered. “Who …?”". */
export function askOutcome(ask: AskOutcome, language: Language): string {
  const say = (word: Word, values: Record<string, string | number> = {}): string => {
    const [one, other = one] = (WORDS[language][word] as string).split('|');
    return (values.n === 1 ? one! : other!).replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));
  };
  const entered = ask.entered ? ` ${say(ENTERED[ask.entered])}` : '';
  const first = ask.people?.find((person) => person.answer === 0);
  if (ask.ending === 'settled' && ask.need === 1 && first) {
    const yes = ask.answers[0]!;
    const said = isPlainYes(yes) ? say('saidYes', { name: first.name }) : say('said', { name: first.name, answer: yes });
    return `${said}: ${ask.text}${entered}`;
  }
  const answered = ask.counts.reduce((sum, n) => sum + n, 0);
  const parts = ask.counts.flatMap((n, i) => {
    if (n === 0) return [];
    const answer = ask.answers[i]!;
    return [i === 0 && isPlainYes(answer) ? say('yes', { n }) : isPlainNo(answer) ? say('no', { n }) : say('other', { n, answer })];
  });
  if (ask.asked > answered) parts.push(say('silent', { n: ask.asked - answered }));
  if (ask.gone) parts.push(say('gone', { n: ask.gone }));
  const tally = parts.join(', ');
  const yes = ask.counts[0] ?? 0;
  let outcome: string;
  if (ask.need === ASK_NEED_ALL) outcome = say(ask.ending === 'settled' ? 'all' : 'time', { tally });
  else if (ask.ending === 'settled') outcome = say('enough', { tally });
  else if (yes === 0) outcome = say('nobody', { tally });
  else outcome = say('some', { n: yes, need: ask.need, tally });
  return `${outcome} ${language === 'de' ? `„${ask.text}“` : `“${ask.text}”`}${entered}`;
}
