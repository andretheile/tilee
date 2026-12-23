// What the hub says of a question on a phone (asks.ts, ask-telegram.ts), in the account's language: what
// came of it, when it is settled, who sees an answer, and what the first yes enters. The page says the
// same with its own catalog (shell/src/ask-words.ts); hub/test/ask-words.test.ts holds the two to each
// other.

import { isPlainNo, isPlainYes } from '@tilee/rules/ask';
import { ASK_NEED_ALL, type Ask, type AskChange, type AskEntered, type Language } from './shared/types.ts';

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
    needAll: 'Everyone has answered',
    needYes: 'One says yes|{n} say yes',
    needOther: 'One says “{answer}”|{n} say “{answer}”',
    sees: '{name} sees your answer.',
    bothSee: '{name} and {owner} see your answer.',
    entersYou: 'If yours is the first yes, your name is entered in the tile.',
    enters: 'The first yes is entered: {what}.',
    entersOther: 'The first “{answer}” is entered: {what}.',
    theirName: 'their name',
    dayOfYes: 'the day of the yes',
    valueYes: 'yes',
    valueNo: 'no',
    valueEmpty: 'empty',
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
    needAll: 'Alle geantwortet haben',
    needYes: 'Jemand Ja sagt|{n} Ja sagen',
    needOther: 'Jemand „{answer}“ sagt|{n} „{answer}“ sagen',
    sees: '{name} sieht deine Antwort.',
    bothSee: '{name} und {owner} sehen deine Antwort.',
    entersYou: 'Ist deins das erste Ja, wird dein Name in die Kachel eingetragen.',
    enters: 'Das erste Ja wird eingetragen: {what}.',
    entersOther: 'Das erste „{answer}“ wird eingetragen: {what}.',
    theirName: 'der Name',
    dayOfYes: 'der Tag des Ja',
    valueYes: 'ja',
    valueNo: 'nein',
    valueEmpty: 'leer',
  },
} as const satisfies Record<Language, Record<string, string>>;

type Word = keyof (typeof WORDS)['en'];
const ENTERED: Record<AskEntered, Word> = { made: 'made', changed: 'changed', gone: 'placeGone', no_right: 'no_right', unnamed: 'unnamed', failed: 'failed' };

function word(language: Language, key: Word, values: Record<string, string | number> = {}): string {
  const [one, other = one] = (WORDS[language][key] as string).split('|');
  return (values.n === 1 ? one! : other!).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));
}

/** What the outcome of a question is told by; `people` as the asker sees them. */
export type AskOutcome = Pick<Ask, 'text' | 'answers' | 'need' | 'ending' | 'asked' | 'counts' | 'people' | 'gone' | 'entered'>;

/** "Theo said yes: Who can drive on Saturday?", or "Nobody yet: 2 said no, 1 has not answered. “Who …?”". */
export function askOutcome(ask: AskOutcome, language: Language): string {
  const say = (key: Word, values: Record<string, string | number> = {}): string => word(language, key, values);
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

/** When it is settled: "One says yes". */
export function needSaid(need: number, yes: string, language: Language): string {
  if (need === ASK_NEED_ALL) return word(language, 'needAll');
  return isPlainYes(yes) ? word(language, 'needYes', { n: need }) : word(language, 'needOther', { n: need, answer: yes });
}

/** Who gets to know the answer of whoever was asked, for them; and whether a yes enters their name. */
export function seesSaid(ask: Pick<Ask, 'asker' | 'owner' | 'byOwner' | 'ref' | 'change'>, language: Language): string {
  const sees = ask.byOwner || !ask.ref.startsWith('@') ? word(language, 'sees', { name: ask.asker }) : word(language, 'bothSee', { name: ask.asker, owner: ask.owner });
  return ask.change?.values.some(([, value]) => value === '$name' || value === '$person') ? `${sees} ${word(language, 'entersYou')}` : sees;
}

const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;
const LOCALES: Record<Language, string> = { en: 'en-GB', de: 'de-DE' };

/** A value or a name out of a tile, as a person reads it: a day by its weekday. */
function readable(text: string, language: Language): string {
  const day = DAY.exec(text);
  if (!day) return text;
  return new Intl.DateTimeFormat(LOCALES[language], { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
}

/** What the first yes enters: "The first yes is entered: Thursday, who = their name." */
export function changeSaid(change: Pick<AskChange, 'item' | 'values'>, yes: string, language: Language): string {
  const valueSaid = (value: AskChange['values'][number][1]): string => {
    if (value === '$name' || value === '$person') return word(language, 'theirName');
    if (value === '$today') return word(language, 'dayOfYes');
    if (value === true) return word(language, 'valueYes');
    if (value === false) return word(language, 'valueNo');
    if (value === null || value === '') return word(language, 'valueEmpty');
    return readable(String(value), language);
  };
  const what = [readable(change.item, language), ...change.values.map(([key, value]) => `${key} = ${valueSaid(value)}`)].filter((part) => part !== '').join(', ');
  return isPlainYes(yes) ? word(language, 'enters', { what }) : word(language, 'entersOther', { what, answer: yes });
}

/** A moment on somebody's clock: "Sat 26 Dec, 18:00". */
export function timeSaid(ms: number, language: Language, timeZone: string): string {
  return new Intl.DateTimeFormat(LOCALES[language], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone }).format(ms);
}
