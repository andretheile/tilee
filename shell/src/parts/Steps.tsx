// A list of steps, each with its number or a check, its title, its state in words and what it needs:
// the First steps card's (FirstSteps.tsx) and a tile's set-up card's (workbench/SetupSteps.tsx). The list is an
// ordered list of the class first-steps-list; the next step stands out and is the list's current one.
// And the First steps card's button that goes on, which has to look like none of a step's answers.

import { t } from '../i18n/index.ts';
import { ArrowIcon, CheckIcon, SpinnerIcon } from './icons.tsx';

/** `open`: to do; `going`: on its way; `blocked`: waits for something else. */
export type StepState = 'done' | 'open' | 'going' | 'blocked';

const STATE_WORDS: Record<StepState | 'next', () => string> = {
  done: () => t('Done#step'),
  open: () => t('To do'),
  going: () => t('In progress'),
  blocked: () => t('Not possible yet'),
  next: () => t('Next step'),
};

interface StepProps {
  /** Its number; null for a step shown alone, which has no mark and no state in words either. */
  n: number | null;
  state: StepState;
  next: boolean;
  title: string;
  /** Why it is not possible yet. */
  reason?: string | null;
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  /** The level of the step's heading under the list's own: 3 by default. */
  level?: 3 | 4 | 5;
  children?: React.ReactNode;
}

export function Step({ n, state, next, title, reason, headingRef, level = 3, children }: StepProps) {
  const Heading = `h${level}` as 'h3' | 'h4' | 'h5';
  return (
    <li className="first-step" data-state={state} data-next={next ? '' : undefined} aria-current={next ? 'step' : undefined}>
      {n !== null && (
        <span className="stepper-n" aria-hidden="true">
          {state === 'done' ? <CheckIcon size={11} /> : n}
        </span>
      )}
      <div className="first-step-main">
        <div className="first-step-head">
          <Heading className="first-step-title" tabIndex={headingRef ? -1 : undefined} ref={headingRef}>
            {title}
          </Heading>
          {/* The state in words; a step that is going on says so also when it is the next one. */}
          {n !== null && <span className="first-step-state">{STATE_WORDS[next && state === 'open' ? 'next' : state]()}</span>}
        </div>
        {children}
        {reason && <p className="first-step-reason">{reason}</p>}
      </div>
    </li>
  );
}

interface OnwardProps extends Omit<React.ComponentPropsWithoutRef<'button'>, 'className'> {
  /** What was pressed is on its way. */
  busy?: boolean;
}

/** The way on from what the First steps card shows: one per view, larger than any answer, with an arrow. */
export function Onward({ busy = false, type = 'button', children, ...button }: OnwardProps) {
  return (
    <button type={type} className="button button-primary" {...button}>
      {children}
      {busy ? <SpinnerIcon size={16} /> : <ArrowIcon size={16} />}
    </button>
  );
}
