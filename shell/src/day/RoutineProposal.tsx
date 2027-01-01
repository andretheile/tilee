// A routine that an agent made or changed is a proposal: these are the cards in which the person says yes or no to it,
// in the settings and under the answer of the run that proposed it.

import { useEffect, type ReactNode } from 'react';
import { useAction } from '../parts/action.ts';
import { models } from '../agents/index.ts';
import { ChangeCard } from '../parts/ChangeCard.tsx';
import { CheckIcon, GlobeIcon, SpinnerIcon, TrashIcon, WarningIcon } from '../parts/icons.tsx';
import { useWithoutOwnCss } from '../parts/own-css.ts';
import { t, tx } from '../i18n/index.ts';
import { levelText, ROUTINE_WANTS } from '../words/internet.ts';
import { useKept, type Routine } from '../server/index.ts';
import { APP_PROPOSED } from '../shared/index.ts';
import { differences, errorText, proposalWhen, routineChanges, routineInternet, scheduleText, whereToChange } from './routine-words.ts';
import { deleteRoutine, refuseChange, routines, takeChange, updateRoutine } from './routines.ts';
import { useRunner } from './runner.ts';

/**
 * What a run proposes that a routine the user allowed does instead, in the chat under its answer and in
 * the routines panel. The routine goes on as it is; "Change" sets exactly what the card shows.
 */
export function RoutineChangeCard({ routine }: { routine: Routine }) {
  const does = routine.change?.does;
  if (!does) return null;
  return (
    <ChangeCard
      name={t('Proposed change of the routine “{title}”', { title: routine.title })}
      head={tx('The routine {title} would change:', { title: <strong>{routine.title}</strong> })}
      rows={differences(routine, does, (name) => name).map(({ field, label, before, after }) => ({ key: field, label, before, after, long: field === 'prompt' }))}
      onChange={() => takeChange(routine.id, does)}
      onRefuse={() => refuseChange(routine.id)}
      sentence={errorText}
      data={{ 'data-testid': 'routine-change', 'data-routine': routine.id }}
    />
  );
}

interface ProposalProps {
  routine: Routine;
  /** A tile's title, where the board knows it. */
  titleOf: (tile: string) => string;
  /** Where it is shown: the routines panel, or the chat under the run that proposed it. */
  place: 'panel' | 'chat';
}

/**
 * A routine an agent made or changed, shown in full so that the user can
 * judge it: its schedule, whether it speaks, the widget it keeps, the widgets it asks to write, and
 * its whole prompt. Allow lets it run; Discard deletes it.
 */
