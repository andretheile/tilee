// What the builder asks to start, under the answer of the run that asked: the job with what it would run, and "Start" and
// "Not now". Starting is always the person's press, and starts only what the card shows.

import { useAction } from '../action.ts';
import { CheckIcon, CloseIcon, JobIcon, PlayIcon, SpinnerIcon, WarningIcon } from '../components/icons.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { t, tx } from '../i18n/index.ts';
import { useKept, type JobRequest } from '../server/index.ts';
import { useWaking } from '../workspace/index.ts';
import { JobAskField, JobDefinitionView, limitText, useJobAnswer } from './JobParts.tsx';
import { declineRequested, jobErrorText, jobs, startRequested } from './jobs.ts';

/** The requests of a run. */
export function JobRequestCards({ run, titleOf }: { run: string; titleOf: (tile: string) => string }) {
  const { value } = useKept(jobs);
  const asked = value?.requests.filter((request) => request.run === run) ?? [];
  if (!value || asked.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      {asked.map((request) => (
        <JobRequestCard
          key={request.id}
          request={request}
          title={request.title || value.jobs.find(({ widget, job }) => widget === request.widget && job === request.job)?.title || request.job}
          widgetTitle={titleOf(request.widget)}
        />
      ))}
    </div>
  );
}

interface CardProps {
  request: JobRequest;
  /** The job's. */
  title: string;
  /** Its tile's. */
  widgetTitle: string;
}

/** A request that was answered, or that ended by itself. */
function Answered({ request, title, widgetTitle }: CardProps) {
  const ended = request.state === 'expired' || request.state === 'changed';
  return (
    <div className="routine-proposal job-request" data-state={request.state === 'started' ? 'allowed' : ended ? 'ended' : 'declined'} data-request={request.id}>
      <p className="routine-proposal-head">
        {request.state === 'started' ? <CheckIcon size={12} /> : ended ? <WarningIcon size={12} /> : <CloseIcon size={12} />}
        <span>
          {request.state === 'started'
            ? tx('You started {title}. Its progress shows on the tile {widget}.', { title: <strong>{title}</strong>, widget: widgetTitle })
            : request.state === 'changed'
              ? tx('Ended: {title} was changed after the builder asked, so nothing starts from here. Look at what it runs now on the tile {widget}.', {
                  title: <strong>{title}</strong>,
                  widget: widgetTitle,
                })
              : request.state === 'expired'
                ? tx('Ended: nobody started {title} within 24 hours. You can start it on the tile {widget}.', { title: <strong>{title}</strong>, widget: widgetTitle })
                : tx('Not started: {title}. You can start it on the tile {widget} later.', { title: <strong>{title}</strong>, widget: widgetTitle })}
        </span>
      </p>
    </div>
  );
}

function JobRequestCard({ request, title, widgetTitle }: CardProps) {
  const { busy, error, run } = useAction(jobErrorText);
  const waking = useWaking();
  // The question as it was when the builder asked, with the answer it proposed picked.
  const answer = useJobAnswer(request.definition.ask, request.input);
  if (request.state !== 'waiting') return <Answered request={request} title={title} widgetTitle={widgetTitle} />;
  return (
    <div className="routine-proposal job-request" data-state="waiting" data-request={request.id} role="group" aria-label={t('The builder asks to start “{title}”', { title })}>
      <p className="routine-proposal-head">
        <JobIcon size={13} />
        <span>
          {tx('The builder asks to start {title} of {widget}. It may run up to {limit}; refresh scripts go on meanwhile. Nothing runs until you start it.', {
            title: <strong>{title}</strong>,
            widget: widgetTitle,
            limit: limitText(request.definition.limit),
          })}
        </span>
      </p>
      <JobDefinitionView definition={request.definition} />
      <JobAskField answer={answer} disabled={busy !== null} />
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null || !answer.ready} data-waiting={busy === 'start' && waking ? '' : undefined} onClick={() => void run(() => startRequested(request.id, answer.input), 'start')}>
          {busy === 'start' ? <SpinnerIcon size={12} /> : <PlayIcon size={11} />}
          {busy === 'start' && waking ? waitingWord() : t('Start')}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => declineRequested(request.id), 'decline')}>
          {busy === 'decline' ? <SpinnerIcon size={12} /> : null}
          {t('Not now')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          <WarningIcon size={12} /> {error}
        </p>
      )}
    </div>
  );
}
