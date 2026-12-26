// What stands in the window that asks before it is sent: what it begins with, and what still keeps it from going.

import { t } from '../i18n/index.ts';
import { ASK_ANSWER_MAX, ASK_ANSWERS_MIN, ASK_NEED_ALL, ASK_TEXT_MAX, askText, itemChangeOf, type ItemChange } from '../shared/index.ts';
import type { AskStart } from './asks.ts';

/** A time as the field takes it: this computer's day and clock. */
export function localField(time: number): string {
  const at = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** The time a tile or an assistant gave, for the field: a day alone lasts until its end; none when it is over or no time. */
function givenUntil(until: string | null | undefined): string {
  if (!until) return '';
  const time = Date.parse(/^\d{4}-\d\d-\d\d$/.test(until) ? `${until}T23:59` : until);
  return Number.isFinite(time) && time > Date.now() ? localField(time) : '';
}

export interface Draft {
  text: string;
  answers: string[];
  need: number;
  until: string;
  change: ItemChange | null;
}

/** What the window begins with. */
export function draftOf(start: AskStart): Draft {
  const plain = [t('Yes'), t('No')];
  if (start.from === 'tile') {
    const { text, answers, need, until, change } = start.request;
    const given = (answers ?? []).filter((answer) => answer.trim() !== '');
    const checked = change === undefined ? null : itemChangeOf(change, ['$name', '$person', '$today']);
    return {
      text,
      answers: given.length >= ASK_ANSWERS_MIN ? given : plain,
      need: need === 'all' ? ASK_NEED_ALL : (need ?? 1),
      until: givenUntil(until),
      change: checked && 'change' in checked ? checked.change : null,
    };
  }
  // What a yes enters stays with the prepared question: the hub takes it from there.
  if (start.from === 'prepared') return { text: start.prepared.text, answers: [...start.prepared.answers], need: start.prepared.need, until: givenUntil(start.prepared.until), change: null };
  if (start.from === 'ask') return { text: start.ask.text, answers: [...start.ask.answers], need: start.ask.need, until: '', change: null };
  return { text: '', answers: plain, need: 1, until: '', change: null };
}

/** The question as it goes to `count` people, or what is missing; `text`: in the question itself. */
export function questionOf(draft: Draft, count: number): { text: string; answers: string[]; until: string | null } | { missing: string; at?: 'text' } {
  const text = askText(draft.text, ASK_TEXT_MAX);
  if (text === null) return { missing: draft.text.trim() === '' ? t('Write your question first.') : t('A question has at most {max} characters.', { max: ASK_TEXT_MAX }), at: 'text' };
  const answers = draft.answers.map((answer) => askText(answer, ASK_ANSWER_MAX)).filter((answer) => answer !== null);
  if (answers.length < draft.answers.length) return { missing: t('Every answer needs a word, at most {max} characters long.', { max: ASK_ANSWER_MAX }) };
  if (count === 0) return { missing: t('Choose whom you want to ask.') };
  const until = draft.until ? new Date(draft.until) : null;
  if (until && !(until.getTime() > Date.now())) return { missing: t('That time is over already.') };
  return { text, answers, until: until ? until.toISOString() : null };
}
