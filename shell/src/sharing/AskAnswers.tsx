// The answers to a question as buttons, wherever somebody is asked, and what stands under them.
//
// A question's text and answers are somebody else's words, or a tile's: shown as text and nothing else.

import { SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import type { Ask } from '../server/index.ts';
import { ASK_NEED_ALL } from '../shared/index.ts';
import { entersName, seesText } from './ask-words.ts';

/** The answers as buttons, the yes first; `chosen` is the one given already. */
export function AskAnswers({ ask, chosen = null, disabled, busy, onAnswer }: { ask: Pick<Ask, 'text' | 'answers'>; chosen?: number | null; disabled: boolean; busy: string | null; onAnswer: (answer: number) => void }) {
  return (
    <div className="ask-answers" role="group" aria-label={t('Your answer')}>
      {ask.answers.map((answer, i) => (
        <button
          key={i}
          type="button"
          className={(chosen === null ? i === 0 : i === chosen) ? 'button button-small button-primary' : 'button button-small'}
          aria-pressed={chosen === null ? undefined : i === chosen}
          disabled={disabled}
          onClick={() => onAnswer(i)}
        >
          {busy === `answer:${i}` && <SpinnerIcon size={12} />}
          {answer}
        </button>
      ))}
    </div>
  );
}

/** What stands under the answers for whoever is asked: how far it is, who sees the answer, and what a yes enters. */
export function askedNote(ask: Ask): string {
  const answered = ask.counts.reduce((sum, n) => sum + n, 0);
  return [
    ask.need === 1 || answered === 0
      ? null
      : ask.need === ASK_NEED_ALL
        ? t('{n} of {asked} answered.', { n: answered, asked: ask.asked })
        : t('{n} of {need} so far.', { n: ask.counts[0] ?? 0, need: ask.need }),
    seesText(ask),
    ask.change && entersName(ask.change.values) ? t('If yours is the first yes, your name is entered in the tile.') : null,
  ]
    .filter(Boolean)
    .join(' ');
}
