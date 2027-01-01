// What the page says of a question about a tile: who sees the answers, when it is settled, what came of
// it, and what it enters in the tile. The hub says the same on a phone (crates/sharing/src/asks/words.rs);
// docs/test-vectors/ask-words.json has the words both are held to.

import { formatDate, t } from '../i18n/index.ts';
import type { Ask, AskablePerson, AskChange, AskEntered } from '../server/index.ts';
import { ASK_NEED_ALL, isPlainNo, isPlainYes } from '../shared/index.ts';

/** "2 said yes, 1 hasn’t answered". */
export function tallyText(ask: Pick<Ask, 'answers' | 'counts' | 'asked' | 'gone'>): string {
  const answered = ask.counts.reduce((sum, n) => sum + n, 0);
  const parts = ask.counts.flatMap((n, i) => {
    if (n === 0) return [];
    const answer = ask.answers[i]!;
    if (i === 0 && isPlainYes(answer)) return [t('{n} said yes|{n} said yes', { n })];
    if (isPlainNo(answer)) return [t('{n} said no|{n} said no', { n })];
    return [t('{n} said “{answer}”|{n} said “{answer}”', { n, answer })];
  });
  if (ask.asked > answered) parts.push(t('{n} hasn’t answered|{n} haven’t answered', { n: ask.asked - answered }));
  if (ask.gone) parts.push(t('{n} can’t be asked|{n} can’t be asked', { n: ask.gone }));
  return parts.join(', ');
}

/** What became of the change it carries. */
export function enteredText(entered: AskEntered): string {
  switch (entered) {
    case 'made':
      return t('Entered in the tile.');
    case 'changed':
      return t('Not in the tile: somebody changed the place for it meanwhile.');
    case 'gone':
      return t('Not in the tile: the place for it is gone.');
    case 'no_right':
      return t('Not in the tile: you may no longer change the tile.');
    case 'unnamed':
      return t('Not in the tile: the tile doesn’t have the name.');
    case 'failed':
      return t('Not in the tile: it couldn’t be saved.');
  }
}

/** What came of an ended question, for its asker: "Theo said yes: Who can drive on Saturday?". */
export function outcomeText(ask: Ask): string {
  const entered = ask.entered ? ` ${enteredText(ask.entered)}` : '';
  const first = ask.people?.find((person) => person.answer === 0);
  if (ask.ending === 'settled' && ask.need === 1 && first) {
    const yes = ask.answers[0]!;
    const said = isPlainYes(yes) ? t('{name} said yes', { name: first.name }) : t('{name} said “{answer}”', { name: first.name, answer: yes });
    return `${said}: ${ask.text}${entered}`;
  }
  return `${endedText(ask)} ${t('“{text}”', { text: ask.text })}${entered}`;
}

/** How it ended, in numbers: "Nobody yet: 2 said no, 1 hasn’t answered." */
export function endedText(ask: Ask): string {
  const tally = tallyText(ask);
  const yes = ask.counts[0] ?? 0;
  if (ask.need === ASK_NEED_ALL) return ask.ending === 'settled' ? t('Everyone has answered: {tally}.', { tally }) : t('Time is up: {tally}.', { tally });
  if (ask.ending === 'settled') return t('Enough: {tally}.', { tally });
  return yes === 0 ? t('Nobody yet: {tally}.', { tally }) : t('{n} of {need} so far: {tally}.', { n: yes, need: ask.need, tally });
}

/** When it is settled, as a choice of the window and as a sentence of the question: "As soon as one person says yes". */
export function needText(need: number, yes: string): string {
  if (need === ASK_NEED_ALL) return t('When everyone has answered');
  if (isPlainYes(yes) || yes === '') return need === 1 ? t('As soon as one person says yes') : t('As soon as {n} people say yes', { n: need });
  return need === 1 ? t('As soon as one person says “{answer}”', { answer: yes }) : t('As soon as {n} people say “{answer}”', { n: need, answer: yes });
}

/** Who gets to know the answer of whoever was asked, for them. */
export function seesText(ask: Pick<Ask, 'asker' | 'owner' | 'byOwner' | 'ref'>): string {
  // One's own tile: the asker alone, since the owner is the person reading.
  if (ask.byOwner || !ask.ref.startsWith('@')) return t('{name} sees your answer.', { name: ask.asker });
  return t('{name} and {owner} see your answer.', { name: ask.asker, owner: ask.owner });
}

/** Whether what is entered holds the name of whoever said yes first. */
export const entersName = (values: AskChange['values']): boolean => values.some(([, value]) => value === '$name' || value === '$person');

const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;

/** A value or a name out of a tile, as a person reads it: a day by its weekday. */
function readable(text: string): string {
  const day = DAY.exec(text);
  return day ? formatDate(new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])), { weekday: 'long', day: 'numeric', month: 'long' }) : text;
}

function valueText(value: AskChange['values'][number][1]): string {
  if (value === '$name' || value === '$person') return t('their name');
  if (value === '$today') return t('the day somebody says yes');
  if (value === true) return t('yes#value');
  if (value === false) return t('no#value');
  if (value === null || value === '') return t('empty#value');
  return readable(String(value));
}

/** What the first yes enters: "The first “yes” goes into the tile: Thursday, who = their name." */
export function changeText(change: Pick<AskChange, 'item' | 'values'>, yes: string): string {
  const what = [readable(change.item), ...change.values.map(([key, value]) => `${key} = ${valueText(value)}`)].filter((part) => part !== '').join(', ');
  return isPlainYes(yes) || yes === '' ? t('The first “yes” goes into the tile: {what}.', { what }) : t('The first “{answer}” goes into the tile: {what}.', { answer: yes, what });
}

/** Why somebody cannot be asked, or what else there is to know of them; null for nothing. */
export function personNote(person: AskablePerson): string | null {
  if (person.not === 'no') return t('Can’t be asked');
  if (person.not === 'today') return t('You’ve asked them often enough today');
  return person.owner ? t('The tile’s owner') : null;
}