export function RoutineProposal({ routine, titleOf, place }: ProposalProps) {
  const runner = useRunner();
  const { busy, error, run } = useAction(errorText);
  // The level the routine runs at needs the user's level for routines.
  const levelKnown = runner.level !== null;
  useEffect(() => {
    if (!levelKnown) void models.load();
    // Asked for once, when the card is first shown.
  }, []);
  const internet = routineInternet(runner, routine);
  const act = (which: 'allow' | 'discard') => run(() => (which === 'allow' ? updateRoutine(routine.id, { approved: true }) : deleteRoutine(routine.id)), which);
  useWithoutOwnCss(!routine.approved);
  if (routine.approved) return <Allowed routine={routine} />;
  return (
    <div className="routine-proposal" data-state="waiting" data-routine={routine.id} role="group" aria-label={t('Routine “{title}”: waiting for you', { title: routine.title })}>
      <p className="routine-proposal-head">
        <WarningIcon size={13} />
        <span>
          {proposedText(routine, place)}{' '}
          {t('It does not run until you allow it. Its runs can read what your assistant reads, such as mail and web pages.')}
        </span>
      </p>
      {routine.internet !== null && routine.internet !== 'off' && (
        <p className="routine-proposal-internet" data-testid="routine-wants-internet" data-level={routine.internet}>
          <GlobeIcon size={13} />
          <span>
            <strong>{ROUTINE_WANTS[routine.internet]()}</strong> {levelText(routine.internet)}
          </span>
        </p>
      )}
      {internet && (
        <p className="routine-proposal-internet routine-internet-fit" data-testid="routine-internet-fit" data-fit={internet.fit.kind}>
          {internet.fit.kind === 'refuses' ? <WarningIcon size={13} /> : <GlobeIcon size={13} />}
          <span>
            {internet.fit.kind === 'refuses' ? <strong>{t('As it is, it will not start.')} </strong> : null}
            {internet.text} {internet.fit.kind === 'refuses' ? whereToChange(internet.own) : ''}
          </span>
        </p>
      )}
      <ProposalWhat routine={routine} titleOf={titleOf} />
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void act('allow')}>
          {busy === 'allow' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
          {t('Allow')}
        </button>
        <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void act('discard')}>
          {busy === 'discard' ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />}
          {t('Discard')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Once they allowed it, the card in the chat says so. */
function Allowed({ routine }: { routine: Routine }) {
  const said = { title: <strong>{routine.title}</strong>, schedule: scheduleText(routine.schedule, true) };
  return (
    <div className="routine-proposal" data-state="allowed" data-routine={routine.id}>
      <p className="routine-proposal-head">
        <CheckIcon size={12} />
        <span>{routine.enabled ? tx('You allowed the routine {title}: {schedule}.', said) : tx('You allowed the routine {title}: {schedule}, switched off for now.', said)}</span>
      </p>
    </div>
  );
}

/** Who proposed it, or changed one that was allowed. */
function proposedText({ title, lastAllowed, proposedRun }: Routine, place: ProposalProps['place']): ReactNode {
  if (place === 'chat') {
    const said = { title: <strong>{title}</strong> };
    return lastAllowed ? tx('This run changed the routine {title} after you allowed it.', said) : tx('This run proposed the routine {title}, or changed it.', said);
  }
  if (lastAllowed) return t('Your AI changed this routine after you allowed it.');
  if (proposedRun === APP_PROPOSED) return t('An app you connected proposed this routine.');
  return proposedRun ? t('Your AI proposed this routine, or changed it.') : t('Your AI may have made this routine, or it was made before routines needed your consent.');
}

/** What it would do, in full, and before it what is another than the person allowed. */
function ProposalWhat({ routine, titleOf }: Pick<ProposalProps, 'routine' | 'titleOf'>) {
  const changes = routineChanges(routine, titleOf);
  return (
    <>
      {changes.length > 0 && (
        <dl className="routine-proposal-what routine-proposal-changes" data-testid="routine-changes" aria-label={t('What changed')}>
          {changes.map((change) => (
            <div key={change.field} className="routine-change" data-field={change.field}>
              <dt>{t('{label}, before', { label: change.label })}</dt>
              <dd>{change.field === 'prompt' ? <pre className="routine-proposal-prompt routine-change-before">{change.before}</pre> : <span className="routine-change-before">{change.before}</span>}</dd>
              {change.field !== 'prompt' && (
                <>
                  <dt>{t('{label}, now', { label: change.label })}</dt>
                  <dd className="routine-change-after">{change.after}</dd>
                </>
              )}
            </div>
          ))}
        </dl>
      )}
      <dl className="routine-proposal-what">
        <dt>{t('When')}</dt>
        <dd>{proposalWhen(routine)}</dd>
        {routine.widget && (
          <>
            <dt>{t('Keeps current')}</dt>
            <dd>{titleOf(routine.widget)}</dd>
          </>
        )}
        {routine.wantsWrites.length > 0 && (
          <>
            <dt>{t('Asks to write')}</dt>
            <dd>{t('{widgets} (you answer that separately)', { widgets: routine.wantsWrites.map(titleOf).join(', ') })}</dd>
          </>
        )}
        {routine.widget && (routine.wantsOnEvent || routine.onEvent) && (
          <>
            <dt>{t('When its tile asks')}</dt>
            <dd>{routine.onEvent ? t('Runs then too') : t('Asks to run then too (you answer that separately)')}</dd>
          </>
        )}
        <dt>{changes.some((c) => c.field === 'prompt') ? t('What the assistant does now') : t('What the assistant does')}</dt>
        <dd>
          <pre className="routine-proposal-prompt">{routine.prompt}</pre>
        </dd>
      </dl>
    </>
  );
}

/** Under the answer of a run: the routines it made or changed, and what it proposes for one that goes on as it is. */
export function RoutineCards({ run, titleOf }: { run: string; titleOf: (tile: string) => string }) {
  const all = useKept(routines).value?.routines ?? [];
  const proposed = all.filter((routine) => routine.proposedRun === run);
  const changing = all.filter((routine) => routine.change?.run === run);
  return (
    <>
      {proposed.length > 0 && (
        <div className="chat-proposals" data-run={run}>
          {proposed.map((routine) => (
            <RoutineProposal key={routine.id} routine={routine} titleOf={titleOf} place="chat" />
          ))}
        </div>
      )}
      {changing.length > 0 && (
        <div className="chat-proposals" data-run={run}>
          {changing.map((routine) => (
            <RoutineChangeCard key={routine.id} routine={routine} />
          ))}
        </div>
      )}
    </>
  );
}
