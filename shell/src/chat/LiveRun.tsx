// The run that goes: the answer as it is written, what the AI does, and the way to stop it.

import { whoIsBefore } from '../agents/index.ts';
import { CheckIcon, SpinnerIcon, StopIcon } from '../parts/icons.tsx';
import { Markdown } from '../parts/Markdown.tsx';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import type { CurrentRun } from '../server/index.ts';
import { runAgentLabel } from '../shared/index.ts';
import { cardsInOrder } from './cards.ts';
import { RoutineLabel } from './Message.tsx';

/** Its steps, with the files they read and change, for whoever wants them. */
function Steps({ activity, activitySaid }: Pick<CurrentRun, 'activity' | 'activitySaid'>) {
  return (
    <details className="quiet-details">
      <summary>{t('Details')}</summary>
      <ul className="chat-activity" aria-label={t('What your AI is doing')}>
        {activity.map((line, index) => {
          const isLast = index === activity.length - 1;
          return (
            <li key={`${index}:${line}`} data-current={isLast ? '' : undefined}>
              {isLast ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
              {/* The runner's line in the page's language, by its code. */}
              <span>{saidText(line, activitySaid?.[index])}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

interface Props {
  run: CurrentRun;
  isStopping: boolean;
  onStop: () => void;
  titleOf: (tile: string) => string;
}

export function LiveRun({ run: { id, routine, text, activity, activitySaid, agent, before }, isStopping, onStop, titleOf }: Props) {
  const says = () => {
    if (isStopping) return t('Stopping…');
    if (before !== undefined) return whoIsBefore(before);
    if (activity.length > 0) return t('Working…');
    return routine ? t('The routine “{title}” is starting…', { title: routine.title }) : t('{agent} is starting…', { agent: runAgentLabel(agent) });
  };
  return (
    <div className="chat-msg chat-live" data-role="agent" data-run={id}>
      {routine && <RoutineLabel title={routine.title} />}
      {text ? (
        <div className="chat-bubble">
          <Markdown text={text} writing />
        </div>
      ) : null}
      <p className="chat-working">
        <SpinnerIcon size={12} />
        <span>{says()}</span>
      </p>
      {activity.length > 0 && <Steps activity={activity} activitySaid={activitySaid} />}
      {cardsInOrder().map(({ atOnce, OfRun }, i) => atOnce && OfRun && <OfRun key={i} run={id} titleOf={titleOf} />)}
      <button type="button" className="button button-small chat-stop" disabled={isStopping} onClick={onStop}>
        <StopIcon size={11} />
        {isStopping ? t('Stopping…') : t('Stop')}
      </button>
    </div>
  );
}
