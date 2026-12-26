// What the page shows of a job wherever it can be started: what it runs, and the one question it may ask. The question's
// labels are the tile author's text, shown as text only, and only an answer that the question takes starts the job.

import { useId, useState } from 'react';
import { formatDate, t } from '../i18n/index.ts';
import type { JobAsk, JobDefinition, JobRun } from '../server/index.ts';
import { askDays, checkAnswer } from '../shared/index.ts';

/** "6 h", "30 min": how long a job may run. */
export function limitText(limit: string): string {
  const match = /^(\d+)([mh])$/.exec(limit);
  if (!match) return limit;
  const n = Number(match[1]);
  return match[2] === 'h' ? t('{n} h', { n }) : t('{n} min', { n });
}

/** What a job runs: its command, the secrets it gets, how long it may run. */
export function JobDefinitionView({ definition }: { definition: JobDefinition }) {
  return (
    <dl className="job-definition" data-testid="job-definition">
      <div>
        <dt>{t('Runs#job')}</dt>
        <dd>
          <code>{definition.command}</code>
        </dd>
      </div>
      <div>
        <dt>{t('Keys and passwords')}</dt>
        <dd>{definition.secrets.length > 0 ? definition.secrets.join(', ') : t('none#keys')}</dd>
      </div>
      <div>
        <dt>{t('May run')}</dt>
        <dd>{limitText(definition.limit)}</dd>
      </div>
      {definition.project && (
        <div>
          <dt>{t('As the project#job')}</dt>
          <dd>
            <code>{definition.project}</code>
          </dd>
        </div>
      )}
    </dl>
  );
}

/** The person's day, YYYY-MM-DD: what `today` in a job's question means on the page. */
function localDay(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** The answer to a job's question while the question is shown, and whether the question takes it. */
export interface JobAnswer {
  ask: JobAsk | undefined;
  value: string;
  set: (value: string) => void;
  /** It asks nothing, or the answer is one it takes: "Start" may start it. */
  ready: boolean;
  /** What the start sends: the answer, or nothing for a job that asks nothing. */
  input: string | undefined;
}

/**
 * The answer a "Start" sends: the one proposed (the builder's, or the last run's), else the
 * question's default, as long as the question takes it today; else none until the person picks one.
 */
export function useJobAnswer(ask: JobAsk | undefined, proposed: string | null = null): JobAnswer {
  const key = ask ? JSON.stringify(ask) : '';
  const first = () => [proposed, ask?.default].find((v): v is string => typeof v === 'string' && checkAnswer(ask, v, localDay(), 0) === null) ?? '';
  const [held, setHeld] = useState(() => ({ key, proposed, value: first() }));
  const value = held.key === key && held.proposed === proposed ? held.value : first();
  return {
    ask,
    value,
    set: (next) => setHeld({ key, proposed, value: next }),
    ready: !ask || checkAnswer(ask, value, localDay(), 0) === null,
    input: ask ? value : undefined,
  };
}

/** A job's question beside its "Start": a group of choices to pick from, or the browser's date field. */
export function JobAskField({ answer, disabled }: { answer: JobAnswer; disabled?: boolean }) {
  const id = useId();
  const ask = answer.ask;
  if (!ask) return null;
  if (ask.type === 'choice') {
    return (
      <fieldset className="job-ask" data-testid="job-ask" disabled={disabled}>
        <legend className="job-ask-label">{ask.label}</legend>
        <div className="segmented job-ask-choices">
          {ask.choices.map((choice) => (
            <label key={choice.value}>
              <input type="radio" name={id} value={choice.value} checked={answer.value === choice.value} onChange={() => answer.set(choice.value)} />
              <span>{choice.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  const days = askDays(ask, localDay(), 0);
  const wrong = answer.value !== '' && !answer.ready;
  return (
    <div className="job-ask" data-testid="job-ask">
      <label className="job-ask-label" htmlFor={id}>
        {ask.label}
      </label>
      <input
        id={id}
        className="input job-ask-date"
        type="date"
        required
        min={days.min ?? undefined}
        max={days.max ?? undefined}
        value={answer.value}
        disabled={disabled}
        aria-invalid={wrong || undefined}
        aria-describedby={wrong ? `${id}-wrong` : undefined}
        onChange={(event) => answer.set(event.target.value)}
      />
      {wrong && (
        <p className="job-ask-wrong" id={`${id}-wrong`}>
          {t('The job does not take this day. Pick another one.')}
        </p>
      )}
    </div>
  );
}

/** What a run was started with, as the person reads it: the choice's label, or the day in their format. */
function answerText(ask: JobAsk | undefined, input: string | null): string | null {
  if (input === null) return null;
  if (ask?.type === 'choice') return ask.choices.find((c) => c.value === input)?.label ?? input;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  return day ? formatDate(new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])), { dateStyle: 'medium' }) : input;
}

/** A job's title with the answer it was started with, where it has one. */
export function titleWith(title: string, ask: JobAsk | undefined, run: JobRun): string {
  const answer = answerText(ask, run.input);
  return answer ? t('{title} ({answer})', { title, answer }) : title;
}
